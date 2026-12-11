/**
 * OSRIC combatants: PCs seeded from their wiki sheets, monsters and NPCs registered by
 * the GM (or automatically, see stat-lines.ts), and the view of a tracked entity that
 * resolve_attack and saving_throw work from.
 */
import type { PcSnapshot } from '../../types';
import type { EntityOp, TrackedEntity } from '../state-store';
import {
  Armour,
  HitDice,
  OsricClass,
  OsricTables,
  Shield,
  Worn,
  parseHitDice,
} from './tables';

// ── Weapons ──────────────────────────────────────────────────────────────────

export type WeaponKind = 'melee' | 'missile' | 'melee-or-thrown';

/** A weapon as tracked: copied from the sheet, or added during play. */
export interface TrackedWeapon {
  name: string;
  /** "1d8/1d12": against small and medium, then large. One value means both. */
  damage?: string;
  kind?: WeaponKind;
  /** Magical bonus to hit and damage. */
  bonus?: number;
  range?: number;
  /** Ammunition or throwing weapons left. */
  count?: number;
  speed?: number;
}

const WEAPON_KINDS: WeaponKind[] = ['melee', 'missile', 'melee-or-thrown'];

/** "long sword +1" → name "long sword", bonus 1. */
export function splitWeaponBonus(name: string): { base: string; bonus: number } {
  const m = /^(.*?)\s*([+-]\d+)\s*$/.exec(name.trim());
  return m ? { base: m[1]!, bonus: Number(m[2]) } : { base: name.trim(), bonus: 0 };
}

/**
 * A weapon from a sheet or the GM, with missing damage, kind and speed filled from the
 * weapon table. Problems (an unknown weapon with no damage, damage that differs from
 * the table) are added to `warnings`.
 */
export function normaliseWeapon(
  raw: unknown,
  tables: OsricTables,
  owner: string,
  warnings: string[],
): TrackedWeapon | undefined {
  const obj = typeof raw === 'string' ? { name: raw } : (raw as Record<string, unknown> | null);
  if (!obj || typeof obj.name !== 'string' || !obj.name.trim()) {
    warnings.push(`${owner}: a weapon has no name.`);
    return undefined;
  }
  const { base, bonus } = splitWeaponBonus(obj.name);
  const table = tables.weapon(base);
  const w: TrackedWeapon = { name: obj.name.trim() };
  const tableDamage = table ? table.damage.join('/') : undefined;
  if (typeof obj.damage === 'string' && obj.damage.trim()) {
    w.damage = obj.damage.replace(/\s+/g, '');
    if (tableDamage && !sameDamage(w.damage, tableDamage)) {
      warnings.push(
        `${owner}: ${w.name} damage is ${w.damage} on the sheet but ${tableDamage} in the weapon table` +
          ' (ability and magic bonuses are added by the calculator, not written into damage).',
      );
    }
  } else if (tableDamage) {
    w.damage = tableDamage;
  } else {
    warnings.push(`${owner}: ${w.name} is not in the weapon table and has no damage.`);
  }
  const kind = typeof obj.kind === 'string' ? (obj.kind as WeaponKind) : undefined;
  if (kind && WEAPON_KINDS.includes(kind)) w.kind = kind;
  else if (kind) warnings.push(`${owner}: ${w.name} kind "${kind}" should be one of ${WEAPON_KINDS.join(', ')}.`);
  if (!w.kind && table) w.kind = table.kind === 'missile' ? 'missile' : table.thrown ? 'melee-or-thrown' : 'melee';
  const sheetBonus = typeof obj.bonus === 'number' ? obj.bonus : undefined;
  if (sheetBonus !== undefined && bonus && sheetBonus !== bonus) {
    warnings.push(`${owner}: ${w.name} has bonus ${sheetBonus} but its name says ${bonus > 0 ? '+' : ''}${bonus}.`);
  }
  if (sheetBonus ?? bonus) w.bonus = sheetBonus ?? bonus;
  if (typeof obj.range === 'number') w.range = obj.range;
  if (typeof obj.count === 'number') w.count = obj.count;
  if (typeof obj.speed === 'number') w.speed = obj.speed;
  else if (table?.speed !== undefined) w.speed = table.speed;
  return w;
}

function sameDamage(a: string, b: string): boolean {
  const norm = (d: string) => d.toLowerCase().replace(/\s+/g, '').split('/');
  const [x, y] = [norm(a), norm(b)];
  return x[0] === y[0] && (x[1] ?? x[0]) === (y[1] ?? y[0]);
}

// ── Armour class ─────────────────────────────────────────────────────────────

export interface AcPart {
  label: string;
  value: number;
}

export interface AcParts {
  /** The base and each adjustment, in sheet-table order. */
  parts: AcPart[];
  total: number;
  /** Flank attacks, or an attacker the defender can't see: no shield. */
  noShield: number;
  /** Rear attacks: no shield and no DEX. */
  rear: number;
  shield?: Worn<Shield>;
  problems: string[];
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0';
}

/** AC from its parts: armour, shield, DEX and anything else (rings, bracers). */
export function acParts(
  tables: OsricTables,
  input: { armour?: unknown; shield?: unknown; dex?: number; other?: unknown },
): AcParts {
  const problems: string[] = [];
  const parts: AcPart[] = [];
  const armourText = typeof input.armour === 'string' ? input.armour : undefined;
  let armour: Worn<Armour> | undefined = tables.armour(armourText);
  if (!armour) {
    problems.push(`armour "${armourText}" is not in the armour table`);
    armour = tables.armour('none')!;
  }
  parts.push({ label: armour.item.name === 'None' ? 'No armour' : armour.item.name, value: armour.item.ac });
  if (armour.magic) parts.push({ label: `${armour.item.name} magic`, value: -armour.magic });

  const shieldText = typeof input.shield === 'string' ? input.shield : undefined;
  const shield = tables.shield(shieldText);
  if (shield === undefined) problems.push(`shield "${shieldText}" should be none, small, medium or large`);
  const shieldValue = shield ? -(shield.item.acBonus + shield.magic) : 0;
  if (shield) {
    const blocks = shield.item.blocksPerRound;
    parts.push({
      label: `${shield.item.size[0]!.toUpperCase()}${shield.item.size.slice(1)} shield${shield.magic ? ` +${shield.magic}` : ''} (blocks ${blocks} attack${blocks > 1 ? 's' : ''} a round)`,
      value: shieldValue,
    });
  }

  const dexValue = typeof input.dex === 'number' ? tables.dexterity(input.dex).acAdjustment : 0;
  if (typeof input.dex === 'number' && dexValue) parts.push({ label: `DEX ${input.dex}`, value: dexValue });

  let otherValue = 0;
  for (const o of Array.isArray(input.other) ? input.other : []) {
    const item = o as { name?: unknown; value?: unknown };
    if (typeof item?.name === 'string' && typeof item.value === 'number') {
      parts.push({ label: item.name, value: item.value });
      otherValue += item.value;
    } else {
      problems.push('each ac_other entry needs a name and a value, e.g. { name: ring of protection +1, value: -1 }');
    }
  }

  const base = armour.item.ac - armour.magic;
  const total = base + shieldValue + dexValue + otherValue;
  return {
    parts,
    total,
    noShield: total - shieldValue,
    rear: total - shieldValue - dexValue,
    ...(shield ? { shield } : {}),
    problems,
  };
}

/** The sheet's Armour Class table, for a sheet that doesn't have one yet. */
export function acTableMarkdown(ac: AcParts): string {
  const rows = ac.parts.map((p, i) => `| ${p.label} | ${i === 0 ? p.value : signed(p.value)} |`);
  return [
    '| | AC |',
    '|---|---|',
    ...rows,
    `| **Total** | **${ac.total}** |`,
    `| Rear attack (no shield, no DEX) | ${ac.rear} |`,
    `| Flank, or attacker unseen (no shield) | ${ac.noShield} |`,
  ].join('\n');
}

// ── Classes ──────────────────────────────────────────────────────────────────

export interface ClassLevel {
  cls: OsricClass;
  level: number;
}

/** "Fighter/Magic-User" with level "1/1" (or 1) → [fighter 1, magic-user 1]. */
export function parseClasses(cls: unknown, level: unknown): { classes: ClassLevel[]; problems: string[] } {
  const problems: string[] = [];
  const names = typeof cls === 'string' ? cls.split('/').map((s) => s.trim()).filter(Boolean) : [];
  const levels = String(level ?? '').split('/').map((s) => Number(s.trim()));
  const classes: ClassLevel[] = [];
  if (names.length === 0) problems.push('no class');
  names.forEach((name, i) => {
    const c = OsricTables.normaliseClass(name);
    const lv = levels[i] ?? levels[0];
    if (!c) problems.push(`class "${name}" is not an OSRIC class`);
    else if (lv === undefined || !Number.isInteger(lv) || lv < 0) problems.push(`level "${String(level)}" for ${name} is not a number`);
    else classes.push({ cls: c, level: lv });
  });
  return { classes, problems };
}

/** "F 2", "F2", "C 1", "LVL 0", "NM" (normal man) → class and level. */
export function parseFightsAs(text: string): ClassLevel | undefined {
  const t = text.trim().toUpperCase().replace(/\s+/g, ' ');
  if (t === 'NM' || /^(LVL|LEVEL) ?0$/.test(t) || t === 'NORMAL MAN') return { cls: 'fighter', level: 0 };
  const m = /^(F|C|T|M|MU|E|D|H|DW|HALFLING|ELF|DWARF|FIGHTER|CLERIC|THIEF|MAGIC-USER) ?(\d+)$/.exec(t);
  if (!m) return undefined;
  // Basic D&D's demi-human classes fight and save as fighters.
  const cls: Record<string, OsricClass> = {
    F: 'fighter', FIGHTER: 'fighter', E: 'fighter', ELF: 'fighter', D: 'fighter', DW: 'fighter', DWARF: 'fighter',
    H: 'fighter', HALFLING: 'fighter', C: 'cleric', CLERIC: 'cleric', T: 'thief', THIEF: 'thief',
    M: 'magic-user', MU: 'magic-user', 'MAGIC-USER': 'magic-user',
  };
  return { cls: cls[m[1]!]!, level: Number(m[2]) };
}

// ── Seeding ──────────────────────────────────────────────────────────────────

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

/** "18" with str_exceptional 79 → "18/79". */
function strength(fields: Record<string, unknown>): string | undefined {
  const str = num(fields.str);
  if (str === undefined) return typeof fields.str === 'string' ? fields.str : undefined;
  const ex = num(fields.str_exceptional);
  return str === 18 && ex !== undefined && ex > 0 ? `18/${String(ex).padStart(2, '0')}` : String(str);
}

/**
 * The tracker entry for a PC, from the sheet's frontmatter, and the problems the sheet
 * check finds: AC parts that don't add up to `ac`, unknown classes, weapons or armour.
 */
export function pcSeed(pc: PcSnapshot, tables: OsricTables): { op: EntityOp; problems: string[] } {
  const f = pc.fields;
  const problems: string[] = [];
  // The sheet's name ("Hilde Brannoc") over the page title, which comes from the file
  // name ("Hilde-Brannoc"); the title stays as an alias.
  const who = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : pc.name;
  const op: EntityOp = { name: who, kind: 'pc', stats: {}, set: {}, add: {} };
  const aliases = Array.isArray(f.aliases) ? f.aliases.filter((a): a is string => typeof a === 'string') : [];
  if (who !== pc.name) aliases.push(pc.name);
  if (aliases.length) op.aliases = aliases;

  const hpMax = num(f.hp_max);
  const hpCurrent = num(f.hp_current) ?? hpMax;
  if (hpCurrent === undefined) problems.push(`${who}: no hp_current or hp_max.`);
  else op.set!.hp = hpMax === undefined ? hpCurrent : { current: hpCurrent, max: hpMax };

  const { problems: classProblems } = parseClasses(f.class, f.level);
  problems.push(...classProblems.map((p) => `${who}: ${p}.`));
  const stats = op.stats!;
  if (typeof f.class === 'string') stats.class = f.class;
  if (f.level !== undefined) stats.level = String(f.level);
  if (typeof f.race === 'string') {
    stats.race = f.race;
    if (!tables.race(f.race)) problems.push(`${who}: race "${f.race}" is not an OSRIC race.`);
  }
  if (typeof f.alignment === 'string') stats.alignment = f.alignment;
  const str = strength(f);
  if (str) stats.str = str;
  for (const key of ['dex', 'con', 'wis', 'int'] as const) {
    const v = num(f[key]);
    if (v !== undefined) stats[key] = v;
  }
  stats.size = 'M';
  if (typeof f.armour === 'string') stats.armour = f.armour;
  if (typeof f.shield === 'string') stats.shield = f.shield;
  if (Array.isArray(f.ac_other) && f.ac_other.length) stats.ac_other = f.ac_other;

  const ac = acParts(tables, { armour: f.armour, shield: f.shield, dex: num(f.dex), other: f.ac_other });
  problems.push(...ac.problems.map((p) => `${who}: ${p}.`));
  const sheetAc = num(f.ac);
  if (sheetAc === undefined) {
    problems.push(`${who}: no ac on the sheet; using ${ac.total} from armour, shield and DEX.`);
    stats.ac = ac.total;
  } else {
    stats.ac = sheetAc;
    if (f.armour === undefined) {
      problems.push(`${who}: no armour or shield on the sheet, so flank and rear attacks can't adjust AC.`);
    } else if (sheetAc !== ac.total) {
      problems.push(
        `${who}: sheet AC is ${sheetAc}, but the parts come to ${ac.total} (` +
          ac.parts.map((p, i) => `${p.label} ${i === 0 ? p.value : signed(p.value)}`).join(', ') +
          '). The calculator uses the sheet AC for front attacks.',
      );
    }
  }

  const weapons: TrackedWeapon[] = [];
  for (const raw of Array.isArray(f.weapons) ? f.weapons : []) {
    const w = normaliseWeapon(raw, tables, who, problems);
    if (w) weapons.push(w);
  }
  if (!Array.isArray(f.weapons)) problems.push(`${who}: no weapons list on the sheet.`);
  if (weapons.length) op.add!.weapons = weapons;
  return { op, problems };
}

// ── Combatants ───────────────────────────────────────────────────────────────

export type Size = 'S' | 'M' | 'L';

/** Everything resolve_attack and saving_throw need about one side of an attack. */
export interface Combatant {
  entity: TrackedEntity;
  name: string;
  kind: 'pc' | 'monster' | 'npc';
  /** PCs, and NPCs with a class ("F 2"): to-hit and saves by class and level. */
  classes: ClassLevel[];
  /** Monsters: to-hit and saves by hit dice. */
  hd?: HitDice;
  /**
   * A monster that saves as a class (Basic D&D "Save F 1"). Level 0 ("Save NM") is a
   * normal man: the lowest monster save row.
   */
  savesAs?: ClassLevel;
  race?: string;
  str?: string;
  dex?: number;
  con?: number;
  wis?: number;
  ac: number;
  /** AC without the shield (flank, unseen) and without shield or DEX (rear). PCs only. */
  acNoShield?: number;
  acRear?: number;
  shieldBlocks: number;
  hp?: { current: number; max?: number };
  weapons: TrackedWeapon[];
  size: Size;
  alignment?: string;
  tags: string[];
  int0: boolean;
  conditions: string[];
}

function sizeOf(v: unknown): Size {
  const t = typeof v === 'string' ? v.trim().toUpperCase()[0] : undefined;
  // Huge and gargantuan creatures take large-creature damage.
  return t === 'S' || t === 'T' ? 'S' : t === 'L' || t === 'H' || t === 'G' ? 'L' : 'M';
}

/** The combat view of a tracked entity, or the reason it can't fight yet. */
export function combatant(entity: TrackedEntity, tables: OsricTables): { combatant?: Combatant; error?: string } {
  const s = entity.stats;
  const kind = entity.kind === 'pc' || entity.kind === 'npc' ? entity.kind : 'monster';
  const { classes } = parseClasses(s.class, s.level);
  const fightsAs = typeof s.as === 'string' ? parseFightsAs(s.as) : undefined;
  if (fightsAs && classes.length === 0) classes.push(fightsAs);
  const hd = typeof s.hd === 'string' || typeof s.hd === 'number' ? parseHitDice(String(s.hd)) : undefined;
  if (classes.length === 0 && !hd) {
    return {
      error:
        `${entity.name} has no class and level or hit dice. Register it with update_party_state, ` +
        'e.g. stats { "ac": 6, "hd": "1-1" } or { "ac": 4, "as": "F 2" }.',
    };
  }
  const ac = num(s.ac);
  if (ac === undefined) return { error: `${entity.name} has no AC. Set stats { "ac": n } with update_party_state.` };

  const c: Combatant = {
    entity,
    name: entity.name,
    kind,
    classes,
    ...(hd && classes.length === 0 ? { hd } : {}),
    ac,
    shieldBlocks: 0,
    weapons: ((entity.lists.weapons ?? []) as TrackedWeapon[]).filter((w) => w && typeof w.name === 'string'),
    size: sizeOf(s.size),
    tags: Array.isArray(s.tags) ? s.tags.map(String) : [],
    int0: s.int0 === true,
    conditions: (entity.lists.conditions ?? []).map(String),
  };
  const save = typeof s.save === 'string' ? parseFightsAs(s.save) : undefined;
  if (save) c.savesAs = save;
  if (typeof s.race === 'string') c.race = s.race;
  if (typeof s.str === 'string' || typeof s.str === 'number') c.str = String(s.str);
  for (const key of ['dex', 'con', 'wis'] as const) {
    const v = num(s[key]);
    if (v !== undefined) c[key] = v;
  }
  if (typeof s.alignment === 'string') c.alignment = s.alignment;
  const hp = entity.counters.hp;
  if (hp) c.hp = { ...hp };

  if (s.armour !== undefined || s.shield !== undefined) {
    const parts = acParts(tables, { armour: s.armour, shield: s.shield, dex: c.dex, other: s.ac_other });
    // The sheet's AC is the authority; flank and rear remove the same parts from it.
    const shieldValue = parts.total - parts.noShield;
    const dexValue = parts.noShield - parts.rear;
    c.acNoShield = ac - shieldValue;
    c.acRear = ac - shieldValue - dexValue;
    c.shieldBlocks = parts.shield?.item.blocksPerRound ?? 0;
  }
  return { combatant: c };
}
