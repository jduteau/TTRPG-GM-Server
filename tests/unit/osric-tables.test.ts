/**
 * Checks data/rules/osricv3/combat-tables.json against the tables in the OSRIC GM
 * Reference, and the lookups in src/rules/osric/tables.ts against known values.
 */
import * as fs from 'fs';
import * as path from 'path';
import { CLASSES, OsricTables, parseHitDice } from '../../src/rules/osric/tables';

const RULES_DIR = path.join(__dirname, '../../data/rules/osricv3');
const tables = OsricTables.load(RULES_DIR);
const reference = fs.readFileSync(path.join(RULES_DIR, 'OSRIC GM Reference.md'), 'utf-8').split('\n');

/** Rows of the markdown table under a bold "**Table <id>: ...**" title (separator dropped). */
function tableUnder(titleRe: RegExp): { title: string; rows: string[][] } {
  let i = reference.findIndex((l) => titleRe.test(l));
  expect(i).toBeGreaterThan(-1);
  const title = reference[i]!;
  while (!reference[i]!.startsWith('|')) i++;
  const rows: string[][] = [];
  for (; reference[i]?.startsWith('|'); i++) {
    const cells = reference[i]!.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (!cells.every((c) => /^-+$/.test(c))) rows.push(cells);
  }
  return { title, rows };
}

/** Rows of a compacted box table that start with a number, after a section heading. */
function boxRowsAfter(heading: string): string[][] {
  const at = reference.findIndex((l) => l.startsWith(heading));
  expect(at).toBeGreaterThan(-1);
  const rows: string[][] = [];
  for (let i = at + 1; i < reference.length && !reference[i]!.startsWith('#'); i++) {
    if (/^\| \d/.test(reference[i]!)) rows.push(reference[i]!.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    else if (rows.length && !reference[i]!.startsWith('|')) break;
  }
  return rows;
}

const levelLabel = (levels: [number, number | null]) =>
  levels[1] === null ? `${levels[0]}+` : levels[0] === levels[1] ? `${levels[0]}` : `${levels[0]}-${levels[1]}`;

const SECTION: Record<string, number> = {
  assassin: 1, cleric: 2, druid: 3, fighter: 4, illusionist: 5, 'magic-user': 6, monk: 7, paladin: 8, ranger: 9, thief: 10,
};

describe('combat-tables.json matches the GM Reference', () => {
  it.each(CLASSES)('%s to-hit table', (cls) => {
    const { rows } = tableUnder(new RegExp(`^\\*\\*Table 1\\.3\\.${SECTION[cls]}\\.4[A-Z]: .* To-Hit Table\\*\\*`));
    const [head, ...body] = rows;
    expect(head!.slice(1).map((h) => Number(h.split(' ')[0]))).toEqual([...tables.combat.armourClasses].reverse());
    const json = tables.combat.toHit[cls];
    expect(json.map((r) => levelLabel(r.levels))).toEqual(body.map((r) => r[0]));
    body.forEach((r, i) => expect([...json[i]!.needs].reverse()).toEqual(r.slice(1).map(Number)));
  });

  it.each(CLASSES)('%s saving throw table', (cls) => {
    const { rows } = tableUnder(new RegExp(`^\\*\\*Table 1\\.3\\.${SECTION[cls]}\\.4[A-Z]: .* Saving Throw`));
    const body = rows.slice(1);
    const json = tables.combat.saves[cls];
    expect(json.map((r) => levelLabel(r.levels))).toEqual(body.map((r) => r[0]));
    body.forEach((r, i) => expect(json[i]!.saves).toEqual(r.slice(1, 6).map(Number)));
  });

  it('class rows cover every level from the first without gaps', () => {
    for (const cls of CLASSES) {
      for (const rows of [tables.combat.toHit[cls], tables.combat.saves[cls]]) {
        rows.slice(1).forEach((r, i) => expect(r.levels[0]).toBe(rows[i]!.levels[1]! + 1));
        // Open-ended at the top, except where the Player Guide's tables stop.
        const ceiling: Record<string, number> = { assassin: 15, druid: 14, illusionist: 20, 'magic-user': 20, thief: 20, monk: 17 };
        expect(rows[rows.length - 1]!.levels[1]).toBe(ceiling[cls] ?? null);
      }
    }
  });

  it('monster to-hit table', () => {
    const body = tableUnder(/^\*\*Table 2\.1\.2A: Monster To-Hit Table/).rows.slice(1);
    expect(tables.combat.toHit.monster).toEqual(body.map((r) => ({ hd: r[0], needs: r.slice(1).map(Number).reverse() })));
  });

  it.each([
    ['monster', /^\*\*Table 2\.1\.3A: Normal Monster/],
    ['monster-int0', /^\*\*Table 2\.1\.3B: Non-Intelligent/],
  ] as const)('%s saving throws', (key, title) => {
    const body = tableUnder(title).rows.slice(1);
    expect(body).toHaveLength(11);
    expect(tables.combat.saves[key].map((r) => r.saves)).toEqual(body.map((r) => r.slice(1).map(Number)));
  });

  it('dexterity and wisdom tables', () => {
    const n = (s: string) => Number(/[+-]?\d+/.exec(s)![0]);
    const dex = boxRowsAfter('### 1.1.3. Dexterity');
    expect(dex).toHaveLength(17);
    for (const r of dex) {
      // Player Guide column order: surprise, missile to hit, missile initiative, AC, agility save.
      expect(tables.dexterity(Number(r[0]))).toEqual({
        surprise: n(r[1]!),
        missileToHit: n(r[2]!),
        missileInitiative: n(r[3]!),
        acAdjustment: n(r[4]!),
        agilitySave: n(r[5]!),
      });
    }
    const wis = boxRowsAfter('### 1.1.6. Wisdom').filter((r) => r.length === 2);
    expect(wis).toHaveLength(17);
    for (const r of wis) expect(tables.wisdomMentalSave(Number(r[0]))).toBe(n(r[1]!));
  });

  it('strength table', () => {
    const rows = boxRowsAfter('### 1.1.2. Strength');
    expect(rows).toHaveLength(15);
    for (const r of rows) {
      const [hit, dmg] = r[1]!.split(/\s+/).map(Number);
      expect(tables.strength(Number(r[0]!.split('–')[0]))).toEqual({ toHit: hit, damage: dmg });
    }
  });
});

describe('OSRIC table lookups', () => {
  it('finds class to-hit numbers', () => {
    expect(tables.toHitNeeded('fighter', 1, 10)).toBe(10);
    expect(tables.toHitNeeded('fighter', 1, 6)).toBe(14);
    expect(tables.toHitNeeded('cleric', 2, 4)).toBe(16);
    expect(tables.toHitNeeded('thief', 3, 7)).toBe(14);
    expect(tables.toHitNeeded('fighter', 1, -12)).toBe(25); // clamped to AC -10
    expect(OsricTables.normaliseClass('Magic User')).toBe('magic-user');
    expect(OsricTables.normaliseClass('Fighter')).toBe('fighter');
  });

  it('finds monster to-hit rows by hit dice', () => {
    const row = (hd: string) => tables.monsterToHitRow(parseHitDice(hd)!);
    expect(row('1/2')).toBe('<1-1');
    expect(row('1-1')).toBe('1-1');
    expect(row('1')).toBe('1');
    expect(row('1+1')).toBe('1+');
    expect(row('3+1')).toBe('2-3+');
    expect(row('4+1')).toBe('4-5+');
    expect(row('30')).toBe('24+');
    expect(tables.monsterToHitNeeded(parseHitDice('1-1')!, 4)).toBe(16); // goblin vs chain and shield
    expect(tables.monsterToHitNeeded(parseHitDice('4+1')!, 4)).toBe(11); // ogre
  });

  it('finds saving throws', () => {
    expect(tables.saveNeeded('magic-user', 1, 'spells')).toBe(12);
    expect(tables.saveNeeded('fighter', 0, 'death')).toBe(16);
    expect(tables.saveNeeded('cleric', 20, 'death')).toBe(2);
    expect(tables.toHitNeeded('magic-user', 11, 10)).toBe(6);
    expect(tables.toHitNeeded('illusionist', 16, 10)).toBe(4);
    expect(tables.toHitNeeded('thief', 23, 10)).toBe(2); // past the table: its last row
    expect(tables.monsterSaveNeeded(parseHitDice('1-1')!, 'spells')).toBe(17);
    expect(tables.monsterSaveNeeded(parseHitDice('1/2')!, 'spells')).toBe(19);
    expect(tables.monsterSaveNeeded(parseHitDice('4')!, 'death', true)).toBe(13);
    // A plus counts as the next die: 4+1 saves as 5 HD, 1+1 as 2 HD.
    expect(tables.monsterSaveNeeded(parseHitDice('4+1')!, 'death', true)).toBe(11);
    expect(tables.monsterSaveNeeded(parseHitDice('1+1')!, 'death')).toBe(14);
  });

  it('reads exceptional strength', () => {
    expect(tables.strength('18/79')).toEqual({ toHit: 2, damage: 4 });
    expect(tables.strength('18/50')).toEqual({ toHit: 1, damage: 3 });
    expect(tables.strength('18/00')).toEqual({ toHit: 3, damage: 6 }); // same as 19
    expect(tables.strength('18')).toEqual({ toHit: 1, damage: 2 });
    expect(tables.strength(9)).toEqual({ toHit: 0, damage: 0 });
  });

  it('reads hit dice as modules write them', () => {
    expect(parseHitDice('1-1')).toEqual({ dice: 1, plus: -1 });
    expect(parseHitDice('HD 3+3')).toEqual({ dice: 3, plus: 3 });
    expect(parseHitDice('2d8+2')).toEqual({ dice: 2, plus: 2 });
    expect(parseHitDice('½')).toEqual({ dice: 0.5, plus: 0 });
    expect(parseHitDice('1-4 hp')).toEqual({ dice: 0.5, plus: 0 });
    expect(parseHitDice('4+')).toEqual({ dice: 4, plus: 1 });
    expect(parseHitDice('lots')).toBeUndefined();
  });

  it('fills the AC 10 column the GM Reference leaves out, from the Player Guide', () => {
    const ac10 = (cls: 'assassin' | 'cleric') => tables.combat.toHit[cls].map((r) => r.needs[20]);
    expect(ac10('assassin')).toEqual([11, 9, 6, 4]);
    expect(ac10('cleric')).toEqual([10, 8, 6, 4, 2, 0, 0]);
  });

  it('backstab multiplies by level', () => {
    const times = (cls: 'thief' | 'assassin', level: number) =>
      tables.classAbilities(cls).backstab!.multiplier.find(
        (r) => level >= r.levels[0] && (r.levels[1] === null || level <= r.levels[1]),
      )?.times;
    expect([1, 5, 9, 13, 16, 17, 20].map((l) => times('thief', l))).toEqual([2, 3, 4, 5, 5, 6, 6]);
    expect([4, 8, 12, 15].map((l) => times('assassin', l))).toEqual([2, 3, 4, 5]);
  });

  it('racial and stalwart bonuses', () => {
    expect(tables.stalwartBonus(12)).toBe(3);
    expect(tables.stalwartBonus(3)).toBe(0);
    expect(tables.race('Dwarf')!.toHitVs![0]!.targets).toContain('goblin');
    expect(tables.race('half elf')!.resist).toEqual({ sleep: 30, charm: 30 });
  });
});

describe('weapons.json', () => {
  it('finds the weapons on the PC sheets by their sheet names', () => {
    for (const [sheet, book] of [
      ['long bow', 'Bow, long'],
      ['longbow', 'Bow, long'],
      ['long sword', 'Sword, long'],
      ['short sword', 'Sword, short'],
      ['heavy flail', 'Flail, heavy'],
      ['heavy mace', 'Mace, heavy'],
      ['heavy warhammer', 'Warhammer, heavy'],
      ['dagger', 'Dagger'],
      ['sling', 'Sling'],
      ['bastard sword', 'Sword, bastard/claymore'],
      ['scimitar', 'Sword, scimitar/cutlass'],
    ]) {
      expect(tables.weapon(sheet!)?.name).toBe(book);
    }
  });

  it('has speed factors for every melee weapon and none for launched missiles', () => {
    for (const w of tables.weapons) {
      if (w.kind === 'melee') expect(typeof w.speed).toBe('number');
      else expect(w.speed).toBeUndefined();
    }
    expect(tables.weapon('dagger')!.speed).toBeLessThan(tables.weapon('short sword')!.speed!);
  });

  it('only gives racial bonuses for weapons that exist', () => {
    for (const race of Object.values(tables.abilities.races)) {
      for (const bonus of race.weaponToHit ?? []) {
        for (const name of bonus.weapons) expect(tables.weapon(name)?.name).toBe(name);
      }
    }
  });
});

describe('class-abilities.json follows OSRIC 3.0', () => {
  it('gives heroic assault and attack combinations at the 3.0 levels', () => {
    for (const cls of ['fighter', 'paladin', 'ranger'] as const) {
      expect(tables.classAbilities(cls).heroicAssault).toEqual({ minLevel: 2, targetMaxHpBelow: 8, segment: 1 });
      expect(tables.classAbilities(cls).mightyBlow).toEqual({ minLevel: 8 });
    }
    const starts = (cls: 'fighter' | 'paladin' | 'ranger') =>
      tables.classAbilities(cls).attackCombination!.map((r) => `${r.rate}@${r.levels[0]}`);
    expect(starts('fighter')).toEqual(['3/2@7', '2/1@13']);
    expect(starts('paladin')).toEqual(['3/2@7', '2/1@13']);
    expect(starts('ranger')).toEqual(['3/2@8', '2/1@15']);
  });
});
