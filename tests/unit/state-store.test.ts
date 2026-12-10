import { StateStore } from '../../src/rules/state-store';
import type { StateChange, TrackerDeclaration } from '../../src/rules/module';

const DECL: TrackerDeclaration = {
  kinds: ['pc', 'monster', 'clock'],
  counters: { hp: { min: -10, hasMax: true }, ticks: { hasMax: true } },
  texts: {},
  lists: {
    conditions: {},
    weapons: { item: { name: 'weapon name', damage: 'e.g. 1d8/1d12', count: 'ammunition' } },
  },
  stats: { ac: 'armour class', hd: 'hit dice' },
};

describe('StateStore', () => {
  it('sets, adjusts and clamps counters', () => {
    const s = new StateStore(DECL);
    s.apply({ name: 'Hilde Brannoc', kind: 'pc', set: { hp: { current: 8, max: 8 } } });
    s.apply({ name: 'Hilde Brannoc', adjust: { hp: -20 } });
    expect(s.find('Hilde Brannoc').entity!.counters.hp).toEqual({ current: -10, max: 8 });
    s.apply({ name: 'Hilde Brannoc', adjust: { hp: 30 } });
    expect(s.find('Hilde Brannoc').entity!.counters.hp).toEqual({ current: 8, max: 8 });
  });

  it('finds an entity by alias or a unique first word, never by guessing', () => {
    const s = new StateStore(DECL);
    s.apply({ name: 'Hilde Brannoc', aliases: ['Hilde'] });
    s.apply({ name: 'Brother Oswin' });
    s.apply({ name: 'goblin 1' });
    s.apply({ name: 'goblin 2' });
    expect(s.find('hilde').entity!.name).toBe('Hilde Brannoc');
    expect(s.find('Brother').entity!.name).toBe('Brother Oswin');
    expect(s.find('goblin').error).toContain('could be goblin 1, goblin 2');
    expect(s.find('ogre').error).toContain('No tracked entity named "ogre"');
  });

  it('updates the existing entity through a short name instead of creating a new one', () => {
    const s = new StateStore(DECL);
    s.apply({ name: 'Hilde Brannoc', set: { hp: { current: 8, max: 8 } } });
    s.apply({ name: 'Hilde', adjust: { hp: -5 } });
    expect(s.size).toBe(1);
    expect(s.find('Hilde').entity!.counters.hp!.current).toBe(3);
  });

  it('refuses an ambiguous short name rather than creating a new entity', () => {
    const s = new StateStore(DECL);
    s.apply({ name: 'goblin 1' });
    s.apply({ name: 'goblin 2' });
    const r = s.apply({ name: 'goblin', adjust: { hp: -1 } });
    expect(r.warnings[0]).toContain('could be');
    expect(s.size).toBe(2);
  });

  it('adds and removes list items, merging structured items by name', () => {
    const s = new StateStore(DECL);
    s.apply({
      name: 'Lance',
      add: { weapons: [{ name: 'long bow', damage: '1d6/1d6', count: 24 }], conditions: ['prone', 'Prone'] },
    });
    s.apply({ name: 'Lance', add: { weapons: [{ name: 'Long Bow', count: 22 }] }, remove: { conditions: ['PRONE'] } });
    const e = s.find('Lance').entity!;
    expect(e.lists.weapons).toEqual([{ name: 'Long Bow', damage: '1d6/1d6', count: 22 }]);
    expect(e.lists.conditions).toEqual([]);
  });

  it('warns about fields the declaration does not have', () => {
    const s = new StateStore(DECL);
    const r = s.apply({ name: 'x', set: { stress: 2 }, stats: { thac0: 19 } });
    expect(r.warnings.join(' ')).toMatch(/cannot set "stress".*counters: hp, ticks/);
    expect(r.warnings.join(' ')).toContain('unknown stat "thac0"');
  });

  it('runs the rule hook once per change, and hook edits do not re-run it', () => {
    const seen: string[] = [];
    const hook = (c: StateChange, store: StateStore) => {
      seen.push(`${c.kind}:${c.field}`);
      const hp = c.entity.counters.hp;
      if (c.field === 'hp' && hp && hp.current <= 0) store.addItem(c.entity, 'conditions', 'unconscious');
    };
    const s = new StateStore(DECL, hook);
    s.apply({ name: 'Thomas', set: { hp: { current: 4, max: 4 } } });
    s.apply({ name: 'Thomas', adjust: { hp: -5 } });
    expect(s.find('Thomas').entity!.lists.conditions).toEqual(['unconscious']);
    expect(seen).toEqual(['created:name', 'counter:hp', 'counter:hp']);
  });

  it('deletes an entity', () => {
    const s = new StateStore(DECL);
    s.apply({ name: 'goblin 1' });
    expect(s.apply({ name: 'goblin 1', delete: true }).deleted).toBe(true);
    expect(s.size).toBe(0);
  });

  it('round-trips through JSON', () => {
    const s = new StateStore(DECL);
    s.apply({ name: 'Clock: alarm', kind: 'clock', set: { ticks: { current: 2, max: 6 } }, notes: 'goblins rally' });
    const back = StateStore.fromJSON(JSON.parse(JSON.stringify(s.toJSON())), DECL);
    expect(back.format()).toBe(s.format());
    expect(back.format()).toBe('- Clock: alarm (clock): ticks 2/6 | goblins rally');
  });

  it("reads the first tracker's saved format", () => {
    const legacy = {
      thomas: { name: 'Thomas', hp: '-1/4', conditions: 'unconscious, bleeding', resources: 'Lay on Hands' },
    };
    const e = StateStore.fromJSON(legacy, DECL).find('Thomas').entity!;
    expect(e.counters.hp).toEqual({ current: -1, max: 4 });
    expect(e.lists.conditions).toEqual(['unconscious', 'bleeding']);
    expect(e.notes).toBe('resources: Lay on Hands');
  });
});
