import {
  DiceRollRecord,
  NpcChange,
  NpcMemoryRecord,
  PendingOperatorItem,
  PendingRuling,
  PendingSheetCheck,
  PendingWikiPage,
  PcSnapshot,
  SessionWriteup,
  TurnRecord,
  XpAwards,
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
  partyLineTemplate: string;
  statePageTemplate: string;
  statePageBlock?: string;
  /** State page values from the tracker (Masks team_pool), for the state page template. */
  pageFields?: Record<string, unknown>;
  /** Sheet fields whose tracked value changed during the session. */
  sheetUpdates?: SheetUpdate[];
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

export interface SheetUpdate {
  name: string;
  wikiPath: string;
  changes: Array<{ field: string; from: unknown; to: unknown }>;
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

  // Build state page block from template + pcState if not pre-built
  const statePageBlock = input.statePageBlock ?? buildStatePageContent(input);

  sections.push(buildHeader(input));
  if (cfg.includeSummary !== false) sections.push(buildSummary(input.writeup.summary));
  if (cfg.includeNarrative !== false) sections.push(buildNarrative(input.writeup.narrative));
  if (cfg.includeKeyEvents !== false) sections.push(buildKeyEvents(input.writeup.keyEvents));
  if (cfg.includeWorldStateChanges !== false)
    sections.push(buildWorldStateChanges(input.writeup.worldStateChanges));
  if (cfg.includePartyStatus !== false)
    sections.push(buildPartyStatus(input.writeup, input.pcState));
  if (cfg.includePartyStatus !== false && input.sheetUpdates?.some((u) => u.changes.length > 0))
    sections.push(buildSheetUpdates(input.sheetUpdates));
  if (cfg.includeNpcUpdates !== false)
    sections.push(buildNpcUpdates(input.writeup, input.npcMemories, input.sessionNumber));
  if (cfg.includeQuestProgress !== false)
    sections.push(buildQuestProgress(input.writeup.questProgress));
  if (cfg.includeOpenThreads !== false)
    sections.push(buildOpenThreads(input.writeup.openThreads));
  if (input.writeup.xpAwards)
    sections.push(buildXpAwards(input.writeup.xpAwards));
  if (cfg.includeOperatorItems !== false && input.pendingOperatorItems.length > 0)
    sections.push(buildOperatorItems(input.pendingOperatorItems));
  if (cfg.includeStatePageBlock !== false && statePageBlock)
    sections.push(buildStatePageBlock(statePageBlock));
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
  const { characterStates, location } = writeup.partyStateChanges;
  const locationLink = location ? `[[${location}]]` : '—';

  const rows = characterStates.map((cs) => {
    const charLink = cs.wikiPath ? `[[${cs.wikiPath}|${cs.name}]]` : cs.name;
    const statParts = Object.entries(cs.statChanges)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(', ');
    const stats = statParts || '—';
    const notes = cs.notes ?? '—';
    return `| ${charLink} | ${stats} | ${locationLink} | ${notes} |`;
  });

  if (rows.length === 0) {
    rows.push('| *(none)* | — | — | — |');
  }

  return [
    '## Party Status at End of Session',
    "*(Update each PC's wiki page with these values before the next session)*",
    '',
    '| Character | Current Stats | Location | Notes |',
    '|-----------|--------------|----------|-------|',
    ...rows,
  ].join('\n');
}

function yamlValue(v: unknown): string {
  if (Array.isArray(v)) return v.length ? `[${v.map(String).join(', ')}]` : '[]';
  return String(v ?? '');
}

function buildSheetUpdates(updates: SheetUpdate[]): string {
  const lines = [
    '## Sheet Updates',
    '*(Values the tracker changed this session. Copy them into each sheet\'s frontmatter.)*',
  ];
  for (const u of updates.filter((x) => x.changes.length > 0)) {
    lines.push('', `### [[${u.wikiPath}|${u.name}]]`, '```yaml');
    for (const c of u.changes) lines.push(`${c.field}: ${yamlValue(c.to)}    # was ${yamlValue(c.from)}`);
    lines.push('```');
  }
  return lines.join('\n');
}

function buildNpcUpdates(
  writeup: SessionWriteup,
  memories: NpcMemoryRecord[],
  sessionNumber: number
): string {
  // Index npcChanges from writeup by npcId for quick lookup
  const changesByNpcId = new Map<string, NpcChange>();
  for (const change of writeup.npcChanges) {
    changesByNpcId.set(change.npcId, change);
  }

  // Group memories by npcId preserving insertion order
  const grouped = new Map<string, NpcMemoryRecord[]>();
  for (const mem of memories) {
    if (!grouped.has(mem.npcId)) grouped.set(mem.npcId, []);
    grouped.get(mem.npcId)!.push(mem);
  }

  if (grouped.size === 0) {
    return `## NPC Updates\n*(No NPC memories recorded this session.)*`;
  }

  const sections: string[] = [
    '## NPC Updates',
    `*(For each NPC: append to their History section tagged [Session ${sessionNumber}])*`,
  ];

  for (const [npcId, mems] of grouped) {
    const change = changesByNpcId.get(npcId);
    const npcName = mems[0].npcName;
    const heading = change?.wikiPath
      ? `### [[${change.wikiPath}|${npcName}]]`
      : `### ${npcName}`;

    const statusLine = change?.newStatus
      ? `**Status:** ${change.newStatus}`
      : '**Status:** *(unchanged)*';

    const relationshipLines: string[] = [];
    if (change && change.changeType === 'relationship_change') {
      relationshipLines.push(`**Party Relationship Change:** ${change.description}`);
    }

    const memBullets = mems.map((m) => {
      const prefix = m.importance === 'major' ? '- [MAJOR] ' : '- ';
      return `${prefix}${m.memory}`;
    });

    sections.push(
      [heading, statusLine, ...relationshipLines, '', '**Session Memories:**', ...memBullets].join('  \n'),
    );
  }

  return sections.join('\n\n');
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
  const wikiPages = items.filter((i): i is PendingWikiPage => i.type === 'wiki_page');
  const rulings = items.filter(
    (i): i is PendingRuling => i.type === 'rules_gap' || i.type === 'rules_ambiguity',
  );

  const lines: string[] = [
    '## Items Requiring Operator Attention',
    '*(Address these before the next session.)*',
  ];

  if (wikiPages.length > 0) {
    lines.push(
      '',
      '### New Wiki Pages Needed',
      '*(These NPCs appeared this session but have no wiki page.',
      'Create a page for each before the next session.)*',
    );
    for (const page of wikiPages) {
      lines.push('', `#### ${page.name}`, `**Original description:** ${page.hint}`);
    }
  }

  if (rulings.length > 0) {
    lines.push(
      '',
      '### Rules Gaps and Ambiguities',
      '*(The Rules Agent returned "gap" or "ambiguous" for these situations.',
      'Review your rules documents or add house rules to the wiki.',
      'See the Raw Transcript at the turn noted to read the GM\'s ruling.)*',
      '',
      '| Turn | Question | Type | Rules Agent Response |',
      '|------|----------|------|---------------------|',
    );
    for (const ruling of rulings) {
      const type = ruling.type === 'rules_gap' ? 'gap' : 'ambiguous';
      const response = ruling.rulesAgentResponse.replace(/\|/g, '\\|');
      const question = ruling.question.replace(/\|/g, '\\|');
      lines.push(`| ${ruling.turn} | ${question} | ${type} | ${response} |`);
    }
  }

  const sheetChecks = items.filter((i): i is PendingSheetCheck => i.type === 'sheet_check');
  if (sheetChecks.length > 0) {
    lines.push(
      '',
      '### Character Sheet Checks',
      '*(Found when the session started. Fix the sheets so the calculator and the sheets agree.)*',
      '',
      ...sheetChecks.map((c) => `- ${c.problem}`),
    );
  }

  return lines.join('\n');
}

function applyTemplate(template: string, fields: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(fields[key] ?? ''));
}

function buildStatePageContent(input: RecapInput): string {
  if (!input.statePageTemplate) return '';

  const partyLines = Object.values(input.pcState)
    .map((pc) =>
      applyTemplate(input.partyLineTemplate, { wikiPath: pc.wikiPath, name: pc.name, ...pc.fields }),
    )
    .join('\n');

  const { location, situation, openThreads } = input.writeup.partyStateChanges
    ? { location: input.writeup.partyStateChanges.location, situation: input.writeup.partyStateChanges.situation, openThreads: input.writeup.openThreads }
    : { location: '', situation: '', openThreads: [] };

  const threads = (openThreads ?? []).map((t) => `- ${t}`).join('\n');
  const lastSession = `Session ${input.sessionNumber}`;

  return applyTemplate(input.statePageTemplate, {
    ...input.pageFields,
    partyLines,
    location: location ?? '',
    situation: situation ?? '',
    threads,
    lastSession,
  });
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

/** "54 (16, 5, 15, 18)" for multi-die rolls, so each die can be checked. */
function formatRollResult(r: DiceRollRecord): string {
  let dice: number[] = [];
  try {
    const parsed = JSON.parse(r.rollsJson) as unknown;
    if (Array.isArray(parsed)) dice = parsed.filter((d): d is number => typeof d === 'number');
  } catch {
    /* fall through to the total only */
  }
  return dice.length > 1 ? `${r.total} (${dice.join(', ')})` : String(r.total);
}

function rollRows(rolls: DiceRollRecord[]): string {
  return rolls
    .map((r) => `| ${r.expression} | ${formatRollResult(r)} | ${(r.reason ?? '').replace(/\|/g, '/')} | ${r.agentId} |`)
    .join('\n');
}

function buildDiceRollSummary(rolls: DiceRollRecord[]): string {
  const visible = rolls.filter((r) => !r.secret);
  if (visible.length === 0) return '## Dice Roll Summary\n*(No non-secret rolls this session)*';

  return [
    '## Dice Roll Summary',
    '*(Non-secret rolls only. Multi-die rolls list each die. GET /sessions/{id}/rolls returns every roll, secret ones included.)*',
    '',
    '| Expression | Result | Reason | Agent |',
    '|-----------|--------|--------|-------|',
    rollRows(visible),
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

function buildXpAwards(xp: XpAwards): string {
  const tierLabel: Record<string, string> = {
    minor: 'Minor (2%)',
    major: 'Major (5%)',
    extraordinary: 'Extraordinary (10%)',
    campaign: 'Campaign (15%)',
  };

  const monsterTotal = xp.monsterXp.reduce((s, m) => s + m.subtotal, 0);
  const treasureTotal = xp.treasureXp.reduce((s, t) => s + t.gpValue, 0);
  const featsTotal = xp.explorationFeats.reduce((s, f) => s + f.totalXp, 0);

  const lines: string[] = [
    '## XP Awards',
    `*(Party TXP: ${xp.partyTxp.toLocaleString()} | Players: ${xp.playerCount})*`,
    '',
  ];

  // Monster XP
  lines.push('### Monster XP');
  if (xp.monsterXp.length === 0) {
    lines.push('*(None)*');
  } else {
    lines.push('| Creature | Count | XP Each | Subtotal |');
    lines.push('|---------|-------|---------|---------|');
    for (const m of xp.monsterXp) {
      lines.push(`| ${m.creature} | ${m.count} | ${m.xpEach} | ${m.subtotal} |`);
    }
    lines.push(`| **Total** | | | **${monsterTotal}** |`);
  }

  // Treasure XP
  lines.push('');
  lines.push('### Treasure XP');
  if (xp.treasureXp.length === 0) {
    lines.push('*(None)*');
  } else {
    lines.push('| Item | GP Value (= XP) |');
    lines.push('|------|----------------|');
    for (const t of xp.treasureXp) {
      lines.push(`| ${t.description} | ${t.gpValue} |`);
    }
    lines.push(`| **Total** | **${treasureTotal}** |`);
  }

  // Exploration Feats XP
  lines.push('');
  lines.push('### Feats of Exploration XP');
  if (xp.explorationFeats.length === 0) {
    lines.push('*(None)*');
  } else {
    lines.push('| Feat | Tier | Instances | Description | Total XP | Per Share |');
    lines.push('|------|------|-----------|-------------|---------|----------|');
    for (const f of xp.explorationFeats) {
      lines.push(`| ${f.feat} | ${tierLabel[f.tier] ?? f.tier} | ${f.instances} | ${f.description} | ${f.totalXp} | ${f.xpPerShare} |`);
    }
    lines.push(`| **Total** | | | | **${featsTotal}** | **${Math.round(featsTotal / xp.playerCount)}** |`);
  }

  // Per-Character Summary
  lines.push('');
  lines.push('### XP Per Character This Session');
  lines.push('*(Award these totals before the next session)*');
  lines.push('');
  lines.push('| Character | XP Awarded |');
  lines.push('|-----------|-----------|');
  for (const [name, xpVal] of Object.entries(xp.perCharacterXp)) {
    lines.push(`| ${name} | ${xpVal} |`);
  }

  return lines.join('\n');
}
