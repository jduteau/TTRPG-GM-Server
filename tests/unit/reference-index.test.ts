import { ReferenceIndex } from '../../src/tools/reference-index';
import { parseMonsters, parseSpells } from '../../scripts/build-osric-reference';

const spells = new ReferenceIndex({
  kind: 'spells',
  source: 'test',
  generatedAt: '',
  entries: [
    { name: 'Sleep', category: 'magic-user', level: 1, text: 'SLEEP\nArcane enchantment, level 1' },
    { name: 'Magic Missile', category: 'magic-user', level: 1, text: 'MAGIC MISSILE' },
    { name: 'Cure Light Wounds', category: 'cleric', level: 1, text: 'CLW cleric' },
    { name: 'Cure Light Wounds', category: 'druid', level: 2, text: 'CLW druid' },
  ],
});

const monsters = new ReferenceIndex({
  kind: 'monsters',
  source: 'test',
  generatedAt: '',
  entries: [
    { name: 'Goblin', category: 'monster', text: 'GOBLIN\nFREQUENCY Uncommon' },
    { name: 'Ape', category: 'monster', text: 'APE\nGORILLA CARNIVOROUS GIANT\nFREQUENCY Rare' },
    { name: 'Gorilla', category: 'monster', parent: 'Ape', text: 'GORILLA\nGorillas are shy.' },
    { name: 'Golem', category: 'monster', text: 'GOLEM\nA golem is a magically created monster.' },
    { name: 'Clay Golem', category: 'monster', text: 'CLAY GOLEM\nFREQUENCY Very rare' },
    { name: 'Shaitan', aliases: ['Greater Devil'], category: 'monster', text: 'SHAITAN' },
  ],
});

const names = (r: ReturnType<ReferenceIndex['lookup']>) => r.matches.map((m) => `${m.name}/${m.category}`);

describe('ReferenceIndex.lookup', () => {
  it('finds a spell by exact name, ignoring case', () => {
    expect(names(spells.lookup('sleep'))).toEqual(['Sleep/magic-user']);
  });

  it('returns every class version of a spell, or only the requested class', () => {
    expect(names(spells.lookup('Cure Light Wounds'))).toEqual(['Cure Light Wounds/cleric', 'Cure Light Wounds/druid']);
    expect(names(spells.lookup('cure light wounds', 'druid'))).toEqual(['Cure Light Wounds/druid']);
  });

  it('tolerates a one-letter typo', () => {
    expect(names(spells.lookup('magic missle'))).toEqual(['Magic Missile/magic-user']);
  });

  it('matches plurals and aliases', () => {
    expect(names(monsters.lookup('goblins'))).toEqual(['Goblin/monster']);
    expect(names(monsters.lookup('greater devil'))).toEqual(['Shaitan/monster']);
  });

  it('includes the parent entry that holds a variant stat block', () => {
    expect(names(monsters.lookup('gorilla'))).toEqual(['Gorilla/monster', 'Ape/monster']);
  });

  it('lists family members as related', () => {
    const r = monsters.lookup('golem');
    expect(names(r)).toEqual(['Golem/monster']);
    expect(r.related).toEqual(['Clay Golem']);
  });

  it('suggests names when nothing matches', () => {
    const r = monsters.lookup('beholder');
    expect(r.matches).toEqual([]);
    expect(r.note).toContain('No monster named "beholder"');
  });
});

describe('build-osric-reference parsers', () => {
  it('splits spells by class section and reads the level from the school line', () => {
    const text = [
      '1.8.2. CLERIC SPELLS BY LEVEL',
      '| table | rows |',
      '1.8.2.1. FIRST LEVEL CLERIC',
      'BLESS',
      'Divine transmutation, level 1',
      'RANGE 60ft',
      'Allies gain +1 to hit.',
      'SPELLS',
      '1.8.5. MAGIC-USER SPELLS BY LEVEL',
      '1.8.5.1. FIRST LEVEL',
      'SLEEP',
      'Arcane enchantment, level 1',
      'Creatures fall asleep.',
    ].join('\n');
    const { entries } = parseSpells(text);
    expect(entries.map((e) => [e.name, e.category, e.level])).toEqual([
      ['Bless', 'cleric', 1],
      ['Sleep', 'magic-user', 1],
    ]);
    expect(entries[0]!.text).toContain('Allies gain +1 to hit.');
    expect(entries[0]!.text).not.toContain('SPELLS');
    expect(entries[0]!.text).not.toContain('| table');
  });

  it('splits monsters on headings and keeps variant labels in their entry', () => {
    const text = [
      '2.10.2. MONSTER DESCRIPTION',
      'Intro text.',
      'MONSTERS',
      'A.',
      'APE',
      'GORILLA CARNIVOROUS GIANT',
      'FREQUENCY Rare Very rare Very rare',
      'HIT DICE 4 5 25',
      'GORILLA',
      'Gorillas are shy vegetarians who only fight when they are threatened.',
      'GOBLIN',
      'FREQUENCY Uncommon',
      'ARMOUR CLASS 6 [14]',
      'HIT DICE 1d8-1 hit points',
      'Goblins are small evil creatures.',
      '2.12.1. LOOT CLASSES',
    ].join('\n');
    const { entries } = parseMonsters(text);
    expect(entries.map((e) => [e.name, e.parent])).toEqual([
      ['Ape', undefined],
      ['Gorilla', 'Ape'],
      ['Goblin', undefined],
    ]);
    expect(entries[0]!.text).toContain('GORILLA CARNIVOROUS GIANT');
    expect(entries[2]!.summary).toBe('AC 6 [14], HD 1d8-1 hit points');
  });
});
