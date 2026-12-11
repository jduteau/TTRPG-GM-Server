/**
 * Masks step 4: an exchange through the coordinator. The campaign's rules system is Masks
 * and its templates are the Masks defaults, so the real data/rules/masks module loads, the
 * heroes are seeded from wiki sheets and the Team pool from the state page.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LLMRequest, LLMResponse } from '../../src/types';
import { WikiIndex } from '../../src/wiki/wiki-index';
import { loadRulesDefaults } from '../../src/api/routes/campaigns';
import { FIXTURE_VAULT, buildTestEnv, makeCampaign, textResp, toolUseResp, writeupJson } from './helpers';

const sheet = (fields: string) => `---
type: entity
entity-type: pc
${fields.trim()}
condition_afraid: false
condition_angry: false
condition_hopeless: false
condition_insecure: false
potential_current: 0
pc_status: active
---
`;

const VIGIL = sheet(`
name: Vigil
real_name: John
playbook: The Protégé
label_danger: 0
label_freak: 0
label_savior: +1
label_superior: +2
label_mundane: 0
condition_guilty: false
mentor_primary_embodies: Danger
mentor_primary_denies: Superior
influence_held_by: [Cypher, Meridian, Cinder, Glitch]
moves: [Been reading the files, Captain, Heroic tradition]
`);
const CINDER = sheet(`
name: Cinder
real_name: Sam
playbook: The Nova
label_danger: +1
label_freak: +2
label_savior: +1
label_superior: 0
label_mundane: -1
condition_guilty: false
influence_held_by: [Glitch, Vigil]
moves: [Burn, Reality storm, Shielding, Moat, Overcharge]
`);

let vault: string;
beforeAll(() => {
  vault = fs.mkdtempSync(path.join(os.tmpdir(), 'masks-vault-'));
  fs.cpSync(FIXTURE_VAULT, vault, { recursive: true });
  fs.rmSync(path.join(vault, 'Wiki/PCs/Aerin.md'));
  fs.writeFileSync(path.join(vault, 'Wiki/PCs/Vigil.md'), VIGIL);
  fs.writeFileSync(path.join(vault, 'Wiki/PCs/Cinder.md'), CINDER);
  const statePage = path.join(vault, 'Wiki/State/Current-Session.md');
  fs.writeFileSync(
    statePage,
    fs.readFileSync(statePage, 'utf-8')
      .replace('location: Waterdeep Market District', 'location: Warehouse 17\nteam_pool: "1"')
      .replace('[[Aerin]]', '[[Vigil]], [[Cinder]]'),
  );
});
afterAll(() => fs.rmSync(vault, { recursive: true, force: true }));

function fixedDice(faces: number[]) {
  const queue = [...faces];
  return (sides: number) => {
    const next = queue.shift();
    if (next === undefined) throw new Error(`out of dice (d${sides})`);
    return next;
  };
}

// Turn 1: Cinder comforts Elena (Mundane −1): 2+3 −1 = 4, a miss. Vigil spends Team: 5, still
// a miss; Cypher's words then shift Vigil's Labels.
const comfort = toolUseResp('m1', 'make_move', { who: 'Cinder', move: 'Comfort or support someone', target: 'Elena Reyes' });
const team = toolUseResp('m2', 'after_roll', { who: 'Cinder', team: ['Vigil'] });
const shift = toolUseResp('m3', 'shift_labels', { who: 'Vigil', up: 'danger', down: 'superior', source: 'Cypher' });

async function play(after: LLMResponse[] = []) {
  const env = buildTestEnv(
    [textResp('Opening.'), comfort, team, shift, textResp('Elena flinches away from the heat.'), ...after],
    { maxToolCallsPerTurn: 1 },
    { dieRoller: fixedDice([2, 3]) },
  );
  const defaults = loadRulesDefaults(path.join(__dirname, '../../data/rules/masks'));
  env.wikiIndexes.set('c1', new WikiIndex(vault));
  env.campaignRepo.create({
    ...makeCampaign('c1'),
    rulesSystem: 'Masks',
    configJson: { statePageTemplate: defaults.statePageTemplate!, partyLineTemplate: defaults.partyLineTemplate! },
  });
  const { sessionId } = await env.coordinator.startSession('c1');
  await env.coordinator.submitTurn(sessionId, 'Cinder kneels by Elena and tells her it will be okay', () => undefined);
  const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
  return { env, sessionId, calls };
}

describe('a Masks exchange through the coordinator', () => {
  it('offers the move tools with their notes, and party lines from the tracker', async () => {
    const { calls } = await play();
    const gm = calls[calls.length - 1]![0];
    expect((gm.tools ?? []).map((t) => t.name)).toEqual(
      expect.arrayContaining(['make_move', 'after_roll', 'shift_labels', 'influence', 'lookup_move', 'update_party_state']),
    );
    expect(gm.tools!.map((t) => t.name)).not.toContain('resolve_attack');
    expect(gm.systemPrompt).toContain('## Move Tools (Masks)');
    expect(gm.systemPrompt).toContain('\n- [[Wiki/PCs/Cinder.md]] (The Nova) — Conditions: none | Potential: 0/5');
    expect(gm.systemPrompt).not.toContain('- - [[');
    expect(JSON.stringify(gm.messages)).toContain('- Team (team): team 2');
  });

  it('rolls with the right Label, spends Team, marks potential and shifts Labels; all recorded', async () => {
    const { env, sessionId, calls } = await play();
    const seen = JSON.stringify(calls[calls.length - 1]![0].messages);
    expect(seen).toContain('Cinder: Comfort or support someone +Mundane. 2d6 [2, 3] = 5 −1 Mundane = 4. MISS.');
    expect(seen).toContain('Cinder potential 0 → 1.');
    expect(seen).toContain("Cinder's Comfort or support someone: 4 +1 Team from Vigil = 5. Now MISS (unchanged).");
    expect(seen).toContain('Team pool → 1.');
    expect(seen).toContain('Vigil: Danger 0 → +1, Superior +2 → +1.');

    const saved = (env.sessionRepo.loadState(sessionId)!.partyState as { entities: Array<Record<string, any>> }).entities;
    const byName = Object.fromEntries(saved.map((e) => [e.name, e]));
    expect(byName['Cinder']!.counters.potential.current).toBe(1);
    expect(byName['Vigil']!.counters.danger.current).toBe(1);
    expect(byName['Team']!.counters.team.current).toBe(1);

    const rolls = env.db.prepare('SELECT expression, total FROM dice_rolls').all();
    expect(rolls).toEqual([{ expression: '2d6', total: 5 }]);
  });

  it('puts the changes in the recap: sheet updates, Team pool, Labels and Influence', async () => {
    const { env, sessionId } = await play([textResp(writeupJson('x'))]);
    const { recapMarkdown } = await env.coordinator.endSession(sessionId);
    expect(recapMarkdown).toContain('## Sheet Updates');
    expect(recapMarkdown).toContain('label_danger: +1    # was 0');
    expect(recapMarkdown).toContain('label_superior: +1    # was 2');
    expect(recapMarkdown).toContain('potential_current: 1    # was 0');
    expect(recapMarkdown).not.toContain('label_freak:');
    expect(recapMarkdown).toContain('team_pool: 1');
    expect(recapMarkdown).toContain('- Vigil: Danger +1 | Freak 0 | Savior +1 | Superior +1 | Mundane 0');
    expect(recapMarkdown).toContain('- Glitch holds Influence over Cinder');
    expect(recapMarkdown).toContain('- [[Wiki/PCs/Cinder.md]] (The Nova) — Conditions: none | Potential: 1/5');
  });
});
