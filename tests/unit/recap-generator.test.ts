import {
  generateRecap,
  RecapInput,
} from '../../src/recap/recap-generator';
import {
  DiceRollRecord,
  NpcMemoryRecord,
  PendingOperatorItem,
  PcSnapshot,
  SessionWriteup,
  TurnRecord,
} from '../../src/types';

// ─── Minimal fixture builders ─────────────────────────────────────────────────

function makeWriteup(overrides: Partial<SessionWriteup> = {}): SessionWriteup {
  return {
    sessionId: 'sess-1',
    summary: 'A short summary.',
    narrative: 'The full narrative.',
    keyEvents: ['The party found the map.'],
    npcChanges: [],
    worldStateChanges: ['The bridge was destroyed.'],
    partyStateChanges: {
      characterStates: [],
      location: 'Waterdeep Market District',
      situation: 'The party is investigating.',
    },
    questProgress: [],
    openThreads: ['The shadow council remains at large.'],
    pendingOperatorItems: [],
    ...overrides,
  };
}

function makeInput(overrides: Partial<RecapInput> = {}): RecapInput {
  return {
    sessionId: 'sess-1',
    sessionNumber: 3,
    campaignName: 'The Shadow War',
    sessionDate: '2026-04-28',
    turnCount: 12,
    writeup: makeWriteup(),
    npcMemories: [],
    diceRolls: [],
    turns: [],
    pcState: {},
    pendingOperatorItems: [],
    partyLineTemplate: '- [[{wikiPath}]] — {hp_current}/{hp_max} HP',
    statePageTemplate: '',
    ...overrides,
  };
}

function makeMemory(overrides: Partial<NpcMemoryRecord> = {}): NpcMemoryRecord {
  return {
    id: 'mem-1',
    campaignId: 'camp-1',
    sessionId: 'sess-1',
    npcId: 'npc-burne',
    npcName: 'Burne',
    memory: 'The party asked about the missing merchant.',
    importance: 'minor',
    incorporated: false,
    createdAt: '2026-04-28T10:00:00Z',
    ...overrides,
  };
}

function makeDiceRoll(overrides: Partial<DiceRollRecord> = {}): DiceRollRecord {
  return {
    id: 'roll-1',
    sessionId: 'sess-1',
    agentId: 'gm',
    turnId: null,
    expression: '1d20+5',
    rollsJson: '[15]',
    modifier: 5,
    total: 20,
    reason: 'Attack roll',
    secret: false,
    createdAt: '2026-04-28T10:00:00Z',
    ...overrides,
  };
}

function makeTurn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    id: 'turn-1',
    sessionId: 'sess-1',
    turnNumber: 1,
    playerInput: 'I search the room.',
    gmOutput: 'You find a locked chest.',
    createdAt: '2026-04-28T10:00:00Z',
    ...overrides,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('RecapGenerator', () => {
  describe('generateRecap()', () => {
    it('generates header with session number, campaign name, dates, turn count', () => {
      const out = generateRecap(makeInput({ campaignDate: 'Day 42 of Summer' }));
      expect(out).toContain('# Session 3 Recap — The Shadow War');
      expect(out).toContain('**Date Played:** 2026-04-28');
      expect(out).toContain('**In-World Date:** Day 42 of Summer');
      expect(out).toContain('**Duration:** 12 turns');
    });

    it('includes summary when includeSummary=true (default)', () => {
      const out = generateRecap(makeInput());
      expect(out).toContain('## Summary');
      expect(out).toContain('A short summary.');
    });

    it('omits summary when includeSummary=false', () => {
      const out = generateRecap(makeInput({ config: { includeSummary: false } }));
      expect(out).not.toContain('## Summary');
    });

    it('includes narrative section', () => {
      const out = generateRecap(makeInput());
      expect(out).toContain('## Narrative');
      expect(out).toContain('The full narrative.');
    });

    it('includes key events as bullet list', () => {
      const writeup = makeWriteup({ keyEvents: ['Event A', 'Event B'] });
      const out = generateRecap(makeInput({ writeup }));
      expect(out).toContain('## Key Events');
      expect(out).toContain('- Event A');
      expect(out).toContain('- Event B');
    });

    it('builds party status table rows from characterStates', () => {
      const writeup = makeWriteup({
        partyStateChanges: {
          characterStates: [
            {
              name: 'Aerin',
              wikiPath: 'Wiki/PCs/Aerin',
              statChanges: { hp_current: 28, ac: 16 },
              notes: 'Levelled up',
            },
          ],
          location: 'Market District',
          situation: 'Investigating.',
        },
      });
      const out = generateRecap(makeInput({ writeup }));
      expect(out).toContain('## Party Status at End of Session');
      expect(out).toContain('Aerin');
      expect(out).toContain('hp_current: 28');
      expect(out).toContain('ac: 16');
      expect(out).toContain('Levelled up');
    });

    it('party status uses wikilink when wikiPath is provided', () => {
      const writeup = makeWriteup({
        partyStateChanges: {
          characterStates: [
            { name: 'Aerin', wikiPath: 'Wiki/PCs/Aerin', statChanges: {} },
          ],
          location: 'Market District',
          situation: '',
        },
      });
      const out = generateRecap(makeInput({ writeup }));
      expect(out).toContain('[[Wiki/PCs/Aerin|Aerin]]');
    });

    it('groups NPC memories by npcId in NPC Updates section', () => {
      const memories = [
        makeMemory({ npcId: 'npc-burne', npcName: 'Burne', memory: 'Memory 1' }),
        makeMemory({ id: 'mem-2', npcId: 'npc-zara', npcName: 'Zara', memory: 'Memory 2' }),
        makeMemory({ id: 'mem-3', npcId: 'npc-burne', npcName: 'Burne', memory: 'Memory 3' }),
      ];
      const out = generateRecap(makeInput({ npcMemories: memories }));
      expect(out).toContain('## NPC Updates');
      // Both Burne's memories in the Burne section
      const burneIdx = out.indexOf('### Burne');
      const zaraIdx = out.indexOf('### Zara');
      expect(burneIdx).toBeGreaterThanOrEqual(0);
      expect(zaraIdx).toBeGreaterThanOrEqual(0);
      // Memory 1 and 3 appear before Zara's section (both under Burne)
      expect(out.indexOf('Memory 1')).toBeLessThan(zaraIdx);
      expect(out.indexOf('Memory 3')).toBeLessThan(zaraIdx);
    });

    it('marks major memories with [MAJOR]', () => {
      const memories = [
        makeMemory({ importance: 'major', memory: 'Revealed the secret.' }),
        makeMemory({ id: 'mem-2', importance: 'minor', memory: 'Said hello.' }),
      ];
      const out = generateRecap(makeInput({ npcMemories: memories }));
      expect(out).toContain('[MAJOR] Revealed the secret.');
      expect(out).not.toContain('[MAJOR] Said hello.');
    });

    it('uses wikilink for NPC heading when wikiPath known via npcChanges', () => {
      const writeup = makeWriteup({
        npcChanges: [
          {
            npcId: 'npc-burne',
            npcName: 'Burne',
            wikiPath: 'Wiki/NPCs/Burne',
            changeType: 'new_encounter',
            description: 'Met for the first time.',
          },
        ],
      });
      const memories = [makeMemory()];
      const out = generateRecap(makeInput({ writeup, npcMemories: memories }));
      expect(out).toContain('[[Wiki/NPCs/Burne|Burne]]');
    });

    it('shows relationship change line when changeType is relationship_change', () => {
      const writeup = makeWriteup({
        npcChanges: [
          {
            npcId: 'npc-burne',
            npcName: 'Burne',
            wikiPath: 'Wiki/NPCs/Burne',
            changeType: 'relationship_change',
            description: 'Became an ally.',
          },
        ],
      });
      const memories = [makeMemory()];
      const out = generateRecap(makeInput({ writeup, npcMemories: memories }));
      expect(out).toContain('**Party Relationship Change:** Became an ally.');
    });

    it('omits operator items section when pendingOperatorItems is empty', () => {
      const out = generateRecap(makeInput({ pendingOperatorItems: [] }));
      expect(out).not.toContain('## Items Requiring Operator Attention');
    });

    it('includes rules gap table when PendingRuling items present', () => {
      const items: PendingOperatorItem[] = [
        {
          type: 'rules_gap',
          question: 'How does grappling work?',
          rulesAgentResponse: 'No rules found.',
          turn: 7,
        },
      ];
      const out = generateRecap(makeInput({ pendingOperatorItems: items }));
      expect(out).toContain('## Items Requiring Operator Attention');
      expect(out).toContain('### Rules Gaps and Ambiguities');
      expect(out).toContain('| 7 |');
      expect(out).toContain('How does grappling work?');
      expect(out).toContain('gap');
    });

    it('lists character sheet checks', () => {
      const items: PendingOperatorItem[] = [
        { type: 'sheet_check', problem: 'Michael: sheet AC is 9, but the parts come to 10 (No armour 10).' },
      ];
      const out = generateRecap(makeInput({ pendingOperatorItems: items }));
      expect(out).toContain('### Character Sheet Checks');
      expect(out).toContain('- Michael: sheet AC is 9, but the parts come to 10 (No armour 10).');
    });

    it('lists sheet updates from the tracker and fills state page fields', () => {
      const out = generateRecap(
        makeInput({
          sheetUpdates: [
            {
              name: 'Glitch',
              wikiPath: 'Wiki/PCs/Glitch',
              changes: [
                { field: 'label_savior', from: -1, to: '0' },
                { field: 'condition_angry', from: false, to: true },
                { field: 'influence_held_by', from: ['Cinder'], to: ['Cinder', 'Vigil'] },
              ],
            },
            { name: 'Vigil', wikiPath: 'Wiki/PCs/Vigil', changes: [] },
          ],
          pageFields: { team_pool: 3 },
          statePageTemplate: '---\nteam_pool: {team_pool}\n---\n{partyLines}',
        }),
      );
      expect(out).toContain('## Sheet Updates');
      expect(out).toContain(
        '### [[Wiki/PCs/Glitch|Glitch]]\n```yaml\nlabel_savior: 0    # was -1\ncondition_angry: true    # was false\n' +
          'influence_held_by: [Cinder, Vigil]    # was [Cinder]\n```',
      );
      expect(out).not.toContain('[[Wiki/PCs/Vigil|Vigil]]\n```yaml');
      expect(out).toContain('team_pool: 3');
    });

    it('leaves out sheet updates when nothing changed', () => {
      const out = generateRecap(makeInput({ sheetUpdates: [{ name: 'Vigil', wikiPath: 'Wiki/PCs/Vigil', changes: [] }] }));
      expect(out).not.toContain('## Sheet Updates');
    });

    it('includes ambiguity type in rules table', () => {
      const items: PendingOperatorItem[] = [
        {
          type: 'rules_ambiguity',
          question: 'What about flanking?',
          rulesAgentResponse: 'Two interpretations exist.',
          turn: 3,
        },
      ];
      const out = generateRecap(makeInput({ pendingOperatorItems: items }));
      expect(out).toContain('ambiguous');
    });

    it('includes wiki pages needed section when PendingWikiPage items present', () => {
      const items: PendingOperatorItem[] = [
        {
          type: 'wiki_page',
          name: 'Mysterious Stranger',
          hint: 'A cloaked figure at the tavern.',
          firstAppearedTurn: 2,
        },
      ];
      const out = generateRecap(makeInput({ pendingOperatorItems: items }));
      expect(out).toContain('### New Wiki Pages Needed');
      expect(out).toContain('#### Mysterious Stranger');
      expect(out).toContain('A cloaked figure at the tavern.');
    });

    it('omits secret dice rolls from dice roll summary', () => {
      const rolls = [
        makeDiceRoll({ secret: false, expression: '1d20', total: 15, reason: 'Visible' }),
        makeDiceRoll({
          id: 'roll-2',
          secret: true,
          expression: '1d6',
          total: 4,
          reason: 'Hidden',
        }),
      ];
      const out = generateRecap(makeInput({ diceRolls: rolls }));
      expect(out).toContain('1d20');
      expect(out).toContain('Visible');
      expect(out).not.toContain('1d6');
      expect(out).not.toContain('Hidden');
    });

    it('lists each die of a multi-die roll', () => {
      const rolls = [
        makeDiceRoll({ expression: '4d20', rollsJson: '[16,5,15,18]', modifier: 0, total: 54, reason: 'Crossbows' }),
        makeDiceRoll({ id: 'roll-2', expression: '1d20', rollsJson: '[12]', modifier: 0, total: 12 }),
      ];
      const out = generateRecap(makeInput({ diceRolls: rolls }));
      expect(out).toContain('| 4d20 | 54 (16, 5, 15, 18) | Crossbows |');
      expect(out).toContain('| 1d20 | 12 |');
    });

    it('raw transcript contains all turns in order', () => {
      const turns = [
        makeTurn({ turnNumber: 1, playerInput: 'Look around.', gmOutput: 'You see a door.' }),
        makeTurn({
          id: 'turn-2',
          turnNumber: 2,
          playerInput: 'Open the door.',
          gmOutput: 'It opens.',
        }),
      ];
      const out = generateRecap(makeInput({ turns }));
      expect(out).toContain('## Raw Transcript');
      expect(out).toContain('**Turn 1**');
      expect(out).toContain('Look around.');
      expect(out).toContain('You see a door.');
      expect(out).toContain('**Turn 2**');
      // Order: turn 1 before turn 2
      expect(out.indexOf('**Turn 1**')).toBeLessThan(out.indexOf('**Turn 2**'));
    });

    it('state page block is wrapped in code fence', () => {
      const block = 'situation: The party is here.\nlocation: Waterdeep';
      const out = generateRecap(makeInput({ statePageBlock: block }));
      expect(out).toContain('## Wiki/State/Current-Session.md');
      expect(out).toContain('```\n' + block + '\n```');
    });

    it('omits state page block section when statePageBlock is absent', () => {
      const out = generateRecap(makeInput({ statePageBlock: undefined }));
      expect(out).not.toContain('## Wiki/State/Current-Session.md');
    });
  });

  it('exports are defined', () => {
    expect(typeof generateRecap).toBe('function');
  });
});
