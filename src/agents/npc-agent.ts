import * as fs from 'fs';
import * as path from 'path';
import { LLMMessage, LLMProvider, NpcContext, NpcMemorySummary } from '../types';
import { BaseAgent } from './base-agent';
import { getNpcTools } from '../tools/tool-registry';
import { logger } from '../logger';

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
  /**
   * Index into the history array marking the first message not yet consolidated.
   * consolidateMemory() only sends history[watermark..] to the model, so each
   * call summarises only the exchange that just happened — not the full session.
   * Advanced to the current history length after a successful (non-skip) consolidation.
   */
  private consolidationWatermark = 0;

  constructor(provider: LLMProvider, context: NpcContext) {
    const systemPrompt = NpcAgent.buildSystemPrompt(context);
    super(provider, systemPrompt, getNpcTools(), {
      maxTokens: 8000,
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
   *
   * Only the messages since the last consolidation (the delta) are shown to the model.
   * This prevents the model from re-summarising the entire session history and from
   * drawing on system-prompt background knowledge to fill invented detail.
   * The watermark advances only on a successful (non-skip) consolidation.
   */
  async consolidateMemory(): Promise<NpcMemorySummary> {
    const fullHistory = this.getHistory();
    const deltaMessages = fullHistory.slice(this.consolidationWatermark);

    // Nothing new to consolidate (e.g. the turn ended via tool cap with no NPC response)
    if (deltaMessages.length === 0) {
      return { skip: true };
    }

    const consolidationPrompt =
      'The exchange shown above just concluded. Write a memory only if something meaningful ' +
      'happened — a significant exchange, new information learned, a relationship shift, or ' +
      'a notable action taken. If this was routine or trivial, respond with {"skip": true}.\n\n' +
      'CRITICAL RULES:\n' +
      '- Record ONLY what was explicitly said or done in the exchange shown. Do NOT invent, infer, or add detail.\n' +
      '- Use exact names, facts, and details from the dialogue. If a name or fact was not spoken here, leave it out.\n' +
      '- Write in first person as this character. Keep it under 80 words.\n\n' +
      'Respond with JSON only:\n' +
      '{\n' +
      '  "skip": false,\n' +
      '  "memory": "<exactly what happened, first person, max 80 words, no invented detail>",\n' +
      '  "importance": "minor" | "major"\n' +
      '}\n\n' +
      'minor = routine interaction, useful context\n' +
      'major = significant event, relationship change, secret revealed, threat made';

    // Build a temporary history containing only the delta + the consolidation prompt.
    // This is what the model sees — nothing from earlier in the session.
    const tempHistory: LLMMessage[] = [
      ...deltaMessages,
      { role: 'user', content: consolidationPrompt },
    ];

    const savedHistory = this.getHistory();
    this.restoreHistory(tempHistory);

    let raw = '';
    try {
      const response = await this.think([]); // no tools during consolidation
      raw = typeof response.content === 'string' ? response.content : '';
    } finally {
      this.restoreHistory(savedHistory);
    }

    const parsed = NpcAgent.parseConsolidationResponse(raw);
    if (!parsed) {
      logger.warn(`[NpcAgent:${this.npcName}] consolidateMemory(): malformed response — skipping`, raw.slice(0, 200));
      return { skip: true };
    }

    if (!parsed.skip) {
      // Advance the watermark so the next consolidation only sees new messages.
      this.consolidationWatermark = fullHistory.length;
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

    // Frontmatter fields are optional; empty ones are left out rather than shown blank.
    const profile = (
      [
        ['Who You Are', ctx.description],
        ['Your Role', ctx.role],
        ['Your True Allegiance and Motives', [ctx.trueAllegiance, ctx.gmTruth].filter(Boolean).join('\n')],
        ['Your Personality', ctx.personality],
        ['Your Relationship with the Party', ctx.partyRelationship],
        ['Combat Stats', ctx.combatStats],
        ['What You Know', ctx.knowledge],
        ['Your Wiki Page', ctx.pageContent],
        ['Common Knowledge', ctx.commonKnowledge],
      ] as Array<[string, string | undefined]>
    )
      .filter(([, text]) => text)
      .map(([heading, text]) => `## ${heading}\n${text}`)
      .join('\n\n');

    const canonFile = ctx.worldCanon === 'strict' ? 'npc-canon-strict.txt' : 'npc-canon-open.txt';
    const canon = fs.readFileSync(path.join(__dirname, '..', 'prompts', canonFile), 'utf-8').trim();

    // Replacer functions keep "$" sequences in wiki text from being interpreted.
    template = template
      .replace('{npcName}', () => ctx.name)
      .replace('{npcCanon}', () => canon)
      .replace('{npcMemories}', () => memories)
      .replace('{npcProfile}', () => profile || '(No description available.)');

    return template;
  }
}
