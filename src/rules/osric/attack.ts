/**
 * resolve_attack: a whole round of OSRIC attacks in one call. The GM says who attacks
 * whom, in which segment, and any situation (rear, cover, backstab). The code works out
 * how many attacks each attacker gets (Heroic Assault, Melee Attack Combination, rate of
 * fire, a monster's natural attacks), orders them by segment and weapon speed, looks up
 * the to-hit tables, adds every modifier it knows, rolls, and applies the damage to the
 * tracker. See docs/rules-calculator-design.md.
 */
import type { RulesContext, RulesTool } from '../module';
import type { StateStore, TrackedEntity } from '../state-store';
import { Combatant, TrackedWeapon, combatant, normaliseWeapon, splitWeaponBonus } from './combatants';
import { baseName, registration } from './stat-lines';
import { HitDice, OsricClass, OsricTables, Weapon } from './tables';

// ── Input ────────────────────────────────────────────────────────────────────

export interface Modifier {
  value: number;
  reason: string;
}

export interface AttackInput {
  attacker: string;
  /** A name, or { randomFrom: [...] } for a random target (missiles into a melee). */
  target: string | { randomFrom: string[] };
  /** Everyone the attacker can reach: extra attacks and Heroic Assault spread over them. */
  targets?: string[];
  /** A weapon the attacker carries, or one used for this attack only. */
  weapon?: string | TrackedWeapon;
  segment?: number;
  situation?: string[];
  modifiers?: Modifier[];
  /** Missiles: distance to the target in feet, for range penalties. */
  distance?: number;
  /** Against a held, magically sleeping or unconscious target: maximum damage. */
  maxDamage?: boolean;
}

export interface ResolveAttackInput {
  round: number;
  attacks: AttackInput[];
}

export const SITUATIONS: Record<string, string> = {
  rear: 'attack from directly behind: +2, target loses shield and DEX',
  flank: 'from the side away from the shield: target loses shield',
  charge: 'attacker charged this round: +2',
  fleeing_target: 'target is fleeing from melee: +4 (does not use up an attack)',
  thrown: 'a melee-or-thrown weapon is thrown',
  cover_25: '-2', cover_50: '-4', cover_75: '-7', cover_90: '-10',
  concealed_25: '-1', concealed_50: '-2', concealed_75: '-3', concealed_100: '-4',
  invisible_target: '-4',
  two_weapon_main: '-2 plus DEX missile adjustment, never a bonus',
  two_weapon_off: '-4 plus DEX missile adjustment, never a bonus (dagger or hand axe)',
  backstab: 'thief or assassin behind an unaware target: +4 instead of +2, damage dice multiplied',
  set_vs_charge: 'spear, javelin, lance, pole arm or trident set against a charge: double damage',
  lance_charge: 'mounted charge with a lance: weapon damage doubled, bonuses not',
  heroic_assault: 'fighter, paladin or ranger (2nd+): one attack on each weak enemy in reach, up to level, in segment 1',
  paladin_aura: "target is within 10' of a paladin: evil attackers -2",
};

const COVER: Record<string, number> = { cover_25: -2, cover_50: -4, cover_75: -7, cover_90: -10 };
const CONCEALED: Record<string, number> = { concealed_25: -1, concealed_50: -2, concealed_75: -3, concealed_100: -4 };

// ── Round memory: attacks made and shield blocks used ────────────────────────

interface RoundMemory {
  round: number;
  attacks: Map<string, number>;
  shieldBlocks: Map<string, number>;
  /** Round each heavy crossbow last fired (by attacker). */
  lastFired: Map<string, number>;
}

const MEMORY = new WeakMap<StateStore, RoundMemory>();

function memoryFor(state: StateStore, round: number): RoundMemory {
  let m = MEMORY.get(state);
  if (!m) {
    m = { round, attacks: new Map(), shieldBlocks: new Map(), lastFired: new Map() };
    MEMORY.set(state, m);
  }
  if (m.round !== round) {
    m.round = round;
    m.attacks.clear();
    m.shieldBlocks.clear();
  }
  return m;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const signed = (n: number) => (n >= 0 ? `+${n}` : `−${-n}`);

function hasCondition(c: Combatant | TrackedEntity, re: RegExp): boolean {
  const list = 'conditions' in c && Array.isArray(c.conditions) ? c.conditions : ((c as TrackedEntity).lists?.conditions ?? []).map(String);
  return list.some((x) => re.test(String(x).toLowerCase()));
}

const DEAD = /\bdead\b/;
const OUT = /\b(unconscious|dead)\b/;
/** Helpless: hit automatically (held, magical sleep, unconscious). "asleep (normal)" is not. */
const HELPLESS = /\b(held|paraly[sz]ed|unconscious)\b|^(?!.*\b(normal|natural)\b).*\b(asleep|sleeping)\b/;
const NORMAL_SLEEP = /\b(asleep|sleeping)\b.*\b(normal|natural)\b|\b(normal|natural)\b.*\b(asleep|sleeping)\b/;
const CANT_ACT = /\b(dead|unconscious|held|paraly[sz]ed|asleep|sleeping|stunned)\b/;

function isEvil(alignment: string | undefined): boolean {
  if (!alignment) return false;
  return /evil/i.test(alignment) || /^[LNC]E$/i.test(alignment.trim());
}

/** Highest possible hit points from hit dice (for Heroic Assault: under 8). */
function maxHp(c: Combatant): number {
  if (c.hd) return c.hd.dice < 1 ? 4 : Math.floor(c.hd.dice) * 8 + c.hd.plus;
  if (c.classes.every((k) => k.level === 0)) return 6; // normal men
  return c.hp?.max ?? 99;
}

function rollValue(ctx: RulesContext, expression: string, reason: string, max: boolean): { value: number; text: string } {
  const expr = expression.split(/\s+or\s+/)[0]!.replace(/\s+/g, '');
  if (/^\d+$/.test(expr)) return { value: Number(expr), text: expr };
  const m = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(expr);
  if (max && m) {
    const value = Number(m[1] || 1) * Number(m[2]) + Number(m[3] ?? 0);
    return { value, text: `${expr} max ${value}` };
  }
  const r = ctx.dice.roll(expr.replace(/^d/i, '1d'), reason);
  return { value: r.total, text: `${expr} = ${r.total}` };
}

/** The damage column for the target's size: small and medium, or large. */
function damageFor(w: TrackedWeapon, size: 'S' | 'M' | 'L'): string | undefined {
  if (!w.damage) return undefined;
  const [sm, l] = w.damage.split('/');
  return size === 'L' ? (l ?? sm) : sm;
}

function bestToHit(tables: OsricTables, c: Combatant, ac: number): number {
  if (c.classes.length) return Math.min(...c.classes.map((k) => tables.toHitNeeded(k.cls, k.level, ac)));
  return tables.monsterToHitNeeded(c.hd as HitDice, ac);
}

function classLevel(c: Combatant, ...classes: OsricClass[]): number {
  return Math.max(0, ...c.classes.filter((k) => classes.includes(k.cls)).map((k) => k.level));
}

// ── Finding and registering combatants ───────────────────────────────────────

function monsterEntry(ctx: RulesContext, name: string) {
  const index = ctx.references.lookup_monster;
  if (!index) return undefined;
  const base = baseName(name);
  const words = base.split(' ');
  const tries = [base, ...words.slice().reverse()];
  for (const t of tries) {
    const m = index.lookup(t).matches[0];
    const n = m?.name.toLowerCase();
    if (m && n && (n === t || `${n}s` === t || n === `${t}s` || n.replace(/,.*$/, '') === t)) return m;
  }
  return undefined;
}

/**
 * The tracked entity for a name. An unknown name is registered from the module text or
 * the monster index, and the result says so; it's an error when neither knows it.
 */
export function findOrRegister(
  ctx: RulesContext,
  name: string,
  notes: string[],
): { entity?: TrackedEntity; error?: string } {
  const found = ctx.state.find(name);
  if (found.entity) return found;
  if (found.error?.includes('could be')) return found;
  const reg = registration(
    name,
    { moduleText: ctx.moduleText?.(), monster: monsterEntry(ctx, name) },
    (dice) => ctx.dice.roll(dice, `hit points for ${name}`).total,
  );
  if (!reg) {
    return {
      error:
        `${found.error ?? `"${name}" is not tracked.`} Its stats aren't in the module text or the monster ` +
        'index either; register it with update_party_state (stats ac and hd, hp, weapons).',
    };
  }
  const r = ctx.state.apply(reg.op);
  notes.push(reg.summary + '.');
  return r.entity ? { entity: r.entity } : { error: r.warnings.join(' ') };
}

// ── Weapons ──────────────────────────────────────────────────────────────────

const NATURAL = /^(attack|bite|claw|gore|sting|butt|kick|hoof|tail|slam|touch|hug|tusk)/i;

interface Wielded {
  weapon: TrackedWeapon;
  table?: Weapon;
  missile: boolean;
  /** Strength adds to damage: melee and hurled weapons. */
  strDamage: boolean;
  /** Missiles fired a round (bows 2, darts 3, heavy crossbow 0.5). */
  rate: number;
  range?: number;
}

function wield(
  tables: OsricTables,
  attacker: Combatant,
  entry: AttackInput,
  notes: string[],
): { wielded: Wielded[]; error?: string } {
  const carried = attacker.weapons;
  const situation = entry.situation ?? [];
  const thrownWanted = situation.includes('thrown') || (entry.distance !== undefined && entry.distance > 10);
  let chosen: TrackedWeapon[] = [];
  if (entry.weapon && typeof entry.weapon === 'object') {
    const w = normaliseWeapon(entry.weapon, tables, attacker.name, notes);
    if (!w) return { wielded: [], error: `${attacker.name}: the weapon needs a name and damage.` };
    chosen = [w];
  } else if (typeof entry.weapon === 'string' && entry.weapon.trim()) {
    const key = OsricTables.weaponKey(entry.weapon);
    const own = carried.find((w) => OsricTables.weaponKey(w.name) === key) ??
      carried.find((w) => OsricTables.weaponKey(splitWeaponBonus(w.name).base) === key);
    if (own) chosen = [own];
    else {
      const w = normaliseWeapon({ name: entry.weapon }, tables, attacker.name, notes);
      if (!w?.damage) return { wielded: [], error: `${attacker.name} has no "${entry.weapon}" and it isn't in the weapon table.` };
      notes.push(`${attacker.name} isn't carrying a ${entry.weapon}; used the weapon table's.`);
      chosen = [w];
    }
  } else if (carried.length) {
    const natural = carried.filter((w) => NATURAL.test(w.name));
    if (attacker.kind !== 'pc' && natural.length && natural.length === carried.length) chosen = natural;
    else {
      const pick = thrownWanted
        ? carried.find((w) => w.kind === 'missile' || w.kind === 'melee-or-thrown')
        : carried.find((w) => w.kind !== 'missile');
      chosen = [pick ?? carried[0]!];
    }
  } else {
    const fist = tables.weapon('fist or kick');
    if (!fist) return { wielded: [], error: `${attacker.name} has no weapons tracked.` };
    chosen = [{ name: 'fist', damage: fist.damage.join('/'), kind: 'melee', speed: fist.speed }];
  }

  const wielded = chosen.map<Wielded>((w) => {
    const table = tables.weapon(splitWeaponBonus(w.name).base);
    const missile = w.kind === 'missile' || (w.kind === 'melee-or-thrown' && thrownWanted);
    const hurled = missile && (table?.use === 'H' || !!table?.thrown || w.kind === 'melee-or-thrown');
    const rate = missile ? (table?.rate ?? table?.thrown?.rate ?? 1) : 1;
    const range = w.range ?? (missile ? (table?.range ?? table?.thrown?.range) : undefined);
    return { weapon: w, ...(table ? { table } : {}), missile, strDamage: !missile || hurled, rate, ...(range ? { range } : {}) };
  });
  return { wielded };
}

// ── Swings ───────────────────────────────────────────────────────────────────

interface Swing {
  entry: number;
  order: number;
  attacker: string;
  wielded: Wielded;
  segment: number;
  /** The GM's target; when it's down, the swing moves to a random living one in reach. */
  target?: string;
  pool: string[];
  heroic?: boolean;
  counted: boolean;
}

interface Down {
  segment: number;
  /** Speed factor of the weapon that did it; undefined for natural attacks and spells. */
  speed?: number;
}

/**
 * Resolves a round of attacks. Returns one line per attack (or skipped attack), plus
 * notes on registration and ignored abilities.
 */
export function resolveAttacks(input: ResolveAttackInput, ctx: RulesContext, tables: OsricTables): { results: string[] } {
  const out: string[] = [];
  const round = Number.isInteger(input.round) ? input.round : 1;
  const memory = memoryFor(ctx.state, round);
  const entries = Array.isArray(input.attacks) ? input.attacks : [];
  const swings: Swing[] = [];
  let lastSegment = 1;
  let order = 0;

  entries.forEach((entry, i) => {
    const notes: string[] = [];
    const segment = Number.isFinite(entry.segment) ? Math.max(1, Math.min(10, Math.round(entry.segment!))) : lastSegment;
    lastSegment = segment;
    const situation = entry.situation ?? [];
    for (const s of situation) if (!(s in SITUATIONS)) notes.push(`Unknown situation "${s}" ignored; known: ${Object.keys(SITUATIONS).join(', ')}.`);

    const a = findOrRegister(ctx, entry.attacker, notes);
    if (!a.entity) {
      out.push(...notes, `${entry.attacker}: ${a.error}`);
      return;
    }
    const built = combatant(a.entity, tables);
    if (!built.combatant) {
      out.push(...notes, built.error!);
      return;
    }
    const attacker = built.combatant;

    // The target: a name, or one rolled from a list.
    let target: string | undefined;
    if (typeof entry.target === 'string') target = entry.target;
    else if (entry.target && Array.isArray(entry.target.randomFrom) && entry.target.randomFrom.length) {
      const list = entry.target.randomFrom;
      const r = ctx.dice.roll(`1d${list.length}`, `${attacker.name}: random target from ${list.join(', ')}`);
      target = list[r.total - 1];
      notes.push(`${attacker.name}'s target rolled from ${list.join(', ')}: ${target}.`);
    }
    if (!target) {
      out.push(...notes, `${attacker.name}: no target given.`);
      return;
    }
    const pool = [...new Set([target, ...(entry.targets ?? [])])];

    const { wielded, error } = wield(tables, attacker, entry, notes);
    if (error) {
      out.push(...notes, error);
      return;
    }
    const fleeing = situation.includes('fleeing_target');
    const melee = !wielded[0]!.missile;

    // How many attacks, and when.
    const planned: Array<Omit<Swing, 'entry' | 'order' | 'attacker' | 'pool' | 'counted'>> = [];
    const fighterLevel = classLevel(attacker, 'fighter', 'paladin', 'ranger');
    const heroicLevel = Math.max(
      0,
      ...attacker.classes
        .filter((k) => (tables.classAbilities(k.cls).heroicAssault?.minLevel ?? 99) <= k.level)
        .map((k) => k.level),
    );
    if (situation.includes('heroic_assault') && !fleeing) {
      if (!heroicLevel || !melee) {
        notes.push(`heroic assault ignored: ${attacker.name} ${melee ? 'is not a 2nd-level or higher fighter, paladin or ranger' : 'is not using a melee weapon'}.`);
      } else {
        const weak: string[] = [];
        for (const name of pool) {
          const t = ctx.state.find(name).entity;
          const tc = t ? combatant(t, tables).combatant : undefined;
          if (tc && !hasCondition(tc, DEAD) && maxHp(tc) < 8) weak.push(t!.name);
        }
        if (weak.length === 0) notes.push(`heroic assault ignored: no target in reach has hit dice that can't reach 8 hp.`);
        for (const name of weak.slice(0, heroicLevel)) planned.push({ wielded: wielded[0]!, segment: 1, target: name, heroic: true });
      }
    }
    if (planned.length === 0) {
      if (fleeing) {
        planned.push({ wielded: wielded[0]!, segment, target });
      } else if (wielded.length > 1) {
        for (const w of wielded) planned.push({ wielded: w, segment, target });
      } else if (melee && fighterLevel) {
        const combo = attacker.classes
          .flatMap((k) => (tables.classAbilities(k.cls).attackCombination ?? []).filter((r) => k.level >= r.levels[0] && (r.levels[1] === null || k.level <= r.levels[1])))
          .map((r) => r.rate)
          .sort()
          .pop();
        if (combo === '2/1' || (combo === '3/2' && round % 2 === 1)) {
          planned.push({ wielded: wielded[0]!, segment: 1, target }, { wielded: wielded[0]!, segment: 10, target });
        } else {
          planned.push({ wielded: wielded[0]!, segment, target });
        }
      } else if (!melee) {
        const w = wielded[0]!;
        if (w.rate < 1) {
          const last = memory.lastFired.get(attacker.name);
          if (last !== undefined && round - last < Math.round(1 / w.rate) && last !== round) {
            out.push(...notes, `${attacker.name} is reloading the ${w.weapon.name} (fired in round ${last}); no attack this round.`);
            return;
          }
          memory.lastFired.set(attacker.name, round);
        }
        // A thrown weapon without a count is a single weapon: one throw.
        let shots = Math.max(1, Math.floor(w.rate));
        if (w.weapon.kind === 'melee-or-thrown' && typeof w.weapon.count !== 'number' && shots > 1) {
          shots = 1;
          notes.push(`${attacker.name} has one ${w.weapon.name} (no count tracked), so one throw.`);
        }
        for (let k = 0; k < shots; k++) planned.push({ wielded: w, segment, target });
      } else {
        planned.push({ wielded: wielded[0]!, segment, target });
      }
    }

    // Attacks already made this round, from an earlier call.
    let allowed = planned.length;
    if (!fleeing) {
      const used = memory.attacks.get(attacker.name) ?? 0;
      if (used >= allowed) {
        out.push(...notes, `${attacker.name} has already made ${used} of ${allowed} attack${allowed > 1 ? 's' : ''} in round ${round}.`);
        return;
      }
      allowed -= used;
      memory.attacks.set(attacker.name, used + allowed);
    }
    out.push(...notes);
    for (const p of planned.slice(planned.length - allowed)) {
      swings.push({ ...p, entry: i, order: order++, attacker: attacker.name, pool, counted: !fleeing });
    }
  });

  // Segment order; inside a segment, faster weapons first (natural attacks have no speed).
  swings.sort((x, y) => x.segment - y.segment || (x.wielded.weapon.speed ?? 0) - (y.wielded.weapon.speed ?? 0) || x.order - y.order);
  const down = new Map<string, Down>();
  for (const s of swings) out.push(...resolveSwing(s, entries[s.entry]!, round, memory, down, ctx, tables));
  return { results: out };
}

function resolveSwing(
  s: Swing,
  entry: AttackInput,
  round: number,
  memory: RoundMemory,
  down: Map<string, Down>,
  ctx: RulesContext,
  tables: OsricTables,
): string[] {
  const lines: string[] = [];
  const aEntity = ctx.state.find(s.attacker).entity;
  if (!aEntity) return [`${s.attacker} is no longer tracked; attack skipped.`];
  const attacker = combatant(aEntity, tables).combatant!;
  const w = s.wielded;
  const speed = w.weapon.speed;

  // An attacker taken down earlier loses the attack. In the same segment, only a
  // faster weapon gets in first; otherwise the blows are simultaneous.
  if (hasCondition(attacker, CANT_ACT)) {
    const d = down.get(attacker.name);
    const sameSegment = d && d.segment === s.segment;
    const beaten = sameSegment && d.speed !== undefined && speed !== undefined && d.speed < speed;
    if (!sameSegment || beaten) {
      const why = attacker.conditions.find((c) => CANT_ACT.test(c.toLowerCase())) ?? 'down';
      return [
        `${attacker.name} (${why}) loses the segment ${s.segment} attack` +
          (beaten ? ` — struck first by a faster weapon.` : d ? ` (down in segment ${d.segment}).` : '.'),
      ];
    }
  }

  // The target: the planned one, or the next living one in reach.
  const living = (name: string) => {
    const t = ctx.state.find(name).entity;
    return t && !hasCondition(t, DEAD) ? t : undefined;
  };
  let tEntity = s.target ? (ctx.state.find(s.target).entity ?? undefined) : undefined;
  const notes: string[] = [];
  if (s.target && !tEntity) {
    const r = findOrRegister(ctx, s.target, notes);
    if (!r.entity) return [...notes, `${attacker.name} → ${s.target}: ${r.error}`];
    tEntity = r.entity;
  }
  if (!tEntity || !living(tEntity.name)) {
    const others = s.pool.map(living).filter((t): t is TrackedEntity => !!t && t.name !== attacker.name);
    if (others.length === 0) {
      return [
        `${attacker.name}'s segment ${s.segment} attack is lost: no living target in reach` +
          (s.pool.length <= 1 ? ' (give everyone in reach as targets to let it move on).' : '.'),
      ];
    }
    const pick = others.length === 1 ? 0 : ctx.dice.roll(`1d${others.length}`, `${attacker.name}: next target`).total - 1;
    if (tEntity) notes.push(`${tEntity.name} is already down; ${attacker.name} turns on ${others[pick]!.name}.`);
    tEntity = others[pick]!;
  }
  const target = combatant(tEntity, tables).combatant;
  if (!target) return [`${attacker.name} → ${tEntity.name}: ${combatant(tEntity, tables).error}`];

  const situation = new Set(entry.situation ?? []);
  const mods: Modifier[] = [];
  const ignored: string[] = [];
  const add = (value: number, reason: string) => {
    if (value) mods.push({ value, reason });
  };

  // Abilities the GM declares, checked against the attacker.
  const thiefLevel = classLevel(attacker, 'thief', 'assassin');
  let backstab = 0;
  if (situation.has('backstab')) {
    if (!thiefLevel) ignored.push(`backstab ignored: ${attacker.name} is not a thief or assassin`);
    else if (w.missile) ignored.push('backstab ignored: melee weapons only');
    else {
      const cls = attacker.classes.find((k) => k.cls === 'thief' || k.cls === 'assassin')!;
      const rows = tables.classAbilities(cls.cls).backstab?.multiplier ?? [];
      backstab = rows.find((r) => cls.level >= r.levels[0] && (r.levels[1] === null || cls.level <= r.levels[1]))?.times ?? rows[rows.length - 1]?.times ?? 2;
    }
  }
  const rear = situation.has('rear') || backstab > 0;
  let setVsCharge = situation.has('set_vs_charge');
  if (setVsCharge && !w.table?.setVsCharge) {
    ignored.push(`set vs charge ignored: a ${w.weapon.name} can't be set against a charge`);
    setVsCharge = false;
  }
  let lance = situation.has('lance_charge');
  if (lance && OsricTables.weaponKey(w.table?.name ?? '') !== 'lance') {
    ignored.push(`lance charge ignored: ${w.weapon.name} is not a lance`);
    lance = false;
  }

  // Armour class for this attack.
  const helpless = hasCondition(target, HELPLESS);
  const noShieldOrDex = rear || hasCondition(target, /\b(prone|stunned)\b/) || hasCondition(target, NORMAL_SLEEP);
  let ac = target.ac;
  let acNote = '';
  if (noShieldOrDex) {
    ac = target.acRear ?? target.ac;
    if (ac !== target.ac) acNote = ' no shield or DEX';
  } else if (situation.has('flank')) {
    ac = target.acNoShield ?? target.ac;
    if (ac !== target.ac) acNote = ' no shield';
  } else if (target.shieldBlocks > 0) {
    const used = memory.shieldBlocks.get(target.name) ?? 0;
    if (used < target.shieldBlocks) memory.shieldBlocks.set(target.name, used + 1);
    else {
      ac = target.acNoShield ?? target.ac;
      acNote = ` shield already used ${used}×`;
    }
  }
  if (hasCondition(target, /\bblind(ed)?\b/)) {
    ac += 4;
    acNote += ' blinded';
  }
  const needed = bestToHit(tables, attacker, ac);

  // To-hit modifiers.
  if (!w.missile && attacker.str) add(tables.strength(attacker.str).toHit, 'Str');
  if (w.missile && attacker.dex !== undefined) add(tables.dexterity(attacker.dex).missileToHit, 'Dex');
  if (w.weapon.bonus) add(w.weapon.bonus, 'magic');
  const race = attacker.race ? tables.race(attacker.race) : undefined;
  for (const r of race?.toHitVs ?? []) {
    const kind = r.targets.find((t) => tables.isA(target, t));
    if (kind) add(r.bonus, `${attacker.race!.toLowerCase()} vs ${kind}`);
  }
  for (const r of race?.weaponToHit ?? []) {
    if (w.table && r.weapons.includes(w.table.name)) add(r.bonus, `${attacker.race!.toLowerCase()} ${w.table.name.toLowerCase()}`);
  }
  const targetRace = target.race ? tables.race(target.race) : undefined;
  for (const r of targetRace?.attackedBy ?? []) {
    const kind = r.attackers.find((t) => tables.isA(attacker, t));
    if (kind) add(r.penalty, `${kind} vs ${target.race!.toLowerCase()}`);
  }
  if (backstab) add(4, 'backstab');
  else if (rear) add(2, 'rear');
  if (situation.has('charge')) add(2, 'charge');
  if (situation.has('fleeing_target')) add(4, 'fleeing');
  for (const [k, v] of Object.entries(COVER)) if (situation.has(k)) add(v, k.replace('_', ' ') + '%');
  for (const [k, v] of Object.entries(CONCEALED)) if (situation.has(k)) add(v, k.replace('_', ' ') + '%');
  if (situation.has('invisible_target') || hasCondition(target, /\binvisible\b/)) add(-4, 'invisible');
  if (situation.has('two_weapon_main') || situation.has('two_weapon_off')) {
    const base = situation.has('two_weapon_off') ? -4 : -2;
    const dex = attacker.dex !== undefined ? tables.dexterity(attacker.dex).missileToHit : 0;
    add(Math.min(0, base + dex), situation.has('two_weapon_off') ? 'off hand' : 'two weapons');
  }
  if (hasCondition(target, /\b(prone|stunned)\b/) || hasCondition(target, NORMAL_SLEEP)) add(4, target.conditions.find((c) => /prone|stunned|asleep|sleeping/i.test(c))!.split(/[ (]/)[0]!);
  else if (hasCondition(target, /\bstaggered\b/)) add(2, 'staggered');
  if (hasCondition(attacker, /\bblind(ed)?\b/)) add(-4, 'blinded');
  const evilAttacker = isEvil(attacker.alignment);
  const pfe = target.classes.some((k) => k.cls === 'paladin' && tables.classAbilities('paladin').protectionFromEvil);
  if (evilAttacker && (pfe || situation.has('paladin_aura'))) add(tables.classAbilities('paladin').protectionFromEvil?.evilAttackerToHit ?? -2, 'Protection from Evil');
  if (w.missile && entry.distance !== undefined && w.range) {
    const increments = Math.ceil(entry.distance / w.range);
    if (increments > 5) {
      return [...notes, `${attacker.name} → ${target.name}: ${entry.distance}ft is beyond the ${w.weapon.name}'s reach (5 × ${w.range}ft). No attack.`];
    }
    add(-2 * (increments - 1), `range ${entry.distance}ft`);
  }
  for (const m of entry.modifiers ?? []) if (typeof m?.value === 'number') add(m.value, m.reason || 'GM');

  // Ammunition.
  if (w.missile && typeof w.weapon.count === 'number') {
    if (w.weapon.count <= 0) return [...notes, `${attacker.name} has no ammunition left for the ${w.weapon.name}.`];
  }

  // Roll.
  const modTotal = mods.reduce((n, m) => n + m.value, 0);
  const modText = mods.map((m) => ` ${signed(m.value)} ${m.reason}`).join('');
  const heading = `R${round} seg ${s.segment}: ${attacker.name} → ${target.name} (AC ${ac}${acNote}) with ${w.weapon.name}${s.heroic ? ' [heroic assault]' : ''}`;
  const house = ctx.campaign.houseRules ?? {};
  let hit: boolean;
  let rollText: string;
  if (helpless) {
    hit = true;
    rollText = `automatic hit (${target.conditions.find((c) => HELPLESS.test(c.toLowerCase()))})`;
  } else {
    const d20 = ctx.dice.roll('1d20', `${attacker.name} → ${target.name} to-hit (needs ${needed})`).total;
    const total = d20 + modTotal;
    hit = total >= needed;
    if (house.naturalTwentyHits && d20 === 20) hit = true;
    if (house.naturalOneMisses && d20 === 1) hit = false;
    rollText = `needs ${needed}. d20 ${d20}${modText} = ${total}`;
  }
  if (w.missile && typeof w.weapon.count === 'number') {
    w.weapon.count -= 1;
    ctx.state.apply({ name: attacker.name, add: { weapons: [{ name: w.weapon.name, count: w.weapon.count }] } });
  }
  if (!hit) {
    lines.push(...notes, `${heading}: ${rollText}. miss.${ignored.length ? ` (${ignored.join('; ')})` : ''}${ammoNote(w)}`);
    return lines;
  }

  // Damage.
  const expr = damageFor(w.weapon, target.size);
  if (!expr) return [...notes, `${heading}: ${rollText}. HIT, but ${w.weapon.name} has no damage recorded.`];
  const max = !!entry.maxDamage && helpless;
  const dmgRoll = rollValue(ctx, expr, `${attacker.name} → ${target.name} damage`, max);
  let weaponDamage = dmgRoll.value;
  const dmgParts: string[] = [dmgRoll.text];
  if (backstab) {
    weaponDamage *= backstab;
    dmgParts.push(`×${backstab} backstab = ${weaponDamage}`);
  }
  if (lance) {
    weaponDamage *= 2;
    dmgParts.push(`×2 lance = ${weaponDamage}`);
  }
  let damage = weaponDamage;
  let added = false;
  const plus = (v: number, why: string) => {
    if (!v) return;
    added = true;
    damage += v;
    dmgParts.push(`${signed(v)} ${why}`);
  };
  if (w.strDamage && attacker.str) plus(tables.strength(attacker.str).damage, 'Str');
  if (w.weapon.bonus) plus(w.weapon.bonus, 'magic');
  const rangerLevel = classLevel(attacker, 'ranger');
  if (rangerLevel && !w.missile && (tables.isA(target, 'humanoid') || tables.isA(target, 'giant'))) {
    if (isEvil(target.alignment)) plus(rangerLevel, 'fell handed');
    else if (!target.alignment) ignored.push(`fell handed not added: ${target.name}'s alignment isn't tracked`);
  }
  const mighty = attacker.classes.some((k) => (tables.classAbilities(k.cls).mightyBlow?.minLevel ?? 99) <= k.level);
  if (mighty && !helpless && needed - modTotal < 0) plus(modTotal - needed, 'mighty blow');
  if (setVsCharge) {
    damage *= 2;
    added = true;
    dmgParts.push(`×2 set vs charge`);
  }
  if (damage < 1) {
    damage = 1;
    added = true;
    dmgParts.push('(minimum 1)');
  }

  // Apply to the tracker. Any blow on an unconscious character kills.
  const before = tEntity.counters.hp;
  let outcome: string;
  if (!before) {
    outcome = `${target.name} has no hp tracked; ${damage} damage not recorded.`;
  } else {
    const wasOut = hasCondition(target, /\bunconscious\b/);
    if (wasOut && target.kind === 'pc') ctx.state.apply({ name: tEntity.name, set: { hp: -10 } });
    else ctx.state.apply({ name: tEntity.name, adjust: { hp: -damage } });
    const after = ctx.state.find(tEntity.name).entity!;
    const hp = after.counters.hp!;
    const cond = (after.lists.conditions ?? []).map(String).find((c) => OUT.test(c));
    outcome = `${target.name} ${before.current}${before.max !== undefined ? `/${before.max}` : ''} → ${hp.current}${cond ? `: ${cond.toUpperCase()}.` : '.'}`;
    if (wasOut && target.kind === 'pc') outcome += ' (a blow on an unconscious character kills)';
    if (cond && !down.has(after.name)) down.set(after.name, { segment: s.segment, ...(speed !== undefined ? { speed } : {}) });
  }
  const total = added ? `${dmgParts.join(' ')} = ${damage}` : dmgParts.join(' ');
  lines.push(
    ...notes,
    `${heading}: ${rollText}. HIT. ${total} damage. ${outcome}${ignored.length ? ` (${ignored.join('; ')})` : ''}${ammoNote(w)}`,
  );
  return lines;
}

function ammoNote(w: Wielded): string {
  if (!w.missile || typeof w.weapon.count !== 'number') return '';
  return w.weapon.count === 0 ? ` Out of ammunition for the ${w.weapon.name}.` : ` ${w.weapon.count} left.`;
}

// ── The tool ─────────────────────────────────────────────────────────────────

export function resolveAttackTool(tables: OsricTables): RulesTool {
  return {
    definition: {
      name: 'resolve_attack',
      description: [
        'Resolve a round of attacks by the OSRIC tables and apply the damage to the tracked state.',
        'Send the whole round in one call, every attack with its segment; the code sorts them by',
        'segment and weapon speed, skips attacks by anyone already down, works out extra attacks',
        '(Heroic Assault, Melee Attack Combination, rate of fire, monster natural attacks) and adds',
        'Str, Dex, magic, racial and class bonuses itself. One entry per attacker: it covers all of',
        "that attacker's attacks this round. Unregistered monsters are registered from the module",
        'text or the monster index. Narrate from the result lines; do not re-check the numbers.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          round: { type: 'number', description: 'Combat round number (1 for the first). Extra attacks depend on it.' },
          attacks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                attacker: { type: 'string' },
                target: {
                  description: "A name, or { randomFrom: ['Lance', 'Hilde'] } for a random target",
                  anyOf: [
                    { type: 'string' },
                    { type: 'object', properties: { randomFrom: { type: 'array', items: { type: 'string' } } }, required: ['randomFrom'] },
                  ],
                },
                targets: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Every enemy the attacker can reach. Extra attacks and heroic assault use these when the first target falls.',
                },
                weapon: {
                  description: "A weapon the attacker carries (default: their first melee weapon), or { name, damage, kind } for an improvised one",
                  anyOf: [
                    { type: 'string' },
                    { type: 'object', properties: { name: { type: 'string' }, damage: { type: 'string' }, kind: { type: 'string' } }, required: ['name'] },
                  ],
                },
                segment: { type: 'number', description: 'Segment 1-10 the attack happens in' },
                situation: { type: 'array', items: { type: 'string', enum: Object.keys(SITUATIONS) } },
                modifiers: {
                  type: 'array',
                  description: 'Anything not covered by situation or tracked conditions, e.g. { value: 1, reason: "Bless" }',
                  items: { type: 'object', properties: { value: { type: 'number' }, reason: { type: 'string' } }, required: ['value', 'reason'] },
                },
                distance: { type: 'number', description: 'Missiles: feet to the target (range penalties)' },
                maxDamage: { type: 'boolean', description: 'Against a held, magically sleeping or unconscious target: take maximum damage' },
              },
              required: ['attacker', 'target'],
            },
          },
        },
        required: ['round', 'attacks'],
      },
    },
    countsTowardLimit: false,
    parallelSafe: false,
    run(input: unknown, ctx: RulesContext) {
      return resolveAttacks((input ?? {}) as ResolveAttackInput, ctx, tables);
    },
  };
}
