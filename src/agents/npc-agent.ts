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
    // TODO: Implement memory consolidation:
    // 1. Append consolidation prompt to a TEMPORARY copy of history (do not mutate agent history)
    // 2. Call think() with NO tools (memory consolidation never uses tools)
    // 3. Parse the JSON response into NpcMemorySummary
    // 4. If response is malformed: log and return { skip: true }
    // 5. Return parsed NpcMemorySummary
    return { skip: true };
  }

  restoreFromHistory(history: LLMMessage[]): void {
    this.restoreHistory(history);
  }

  // ── Private helpers ──────────────────────────────────────────────────────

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
