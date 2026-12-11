/**
 * The OSRIC 3.0 rules module: what the tracker holds, the hit-point rules that run on
 * every change, seeding PCs from their wiki sheets, and the resolve_attack and
 * saving_throw tools (docs/rules-calculator-design.md).
 */
import type { PcSnapshot } from '../../types';
import { STANDARD_REFERENCES } from '../generic-tools';
import type { RulesModule, StateChange, TrackerDeclaration } from '../module';
import type { Counter, StateStore } from '../state-store';
import { resolveAttackTool } from './attack';
import { pcSeed } from './combatants';
import { savingThrowTool } from './saves';
import { useAbilityTool } from './abilities';
import { OsricTables } from './tables';

export const OSRIC_TRACKER: TrackerDeclaration = {
  kinds: ['pc', 'monster', 'npc'],
  counters: {
    hp: { description: 'Hit points; 0 to −9 is unconscious, −10 is dead (monsters die at 0)', min: -10, hasMax: true },
  },
  texts: {},
  lists: {
    weapons: {
      description: 'Weapons carried. Damage is filled in from the weapon table when left out.',
      item: {
        name: "e.g. 'long sword +1', 'spear'",
        damage: "vs small-or-medium/large, e.g. '1d8/1d12'",
        kind: 'melee | missile | melee-or-thrown',
        bonus: 'magical bonus, e.g. 1',
        range: 'range increment in feet (missile)',
        count: 'arrows, bolts or throwing weapons left',
      },
    },
    spells: { description: 'Spells still memorised' },
    conditions: { description: "e.g. 'unconscious', 'prone', 'blessed (+1, 6 rounds)'" },
    used: { description: "Limited abilities already used, e.g. 'lay on hands (until dawn)' (use_ability keeps this)" },
  },
  stats: {
    ac: 'armour class (descending)',
    hd: "monsters: hit dice, e.g. '1-1', '3+3'",
    as: "characters in module stat lines: class and level, e.g. 'F 2', 'C 1', 'LVL 0'",
    save: "Basic D&D 'Save' entry, e.g. 'NM', 'F 1'",
    size: 'S, M or L',
    alignment: "e.g. 'LE'",
    tags: "what the creature is, for racial and class bonuses: ['goblin'], ['giant']",
    int0: 'true for non-intelligent monsters (their own save table)',
    race: 'PCs: from the sheet', class: 'PCs: from the sheet', level: 'PCs: from the sheet',
    str: "PCs: e.g. '18/79'", dex: 'PCs', con: 'PCs', wis: 'PCs', int: 'PCs',
    armour: "PCs: e.g. 'chain mail +1'", shield: 'PCs: none, small, medium or large',
    ac_other: 'PCs: rings, bracers: [{ name, value }]',
  },
  hiddenStats: ['race', 'class', 'level', 'str', 'dex', 'con', 'wis', 'int', 'armour', 'shield', 'ac_other', 'size', 'alignment', 'tags', 'int0'],
};

/**
 * Hit points, by the book (Player Guide 1.6.6): a character at 0 to −9 is unconscious
 * and bleeding, at −10 dead. A monster or NPC at 0 is dead. Healing a character back
 * above 0 doesn't wake them: they stay in a coma for 1–6 turns, so the GM removes
 * "unconscious".
 */
export function hpRules(change: StateChange, state: StateStore): void {
  if (change.kind !== 'counter' || change.field !== 'hp') return;
  const e = change.entity;
  const hp = (change.after as Counter | undefined)?.current;
  if (typeof hp !== 'number') return;
  const before = (change.before as Counter | undefined)?.current;
  if (e.kind === 'pc') {
    if (hp <= -10) {
      state.removeItem(e, 'conditions', 'unconscious');
      state.addItem(e, 'conditions', 'dead');
    } else if (hp <= 0 && (before === undefined || before > 0 || !state.hasItem(e, 'conditions', 'unconscious'))) {
      if (!state.hasItem(e, 'conditions', 'dead')) state.addItem(e, 'conditions', 'unconscious');
    }
  } else if (hp <= 0) {
    state.addItem(e, 'conditions', 'dead');
  } else if (before !== undefined && before <= 0) {
    // A GM correction that brings a monster back.
    state.removeItem(e, 'conditions', 'dead');
  }
}

export const OSRIC_PROMPT_NOTES = `## Combat Tools (OSRIC)
- Use resolve_attack for every attack and saving_throw for every saving throw. They look up
  the tables, add every bonus they know (Str, Dex, magic, racial, ranger, paladin,
  heroic assault, extra attacks, backstab), roll, and apply damage to the tracked state.
  Use roll_dice only for initiative, surprise, morale, random choices and rulings outside
  the tables.
- Send a whole round in one resolve_attack call: one entry per attacker, each with its
  segment. The tool orders the attacks, applies weapon speed on ties and skips attacks by
  anyone already down, so you don't need to wait to see who survives. Make a second call
  only for things that depend on the results (morale after a death, a fleeing attack).
- Give the round number; extra attacks depend on it. List everyone in reach as targets
  when a fighter may make more than one attack.
- Name situations the rules know (rear, cover_50, backstab, charge, set_vs_charge,
  heroic_assault...) instead of computing their numbers; put anything else (Bless, spell
  effects) in modifiers. Record conditions such as prone, held or blinded with
  update_party_state; the tools read them.
- Monsters: register them with their module stats when the encounter starts (stats ac and
  hd, or as: 'F 2' for module characters; hp; weapons). Unregistered names are registered
  automatically from the module text or the monster index, and the result says so.
- Both tools apply damage and deaths to the tracked state themselves. Don't record that
  damage again with update_party_state (adjust would subtract it twice); use
  update_party_state for healing, spells used and other changes.
- Use use_ability for a paladin's Lay on Hands; it checks the once-a-day limit and heals.
  Call it with dawn: true when a new day begins.
- Narrate from the result lines. Don't re-check the numbers or repeat the rolls.`;

export function createOsricModule(rulesDir: string): RulesModule {
  const tables = OsricTables.load(rulesDir);
  return {
    id: 'osricv3',
    tracker: OSRIC_TRACKER,
    references: STANDARD_REFERENCES,
    onChange: hpRules,
    tools: () => [resolveAttackTool(tables), savingThrowTool(tables), useAbilityTool()],
    promptNotes: OSRIC_PROMPT_NOTES,
    seededOpening:
      'A new session is beginning. HP, AC and weapons are already recorded from the character ' +
      "sheets (see Tracked state). First record each PC's memorised spells and other limited " +
      'resources with update_party_state, from their sheets and the state page. Then greet the ' +
      'player and set the scene.',
    sheetFields(entity) {
      const hp = entity.counters.hp;
      return hp ? { hp_current: hp.current, ...(hp.max !== undefined ? { hp_max: hp.max } : {}) } : {};
    },
    seed(pcs: PcSnapshot[], state: StateStore): string[] {
      const problems: string[] = [];
      for (const pc of pcs) {
        const { op, problems: found } = pcSeed(pc, tables);
        problems.push(...found);
        const result = state.apply(op);
        problems.push(...result.warnings.map((w) => `${pc.name}: ${w}`));
      }
      return problems;
    },
  };
}

/** Tables for a rules directory, shared by the module's tools (next step). */
export { OsricTables };
