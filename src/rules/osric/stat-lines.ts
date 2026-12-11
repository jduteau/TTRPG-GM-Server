/**
 * Monster and NPC stats for registration: from the adventure module's text (canon,
 * with fixed hit points) or the OSRIC monster entry (hit points rolled).
 *
 * Module stat lines come in two formats, both read by one parser:
 *   Basic D&D (B2): "Wandering Goblins: 6 males (AC 6, HD 1-1, hp 3 each, #AT 1, D 1-6, MV (20'), Save NM, ML 7)"
 *                   "(AC 4, F 2, hp 17, 12, #AT 1, D 1-6, ML 8.)"
 *   AD&D (T1):      "(AC 7; HD 1 +1; HP: 5,4, 1 attack for 1-4 hit points of damage)"
 */
import type { ReferenceEntry } from '../../tools/reference-index';
import type { EntityOp } from '../state-store';
import type { TrackedWeapon } from './combatants';
import { parseFightsAs } from './combatants';
import { parseHitDice } from './tables';

export interface StatLine {
  ac: number;
  /** "1-1", "2+1": monsters. */
  hd?: string;
  /** "F 2", "C 1", "LVL 0": characters, who fight by class and level. */
  as?: string;
  /** Fixed hit points: one per creature in order, or one value for each ("hp 3 each"). */
  hp: number[];
  hpEach: boolean;
  attacks?: string;
  /** Damage as dice: "1d6", or "1d4/1d4" for two attacks. */
  damage?: string;
  move?: string;
  save?: string;
  morale?: number;
  /** The text the stats came from. */
  text: string;
}

const DIE_SIZES = [2, 3, 4, 6, 8, 10, 12, 20];

/** "1-6" → "1d6", "2-7" → "1d6+1", "2-8" → "2d4", "3-18" → "3d6"; dice pass through. */
export function rangeToDice(range: string): string | undefined {
  const t = range.trim().replace(/[–—]/g, '-');
  if (/^\d*d\d+([+-]\d+)?$/i.test(t)) return t.toLowerCase().replace(/^d/, '1d');
  const m = /^(\d+)-(\d+)$/.exec(t);
  if (!m) return undefined;
  const [lo, hi] = [Number(m[1]), Number(m[2])];
  if (lo === hi) return String(lo);
  for (let n = 1; n <= 6; n++) {
    for (const die of DIE_SIZES) {
      const k = lo - n;
      if (n * die + k === hi) return `${n}d${die}${k > 0 ? `+${k}` : k < 0 ? `${k}` : ''}`;
    }
  }
  return undefined;
}

/** "F2", "F 2" → "F 2"; "NM" stays. */
function spaced(code: string): string {
  return code.replace(/\s+/g, '').replace(/^([A-Z]+)(\d)/, '$1 $2');
}

/** Reads the inside of a stat-line parenthesis. Undefined when it isn't a stat line. */
export function parseStatLine(text: string): StatLine | undefined {
  const t = text.replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  const ac = /\bAC\s*(-?\d+)/.exec(t);
  if (!ac) return undefined;
  const hd = /\bHD\s*(½|1\/2|\d+\s*(?:[+-]\s*\d+)?\+?)/.exec(t);
  // "F 2" (Basic D&D) or "2nd level fighter" (AD&D).
  const code = /(?:^|[,;(]\s*)((?:F|C|T|M|MU|E|D|H|LVL)\s?\d+|NM)\b/.exec(t)?.[1];
  const nth = /\b(\d+)(?:st|nd|rd|th) level (fighter|cleric|thief|magic-user)/i.exec(t);
  const NTH: Record<string, string> = { fighter: 'F', cleric: 'C', thief: 'T', 'magic-user': 'M' };
  const as = code ?? (nth ? `${NTH[nth[2]!.toLowerCase()]} ${nth[1]}` : undefined);
  // "hp 3 each", "hp 17, 12", "HP: 5,4, 1 attack": numbers up to the next field. A
  // number followed by a word ("1 attack") starts the next field.
  const hp =
    /\b(?:hp|hit points)[:;]?\s*(\d[\d,\s]*?)(?=\s*,?\s*(?:each\b|[;#.)]|\d+\s+[a-z]|[A-Za-z]|$))(\s*each\b)?/i.exec(t) ??
    // AD&D: "7, 5, and 4 hit points"
    /(?:^|[,;]\s*)((?:\d+,?\s*)+(?:and\s+\d+\s*)?)(?:hit points|hp)\b(?! damage| of damage)/i.exec(t);
  if (!hd && !as && !hp) return undefined;
  const line: StatLine = {
    ac: Number(ac[1]),
    hp: hp ? hp[1]!.split(/,|\band\b/).map((n) => Number(n.trim())).filter((n) => Number.isFinite(n) && n > 0) : [],
    hpEach: !!hp && /each/i.test(hp[2] ?? ''),
    text: text.trim(),
  };
  if (hd) line.hd = hd[1]!.replace(/\s+/g, '').replace('½', '1/2');
  if (as && !hd) line.as = spaced(as);
  const at = /#AT\s*([^,;]+)/.exec(t);
  if (at) line.attacks = at[1]!.trim();
  const dmg =
    /\bD\s+(\d+-\d+(?:\/\d+-\d+)*)/.exec(t) ??
    /\b(?:for|does|doing)\s+(\d+-\d+(?:\/\d+-\d+)*)/.exec(t) ??
    /(\d+-\d+) (?:hit points|hp|h\.p\.) (?:of )?damage/.exec(t);
  if (dmg) {
    const dice = dmg[1]!.split('/').map(rangeToDice);
    if (dice.every(Boolean)) line.damage = dice.join('/');
  }
  const mv = /\bMV\s*([^,;]+?)(?=,|;|$)/.exec(t);
  if (mv) line.move = mv[1]!.trim();
  const save = /\bSave\s+([A-Z]+\s?\d*)/.exec(t);
  if (save) line.save = spaced(save[1]!);
  const ml = /\bML\s*(\d+)/.exec(t);
  if (ml) line.morale = Number(ml[1]);
  return line;
}

/** "goblin 4" → "goblin"; "Goblin Guard #2" → "goblin guard". */
export function baseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*#?\d+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The number at the end of a name ("goblin 4" → 4), for picking from "hp 17, 12". */
export function nameIndex(name: string): number | undefined {
  const m = /#?(\d+)\s*$/.exec(name.trim());
  return m ? Number(m[1]) : undefined;
}

function nameForms(base: string): string[] {
  const words = base.split(' ');
  const last = words[words.length - 1]!;
  const plural = /(s|x|ch|sh)$/.test(last) ? `${last}es` : /[^aeiou]y$/.test(last) ? `${last.slice(0, -1)}ies` : `${last}s`;
  const forms = new Set([base, [...words.slice(0, -1), plural].join(' ')]);
  // "orc guard" should also find stat lines that only say "orc" or "guard".
  if (words.length > 1) for (const w of words) if (w.length > 3) forms.add(w);
  return [...forms];
}

export interface ModuleStatMatch {
  stats: StatLine;
  /** About 100 characters of the text before the stat line, to show where it came from. */
  context: string;
}

/**
 * Stat lines in the module text that name a creature. A line names it when the
 * creature's name appears in the same paragraph shortly before the parenthesis
 * ("Wandering Goblins: 6 males (AC 6, ...)"). When `near` is given (an area name such
 * as "Room 17"), lines in a paragraph that mentions it come first.
 */
export function findModuleStats(moduleText: string, name: string, near?: string): ModuleStatMatch[] {
  const forms = nameForms(baseName(name));
  const nearKey = near?.toLowerCase().trim();
  const found: Array<ModuleStatMatch & { rank: number; at: number }> = [];
  const paragraphs = moduleText.split(/\n\s*\n|\n(?=\*\*)/);
  let offset = 0;
  for (const para of paragraphs) {
    // One level of nesting: "(AC 6, ..., MV (30'), ...)".
    const re = /\(((?:[^()]|\([^()]*\))*?\bAC\s*[-–]?\d(?:[^()]|\([^()]*\))*)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(para))) {
      const stats = parseStatLine(m[1]!);
      if (!stats) continue;
      // The words before this stat line, back to the previous one.
      const prev = para.lastIndexOf(')', m.index);
      const before = para.slice(Math.max(prev + 1, m.index - 160), m.index).toLowerCase();
      const own = m[1]!.toLowerCase().split(/\bac\b/)[0] ?? '';
      const lead = `${before} ${own}`;
      const hit = forms.findIndex((f) => new RegExp(`\\b${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lead));
      if (hit < 0) continue;
      const inArea = nearKey ? para.toLowerCase().includes(nearKey) : false;
      found.push({
        stats,
        context: para.slice(Math.max(0, m.index - 100), m.index).replace(/\s+/g, ' ').trim(),
        rank: (inArea ? 0 : 10) + hit,
        at: offset + m.index,
      });
    }
    offset += para.length + 2;
  }
  return found.sort((a, b) => a.rank - b.rank || a.at - b.at).map(({ stats, context }) => ({ stats, context }));
}

// ── OSRIC monster entries (monsters.json) ────────────────────────────────────

export interface ReferenceStats {
  ac?: number;
  hd?: string;
  /** Rolled hit points: "1d8-1" for HD 1-1, "1d4" for a 1-4 hp creature. */
  hpDice?: string;
  size?: string;
  alignment?: string;
  int0: boolean;
  damage?: string;
  move?: string;
}

function field(text: string, name: string): string | undefined {
  return new RegExp(`^${name} (.*)$`, 'm').exec(text)?.[1]?.trim();
}

/** Stats from an OSRIC monster entry's text ("ARMOUR CLASS 6 [14]", "HIT DICE 1d8-1 hit points"). */
export function referenceStats(entry: ReferenceEntry): ReferenceStats {
  const text = entry.text;
  const out: ReferenceStats = { int0: /^INTELLIGENCE Non-/m.test(text) };
  const ac = /^(-?\d+)/.exec((field(text, 'ARMOUR CLASS') ?? '').replace(/[–—]/g, '-'));
  if (ac) out.ac = Number(ac[1]);
  // The first value given: "1d8-1 hit points", "1+1", "3 (+1d4 hp)", "2 to 4".
  const hdText = (field(text, 'HIT DICE') ?? '').replace(/[–—]/g, '-');
  const rolled = /^(\d+)d(\d+)\s*([+-]\s*\d+)?\s*(?:hp|hit points)/i.exec(hdText);
  const plain = /^(\d+)\s*([+-]\s*\d+)?/.exec(hdText);
  const withPlus = (n: number, plus: number) => `${n}${plus > 0 ? `+${plus}` : plus < 0 ? plus : ''}`;
  if (rolled) {
    out.hpDice = `${rolled[1]}d${rolled[2]}${(rolled[3] ?? '').replace(/\s+/g, '')}`;
    const hd = parseHitDice(`${out.hpDice} hp`)!;
    out.hd = hd.dice < 1 ? '1/2' : withPlus(hd.dice, hd.plus);
  } else if (plain) {
    const hd = parseHitDice(plain[0].replace(/\s+/g, ''))!;
    out.hd = withPlus(hd.dice, hd.plus);
    out.hpDice = `${hd.dice}d8${hd.plus > 0 ? `+${hd.plus}` : hd.plus < 0 ? hd.plus : ''}`;
  }
  const size = field(text, 'SIZE');
  if (size) out.size = size.split(/\s/)[0];
  const alignment = field(text, 'ALIGNMENT');
  if (alignment) out.alignment = alignment.replace(/\s+(Neutral|Lawful|Chaotic).*$/, '');
  const attacks = field(text, 'MELEE ATTACKS');
  const dmg = attacks ? [...attacks.matchAll(/\((\d*d\d+(?:[+-]\d+)?)/g)].map((m) => m[1]!) : [];
  if (dmg.length) out.damage = dmg.join('/');
  else if (attacks && /^\d*d\d+/.test(attacks)) out.damage = /^(\d*d\d+(?:[+-]\d+)?)/.exec(attacks)![1];
  const move = field(text, 'MOVE');
  if (move) out.move = move;
  return out;
}

// ── Registration ─────────────────────────────────────────────────────────────

const ALIGNMENTS: Record<string, string> = {
  'lawful good': 'LG', 'lawful neutral': 'LN', 'lawful evil': 'LE',
  'neutral good': 'NG', neutral: 'N', 'neutral evil': 'NE', 'true neutral': 'N',
  'chaotic good': 'CG', 'chaotic neutral': 'CN', 'chaotic evil': 'CE',
};

export interface Registration {
  op: EntityOp;
  /** "goblin 4 registered from the module: AC 6, HD 1-1, hp 3". */
  summary: string;
}

/**
 * The update that registers a monster or NPC that an attack or save named but nobody
 * registered: stats from the module text first (fixed hit points), then the OSRIC
 * entry (hit points rolled with `rollHp`). Undefined when neither knows the name.
 */
export function registration(
  name: string,
  sources: { moduleText?: string; near?: string; monster?: ReferenceEntry },
  rollHp: (dice: string) => number,
): Registration | undefined {
  const fromModule = sources.moduleText ? findModuleStats(sources.moduleText, name, sources.near)[0] : undefined;
  const ref = sources.monster ? referenceStats(sources.monster) : undefined;
  if (!fromModule && (ref?.ac === undefined || !ref.hd)) return undefined;

  const stats: Record<string, unknown> = {};
  const op: EntityOp = { name, kind: 'monster', stats, set: {} };
  let hpNote = '';
  if (fromModule) {
    const s = fromModule.stats;
    stats.ac = s.ac;
    if (s.hd) stats.hd = s.hd;
    if (s.as) {
      stats.as = s.as;
      op.kind = 'npc';
    }
    if (s.save) stats.save = s.save;
    const index = nameIndex(name);
    let hp: number | undefined;
    if (s.hp.length) hp = s.hpEach || s.hp.length === 1 ? s.hp[0] : s.hp[((index ?? 1) - 1) % s.hp.length];
    if (hp === undefined) {
      const hd = s.hd ? parseHitDice(s.hd) : undefined;
      const dice = hd ? `${Math.max(1, Math.floor(hd.dice))}d8${hd.plus ? (hd.plus > 0 ? '+' : '') + hd.plus : ''}` : ref?.hpDice;
      if (dice) {
        hp = Math.max(1, rollHp(dice));
        hpNote = ` (rolled ${dice})`;
      }
    }
    if (hp !== undefined) op.set!.hp = { current: hp, max: hp };
    if (s.damage) {
      op.add = {
        weapons: s.damage.split('/').map<TrackedWeapon>((d, i, all) => ({
          name: all.length > 1 ? `attack ${i + 1}` : 'attack',
          damage: d,
          kind: 'melee',
        })),
      };
    }
  }
  if (ref) {
    if (stats.ac === undefined && ref.ac !== undefined) stats.ac = ref.ac;
    if (stats.hd === undefined && stats.as === undefined && ref.hd) stats.hd = ref.hd;
    if (ref.size) stats.size = ref.size[0]!.toUpperCase();
    if (ref.alignment) stats.alignment = ALIGNMENTS[ref.alignment.toLowerCase()] ?? ref.alignment;
    if (ref.int0) stats.int0 = true;
    if (op.set!.hp === undefined && ref.hpDice) {
      const hp = Math.max(1, rollHp(ref.hpDice));
      op.set!.hp = { current: hp, max: hp };
      hpNote = ` (rolled ${ref.hpDice})`;
    }
    if (!op.add && ref.damage) {
      op.add = {
        weapons: ref.damage.split('/').map<TrackedWeapon>((d, i, all) => ({
          name: all.length > 1 ? `attack ${i + 1}` : 'attack',
          damage: d,
          kind: 'melee',
        })),
      };
    }
  }
  stats.tags = [baseName(sources.monster?.name ?? name)];

  const hp = (op.set!.hp as { current: number } | undefined)?.current;
  const what = [
    `AC ${String(stats.ac)}`,
    stats.hd ? `HD ${String(stats.hd)}` : stats.as ? String(stats.as) : '',
    hp !== undefined ? `hp ${hp}${hpNote}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const from = fromModule ? `the module ("…${fromModule.context.slice(-60)}")` : `the OSRIC entry for ${sources.monster!.name}`;
  if (stats.as && !parseFightsAs(String(stats.as))) delete stats.as;
  return { op, summary: `${name} registered from ${from}: ${what}` };
}
