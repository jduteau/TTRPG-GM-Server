/** The OSRIC module: seeding PCs from sheets, the AC check, hit-point rules, combatants and registration. */
import * as fs from 'fs';
import * as path from 'path';
import '../../src/rules/modules';
import { rulesModuleFor } from '../../src/rules/registry';
import { StateStore } from '../../src/rules/state-store';
import { OSRIC_TRACKER, hpRules } from '../../src/rules/osric';
import { acParts, acTableMarkdown, combatant, parseFightsAs, pcSeed } from '../../src/rules/osric/combatants';
import { OsricTables, parseHitDice } from '../../src/rules/osric/tables';
import {
  findModuleStats,
  parseStatLine,
  rangeToDice,
  referenceStats,
  registration,
} from '../../src/rules/osric/stat-lines';
import type { PcSnapshot } from '../../src/types';
import type { ReferenceEntry } from '../../src/tools/reference-index';

const RULES = path.join(__dirname, '../../data/rules/osricv3');
const tables = OsricTables.load(RULES);

const hilde: PcSnapshot = {
  name: 'Hilde Brannoc',
  wikiPath: 'Wiki/PCs/Hilde-Brannoc.md',
  fields: {
    aliases: ['Hilde'], race: 'Dwarf', class: 'Fighter', level: 1, str: 18, str_exceptional: 79,
    dex: 8, con: 16, wis: 13, hp_current: 8, hp_max: 8, ac: 3, armour: 'banded', shield: 'medium',
    weapons: [{ name: 'heavy warhammer', damage: '1d6+1/1d6', kind: 'melee' }],
  },
};
const sirel: PcSnapshot = {
  name: 'Sirel Vane',
  wikiPath: 'Wiki/PCs/Sirel-Vane.md',
  fields: {
    race: 'Elf', class: 'Fighter/Magic-User', level: '1/1', str: 16, dex: 17, con: 12, wis: 10,
    hp_current: 6, hp_max: 6, ac: 3, armour: 'studded leather', shield: 'medium',
    weapons: [{ name: 'long bow', damage: '1d6/1d6', kind: 'missile', count: 24, range: 70 }, { name: 'long sword +1' }],
  },
};

const newStore = () => new StateStore(OSRIC_TRACKER, hpRules);

describe('the OSRIC module', () => {
  it('is the module for the osricv3 rules directory', () => {
    const m = rulesModuleFor(RULES);
    expect(m.id).toBe('osricv3');
    expect(m.references.map((r) => r.tool.name)).toContain('lookup_magic_item');
  });

  it('seeds PCs from their sheets, with no problems for sheets that add up', () => {
    const m = rulesModuleFor(RULES);
    const store = new StateStore(m.tracker, m.onChange);
    expect(m.seed!([hilde, sirel], store)).toEqual([]);
    const h = store.find('Hilde').entity!;
    expect(h.counters.hp).toEqual({ current: 8, max: 8 });
    expect(h.stats).toMatchObject({ ac: 3, str: '18/79', race: 'Dwarf', armour: 'banded', shield: 'medium' });
    expect(h.lists.weapons).toEqual([{ name: 'heavy warhammer', damage: '1d6+1/1d6', kind: 'melee', speed: 7 }]);
    // Damage and kind come from the weapon table when the sheet leaves them out.
    const sword = store.find('Sirel Vane').entity!.lists.weapons![1];
    expect(sword).toMatchObject({ name: 'long sword +1', damage: '1d8/1d12', kind: 'melee', bonus: 1 });
  });

  it('shows the AC but not the sheet details in the per-turn block', () => {
    const store = newStore();
    store.apply(pcSeed(hilde, tables).op);
    expect(store.format()).toBe('- Hilde Brannoc (pc): hp 8/8 | weapons: heavy warhammer | ac 3');
  });
});

describe('the sheet check', () => {
  const problemsFor = (fields: Record<string, unknown>) =>
    pcSeed({ ...hilde, fields: { ...hilde.fields, ...fields } }, tables).problems;

  it('reports AC parts that do not add up to the sheet AC', () => {
    const [p] = problemsFor({ ac: 9, armour: 'none', shield: 'none', dex: 11 });
    expect(p).toMatch(/sheet AC is 9, but the parts come to 10/);
  });

  it('reports unknown armour, shields, classes and weapons', () => {
    const problems = problemsFor({
      armour: 'mithril coat', shield: 'tower', class: 'Bard',
      weapons: [{ name: 'boomerang' }, { name: 'long sword', damage: '1d8+1/1d12' }],
    });
    expect(problems.join('\n')).toMatch(/armour "mithril coat"/);
    expect(problems.join('\n')).toMatch(/shield "tower"/);
    expect(problems.join('\n')).toMatch(/class "Bard"/);
    expect(problems.join('\n')).toMatch(/boomerang is not in the weapon table/);
    expect(problems.join('\n')).toMatch(/long sword damage is 1d8\+1\/1d12 on the sheet but 1d8\/1d12/);
  });

  it('builds the Armour Class table for a sheet', () => {
    const ac = acParts(tables, { armour: 'studded leather', shield: 'medium', dex: 17 });
    expect([ac.total, ac.noShield, ac.rear]).toEqual([3, 4, 7]);
    expect(acTableMarkdown(ac)).toContain('| Medium shield (blocks 2 attacks a round) | −1 |');
    const magic = acParts(tables, { armour: 'plate mail +1', shield: 'small +1', dex: 10, other: [{ name: 'ring of protection +1', value: -1 }] });
    expect(magic.total).toBe(3 - 1 - 2 - 1);
  });
});

describe('hit-point rules', () => {
  it('knocks a PC out at 0 and kills at −10', () => {
    const store = newStore();
    store.apply(pcSeed(hilde, tables).op);
    store.apply({ name: 'Hilde', adjust: { hp: -8 } });
    expect(store.find('Hilde').entity!.lists.conditions).toEqual(['unconscious']);
    store.apply({ name: 'Hilde', adjust: { hp: -20 } });
    const h = store.find('Hilde').entity!;
    expect(h.counters.hp!.current).toBe(-10);
    expect(h.lists.conditions).toEqual(['dead']);
  });

  it('kills a monster at 0, and a correction brings it back', () => {
    const store = newStore();
    store.apply({ name: 'goblin 1', kind: 'monster', set: { hp: { current: 3, max: 3 } }, stats: { ac: 6, hd: '1-1' } });
    store.apply({ name: 'goblin 1', adjust: { hp: -3 } });
    expect(store.find('goblin 1').entity!.lists.conditions).toEqual(['dead']);
    store.apply({ name: 'goblin 1', set: { hp: 2 } });
    expect(store.find('goblin 1').entity!.lists.conditions).toEqual([]);
  });
});

describe('combatants', () => {
  it('reads a PC: classes, AC for flank and rear, shield blocks', () => {
    const store = newStore();
    store.apply(pcSeed(sirel, tables).op);
    const c = combatant(store.find('Sirel').entity!, tables).combatant!;
    expect(c.classes).toEqual([{ cls: 'fighter', level: 1 }, { cls: 'magic-user', level: 1 }]);
    expect([c.ac, c.acNoShield, c.acRear, c.shieldBlocks]).toEqual([3, 4, 7, 2]);
  });

  it('reads monsters by hit dice and module characters by class', () => {
    const store = newStore();
    store.apply({ name: 'goblin 1', kind: 'monster', stats: { ac: 6, hd: '1-1', save: 'NM' } });
    store.apply({ name: 'guard 1', kind: 'npc', stats: { ac: 4, as: 'F 2' } });
    expect(combatant(store.find('goblin 1').entity!, tables).combatant).toMatchObject({ hd: { dice: 1, plus: -1 }, savesAs: { cls: 'fighter', level: 0 } });
    expect(combatant(store.find('guard 1').entity!, tables).combatant!.classes).toEqual([{ cls: 'fighter', level: 2 }]);
  });

  it('says what is missing for an entity that cannot fight yet', () => {
    const store = newStore();
    store.apply({ name: 'shadow', kind: 'monster', stats: { ac: 7 } });
    expect(combatant(store.find('shadow').entity!, tables).error).toMatch(/no class and level or hit dice/);
  });

  it('reads Basic D&D classes', () => {
    expect(parseFightsAs('F 1')).toEqual({ cls: 'fighter', level: 1 });
    expect(parseFightsAs('C2')).toEqual({ cls: 'cleric', level: 2 });
    expect(parseFightsAs('LVL 0')).toEqual({ cls: 'fighter', level: 0 });
    expect(parseFightsAs('NM')).toEqual({ cls: 'fighter', level: 0 });
  });
});

describe('hit dice in monster entries', () => {
  it('reads hit points on d8s as hit dice, other rolls as less than one', () => {
    expect(parseHitDice('1d8-1 hit points')).toEqual({ dice: 1, plus: -1 });
    expect(parseHitDice('2d8 hp')).toEqual({ dice: 2, plus: 0 });
    expect(parseHitDice('1d4 hp')).toEqual({ dice: 0.5, plus: 0 });
    expect(parseHitDice('1-4 hp')).toEqual({ dice: 0.5, plus: 0 });
  });
});

describe('module stat lines', () => {
  it('turns damage ranges into dice', () => {
    expect(rangeToDice('1-6')).toBe('1d6');
    expect(rangeToDice('2-7')).toBe('1d6+1');
    expect(rangeToDice('2-8')).toBe('2d4');
    expect(rangeToDice('3-18')).toBe('3d6');
    expect(rangeToDice('1d8')).toBe('1d8');
  });

  it('reads Basic D&D and AD&D stat lines', () => {
    expect(parseStatLine("AC 6, HD 1-1, hp 3 each, #AT 1, D 1-6, MV (20'), Save NM, ML 7")).toMatchObject({
      ac: 6, hd: '1-1', hp: [3], hpEach: true, damage: '1d6', save: 'NM', morale: 7,
    });
    expect(parseStatLine('AC 4, F 2, hp 17, 12, #AT 1, D 1-6, ML 8.')).toMatchObject({ ac: 4, as: 'F 2', hp: [17, 12], hpEach: false });
    expect(parseStatLine('AC 7, HD 2, hp 8 each, #AT 2, D 1-4/1-4, ML 7')).toMatchObject({ damage: '1d4/1d4' });
    expect(parseStatLine('AC 7;HD 1 +1; HP: 5,4, 1 aftack for 1-4 hit points of damage')).toMatchObject({
      ac: 7, hd: '1+1', hp: [5, 4], damage: '1d4',
    });
    expect(parseStatLine('AC 7, HD 1 +1, 7, 5, and 4 hit points, 1 attack for 1-4 hit points damage')).toMatchObject({
      hd: '1+1', hp: [7, 5, 4], damage: '1d4',
    });
    expect(parseStatLine('2nd level fighter, HP: 12, AC 5, armed with long sword and shield')).toMatchObject({ as: 'F 2', hp: [12] });
    expect(parseStatLine('AC 9, HD ½, hp 2 each, #AT 1, D illness, Save NM')).toMatchObject({ hd: '1/2', hp: [2], hpEach: true });
    expect(parseStatLine('AC 4 when picked up')).toBeUndefined();
  });

  const B2 = [
    "**Wandering Goblins:** 6 males (AC 6, HD 1-1, hp 3 each, #AT 1, D 1-6, MV (20'), Save NM, ML 7). Each will have d6 silver pieces.",
    '',
    '**Room 17. Guard Chamber:** 6 goblin guards with several spears each (AC 6, HD 1-1, hp 3 each, #AT 1, D 1-6, Save NM, ML 7) are alertly watching.',
    '',
    '**Room 21. Storage Chamber:** Note that at position g. there are 4 goblin guards on duty (AC 7, HD 1-1, hp 4 each, #AT 1, D 1-6, Save NM, ML 7).',
    '',
    '**4 Hobgoblins:** (AC 6, HD 1+1, hp 6 each, #AT 1, D 1-8, MV (30\'), Save F 1, ML 9.) Each carries d4 gold pieces.',
    '',
    'This normal man and his wife are guarded by a pair of 2nd level fighters in chainmail and shield with sword and dagger. (AC 4, F 2, hp 17, 12, #AT 1, D 1-6, ML 8.)',
  ].join('\n');

  it('finds the stat line that names a creature, preferring the given area', () => {
    expect(findModuleStats(B2, 'goblin 3')[0]!.stats.hp).toEqual([3]);
    expect(findModuleStats(B2, 'goblin guard 2', 'Room 21')[0]!.stats.ac).toBe(7);
    expect(findModuleStats(B2, 'hobgoblin 1')[0]!.stats.hd).toBe('1+1');
    expect(findModuleStats(B2, 'ogre')).toEqual([]);
  });

  it('registers from the module with fixed hit points, picking from a list by number', () => {
    const roll = jest.fn(() => 99);
    const reg = registration('fighter 2', { moduleText: B2 }, roll)!;
    expect(reg.op).toMatchObject({ kind: 'npc', set: { hp: { current: 12, max: 12 } }, stats: { ac: 4, as: 'F 2' } });
    const gob = registration('goblin 4', { moduleText: B2 }, roll)!;
    expect(gob.op).toMatchObject({ kind: 'monster', set: { hp: { current: 3, max: 3 } }, stats: { ac: 6, hd: '1-1', save: 'NM' } });
    expect(gob.op.add!.weapons).toEqual([{ name: 'attack', damage: '1d6', kind: 'melee' }]);
    expect(gob.summary).toMatch(/goblin 4 registered from the module .*AC 6, HD 1-1, hp 3$/);
    expect(roll).not.toHaveBeenCalled();
  });

  it('registers from the OSRIC entry, rolling hit points', () => {
    const monsters = JSON.parse(fs.readFileSync(path.join(RULES, 'monsters.json'), 'utf-8')) as { entries: ReferenceEntry[] };
    const goblin = monsters.entries.find((e) => e.name === 'Goblin')!;
    expect(referenceStats(goblin)).toMatchObject({ ac: 6, hd: '1-1', hpDice: '1d8-1', size: 'Small', alignment: 'Lawful evil', int0: false });
    const reg = registration('goblin 1', { monster: goblin }, () => 4)!;
    expect(reg.op).toMatchObject({ set: { hp: { current: 4, max: 4 } }, stats: { ac: 6, hd: '1-1', size: 'S', alignment: 'LE', tags: ['goblin'] } });
    expect(reg.summary).toMatch(/from the OSRIC entry for Goblin: AC 6, HD 1-1, hp 4 \(rolled 1d8-1\)/);
    expect(registration('nothing', {}, () => 1)).toBeUndefined();
  });
});
