/**
 * OSRIC rules tables: to-hit and saving throw matrices, ability score modifiers,
 * weapons, and racial and class abilities. The data lives in data/rules/osricv3/*.json
 * and is checked against the GM Reference by tests/unit/osric-tables.test.ts; this file
 * only reads it.
 */
import * as fs from 'fs';
import * as path from 'path';

export type SaveCategory = 'aimed' | 'breath' | 'death' | 'petrification' | 'spells';
export const SAVE_CATEGORIES: SaveCategory[] = ['aimed', 'breath', 'death', 'petrification', 'spells'];

export const CLASSES = [
  'assassin',
  'cleric',
  'druid',
  'fighter',
  'illusionist',
  'magic-user',
  'monk',
  'paladin',
  'ranger',
  'thief',
] as const;
export type OsricClass = (typeof CLASSES)[number];

type LevelRange = [number, number | null];

export interface CombatTablesJson {
  armourClasses: number[];
  saveCategories: SaveCategory[];
  toHit: Record<OsricClass, Array<{ levels: LevelRange; needs: number[] }>> & {
    monster: Array<{ hd: string; needs: number[] }>;
  };
  saves: Record<OsricClass, Array<{ levels: LevelRange; saves: number[] }>> & {
    monster: Array<{ hd: LevelRange; saves: number[] }>;
    'monster-int0': Array<{ hd: LevelRange; saves: number[] }>;
  };
  abilities: {
    strength: Array<{ min: number; max: number; toHit: number; damage: number }>;
    dexterity: Record<
      string,
      { surprise: number; missileToHit: number; acAdjustment: number; missileInitiative: number; agilitySave: number }
    >;
    wisdom: Record<string, { mentalSave: number }>;
  };
}

export interface Weapon {
  name: string;
  hands: string;
  /** [vs Small or Medium, vs Large or bigger] */
  damage: [string, string];
  /** Speed factor; launched missile weapons have none. */
  speed?: number;
  thrown?: { rate: number; range: number };
  setVsCharge?: boolean;
  aliases?: string[];
  /** Missile weapons: attacks per round, range increment in feet. */
  rate?: number;
  range?: number;
  ammunition?: string;
  /** Missile weapons: H (hurled, Strength adds to damage) or L (launched). */
  use?: 'H' | 'L';
  stones?: [string, string];
  weight?: number;
  cost?: string;
  space?: string;
  length?: string;
  damageType?: string;
  kind: 'melee' | 'missile';
}

interface WeaponsJson {
  melee: Omit<Weapon, 'kind'>[];
  missile: Omit<Weapon, 'kind'>[];
}

export interface RaceAbilities {
  toHitVs?: Array<{ bonus: number; targets: string[] }>;
  attackedBy?: Array<{ penalty: number; attackers: string[]; note?: string }>;
  weaponToHit?: Array<{ bonus: number; weapons: string[] }>;
  resist?: Record<string, number>;
  stalwart?: boolean;
}

export interface ClassAbilities {
  /** Attack every weak enemy in reach in segment 1 (fighter, paladin, ranger; 3.0 replaces Fighting the Unskilled). */
  heroicAssault?: { minLevel: number; targetMaxHpBelow: number; segment: number };
  /** Level-based extra melee attacks: 3/2 or 2/1, in segments 1 and 10. */
  attackCombination?: Array<{ levels: LevelRange; rate: '3/2' | '2/1' }>;
  /** A negative roll needed to hit adds that amount to damage. */
  mightyBlow?: { minLevel: number };
  protectionFromEvil?: { radius: number; evilAttackerToHit: number; saveBonusVsEvil: number };
  layOnHands?: { hpPerLevel: number; per: string };
  fellHanded?: { perLevel: number; targets: string; meleeOnly: boolean };
  backstab?: {
    toHit: number;
    multiplier: Array<{ levels: LevelRange; times: number }>;
  };
}

export interface ClassAbilitiesJson {
  races: Record<string, RaceAbilities>;
  creatureTypes?: { humanoid: string[]; giant: string[] };
  stalwart: { appliesTo: string[]; byConstitution: Array<{ con: [number, number]; bonus: number }> };
  classes: Record<OsricClass, ClassAbilities>;
}

export interface Armour {
  name: string;
  /** Descending AC when worn with nothing else. */
  ac: number;
  weight: number;
  movementCap: number | null;
  cost: string;
  aliases?: string[];
}

export interface Shield {
  size: 'small' | 'medium' | 'large';
  acBonus: number;
  blocksPerRound: number;
  weight: number;
  cost: string;
}

export interface ArmourJson {
  source: string;
  notes: string;
  armour: Armour[];
  shields: Shield[];
}

/** A worn item as written on a sheet: "chain mail +1", "medium +1". */
export interface Worn<T> {
  item: T;
  magic: number;
}

export interface HitDice {
  /** Whole dice; 0.5 for creatures with less than one die (1/2 HD, 1-4 hp). */
  dice: number;
  plus: number;
}

export class OsricTables {
  private readonly weaponsByName = new Map<string, Weapon>();

  constructor(
    readonly combat: CombatTablesJson,
    readonly weaponsJson: WeaponsJson,
    readonly abilities: ClassAbilitiesJson,
    readonly armourJson: ArmourJson,
  ) {
    const add = (w: Weapon) => {
      for (const n of OsricTables.weaponNames(w)) this.weaponsByName.set(n, w);
    };
    for (const w of weaponsJson.melee) add({ ...w, kind: 'melee' });
    for (const w of weaponsJson.missile) add({ ...w, kind: 'missile' });
  }

  static load(rulesDir: string): OsricTables {
    const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(rulesDir, file), 'utf-8')) as T;
    return new OsricTables(
      read<CombatTablesJson>('combat-tables.json'),
      read<WeaponsJson>('weapons.json'),
      read<ClassAbilitiesJson>('class-abilities.json'),
      read<ArmourJson>('armour.json'),
    );
  }

  // ── Classes and levels ─────────────────────────────────────────────────

  static normaliseClass(name: string): OsricClass | undefined {
    const key = name.toLowerCase().replace(/[^a-z]/g, '');
    if (key === 'mu' || key === 'magicuser' || key === 'mage' || key === 'wizard') return 'magic-user';
    return CLASSES.find((c) => c.replace('-', '') === key);
  }

  private static inRange(level: number, [lo, hi]: LevelRange): boolean {
    return level >= lo && (hi === null || level <= hi);
  }

  private static rowFor<T extends { levels: LevelRange }>(rows: T[], level: number, what: string): T {
    const row = rows.find((r) => OsricTables.inRange(level, r.levels));
    if (row) return row;
    // Below the first row (a 0-level cleric) uses the first row; above the last, the last.
    if (level < rows[0]!.levels[0]) return rows[0]!;
    const last = rows[rows.length - 1]!;
    if (last.levels[1] !== null && level > last.levels[1]) return last;
    throw new Error(`No ${what} row for level ${level}.`);
  }

  private acIndex(ac: number): number {
    const acs = this.combat.armourClasses;
    const clamped = Math.max(acs[0]!, Math.min(acs[acs.length - 1]!, Math.round(ac)));
    return acs.indexOf(clamped);
  }

  // ── To hit ─────────────────────────────────────────────────────────────

  /** The d20 roll a character of this class and level needs to hit `ac`, before modifiers. */
  toHitNeeded(cls: OsricClass, level: number, ac: number): number {
    const row = OsricTables.rowFor(this.combat.toHit[cls], level, `${cls} to-hit`);
    return row.needs[this.acIndex(ac)]!;
  }

  /** The monster to-hit row label for a creature's hit dice ("1-1", "2-3+", …). */
  monsterToHitRow(hd: HitDice): string {
    if (hd.dice < 1 || (hd.dice === 1 && hd.plus < -1)) return '<1-1';
    if (hd.dice === 1) return hd.plus === -1 ? '1-1' : hd.plus === 0 ? '1' : '1+';
    for (const { hd: label } of this.combat.toHit.monster) {
      const m = /^(\d+)(?:-(\d+))?\+?$/.exec(label);
      if (!m || Number(m[1]) < 2) continue;
      const lo = Number(m[1]);
      const hi = m[2] ? Number(m[2]) : Infinity;
      if (hd.dice >= lo && hd.dice <= hi) return label;
    }
    return this.combat.toHit.monster[this.combat.toHit.monster.length - 1]!.hd;
  }

  monsterToHitNeeded(hd: HitDice, ac: number): number {
    const label = this.monsterToHitRow(hd);
    const row = this.combat.toHit.monster.find((r) => r.hd === label)!;
    return row.needs[this.acIndex(ac)]!;
  }

  // ── Saving throws ──────────────────────────────────────────────────────

  saveNeeded(cls: OsricClass, level: number, category: SaveCategory): number {
    const row = OsricTables.rowFor(this.combat.saves[cls], level, `${cls} saving throw`);
    return row.saves[SAVE_CATEGORIES.indexOf(category)]!;
  }

  /**
   * Monster saves by hit dice. Each row is "up to" its number, so a plus counts as the
   * next die (1+1 saves as 2 HD, 2+1 as 3 HD); less than one die uses the "<1" row.
   */
  monsterSaveNeeded(hd: HitDice, category: SaveCategory, nonIntelligent = false): number {
    const rows = this.combat.saves[nonIntelligent ? 'monster-int0' : 'monster'];
    const dice = hd.dice < 1 ? 0 : Math.floor(hd.dice) + (hd.plus > 0 ? 1 : 0);
    const row = rows.find((r) => dice >= r.hd[0] && (r.hd[1] === null || dice <= r.hd[1])) ?? rows[rows.length - 1]!;
    return row.saves[SAVE_CATEGORIES.indexOf(category)]!;
  }

  // ── Ability scores ─────────────────────────────────────────────────────

  /** "18/79", "18", 17 → to-hit and damage adjustments. 18/00 is the same as 19. */
  strength(score: string | number): { toHit: number; damage: number } {
    const value = OsricTables.strengthValue(score);
    const rows = this.combat.abilities.strength;
    const row =
      rows.find((r) => value >= r.min && value <= r.max) ?? (value < rows[0]!.min ? rows[0]! : rows[rows.length - 1]!);
    return { toHit: row.toHit, damage: row.damage };
  }

  static strengthValue(score: string | number): number {
    if (typeof score === 'number') return score;
    const m = /^\s*(\d+)\s*(?:\/\s*(\d+))?\s*$/.exec(score);
    if (!m) throw new Error(`Cannot read strength "${score}".`);
    const base = Number(m[1]);
    if (!m[2]) return base;
    const pct = Number(m[2]);
    return pct === 0 || pct >= 100 ? 19 : base + pct / 100;
  }

  dexterity(score: number): CombatTablesJson['abilities']['dexterity'][string] {
    const s = Math.max(3, Math.min(19, Math.round(score)));
    return this.combat.abilities.dexterity[String(s)]!;
  }

  wisdomMentalSave(score: number): number {
    const s = Math.max(3, Math.min(19, Math.round(score)));
    return this.combat.abilities.wisdom[String(s)]!.mentalSave;
  }

  stalwartBonus(con: number): number {
    return this.abilities.stalwart.byConstitution.find((r) => con >= r.con[0] && con <= r.con[1])?.bonus ?? 0;
  }

  race(name: string): RaceAbilities | undefined {
    const key = name.toLowerCase().replace(/[\s_]+/g, '-');
    return this.abilities.races[key] ?? this.abilities.races[key.replace(/s$/, '')];
  }

  classAbilities(cls: OsricClass): ClassAbilities {
    return this.abilities.classes[cls] ?? {};
  }

  // ── Weapons ────────────────────────────────────────────────────────────

  /** "Sword, long" is also found as "long sword" and "longsword". */
  static weaponNames(w: { name: string; aliases?: string[] }): string[] {
    const names = [w.name, ...(w.aliases ?? [])];
    const m = /^([^,]+),\s*(.+)$/.exec(w.name);
    if (m) {
      for (const variant of m[2]!.split('/')) {
        names.push(`${variant} ${m[1]}`, `${variant}${m[1]}`);
      }
    }
    return names.map(OsricTables.weaponKey);
  }

  static weaponKey(name: string): string {
    return name.toLowerCase().replace(/[^a-z]/g, '');
  }

  weapon(name: string): Weapon | undefined {
    return this.weaponsByName.get(OsricTables.weaponKey(name));
  }

  get weapons(): Weapon[] {
    return [...new Set(this.weaponsByName.values())];
  }

  /**
   * Whether a creature is of a type, from its tags or name: "goblin guard" is a goblin
   * and a humanoid; "hill giant" is a giant. Whole words only, so a hobgoblin is not a goblin.
   */
  isA(creature: { tags: string[]; name?: string }, kind: string): boolean {
    const words = [...creature.tags, creature.name ?? ''].map((t) => ` ${t.toLowerCase().replace(/\s*#?\d+$/, '')} `);
    const has = (x: string) => {
      const k = x.toLowerCase();
      return words.some((w) => w.includes(` ${k} `) || w.includes(` ${k}s `) || w.includes(` ${k}es `));
    };
    if (has(kind)) return true;
    const types = this.abilities.creatureTypes as Record<string, string[]> | undefined;
    return (types?.[kind] ?? []).some(has);
  }

  // ── Armour ─────────────────────────────────────────────────────────────

  private static splitMagic(text: string): { base: string; magic: number } {
    const m = /^(.*?)\s*([+-]\d+)\s*$/.exec(text.trim());
    return m ? { base: m[1]!, magic: Number(m[2]) } : { base: text.trim(), magic: 0 };
  }

  /** "chain mail +1" → chain mail with a +1 bonus. Empty or "none" is no armour. */
  armour(text: string | undefined): Worn<Armour> | undefined {
    const { base, magic } = OsricTables.splitMagic(text || 'none');
    const key = OsricTables.weaponKey(base.replace(/\barmou?r\b/i, '')) || 'none';
    const item = this.armourJson.armour.find((a) =>
      [a.name, ...(a.aliases ?? [])].some((n) => OsricTables.weaponKey(n.replace(/\barmou?r\b/i, '')) === key),
    );
    return item ? { item, magic } : undefined;
  }

  /** "medium", "large shield +1"; null for none; undefined when unknown. */
  shield(text: string | undefined): Worn<Shield> | null | undefined {
    const { base, magic } = OsricTables.splitMagic(text || 'none');
    const key = base.toLowerCase().replace(/\bshield\b|,/g, '').trim();
    if (!key || key === 'none' || key === 'no') return null;
    const item = this.armourJson.shields.find((s) => s.size === key);
    return item ? { item, magic } : undefined;
  }
}

/**
 * Reads hit dice as written in monster entries and module stat lines: "1-1", "1+1",
 * "3+3", "4", "1/2", "½", "2d8+2", "HD 1", "1-4 hp".
 */
export function parseHitDice(text: string): HitDice | undefined {
  let t = text.toLowerCase().replace(/hd|hit dice/g, '').trim();
  // Hit points rolled on d8s are hit dice ("1d8-1 hit points" is HD 1-1); any other
  // hit-point roll or range ("1d4 hp", "1-4 hp") is less than one die.
  if (/\bhp\b|hit points?/.test(t)) {
    const d8 = /^(\d+)d8\s*([+-]\s*\d+)?\s*(?:hp|hit points?)$/.exec(t);
    if (!d8) return { dice: 0.5, plus: 0 };
    t = `${d8[1]}${(d8[2] ?? '').replace(/\s+/g, '')}`;
  }
  if (/^(1\/2|½)$/.test(t)) return { dice: 0.5, plus: 0 };
  const m = /^(\d+)(?:d8)?\s*(?:([+-])\s*(\d+))?\+?$/.exec(t.replace(/\s+/g, ''));
  if (!m) return undefined;
  const plus = m[2] ? (m[2] === '-' ? -1 : 1) * Number(m[3]) : t.endsWith('+') ? 1 : 0;
  return { dice: Number(m[1]), plus };
}
