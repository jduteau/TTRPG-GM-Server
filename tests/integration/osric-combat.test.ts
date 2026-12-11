/**
 * Step 4 of the rules calculator: a whole OSRIC round through the coordinator.
 * The campaign's rules system is OSRICv3, so the real data/rules/osricv3 module,
 * tables and procedures load; the PC is seeded from a wiki sheet.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LLMRequest, LLMResponse, TurnSegment } from '../../src/types';
import { WikiIndex } from '../../src/wiki/wiki-index';
import { FIXTURE_VAULT, buildTestEnv, makeCampaign, textResp, toolUseResp, writeupJson } from './helpers';

const HILDE = `---
type: entity
entity-type: pc
name: "Hilde Brannoc"
aliases:
  - Hilde
race: Dwarf
class: "Fighter"
level: 1
alignment: "Neutral Good"
str: 18
str_exceptional: 79
int: 12
wis: 13
dex: 8
con: 16
cha: 8
hp_current: 8
hp_max: 8
ac: 3
armour: banded
shield: medium
weapons:
  - name: heavy warhammer
    damage: 1d6+1/1d6
    kind: melee
pc_status: active
---

# Hilde Brannoc
`;

let vault: string;
beforeAll(() => {
  vault = fs.mkdtempSync(path.join(os.tmpdir(), 'osric-vault-'));
  fs.cpSync(FIXTURE_VAULT, vault, { recursive: true });
  fs.rmSync(path.join(vault, 'Wiki/PCs/Aerin.md'));
  fs.writeFileSync(path.join(vault, 'Wiki/PCs/Hilde-Brannoc.md'), HILDE);
  const statePage = path.join(vault, 'Wiki/State/Current-Session.md');
  fs.writeFileSync(statePage, fs.readFileSync(statePage, 'utf-8').replace('[[Aerin]]', '[[Hilde-Brannoc]]'));
});
afterAll(() => fs.rmSync(vault, { recursive: true, force: true }));

/** A die that returns the given faces in order. */
function fixedDice(faces: number[]) {
  const queue = [...faces];
  return (sides: number) => {
    const next = queue.shift();
    if (next === undefined) throw new Error(`out of dice (d${sides})`);
    if (next > sides) throw new Error(`face ${next} on a d${sides}`);
    return next;
  };
}

const registerGoblins: LLMResponse = toolUseResp('p1', 'update_party_state', {
  entities: ['goblin 1', 'goblin 2'].map((name) => ({
    name,
    kind: 'monster',
    set: { hp: '3/3' },
    stats: { ac: 6, hd: '1-1', size: 'S', alignment: 'LE', tags: ['goblin'] },
    add: { weapons: [{ name: 'spear', damage: '1d6/1d8', kind: 'melee' }] },
  })),
});

const round1: LLMResponse = toolUseResp('a1', 'resolve_attack', {
  round: 1,
  attacks: [
    { attacker: 'goblin 1', target: 'Hilde', segment: 4 },
    { attacker: 'goblin 2', target: 'Hilde', segment: 4 },
    { attacker: 'Hilde', target: 'goblin 1', segment: 3 },
  ],
});

async function playRound(faces: number[], after: LLMResponse[] = []) {
  const env = buildTestEnv(
    [textResp('Opening.'), registerGoblins, round1, textResp('Hilde smashes the goblin.'), ...after],
    { maxToolCallsPerTurn: 1 },
    { dieRoller: fixedDice(faces) },
  );
  env.wikiIndexes.set('c1', new WikiIndex(vault));
  env.campaignRepo.create({ ...makeCampaign('c1'), rulesSystem: 'OSRICv3' });
  const { sessionId } = await env.coordinator.startSession('c1');

  const segments: TurnSegment[] = [];
  await env.coordinator.submitTurn(sessionId, 'Hilde swings at the nearest goblin', (s) => segments.push(s));
  const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
  return { env, sessionId, segments, calls };
}

describe('an OSRIC round through the coordinator', () => {
  it('offers the combat tools with their notes and the 3.0 procedures', async () => {
    const { calls } = await playRound([12, 4, 15, 2]);
    const gm = calls[calls.length - 1]![0];
    const names = (gm.tools ?? []).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['resolve_attack', 'saving_throw', 'update_party_state', 'lookup_monster']));
    expect(gm.systemPrompt).toContain('## Combat Tools (OSRIC)');
    expect(gm.systemPrompt).toContain('## Check Procedures (OSRIC 3.0)');
    expect(gm.systemPrompt).toContain("don't record it again");
  });

  it('resolves the round in segment order in one call, applies damage and logs every die', async () => {
    // Hilde d20 12 → 15 vs 14 needed, hits for 4+1+4 Str = 9: goblin 1 dies in segment 3
    // and loses its segment 4 attack. Goblin 2 rolls 15 vs Hilde's AC 3 (needs 17): miss.
    const { env, sessionId, segments, calls } = await playRound([12, 4, 15]);

    expect(segments.find((s) => s.type === 'text')).toEqual(
      expect.objectContaining({ content: 'Hilde smashes the goblin.' }),
    );

    // The tool result the GM saw on its next request.
    const after = JSON.stringify(calls[calls.length - 1]![0].messages);
    expect(after).toContain('R1 seg 3: Hilde Brannoc → goblin 1 (AC 6) with heavy warhammer: needs 14.');
    expect(after).toContain('+2 Str +1 dwarf vs goblin = 15. HIT.');
    expect(after).toContain('goblin 1 3/3 → -6: DEAD.');
    expect(after).toContain('goblin 1 (dead) loses the segment 4 attack');
    expect(after).toContain('R1 seg 4: goblin 2 → Hilde Brannoc (AC 3)');
    expect(after).toContain('needs 17. d20 15 = 15. miss.');

    // Damage is in the saved tracker; the resolve_attack call didn't use up the one-tool limit.
    const saved = (env.sessionRepo.loadState(sessionId)!.partyState as { entities: Array<Record<string, any>> }).entities;
    const byName = Object.fromEntries(saved.map((e) => [e.name, e]));
    expect(byName['goblin 1']!.counters.hp.current).toBe(-6);
    expect(byName['goblin 1']!.lists.conditions).toContain('dead');
    expect(byName['Hilde Brannoc']!.counters.hp).toEqual({ current: 8, max: 8 });

    const rolls = env.db.prepare('SELECT expression, total FROM dice_rolls ORDER BY created_at').all();
    expect(rolls).toEqual([
      { expression: '1d20', total: 12 },
      { expression: '1d6+1', total: 5 },
      { expression: '1d20', total: 15 },
    ]);
  });

  it('lists the HP change under Sheet Updates in the recap', async () => {
    // Goblin 2 rolls 18 (hits AC 3) for 3 damage: Hilde 8 → 5.
    const { env, sessionId } = await playRound([12, 4, 18, 3], [textResp(writeupJson('x'))]);
    const { recapMarkdown } = await env.coordinator.endSession(sessionId);
    expect(recapMarkdown).toContain('## Sheet Updates');
    expect(recapMarkdown).toContain('hp_current: 5    # was 8');
    expect(recapMarkdown).not.toContain('hp_max:');
  });
});
