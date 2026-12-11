/** resolve_attack and saving_throw on fixed dice. */
import * as path from 'path';
import { roll } from '../../src/tools/dice-roller';
import { ReferenceIndex } from '../../src/tools/reference-index';
import { StateStore } from '../../src/rules/state-store';
import type { DiceService, RulesContext } from '../../src/rules/module';
import { OSRIC_TRACKER, hpRules, createOsricModule } from '../../src/rules/osric';
import { pcSeed } from '../../src/rules/osric/combatants';
import { resolveAttacks, ResolveAttackInput } from '../../src/rules/osric/attack';
import { savingThrows, SavingThrowInput } from '../../src/rules/osric/saves';
import { useAbility } from '../../src/rules/osric/abilities';
import { OsricTables } from '../../src/rules/osric/tables';
import type { CampaignConfig, PcSnapshot } from '../../src/types';

const RULES = path.join(__dirname, '../../data/rules/osricv3');
const tables = OsricTables.load(RULES);
const monsters = ReferenceIndex.load(path.join(RULES, 'monsters.json'))!;

const pc = (name: string, fields: Record<string, unknown>): PcSnapshot => ({ name, wikiPath: `Wiki/PCs/${name}.md`, fields });
const HILDE = pc('Hilde Brannoc', {
  race: 'Dwarf', class: 'Fighter', level: 1, str: 18, str_exceptional: 79, dex: 8, con: 16, wis: 13,
  hp_current: 8, hp_max: 8, ac: 3, armour: 'banded', shield: 'medium',
  weapons: [{ name: 'heavy warhammer', damage: '1d6+1/1d6', kind: 'melee' }],
});
const LANCE = pc('Lance', {
  race: 'Human', class: 'Ranger', level: 1, str: 13, dex: 15, con: 14, wis: 14, hp_current: 10, hp_max: 10,
  ac: 5, armour: 'studded leather', shield: 'medium',
  weapons: [{ name: 'long bow', damage: '1d6/1d6', kind: 'missile', count: 24, range: 70 }, { name: 'long sword', damage: '1d8/1d12', kind: 'melee' }],
});
const CONRAD = pc('Conrad', {
  race: 'Human', class: 'Thief', level: 1, str: 12, dex: 17, con: 12, wis: 10, hp_current: 5, hp_max: 5,
  ac: 5, armour: 'leather', shield: 'none', weapons: [{ name: 'short sword', damage: '1d6/1d8', kind: 'melee' }],
});
const ALDRIC = pc('Aldric', {
  race: 'Human', class: 'Cleric', level: 1, str: 15, dex: 10, con: 12, wis: 16, hp_current: 7, hp_max: 7,
  ac: 4, armour: 'chain mail', shield: 'medium', weapons: [{ name: 'heavy mace', damage: '1d6+1/1d6', kind: 'melee' }],
});
const SIREL = pc('Sirel Vane', {
  race: 'Elf', class: 'Fighter/Magic-User', level: '1/1', str: 16, dex: 17, con: 12, wis: 10, hp_current: 6, hp_max: 6,
  ac: 3, armour: 'studded leather', shield: 'medium', weapons: [{ name: 'long sword', damage: '1d8/1d12', kind: 'melee' }],
});

/** Dice that come out of a queue: each entry is one die's face. */
function setup(faces: number[], opts: { moduleText?: string; campaign?: Partial<CampaignConfig> } = {}) {
  const queue = [...faces];
  const reasons: string[] = [];
  const dice: DiceService = {
    roll(expression, reason) {
      reasons.push(`${expression}: ${reason}`);
      return roll(expression, (sides) => {
        const next = queue.shift();
        if (next === undefined) throw new Error(`out of dice rolling ${expression} for ${reason}`);
        if (next > sides) throw new Error(`face ${next} on a d${sides} (${reason})`);
        return next;
      });
    },
  };
  const state = new StateStore(OSRIC_TRACKER, hpRules);
  for (const p of [HILDE, LANCE, CONRAD, ALDRIC, SIREL]) state.apply(pcSeed(p, tables).op);
  const ctx: RulesContext = {
    module: createOsricModule(RULES),
    state,
    dice,
    references: { lookup_monster: monsters },
    campaign: { statePageTemplate: '', partyLineTemplate: '', ...opts.campaign } as CampaignConfig,
    ...(opts.moduleText !== undefined ? { moduleText: () => opts.moduleText! } : {}),
  };
  const goblin = (name: string, hp = 3, extra: Record<string, unknown> = {}) =>
    state.apply({
      name, kind: 'monster', set: { hp: { current: hp, max: hp } },
      stats: { ac: 6, hd: '1-1', size: 'S', alignment: 'LE', tags: ['goblin'], ...extra },
      add: { weapons: [{ name: 'spear', damage: '1d6/1d8', kind: 'melee', speed: 6 }] },
    });
  const attack = (input: ResolveAttackInput) => resolveAttacks(input, ctx, tables).results;
  const save = (input: SavingThrowInput) => savingThrows(input, ctx, tables).results;
  return { state, ctx, queue, reasons, goblin, attack, save, hp: (n: string) => state.find(n).entity!.counters.hp!.current, conditions: (n: string) => state.find(n).entity!.lists.conditions ?? [] };
}

describe('resolve_attack: session 2 cases', () => {
  it('Hilde vs a goblin: table number, Str and dwarf bonuses, damage applied', () => {
    const t = setup([12, 4]);
    t.goblin('spear-guard B', 5);
    const [line] = t.attack({ round: 1, attacks: [{ attacker: 'Hilde', target: 'spear-guard B', segment: 3 }] });
    expect(line).toBe(
      'R1 seg 3: Hilde Brannoc → spear-guard B (AC 6) with heavy warhammer: needs 14. d20 12 +2 Str +1 dwarf vs goblin = 15. HIT. ' +
        '1d6+1 = 5 +4 Str = 9 damage. spear-guard B 5/5 → -4: DEAD.',
    );
    expect(t.conditions('spear-guard B')).toEqual(['dead']);
  });

  it("Lance's arrows: two a round, no ranger bonus, ammunition counted", () => {
    const t = setup([15, 3, 2]);
    t.goblin('goblin 1', 7);
    const lines = t.attack({ round: 1, attacks: [{ attacker: 'Lance', target: 'goblin 1', weapon: 'long bow', distance: 30 }] });
    expect(lines[0]).toMatch(/with long bow: needs 14\. d20 15 = 15\. HIT\. 1d6 = 3 damage\. goblin 1 7\/7 → 4\. 23 left\.$/);
    expect(lines[1]).toMatch(/d20 2 = 2\. miss\. 22 left\.$/);
    expect(lines.join(' ')).not.toMatch(/fell handed/);
  });

  it("Lance's sword: +1 per level against an evil humanoid (melee only)", () => {
    const t = setup([14, 5]);
    t.goblin('goblin 1', 7);
    const [line] = t.attack({ round: 1, attacks: [{ attacker: 'Lance', target: 'goblin 1' }] });
    expect(line).toMatch(/1d8 = 5 \+1 fell handed = 6 damage/);
  });
});

describe('resolve_attack: segments and weapon speed', () => {
  it('a goblin killed in segment 1 loses its segment 5 attack', () => {
    const t = setup([20, 6]);
    t.goblin('goblin 2');
    const lines = t.attack({
      round: 1,
      attacks: [
        { attacker: 'goblin 2', target: 'Aldric', segment: 5 },
        { attacker: 'Hilde', target: 'goblin 2', segment: 1 },
      ],
    });
    expect(lines[0]).toMatch(/^R1 seg 1: Hilde Brannoc → goblin 2/);
    expect(lines[1]).toBe('goblin 2 (dead) loses the segment 5 attack (down in segment 1).');
  });

  it('same segment: the faster weapon strikes first and the slower one is lost', () => {
    const t = setup([20, 6]);
    t.goblin('goblin 3');
    const lines = t.attack({
      round: 1,
      attacks: [
        { attacker: 'goblin 3', target: 'Conrad', segment: 4 },
        { attacker: 'Conrad', target: 'goblin 3', segment: 4 },
      ],
    });
    expect(lines[0]).toMatch(/Conrad → goblin 3 .*DEAD/);
    expect(lines[1]).toBe('goblin 3 (dead) loses the segment 4 attack — struck first by a faster weapon.');
  });

  it('same segment with a natural attack: both blows land', () => {
    // Natural attacks have no speed factor, so the wolf's dice come first.
    const t = setup([20, 3, 20, 6]);
    t.state.apply({
      name: 'wolf', kind: 'monster', set: { hp: { current: 4, max: 4 } }, stats: { ac: 7, hd: '2+2', size: 'S' },
      add: { weapons: [{ name: 'bite', damage: '1d4+1', kind: 'melee' }] },
    });
    const lines = t.attack({
      round: 1,
      attacks: [
        { attacker: 'Hilde', target: 'wolf', segment: 6 },
        { attacker: 'wolf', target: 'Hilde', segment: 6 },
      ],
    });
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).toMatch(/wolf 4\/4 → -7: DEAD/);
    expect(lines.join('\n')).toMatch(/Hilde Brannoc 8\/8 → 4\./);
  });
});

describe('resolve_attack: extra attacks', () => {
  it('Heroic Assault: one attack per weak enemy in reach, up to level, in segment 1', () => {
    const t = setup([20, 6, 20, 6]);
    t.state.apply({ name: 'Hilde', stats: { level: '2' } });
    for (const n of ['goblin 1', 'goblin 2', 'goblin 3']) t.goblin(n);
    const lines = t.attack({
      round: 1,
      attacks: [{ attacker: 'Hilde', target: 'goblin 1', targets: ['goblin 2', 'goblin 3'], segment: 6, situation: ['heroic_assault'] }],
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^R1 seg 1: Hilde Brannoc → goblin 1 .*\[heroic assault\]/);
    expect(lines[1]).toMatch(/^R1 seg 1: Hilde Brannoc → goblin 2 /);
  });

  it('Melee Attack Combination 3/2: segments 1 and 10 on odd rounds, one attack on even rounds', () => {
    const t = setup([2, 2, 2]);
    t.state.apply({ name: 'Hilde', stats: { level: '7' } });
    t.goblin('goblin 1', 7);
    const odd = t.attack({ round: 3, attacks: [{ attacker: 'Hilde', target: 'goblin 1', segment: 5 }] });
    expect(odd.map((l) => l.slice(0, 9))).toEqual(['R3 seg 1:', 'R3 seg 10']);
    const even = t.attack({ round: 4, attacks: [{ attacker: 'Hilde', target: 'goblin 1', segment: 5 }] });
    expect(even.map((l) => l.slice(0, 9))).toEqual(['R4 seg 5:']);
  });

  it('refuses attacks beyond the round’s allowance, but not attacks on a fleeing target', () => {
    const t = setup([2, 2]);
    t.goblin('goblin 1', 7);
    t.attack({ round: 2, attacks: [{ attacker: 'Hilde', target: 'goblin 1' }] });
    expect(t.attack({ round: 2, attacks: [{ attacker: 'Hilde', target: 'goblin 1' }] })).toEqual([
      'Hilde Brannoc has already made 1 of 1 attack in round 2.',
    ]);
    expect(t.attack({ round: 2, attacks: [{ attacker: 'Hilde', target: 'goblin 1', situation: ['fleeing_target'] }] })[0]).toMatch(/\+4 fleeing/);
  });

  it('moves to another living target when the first falls', () => {
    const t = setup([20, 6, 20, 1]);
    t.state.apply({ name: 'Hilde', stats: { level: '13' } });
    t.goblin('goblin 1');
    t.goblin('goblin 2');
    const lines = t.attack({ round: 1, attacks: [{ attacker: 'Hilde', target: 'goblin 1', targets: ['goblin 2'] }] });
    expect(lines[1]).toBe('goblin 1 is already down; Hilde Brannoc turns on goblin 2.');
    expect(lines[2]).toMatch(/^R1 seg 10: Hilde Brannoc → goblin 2/);
  });
});

describe('resolve_attack: situations and conditions', () => {
  it('backstab: thieves only, +4 and the damage dice multiplied', () => {
    const t = setup([11, 4, 10]);
    t.goblin('goblin 1', 7);
    t.goblin('goblin 2', 7);
    const lines = t.attack({
      round: 1,
      attacks: [
        { attacker: 'Conrad', target: 'goblin 1', situation: ['backstab'] },
        { attacker: 'Lance', target: 'goblin 2', situation: ['backstab'] },
      ],
    });
    expect(lines[0]).toMatch(/needs 15\. d20 11 \+4 backstab = 15\. HIT\. 1d6 = 4 ×2 backstab = 8 damage/);
    expect(lines[1]).toMatch(/backstab ignored: Lance is not a thief or assassin/);
    expect(lines[1]).not.toMatch(/\+2 rear/);
  });

  it('rear attacks ignore shield and DEX; a shield blocks only so many attacks a round', () => {
    const t = setup([1, 1, 1, 1]);
    for (const n of ['goblin 1', 'goblin 2', 'goblin 3', 'goblin 4']) t.goblin(n);
    const lines = t.attack({
      round: 1,
      attacks: [
        { attacker: 'goblin 1', target: 'Aldric', segment: 2 },
        { attacker: 'goblin 2', target: 'Aldric', segment: 2 },
        { attacker: 'goblin 3', target: 'Aldric', segment: 2 },
        { attacker: 'goblin 4', target: 'Conrad', segment: 2, situation: ['rear'] },
      ],
    });
    expect(lines[0]).toMatch(/Aldric \(AC 4\)/);
    expect(lines[1]).toMatch(/Aldric \(AC 4\)/);
    expect(lines[2]).toMatch(/Aldric \(AC 5 shield already used 2×\)/);
    expect(lines[3]).toMatch(/Conrad \(AC 8 no shield or DEX\).*\+2 rear/);
  });

  it('hits an unconscious PC automatically, and the blow kills', () => {
    const t = setup([2]);
    t.goblin('goblin 1');
    t.state.apply({ name: 'Conrad', set: { hp: 0 } });
    const [line] = t.attack({ round: 1, attacks: [{ attacker: 'goblin 1', target: 'Conrad' }] });
    expect(line).toMatch(/automatic hit \(unconscious\)\. HIT\..*Conrad 0\/5 → -10: DEAD\. \(a blow on an unconscious character kills\)/);
  });

  it('applies range penalties and refuses shots beyond five increments', () => {
    const t = setup([18, 1, 5]);
    t.goblin('goblin 1', 7);
    const lines = t.attack({ round: 1, attacks: [{ attacker: 'Lance', target: 'goblin 1', weapon: 'long bow', distance: 150 }] });
    expect(lines[0]).toMatch(/−4 range 150ft/);
    expect(t.attack({ round: 2, attacks: [{ attacker: 'Lance', target: 'goblin 1', weapon: 'long bow', distance: 400 }] })[0]).toMatch(/beyond the long bow's reach/);
  });

  it('Mighty Blow: a negative number needed adds to damage', () => {
    const t = setup([10, 3, 10, 3]);
    t.state.apply({ name: 'Hilde', stats: { level: '9' } });
    t.state.apply({ name: 'rat', kind: 'monster', set: { hp: { current: 30, max: 30 } }, stats: { ac: 10, hd: '1/2', size: 'S' } });
    const [line] = t.attack({ round: 2, attacks: [{ attacker: 'Hilde', target: 'rat', modifiers: [{ value: 5, reason: 'GM test' }] }] });
    // Fighter 9 needs 2 vs AC 10; +2 Str +5 = +7, so the roll needed is −5.
    expect(line).toMatch(/needs 2\..*\+5 mighty blow/);
  });

  it('registers an unknown goblin from the module text with its fixed hit points', () => {
    const t = setup([20, 6], {
      moduleText: "**Wandering Goblins:** 6 males (AC 6, HD 1-1, hp 3 each, #AT 1, D 1-6, MV (20'), Save NM, ML 7).",
    });
    const lines = t.attack({ round: 1, attacks: [{ attacker: 'Hilde', target: 'goblin 4' }] });
    expect(lines[0]).toMatch(/^goblin 4 registered from the module .*AC 6, HD 1-1, hp 3\.$/);
    expect(lines[1]).toMatch(/\+1 dwarf vs goblin/);
    expect(t.hp('goblin 4')).toBeLessThanOrEqual(0);
  });
});

describe('saving_throw', () => {
  it('a fireball: one damage roll, half on a save, dwarf stalwart bonus, goblin dies', () => {
    const t = setup([6, 6, 6, 6, 6, 6, 10, 2]);
    t.goblin('goblin 1');
    const lines = t.save({ category: 'spells', saves: ['Hilde', 'goblin 1'], agility: true, damage: '6d6' });
    expect(lines[0]).toBe('Damage 6d6 = 36.');
    expect(lines[1]).toMatch(/^Hilde Brannoc saves vs spells: needs \d+\. d20 10 \+4 dwarf \(Con 16\) = 14\./);
    expect(lines[2]).toMatch(/^goblin 1 saves vs spells: .*FAILED\. Takes 36\. goblin 1 3 → -10: DEAD$/);
  });

  it('a natural 1 always fails; an elf resists sleep first', () => {
    const t = setup([1, 50]);
    const lines = t.save({ category: 'spells', saves: ['Aldric', 'Sirel Vane'], effect: 'sleep' });
    // Aldric is human: no resistance roll; Sirel rolls d100 50 against 90%.
    expect(lines[0]).toMatch(/d20 1 .*FAILED \(a natural 1 always fails\)/);
    expect(lines[1]).toBe('Sirel Vane resists the sleep (elf 90%: d100 50). Unaffected.');
  });

  it('Wisdom adjusts mental saves', () => {
    const t = setup([10]);
    const [line] = t.save({ category: 'spells', saves: ['Aldric'], mental: true });
    expect(line).toMatch(/\+2 Wis 16/);
  });

  it('refuses unknown categories', () => {
    const t = setup([]);
    expect(t.save({ category: 'luck', saves: ['Aldric'] })[0]).toMatch(/Unknown save category/);
  });
});

describe('use_ability: Lay on Hands', () => {
  const THOMAS = pc('Thomas', {
    race: 'Human', class: 'Paladin', level: 2, str: 16, dex: 10, con: 14, wis: 13, hp_current: 12, hp_max: 15,
    ac: 4, armour: 'chain mail', shield: 'medium', weapons: [{ name: 'long sword', damage: '1d8/1d12', kind: 'melee' }],
  });
  const withThomas = () => {
    const t = setup([]);
    t.state.apply(pcSeed(THOMAS, tables).op);
    return { ...t, use: (input: Parameters<typeof useAbility>[0]) => useAbility(input, t.ctx).results };
  };

  it('heals 2 hp per level, up to the maximum, once until dawn', () => {
    const t = withThomas();
    t.state.apply({ name: 'Hilde Brannoc', adjust: { hp: -6 } });
    expect(t.use({ ability: 'lay_on_hands', who: 'Thomas', target: 'Hilde' })).toEqual([
      'Thomas lays on hands on Hilde Brannoc: heals 2 × level 2 = 4. Hilde Brannoc 2/8 → 6/8. Used until dawn.',
    ]);
    expect(t.use({ ability: 'lay_on_hands', who: 'Thomas' })).toEqual([
      'Thomas has already used Lay on Hands today; it returns at dawn.',
    ]);
    expect(t.use({ dawn: true, ability: 'lay_on_hands', who: 'Thomas' })).toEqual([
      'Dawn. Available again: Thomas: lay on hands.',
      'Thomas lays on hands: heals 2 × level 2 = 4 (3 needed to reach full). Thomas 12/15 → 15/15. Used until dawn.',
    ]);
  });

  it('refuses non-paladins and the dead, and notes that a healed character stays unconscious', () => {
    const t = withThomas();
    expect(t.use({ ability: 'lay_on_hands', who: 'Aldric', target: 'Hilde' })).toEqual([
      'Aldric is not a paladin; only paladins can lay on hands.',
    ]);
    t.state.apply({ name: 'Conrad', set: { hp: -10 } });
    expect(t.use({ ability: 'lay_on_hands', who: 'Thomas', target: 'Conrad' })[0]).toBe('Conrad is dead; Lay on Hands can\'t help.');
    t.state.apply({ name: 'Aldric', set: { hp: -2 } });
    expect(t.conditions('Aldric')).toContain('unconscious');
    expect(t.use({ ability: 'lay_on_hands', who: 'Thomas', target: 'Aldric' })[0]).toBe(
      'Thomas lays on hands on Aldric: heals 2 × level 2 = 4. Aldric -2/7 → 2/7. Used until dawn. ' +
        'Aldric stays unconscious for 1d6 turns; remove "unconscious" with update_party_state when they wake.',
    );
  });
});
