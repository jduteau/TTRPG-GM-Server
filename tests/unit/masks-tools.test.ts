/** make_move, after_roll, shift_labels and influence on fixed dice. */
import * as path from 'path';
import { roll } from '../../src/tools/dice-roller';
import { ReferenceIndex } from '../../src/tools/reference-index';
import { StateStore } from '../../src/rules/state-store';
import type { DiceService, RulesContext } from '../../src/rules/module';
import { createMasksModule, MasksData, TEAM } from '../../src/rules/masks';
import { makeMove, afterRoll, shiftLabels, influence, MakeMoveInput, AfterRollInput, ShiftLabelsInput, InfluenceInput } from '../../src/rules/masks/tools';
import type { CampaignConfig, PcSnapshot } from '../../src/types';

const RULES = path.join(__dirname, '../../data/rules/masks');
const masks = createMasksModule(RULES);
const data = MasksData.load(RULES);

const pc = (name: string, fields: Record<string, unknown>): PcSnapshot => ({ name, wikiPath: `Wiki/PCs/${name}.md`, fields });
const labels = (d: number, f: number, sa: number, su: number, m: number) => ({
  label_danger: d, label_freak: f, label_savior: sa, label_superior: su, label_mundane: m,
});
// The HalcyonCity heroes as they were in session 1.
const HEROES = [
  pc('Vigil', {
    name: 'Vigil', real_name: 'John', playbook: 'The Protégé', mentor_primary_embodies: 'Danger', mentor_primary_denies: 'Superior',
    ...labels(0, 0, 1, 2, 0), potential_current: 0, influence_held_by: ['Cypher', 'Meridian', 'Cinder', 'Glitch'],
    moves: ['Been reading the files', 'Captain', 'Heroic tradition'],
  }),
  pc('Cinder', {
    name: 'Cinder', playbook: 'The Nova', ...labels(1, 2, 1, 0, -1), potential_current: 0, influence_held_by: ['Glitch'],
    moves: ['Burn', 'Reality storm', 'Shielding', 'Moat', 'Overcharge'],
  }),
  pc('Glitch', {
    name: 'Glitch', playbook: 'The Delinquent', ...labels(1, 0, -1, 2, 1), condition_guilty: true, potential_current: 0,
    influence_held_by: ['Cinder'], moves: ['Mary Contrary', "I don't care what you think!", 'Troublemaker'],
  }),
];

/** Dice from a queue of faces. */
function setup(faces: number[] = []) {
  const queue = [...faces];
  const dice: DiceService = {
    roll(expression, reason) {
      return roll(expression, (sides) => {
        const next = queue.shift();
        if (next === undefined) throw new Error(`out of dice rolling ${expression} for ${reason}`);
        return next;
      });
    },
  };
  const state = new StateStore(masks.tracker, masks.onChange!.bind(masks));
  masks.seed!(HEROES, state, { team_pool: 1 }); // Team 2 after the start of session move
  const ctx: RulesContext = {
    module: masks, state, dice,
    references: { lookup_move: ReferenceIndex.load(path.join(RULES, 'moves.json'))! },
    campaign: {} as CampaignConfig,
  };
  const get = (n: string) => state.find(n).entity!;
  return {
    state, queue, get,
    move: (i: MakeMoveInput) => makeMove(i, ctx, data).results,
    after: (i: AfterRollInput) => afterRoll(i, ctx, data).results,
    shift: (i: ShiftLabelsInput) => shiftLabels(i, ctx, data).results,
    infl: (i: InfluenceInput) => influence(i, ctx, data).results,
    team: () => get(TEAM).counters.team!.current,
  };
}

describe('make_move: the session 1 mistakes', () => {
  it("rolls Cinder's comfort or support at his Mundane −1, and marks potential on the miss", () => {
    const t = setup([2, 3]);
    const [line, potential] = t.move({ who: 'Cinder', move: 'comfort or support someone', target: 'Elena Reyes' });
    expect(line).toBe('Cinder: Comfort or support someone +Mundane. 2d6 [2, 3] = 5 −1 Mundane = 4. MISS.');
    expect(potential).toBe("Cinder potential 0 → 1. Make a GM move (the move's own miss text first, if it has one).");
    expect(t.get('Cinder').counters.potential!.current).toBe(1);
  });

  it("rolls Glitch's unleash your powers with Freak, not Superior; Guilty doesn't penalise it", () => {
    const t = setup([4, 3]);
    expect(t.move({ who: 'Glitch', move: 'Unleash your powers' })[0]).toBe(
      'Glitch: Unleash your powers +Freak. 2d6 [4, 3] = 7 +0 Freak = 7. WEAK HIT.',
    );
  });

  it('takes −2 for a penalising condition (Glitch is Guilty when she assesses)', () => {
    const t = setup([3, 3]);
    expect(t.move({ who: 'Glitch', move: 'assess the situation' })[0]).toBe(
      'Glitch: Assess the situation +Superior. 2d6 [3, 3] = 6 +2 Superior −2 Guilty = 6. MISS.',
    );
  });
});

describe('make_move: Labels, Influence, bonuses, the cap', () => {
  it("uses the mentor's Label for Heroic tradition and Angry's penalty from comfort or support", () => {
    const t = setup([5, 5]);
    t.state.apply({ name: 'Vigil', add: { conditions: ['angry'] } });
    const lines = t.move({ who: 'Vigil', move: 'Heroic tradition', target: 'Cinder' });
    expect(lines[0]).toBe('Vigil: Heroic tradition +Danger. 2d6 [5, 5] = 10 +0 Danger −2 Angry = 8. WEAK HIT.');
    expect(lines[lines.length - 1]).toContain('Comfort or support someone: When you comfort or support someone, roll + Mundane.');
  });

  it("refuses a playbook move the hero doesn't have, and a move that isn't in the book", () => {
    const t = setup();
    expect(t.move({ who: 'Glitch', move: 'Captain' })).toEqual([
      "Glitch doesn't have Captain (moves: Mary Contrary, I don't care what you think!, Troublemaker). If they took it, add it with update_party_state.",
    ]);
    expect(t.move({ who: 'Glitch', move: 'Hack the planet' })[0]).toMatch(/^No move named "Hack the planet"\./);
  });

  it('adds +1 with Influence over the target, uses and removes a forward bonus, and caps at +4', () => {
    const t = setup([1, 1]);
    t.state.apply({ name: 'Cinder', add: { bonuses: ['+1 forward vs Glitch', '+1 ongoing while flying'] } });
    expect(t.move({ who: 'Cinder', move: 'Directly engage a threat', target: 'Glitch', use: ['+1 forward vs Glitch'], modifiers: [{ value: 2, reason: 'ruling' }] })[0]).toBe(
      'Cinder: Directly engage a threat +Danger. 2d6 [1, 1] = 2 +1 Danger +1 Influence over Glitch +1 +1 forward vs Glitch +2 ruling (+5 capped at +4) = 6. MISS.',
    );
    expect(t.get('Cinder').lists.bonuses).toEqual(['+1 ongoing while flying']);
  });

  it("rejects Influence on a flat roll, +1 with Influence back and +2 from I don't care what you think!", () => {
    const t = setup([3, 4]);
    t.state.apply({ name: 'Glitch', add: { conditions: ['insecure'] } });
    expect(t.move({ who: 'Glitch', move: "Reject someone's Influence", target: 'Cinder' })[0]).toBe(
      "Glitch: Reject someone's Influence (no Label). 2d6 [3, 4] = 7 −2 Insecure +2 I don't care what you think! +1 Influence over Cinder = 8. WEAK HIT.",
    );
  });

  it('rolls take a powerful blow + conditions marked, inverted, and marks potential on the miss', () => {
    const t = setup([1, 2]);
    const lines = t.move({ who: 'Glitch', move: 'take a powerful blow' });
    expect(lines[0]).toBe('Glitch: Take a powerful blow. 2d6 [1, 2] = 3 +1 conditions marked = 4. MISS: they stand strong (the best result).');
    expect(lines[1]).toBe('Glitch potential 0 → 1.');
  });

  it('clears the potential track on the fifth mark and says an advance is due', () => {
    const t = setup([1, 1]);
    t.state.apply({ name: 'Vigil', set: { potential: 4 } });
    expect(t.move({ who: 'Vigil', move: 'provoke someone' })[1]).toBe(
      "Vigil marks potential: 5 of 5. The track clears and an advance is due (ask the player to choose one). Make a GM move (the move's own miss text first, if it has one).",
    );
    expect(t.get('Vigil').lists.pending).toEqual(['advance due']);
  });

  it("doesn't let NPCs roll", () => {
    const t = setup();
    t.state.apply({ name: 'Mantis', kind: 'villain' });
    expect(t.move({ who: 'Mantis', move: 'Directly engage a threat' })[0]).toMatch(/^Mantis is not a hero\. NPCs and villains don't roll/);
  });
});

describe('make_move: the Nova and entering battle', () => {
  it('charges burn, then spends it on a flare that rolls Freak as directly engage', () => {
    const t = setup([4, 4, 6, 3]);
    const burn = t.move({ who: 'Cinder', move: 'Burn' });
    expect(burn[0]).toBe('Cinder: Burn. 2d6 [4, 4] = 8 +0 conditions marked = 8. WEAK HIT.');
    expect(burn[1]).toBe('Cinder holds 3 more burn (3 now) and marks a condition (their choice).');
    const storm = t.move({ who: 'Cinder', move: 'Reality storm', target: 'Mantis' });
    expect(storm[0]).toBe('Cinder: Reality storm +Freak. 2d6 [6, 3] = 9 +2 Freak = 11. STRONG HIT.');
    expect(storm[1]).toBe('Cinder spends 1 burn (3 → 2).');
    expect(t.move({ who: 'Cinder', move: 'Overcharge' })[0]).toBe('Cinder: Overcharge doesn\'t roll. Unleash your powers counts as a 10+ (no roll).');
    expect(t.get('Cinder').counters.burn!.current).toBe(0);
    expect(t.move({ who: 'Cinder', move: 'Moat' })).toEqual(['Moat needs 1 burn; Cinder holds 0. Charge up with the Burn move first.']);
  });

  it('adds Team for entering battle, with Captain', () => {
    const t = setup();
    expect(t.move({ who: 'Vigil', move: 'Enter battle as a team', battle: { same_purpose: true, ill_prepared: true } })).toEqual([
      'Enter battle as a team, led by Vigil: +2 entering battle as a team +1 everyone has the same purpose −1 ill-prepared or off-balance +1 Captain = 3 Team. Pool 2 → 5.',
      'Vigil carries +1 forward (Captain).',
    ]);
    expect(t.get('Vigil').lists.bonuses).toEqual(['+1 forward (Captain)']);
  });
});

describe('after_roll', () => {
  it('spends Team to turn a miss into a hit and takes the potential back', () => {
    const t2 = setup([2, 3]);
    expect(t2.move({ who: 'Vigil', move: 'Defend someone' })[0]).toBe('Vigil: Defend someone +Savior. 2d6 [2, 3] = 5 +1 Savior = 6. MISS.');
    expect(t2.get('Vigil').counters.potential!.current).toBe(1);
    expect(t2.after({ who: 'Vigil', team: ['Cinder', 'Cinder', 'Vigil'] })).toEqual([
      "Vigil's Defend someone: 6 +1 Team from Cinder = 7. Now WEAK HIT (was miss).",
      'Vigil potential 1 → 0.',
      'Cinder can only spend one Team per roll.',
      "Vigil can't spend Team on their own roll.",
      'Team pool → 1.',
    ]);
    expect(t2.team()).toBe(1);
  });

  it('applies −2 from someone surrendering Influence, which can make a hit a miss', () => {
    const t = setup([4, 4]);
    t.move({ who: 'Glitch', move: 'Provoke someone' }); // 8 +2 Superior −2 Guilty = 8
    expect(t.after({ who: 'Glitch', influence_minus_2_by: 'Cinder' })).toEqual([
      "Glitch's Provoke someone: 8 −2 Cinder takes advantage of Influence = 6. Now MISS (was weak hit).",
      'Glitch potential 0 → 1.',
      'Cinder surrenders their Influence over Glitch.',
    ]);
    expect(t.get('Glitch').lists.influence_held_by).toEqual([]);
  });
});

describe('shift_labels', () => {
  it('shifts one Label up and one down when the source has Influence', () => {
    const t = setup();
    expect(t.shift({ who: 'Vigil', up: 'danger', down: 'superior', source: 'Cypher' })).toEqual([
      'Vigil: Danger 0 → +1, Superior +2 → +1.',
    ]);
  });

  it("refuses a hero's words without Influence, and notes an untracked adult", () => {
    const t = setup();
    expect(t.shift({ who: 'Cinder', up: 'danger', down: 'savior', source: 'Vigil' })).toEqual([
      "Vigil has no Influence over Cinder, so their words don't shift Cinder's Labels.",
    ]);
    t.state.apply({ name: 'Detective Ruiz', kind: 'npc' });
    expect(t.shift({ who: 'Cinder', up: 'danger', down: 'savior', source: 'Detective Ruiz' })[1]).toBe(
      "(Detective Ruiz isn't in Cinder's influence_held_by; fine if they're an adult, who has Influence by default.)",
    );
  });

  it('blocks a shift past +3 or −2 and marks the GM\'s condition instead', () => {
    const t = setup();
    t.state.apply({ name: 'Vigil', set: { superior: 3 } });
    expect(t.shift({ who: 'Vigil', up: 'superior', down: 'mundane', condition: 'insecure' })).toEqual([
      'Vigil: no shift (Superior is already +3). Neither Label moves; Vigil marks a condition, GM\'s choice. Vigil marks Insecure.',
    ]);
    expect(t.get('Vigil').counters.mundane!.current).toBe(0);
  });

  it('takes a hero out when all five conditions are marked and another is needed', () => {
    const t = setup();
    t.state.apply({ name: 'Glitch', add: { conditions: ['afraid', 'angry', 'hopeless', 'insecure'] }, set: { savior: -2 } });
    expect(t.shift({ who: 'Glitch', up: 'danger', down: 'savior', condition: 'angry' })[0]).toBe(
      "Glitch: no shift (Savior is already -2). Neither Label moves; Glitch marks a condition, GM's choice. Glitch has all five conditions marked and is taken out of the scene.",
    );
  });
});

describe('influence', () => {
  it('gives Influence, and a second time shifts the PC or gives +1 forward against an NPC', () => {
    const t = setup();
    expect(t.infl({ action: 'give', holder: 'Vigil', over: 'Cinder' })).toEqual(['Vigil now has Influence over Cinder.']);
    expect(t.infl({ action: 'give', holder: 'Vigil', over: 'Cinder', up: 'savior', down: 'freak' })).toEqual([
      'Vigil already has Influence over Cinder: Vigil shifts one of Cinder\'s Labels up and one down, at once (no rejecting).',
      'Cinder: Savior +1 → +2, Freak +2 → +1.',
    ]);
    expect(t.infl({ action: 'give', holder: 'Glitch', over: 'Marcus Chen' })).toEqual(['Glitch now has Influence over Marcus Chen.']);
    expect(t.infl({ action: 'give', holder: 'Glitch', over: 'Marcus Chen' })).toEqual([
      'Glitch already has Influence over Marcus Chen: +1 forward against them instead.',
    ]);
    expect(t.get('Glitch').lists.bonuses).toEqual(['+1 forward vs Marcus Chen']);
  });

  it('takes advantage of Influence to inflict a condition, and removes Influence', () => {
    const t = setup();
    expect(t.infl({ action: 'inflict_condition', holder: 'Cinder', over: 'Glitch', condition: 'afraid' })).toEqual([
      'Cinder takes advantage of their Influence over Glitch and surrenders it.',
      'Glitch marks Afraid.',
    ]);
    expect(t.infl({ action: 'remove', holder: 'Cinder', over: 'Glitch' })).toEqual(['Cinder has no Influence over Glitch recorded.']);
    expect(t.infl({ action: 'remove', holder: 'Cypher', over: 'Vigil' })).toEqual(['Cypher no longer has Influence over Vigil.']);
  });
});
