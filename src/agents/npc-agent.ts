import * as fs from 'fs';
import * as path from 'path';
import { LLMMessage, LLMProvider, NpcContext, NpcMemorySummary } from '../types';
import { BaseAgent } from './base-agent';
import { getNpcTools } from '../tools/tool-registry';

/**
 * NPC Agent — voices a single named NPC or coherent group within a session.
 *
 * Memory model (spec §5.2):
 * - At spawn: wiki page content only.
 * - During session: memory consolidation after each query_npc. Result → npc_memories SQLite.
 * - Within-session re-spawn: wiki content + current-session SQLite memories appended as [This Session].
 * - At session end: all memories → recap → marked incorporated=true.
 *
 * allowedWikiPaths: enforced by the coordinator before any query_wiki call reaches the index.
 * The NPC agent is unaware of this restriction.
 */
export class NpcAgent extends BaseAgent {
  readonly npcId: string;
  readonly npcName: string;
  readonly allowedWikiPaths: Set<string>;
  readonly isGroup: boolean;

  constructor(provider: LLMProvider, context: NpcContext) {
    const systemPrompt = NpcAgent.buildSystemPrompt(context);
    super(provider, systemPrompt, getNpcTools(), {
      maxTokens: 1024,
      temperature: 0.9,
    });
    this.npcId = context.npcId;
    this.npcName = context.name;
    this.allowedWikiPaths = new Set(context.allowedWikiPaths);
    this.isGroup = context.isGroup;
  }

  /**
   * Sends a memory consolidation prompt to the NPC after a query_npc response.
   * Returns a NpcMemorySummary indicating whether to record a memory and its content.
   * Spec §5.2 Memory Consolidation.
   */
  async consolidateMemory(): Promise<NpcMemorySummary> {
    const consolidationPrompt =
      'A scene just concluded. Summarise only if something meaningful happened — ' +
      'a significant exchange, new information learned, a relationship shift, or ' +
      'a notable action taken. If this was a routine or trivial exchange, respond ' +
      'with {"skip": true}.\n\n' +
      'If summarising, respond with JSON only:\n' +
      '{\n' +
      '  "skip": false,\n' +
      '  "memory": "<what happened, max 100 words, first person>",\n' +
      '  "importance": "minor" | "major"\n' +
      '}\n\n' +
      'minor = routine interaction, useful context\n' +
      'major = significant event, relationship change, secret revealed, threat made';

    // Use a temporary history snapshot — do not mutate the agent's live history.
    const savedHistory = this.getHistory();
    this.appendToHistory({ role: 'user', content: consolidationPrompt });

    let raw = '';
    try {
      const response = await this.think([]); // no tools during consolidation
      raw = typeof response.content === 'string' ? response.content : '';
    } finally {
      // Restore history to state before consolidation prompt.
      this.restoreHistory(savedHistory);
    }

    const parsed = NpcAgent.parseConsolidationResponse(raw);
    if (!parsed) {
      console.warn(
        `[NpcAgent:${this.npcName}] consolidateMemory(): malformed response — skipping`,
        raw.slice(0, 200),
      );
      return { skip: true };
    }

    return parsed;
  }

  restoreFromHistory(history: LLMMessage[]): void {
    this.restoreHistory(history);
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private static parseConsolidationResponse(raw: string): NpcMemorySummary | null {
    const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/) ?? raw.match(/(\{[\s\S]*\})/);
    const jsonStr = match ? match[1].trim() : raw.trim();

    try {
      const parsed = JSON.parse(jsonStr) as Partial<NpcMemorySummary>;
      if (parsed.skip === true) return { skip: true };
      if (
        parsed.skip === false &&
        typeof parsed.memory === 'string' &&
        (parsed.importance === 'minor' || parsed.importance === 'major')
      ) {
        return { skip: false, memory: parsed.memory, importance: parsed.importance };
      }
      return null;
    } catch {
      return null;
    }
  }

  private static buildSystemPrompt(ctx: NpcContext): string {
    const templatePath = path.join(__dirname, '..', 'prompts', 'npc-base.txt');
    let template = fs.readFileSync(templatePath, 'utf-8');

    const memories = ctx.memories.length > 0
      ? ctx.memories.join('\n\n')
      : '(No prior history with this party.)';

    template = template
      .replace('{npcName}', ctx.name)
      .replace('{npcDescription}', ctx.description || '(No description available.)')
      .replace('{npcRole}', ctx.role || '')
      .replace('{npcTrueAllegiance}', ctx.trueAllegiance || '')
      .replace('{npcGmTruth}', ctx.gmTruth || '')
      .replace('{npcPersonality}', ctx.personality || '')
      .replace('{npcPartyRelationship}', ctx.partyRelationship || '')
      .replace('{npcCombatStats}', ctx.combatStats ?? '(Not applicable.)')
      .replace('{npcKnowledge}', ctx.knowledge || '')
      .replace('{npcMemories}', memories);

    return template;
  }
}
