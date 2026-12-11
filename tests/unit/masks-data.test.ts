/** The Masks data files transcribed from the core book: shape and cross-references. */
import * as fs from 'fs';
import * as path from 'path';

const DIR = path.join(__dirname, '../../data/rules/masks');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf-8'));
const moves = read('moves.json').entries as Array<Record<string, any>>;
const playbooks = read('playbooks.json');

const LABELS = ['danger', 'freak', 'savior', 'superior', 'mundane'];
const ROLLS = [...LABELS, 'conditions', 'flat', 'mentor_embodies', 'mentor_denies', 'mask', null];
const byName = new Map(moves.map((m) => [m.name.toLowerCase(), m]));

describe('moves.json', () => {
  it('has unique names, a known roll and text for every move', () => {
    expect(byName.size).toBe(moves.length);
    for (const m of moves) {
      expect(ROLLS).toContain(m.roll);
      expect(m.text.length).toBeGreaterThan(20);
    }
  });

  it('covers every playbook in playbooks.json, plus the basic, adult, team and session moves', () => {
    const books = new Set(moves.map((m) => m.playbook));
    for (const p of playbooks.playbooks) expect(books).toContain(p.name);
    for (const kind of ['basic', 'adult', 'team', 'session']) expect(books).toContain(kind);
  });

  it('points every "uses" at a basic move, which carries the condition penalty', () => {
    for (const m of moves.filter((x) => x.uses)) {
      const base = byName.get(m.uses.toLowerCase());
      expect(base?.playbook).toBe('basic');
    }
  });

  it('matches the book on the basic moves’ Labels and condition penalties', () => {
    const basic = (n: string) => byName.get(n.toLowerCase())!;
    expect([basic('Directly engage a threat').roll, basic('Directly engage a threat').penalty]).toEqual(['danger', 'afraid']);
    expect([basic('Unleash your powers').roll, basic('Unleash your powers').penalty]).toEqual(['freak', 'hopeless']);
    expect([basic('Defend someone').roll, basic('Defend someone').penalty]).toEqual(['savior', 'insecure']);
    expect([basic('Assess the situation').roll, basic('Assess the situation').penalty]).toEqual(['superior', 'guilty']);
    expect([basic('Provoke someone').roll, basic('Provoke someone').penalty]).toEqual(['superior', 'guilty']);
    expect([basic('Comfort or support someone').roll, basic('Comfort or support someone').penalty]).toEqual(['mundane', 'angry']);
    expect([basic('Pierce the mask').roll, basic('Pierce the mask').penalty]).toEqual(['mundane', 'angry']);
    expect(basic('Take a powerful blow')).toMatchObject({ roll: 'conditions', inverted: true });
    expect(basic("Reject someone's Influence")).toMatchObject({ roll: 'flat', penalty: 'insecure' });
  });

  it('agrees with playbooks.json on which moves each condition penalises', () => {
    for (const [condition, { penalises }] of Object.entries<{ penalises: string[] }>(playbooks.conditions)) {
      for (const name of penalises) expect(byName.get(name.toLowerCase())?.penalty).toBe(condition);
    }
  });
});

describe('playbooks.json', () => {
  it('has the ten core playbooks with eight top advances each', () => {
    expect(playbooks.playbooks.map((p: { name: string }) => p.name)).toEqual([
      'Beacon', 'Bull', 'Delinquent', 'Doomed', 'Janus', 'Legacy', 'Nova', 'Outsider', 'Protégé', 'Transformed',
    ]);
    for (const p of playbooks.playbooks) {
      expect(p.advances).toHaveLength(8);
      for (const l of p.importantLabels) expect(LABELS).toContain(l);
    }
    expect(playbooks.labelRange).toEqual([-2, 3]);
    expect(playbooks.rollCap).toEqual([-3, 4]);
  });
});
