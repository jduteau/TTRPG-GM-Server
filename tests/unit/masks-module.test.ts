/** The Masks module: seeding from sheets, sheet checks, the rules hook, sheet and page fields. */
import * as path from 'path';
import { StateStore } from '../../src/rules/state-store';
import { ReferenceIndex } from '../../src/tools/reference-index';
import { createMasksModule, TEAM } from '../../src/rules/masks';
import { rulesModuleFor } from '../../src/rules/registry';
import '../../src/rules/modules';
import type { PcSnapshot } from '../../src/types';

const RULES = path.join(__dirname, '../../data/rules/masks');
const masks = createMasksModule(RULES);

const pc = (name: string, fields: Record<string, unknown>): PcSnapshot => ({ name, wikiPath: `Wiki/PCs/${name}.md`, fields });
const labels = (d: number, f: number, sa: number, su: number, m: number) => ({
  label_danger: d, label_freak: f, label_savior: sa, label_superior: su, label_mundane: m,
});
const noConditions = { condition_afraid: false, condition_angry: false, condition_guilty: false, condition_hopeless: false, condition_insecure: false };

// As on the HalcyonCity sheets (YAML reads "+1" as the number 1).
const VIGIL = pc('Vigil', {
  name: 'Vigil', hero_name: 'Vigil', real_name: 'John', playbook: 'The Protégé',
  mentor_primary: 'Cypher', mentor_primary_embodies: 'Danger', mentor_primary_denies: 'Superior',
  ...labels(0, 0, 1, 2, 0), ...noConditions, potential_current: 0,
  influence_held_by: ['Cypher', 'Meridian', 'Cinder', 'Glitch'],
});
const CINDER = pc('Cinder', {
  name: 'Cinder', real_name: 'Sam', playbook: 'The Nova', gm_controlled: true,
  ...labels(1, 2, 1, 0, -1), ...noConditions, potential_current: 0, influence_held_by: ['Glitch'],
});
const GLITCH = pc('Glitch', {
  name: 'Glitch', real_name: 'Petra', playbook: 'The Delinquent', gm_controlled: true,
  ...labels(1, 0, -1, 2, 1), ...noConditions, condition_guilty: true, potential_current: 0,
  influence_held_by: ['Cinder'],
});

function seeded(pcs = [VIGIL, CINDER, GLITCH], page: Record<string, unknown> = {}) {
  const state = new StateStore(masks.tracker, masks.onChange!.bind(masks));
  const problems = masks.seed!(pcs, state, page) as string[];
  return { state, problems, get: (n: string) => state.find(n).entity! };
}

describe('Masks module', () => {
  it('is registered for the masks rules directory, with lookup_move', () => {
    expect(rulesModuleFor(RULES).id).toBe('masks');
    expect(masks.references.map((r) => r.tool.name)).toEqual(['lookup_move']);
  });

  it('seeds Labels, conditions, potential, Influence and playbook extras from the sheets', () => {
    const { state, problems, get } = seeded();
    expect(problems).toEqual([]);
    expect(get('Vigil').counters).toMatchObject({ danger: { current: 0 }, savior: { current: 1 }, superior: { current: 2 }, potential: { current: 0 } });
    expect(get('Vigil').stats).toMatchObject({ playbook: 'Protégé', mentor_embodies: 'danger', mentor_denies: 'superior' });
    expect(get('John').name).toBe('Vigil'); // real name works as an alias
    expect(get('Glitch').lists.conditions).toEqual(['guilty']);
    expect(get('Cinder').counters.burn).toEqual({ current: 0 });
    expect(get(TEAM).counters.team).toEqual({ current: 2 }); // default 1 + start of session
    expect(state.format()).toContain('- Glitch (pc): danger 1 | freak 0 | savior -1 | superior 2 | mundane 1 | potential 0 | conditions: guilty | influence_held_by: Cinder | playbook Delinquent');
  });

  it('starts the Team pool from the state page, plus the start of session move', () => {
    expect(seeded(undefined, { team_pool: 3 }).get(TEAM).counters.team).toEqual({ current: 4 });
    expect(seeded(undefined, { team_pool: 'lots' }).problems).toEqual(['State page: team_pool "lots" is not a number.']);
  });

  it('reports sheet problems', () => {
    const { problems } = seeded([
      pc('Ace', { playbook: 'The Paragon', ...labels(4, 0, 0, 0, 'x' as unknown as number), potential_current: 5 }),
      pc('Mask', { playbook: 'Janus', ...labels(0, 0, 0, 0, 0) }),
      pc('Kid', { playbook: 'Protégé', ...labels(0, 0, 0, 0, 0), mentor_embodies: 'Savior', moves: ['Captain', 'Flying kick'] }),
    ]);
    expect(problems).toEqual([
      'Ace: label_danger +4 is outside -2 to +3.',
      'Ace: label_mundane is "x", not a number.',
      'Ace: potential 5 should be 0 to 4.',
      'Ace: playbook "The Paragon" is not one of the ten core playbooks.',
      'Mask: the Janus needs mask_label (the Label the mask embodies).',
      'Kid: move "Flying kick" is not in the core book\'s moves (lookup_move).',
      'Kid: the Protégé needs mentor_denies (the Label the mentor denies).',
    ]);
  });

  it('clears the fifth potential and makes an advance due; same for doom', () => {
    const { state, get } = seeded();
    state.apply({ name: 'Vigil', adjust: { potential: 4 } });
    expect(get('Vigil').counters.potential).toEqual({ current: 4 });
    state.apply({ name: 'Vigil', adjust: { potential: 1 } });
    expect(get('Vigil').counters.potential).toEqual({ current: 0 });
    expect(get('Vigil').lists.pending).toEqual(['advance due']);
    state.apply({ name: 'Doomy', kind: 'pc', set: { doom: 5 } });
    expect(get('Doomy').counters.doom).toEqual({ current: 0 });
    expect(get('Doomy').lists.pending).toEqual(['doomsign due']);
  });

  it('keeps Labels in range', () => {
    const { state, get } = seeded();
    state.apply({ name: 'Vigil', adjust: { superior: 3 } });
    expect(get('Vigil').counters.superior).toEqual({ current: 3 });
  });

  it('gives sheet values in the sheet’s own field names, and the party line fields', () => {
    const { state, get } = seeded();
    state.apply({ name: 'Glitch', add: { conditions: ['angry'], influence_held_by: ['Vigil'] }, adjust: { savior: 1, superior: -1, potential: 1 } });
    expect(masks.sheetFields!(get('Glitch'), state)).toEqual({
      label_danger: '+1', label_freak: '0', label_savior: '0', label_superior: '+1', label_mundane: '+1',
      condition_afraid: false, condition_angry: true, condition_guilty: true, condition_hopeless: false, condition_insecure: false,
      potential_current: 1,
      influence_held_by: ['Cinder', 'Vigil'],
      conditions: 'Guilty, Angry',
      potential: 1,
      labels: 'Danger +1 | Freak 0 | Savior 0 | Superior +1 | Mundane +1',
    });
    expect(masks.sheetFields!(get(TEAM), state)).toEqual({});
  });

  it('fills the state page fields: Team pool, Labels snapshot, Influence', () => {
    const { state } = seeded();
    state.apply({ name: TEAM, adjust: { team: 1 } });
    expect(masks.pageFields!(state)).toEqual({
      team_pool: 3,
      labels: [
        '- Vigil: Danger 0 | Freak 0 | Savior +1 | Superior +2 | Mundane 0',
        '- Cinder: Danger +1 | Freak +2 | Savior +1 | Superior 0 | Mundane -1',
        '- Glitch: Danger +1 | Freak 0 | Savior -1 | Superior +2 | Mundane +1',
      ].join('\n'),
      influence: [
        '- Cypher holds Influence over Vigil', '- Meridian holds Influence over Vigil', '- Cinder holds Influence over Vigil',
        '- Glitch holds Influence over Vigil', '- Glitch holds Influence over Cinder', '- Cinder holds Influence over Glitch',
      ].join('\n'),
    });
  });
});

describe('lookup_move', () => {
  const moves = ReferenceIndex.load(path.join(RULES, 'moves.json'))!;

  it('finds a move with its Label and penalty, and narrows by playbook with or without accents', () => {
    const [m] = moves.lookup('heroic tradition').matches as Array<Record<string, unknown>>;
    expect(m).toMatchObject({ name: 'Heroic tradition', summary: 'Protégé move. Roll + the Label the mentor embodies, as Comfort or support someone.' });
    expect(moves.lookup('captain', 'Protégé').matches[0]!.name).toBe('Captain');
    expect(moves.lookup('captain', 'protege').matches[0]!.name).toBe('Captain');
    expect(moves.lookup('unleash your powers').matches[0]).toMatchObject({ summary: 'Basic move. Roll + Freak, Hopeless -2.' });
  });
});
