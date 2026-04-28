import {
  DiceRollRecord,
  NpcMemoryRecord,
  PendingOperatorItem,
  PcSnapshot,
  SessionWriteup,
  TurnRecord,
} from '../types';

export interface RecapInput {
  sessionId: string;
  sessionNumber: number;
  campaignName: string;
  sessionDate: string;
  campaignDate?: string;
  turnCount: number;
  writeup: SessionWriteup;
  npcMemories: NpcMemoryRecord[];
  diceRolls: DiceRollRecord[];
  turns: TurnRecord[];
  pcState: Record<string, PcSnapshot>;
  pendingOperatorItems: PendingOperatorItem[];
  statePageBlock?: string;
  config?: {
    includeSummary?: boolean;
    includeNarrative?: boolean;
    includeKeyEvents?: boolean;
    includeWorldStateChanges?: boolean;
    includePartyStatus?: boolean;
    includeNpcUpdates?: boolean;
    includeQuestProgress?: boolean;
    includeOpenThreads?: boolean;
    includeOperatorItems?: boolean;
    includeStatePageBlock?: boolean;
    includeDiceRollSummary?: boolean;
    includeRawTranscript?: boolean;
  };
}

/**
 * Generates the Session Recap Document deterministically from structured data.
 * No LLM call — all content comes from the SessionWriteup JSON and SQLite tables.
 * Spec §7.
 */
export function generateRecap(input: RecapInput): string {
  // TODO: Implement full Markdown assembly:
  // 1. Header block (session number, dates, turn count)
  // 2. Summary section (from writeup.summary)
  // 3. Narrative section (from writeup.narrative)
  // 4. Key Events (from writeup.keyEvents)
  // 5. World State Changes (from writeup.worldStateChanges)
  // 6. Party Status table (from writeup.partyStateChanges + pcState)
  // 7. NPC Updates — one section per NPC (from npcMemories grouped by npcId)
  //    - Major memories marked [MAJOR]
  //    - Emergent NPCs (no wiki page) included with hint
  // 8. Quest / Module Progress (from writeup.questProgress)
  // 9. Open Threads (from writeup.openThreads)
  // 10. Items Requiring Operator Attention:
  //     - New Wiki Pages Needed (PendingWikiPage items)
  //     - Rules Gaps and Ambiguities (PendingRuling items)
  //     - Omit entire section if pendingOperatorItems is empty
  // 11. Wiki/State/Current-Session.md block (pre-formatted)
  // 12. Dice Roll Summary table (non-secret rolls only)
  // 13. Raw Transcript (all turns)

  const cfg = input.config ?? {};
  const sections: string[] = [];

  sections.push(buildHeader(input));
  if (cfg.includeSummary !== false) sections.push(buildSummary(input.writeup.summary));
  if (cfg.includeNarrative !== false) sections.push(buildNarrative(input.writeup.narrative));
  if (cfg.includeKeyEvents !== false) sections.push(buildKeyEvents(input.writeup.keyEvents));
  if (cfg.includeWorldStateChanges !== false)
    sections.push(buildWorldStateChanges(input.writeup.worldStateChanges));
  if (cfg.includePartyStatus !== false)
    sections.push(buildPartyStatus(input.writeup, input.pcState));
  if (cfg.includeNpcUpdates !== false)
    sections.push(buildNpcUpdates(input.writeup, input.npcMemories, input.sessionNumber));
  if (cfg.includeQuestProgress !== false)
    sections.push(buildQuestProgress(input.writeup.questProgress));
  if (cfg.includeOpenThreads !== false)
    sections.push(buildOpenThreads(input.writeup.openThreads));
  if (cfg.includeOperatorItems !== false && input.pendingOperatorItems.length > 0)
    sections.push(buildOperatorItems(input.pendingOperatorItems));
  if (cfg.includeStatePageBlock !== false && input.statePageBlock)
    sections.push(buildStatePageBlock(input.statePageBlock));
  if (cfg.includeDiceRollSummary !== false)
    sections.push(buildDiceRollSummary(input.diceRolls));
  if (cfg.includeRawTranscript !== false) sections.push(buildTranscript(input.turns));

  return sections.join('\n\n---\n\n');
}

// ── Section builders (stubs) ──────────────────────────────────────────────────

function buildHeader(input: RecapInput): string {
  const lines = [
    `# Session ${input.sessionNumber} Recap — ${input.campaignName}`,
    `**Date Played:** ${input.sessionDate}`,
  ];
  if (input.campaignDate) lines.push(`**In-World Date:** ${input.campaignDate}`);
  lines.push(`**Duration:** ${input.turnCount} turns`);
  return lines.join('  \n');
}

function buildSummary(summary: string): string {
  return `## Summary\n${summary}`;
}

function buildNarrative(narrative: string): string {
  return `## Narrative\n${narrative}`;
}

function buildKeyEvents(events: string[]): string {
  // TODO: Tag each [Session N] when copying to wiki (instruction in section header)
  const items = events.map((e) => `- ${e}`).join('\n');
  return `## Key Events\n*(Tag each [Session N] when copying to wiki)*\n${items}`;
}

function buildWorldStateChanges(changes: string[]): string {
  const items = changes.map((c) => `- ${c}`).join('\n');
  return `## World State Changes\n*(For updating affected location, faction, and conspiracy pages)*\n${items}`;
}

function buildPartyStatus(
  writeup: SessionWriteup,
  _pcState: Record<string, PcSnapshot>
): string {
  // TODO: Build table rows from writeup.partyStateChanges.characterStates
  void writeup;
  return [
    '## Party Status at End of Session',
    '*(Update each PC\'s wiki page with these values before the next session)*',
    '',
    '| Character | Current Stats | Location | Notes |',
    '|-----------|--------------|----------|-------|',
    '| *(see writeup)* | — | — | — |',
  ].join('\n');
}

function buildNpcUpdates(
  writeup: SessionWriteup,
  memories: NpcMemoryRecord[],
  _sessionNumber: number
): string {
  // TODO: Group memories by npcId, build one section per NPC
  void writeup;
  void memories;
  return '## NPC Updates\n*(Populated from npc_memories — implement buildNpcUpdates)*';
}

function buildQuestProgress(progress: { moduleOrThread: string; wikiPath?: string; update: string }[]): string {
  const items = progress
    .map((p) => {
      const link = p.wikiPath ? `[[${p.wikiPath}|${p.moduleOrThread}]]` : p.moduleOrThread;
      return `- ${link}: ${p.update}`;
    })
    .join('\n');
  return `## Quest / Module Progress\n*(Update relevant module and conspiracy pages)*\n${items}`;
}

function buildOpenThreads(threads: string[]): string {
  const items = threads.map((t) => `- ${t}`).join('\n');
  return `## Open Threads\n*(Suitable for wiki session page Open Threads section)*\n${items}`;
}

function buildOperatorItems(items: PendingOperatorItem[]): string {
  // TODO: Separate PendingWikiPage and PendingRuling items into subsections
  void items;
  return '## Items Requiring Operator Attention\n*(Implement buildOperatorItems)*';
}

function buildStatePageBlock(block: string): string {
  return [
    '## Wiki/State/Current-Session.md',
    '*(Overwrite this file in Obsidian with the block below before the next session)*',
    '```',
    block,
    '```',
  ].join('\n');
}

function buildDiceRollSummary(rolls: DiceRollRecord[]): string {
  const visible = rolls.filter((r) => !r.secret);
  if (visible.length === 0) return '## Dice Roll Summary\n*(No non-secret rolls this session)*';

  const rows = visible
    .map((r) => `| ${r.expression} | ${r.total} | ${r.reason ?? ''} | ${r.agentId} |`)
    .join('\n');

  return [
    '## Dice Roll Summary',
    '*(Non-secret rolls only)*',
    '',
    '| Expression | Result | Reason | Agent |',
    '|-----------|--------|--------|-------|',
    rows,
  ].join('\n');
}

function buildTranscript(turns: TurnRecord[]): string {
  const entries = turns
    .map((t) => {
      const player = t.playerInput ? `**Player:** ${t.playerInput}` : '';
      const gm = `**GM:** ${t.gmOutput}`;
      return [`**Turn ${t.turnNumber}**`, player, gm].filter(Boolean).join('  \n');
    })
    .join('\n\n');

  return `## Raw Transcript\n\n${entries}`;
}
