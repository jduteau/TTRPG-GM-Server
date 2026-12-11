/**
 * Builds the OSRIC 3.0 rules text for the GM and the rules agent from the Player Guide
 * and Gamemaster Guide.
 *
 * Usage (needs pdftotext from poppler):
 *   npx ts-node --transpile-only scripts/build-osric-gm-reference.ts \
 *     <Player_Guide_extracted.md> <Gamemaster_Guide_extracted.md> \
 *     <Player Guide PDF> <Gamemaster Guide PDF> [outDir]
 *
 * outDir defaults to data/rules/osricv3. Writes:
 *   OSRIC GM Reference.md  everything but spell and monster descriptions (those are in
 *                          spells.json and monsters.json) and the GM Guide's design and
 *                          random-encounter chapters; read by the rules agent
 *   _core_rules.txt        Player Guide chapters 5-7 (without unarmed combat), the general
 *                          spellcasting rules and GM Guide chapter 1; given to the GM in full
 *   combat-tables.json     the to-hit and saving throw tables (abilities kept as they are)
 *
 * The extracted text is good for prose, but some tables came out scrambled or missing.
 * The class and monster to-hit and saving throw tables are read instead from
 * `pdftotext -layout` output of the PDFs, which keeps their columns; the weapon tables
 * come from data/rules/osricv3/weapons.json with prose transcribed in
 * scripts/osric-reference/weapons.md.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { titleCase } from './build-osric-reference';
import { GarbleCheck, RepairReport, layoutTable, magicItems, normWords, pdfFlow, repairSections, spilledFrom } from './osric-reference/repair';

// ── Tables from the PDF layout text ─────────────────────────────────────────

const CLASS_SECTIONS: Record<string, string> = {
  '1': 'assassin',
  '2': 'cleric',
  '3': 'druid',
  '4': 'fighter',
  '5': 'illusionist',
  '6': 'magic-user',
  '7': 'monk',
  '8': 'paladin',
  '9': 'ranger',
  '10': 'thief',
};
const ACS_DESCENDING = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6, -7, -8, -9, -10];
const SAVE_HEADERS = [
  'Aimed magic items (e.g., rod, staff, wand)',
  'Breath weapons',
  'Death, paralysis, poison',
  'Petrifaction, polymorph',
  'Spells for unlisted categories',
];

interface PdfTable {
  id: string;
  title: string;
  kind: 'saves' | 'toHit';
  rowLabel: 'Level' | 'Hit dice';
  rows: Array<{ label: string; values: number[] }>;
}

function pdfLayout(pdf: string): string[] {
  const text = execFileSync('pdftotext', ['-layout', pdf, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf-8');
  return text.replace(/\ufeff/g, '').replace(/–/g, '-').split('\n');
}

/** Rows under a table title: a row label, then exactly `width` numbers. */
function readTable(lines: string[], titleRe: RegExp, width: number): { id: string; title: string; rows: PdfTable['rows'] } {
  const at = lines.findIndex((l) => titleRe.test(l));
  if (at < 0) throw new Error(`Table not found in the PDF text: ${titleRe}`);
  const m = /TABLE ([\d.]+[A-Z]): (.+?)\s*$/.exec(lines[at]!.trim())!;
  const rows: PdfTable['rows'] = [];
  for (const line of lines.slice(at + 1, at + 80)) {
    const r = /^\s*(<?\d+(?:-\d+)?\+?)\**\s+((?:-?\d+\s+)*-?\d+)\s*$/.exec(line);
    if (r) {
      const values = r[2]!.trim().split(/\s+/).map(Number);
      if (values.length === width) rows.push({ label: r[1]!, values });
    } else if (rows.length > 0 && /^\s*(TABLE |\d+\.\d+\.)/.test(line)) {
      break;
    }
  }
  if (rows.length === 0) throw new Error(`No rows read for ${m[1]}`);
  return { id: m[1]!, title: m[2]!.replace(/\s+/g, ' '), rows };
}

function classTables(pg: string[]): Map<string, PdfTable[]> {
  const out = new Map<string, PdfTable[]>();
  for (const [section, cls] of Object.entries(CLASS_SECTIONS)) {
    const saves = readTable(pg, new RegExp(`TABLE 1\\.3\\.${section}\\.4[A-Z]: [A-Z-]+ SAVING THROW`), 5);
    const toHit = readTable(pg, new RegExp(`TABLE 1\\.3\\.${section}\\.4[A-Z]: [A-Z-]+ TO-HIT TABLE`), 21);
    out.set(cls, [
      { ...saves, kind: 'saves', rowLabel: 'Level' },
      { ...toHit, kind: 'toHit', rowLabel: 'Level' },
    ]);
  }
  return out;
}

function monsterTables(gmg: string[]): PdfTable[] {
  return [
    { ...readTable(gmg, /TABLE 2\.1\.2A: MONSTER TO-HIT TABLE/, 21), kind: 'toHit', rowLabel: 'Hit dice' },
    { ...readTable(gmg, /TABLE 2\.1\.3A: NORMAL MONSTER/, 5), kind: 'saves', rowLabel: 'Hit dice' },
    { ...readTable(gmg, /TABLE 2\.1\.3B: NON-INTELLIGENT/, 5), kind: 'saves', rowLabel: 'Hit dice' },
  ];
}

function tableMarkdown(t: PdfTable): string {
  const header =
    t.kind === 'saves' ? SAVE_HEADERS : ACS_DESCENDING.map((ac) => `${ac} [${20 - ac}]`);
  const lines = [
    `**Table ${t.id}: ${titleCase(t.title).replace(/To-Hit/, 'To-Hit')}**`,
    '',
    ...(t.kind === 'toHit' ? ['Roll required to hit each armour class (ascending AC in brackets).', ''] : []),
    `| ${t.rowLabel} | ${header.join(' | ')} |`,
    `| ${['---', ...header.map(() => '---')].join(' | ')} |`,
    ...t.rows.map((r) => `| ${r.label} | ${r.values.join(' | ')} |`),
    '',
  ];
  return lines.join('\n');
}

// ── Weapons ─────────────────────────────────────────────────────────────────

interface WeaponJson {
  name: string;
  hands: string;
  damage: [string, string];
  speed?: number;
  weight?: number;
  cost?: string;
  space?: string;
  length?: string;
  damageType?: string;
  use?: string;
  rate?: number;
  range?: number;
  stones?: [string, string];
  thrown?: { rate: number; range: number };
  setVsCharge?: boolean;
}

function weaponsMarkdown(rulesDir: string): string {
  const w = JSON.parse(fs.readFileSync(path.join(rulesDir, 'weapons.json'), 'utf-8')) as {
    melee: WeaponJson[];
    missile: WeaponJson[];
  };
  const mark = (x: WeaponJson) =>
    x.name + (x.name === 'Lance' ? '‡' : x.name === 'Torch' ? '§' : x.setVsCharge ? '†' : '');
  const melee = [
    '| Weapon | Hands required | Damage vs M and smaller | Damage vs L+ | Weight (lb) | Cost | Speed factor | Space required | Length | Damage type |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...w.melee.map(
      (x) =>
        `| ${mark(x)} | ${x.hands} | ${x.damage[0]} | ${x.damage[1]} | ${x.weight ?? '—'} | ${x.cost ?? '—'} | ${x.speed} | ${x.space} | ${x.length} | ${x.damageType}${/ or /.test(x.damageType ?? '') ? '*' : ''} |`,
    ),
  ];
  // The missile table lists the hurled melee weapons too.
  const hurled: WeaponJson[] = w.melee
    .filter((x) => x.thrown)
    .map((x) => ({ ...x, use: 'H', rate: x.thrown!.rate, range: x.thrown!.range, hands: '1' }));
  const missiles = [...w.missile, ...hurled].sort((a, b) => a.name.localeCompare(b.name));
  const rate = (r?: number) => (r === 0.5 ? '1/2' : String(r));
  const missile = [
    '| Weapon | Hands | Use | Damage type | Range increment | Rate of fire (per round) | Damage vs S or M | Damage vs L+ | Weight (lb) | Cost |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...missiles.map((x) => {
      const dmg = x.stones ? [`${x.damage[0]} or ${x.stones[0]}`, `${x.damage[1]} or ${x.stones[1]}`] : x.damage;
      const name = x.name === 'Crossbow, heavy' ? 'Crossbow, heavy‡' : x.name;
      const type = (x.damageType ?? '').replace(/ or .*/, '');
      return `| ${name} | ${x.hands} | ${x.use} | ${type[0]!.toUpperCase()}${type.slice(1)} | ${x.range}ft | ${rate(x.rate)} | ${dmg[0]} | ${dmg[1]} | ${x.weight} | ${x.cost} |`;
    }),
  ];
  const prose = fs.readFileSync(path.join(__dirname, 'osric-reference', 'weapons.md'), 'utf-8');
  return prose
    .replace(/<!--[\s\S]*?-->\n/, '')
    .replace('{{melee}}', melee.join('\n'))
    .replace('{{missile}}', missile.join('\n'));
}

// ── Extracted text ──────────────────────────────────────────────────────────

const BOX_LINE = /^[|+]/;
const SPILLED_ROW = /^\s*<?\d+(?:[-–]\d+)?\+?\**\s+(?:-?\d+\s+){3,}-?\d+\s*$/;

/** Lines from the first match of `start` up to (not including) the first match of `end` after it. */
function slice(lines: string[], start: RegExp, end: RegExp | null): string[] {
  const from = lines.findIndex((l) => start.test(l));
  if (from < 0) throw new Error(`Section start not found: ${start}`);
  if (!end) return lines.slice(from);
  const to = lines.findIndex((l, i) => i > from && end.test(l));
  if (to < 0) throw new Error(`Section end not found: ${end}`);
  return lines.slice(from, to);
}

function boxKey(block: string[]): string {
  return block
    .join(' ')
    .replace(/[|+]/g, ' ')
    .replace(/-{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Replaces scrambled tables: class and monster to-hit and saving throw tables with
 * those from the PDF layout text, and the weapon tables with the weapons passage.
 */
function replaceTables(
  lines: string[],
  classes: Map<string, PdfTable[]>,
  monsters: PdfTable[],
  weapons: string | null,
  layout: string[],
  rebuilt: string[],
): string[] {
  const out: string[] = [];
  const blocks: Array<{ start: number; end: number; key: string }> = [];
  for (let i = 0; i < lines.length; ) {
    if (!BOX_LINE.test(lines[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && BOX_LINE.test(lines[j]!)) j++;
    blocks.push({ start: i, end: j, key: boxKey(lines.slice(i, j)) });
    i = j;
  }
  const classOf = (key: string) => {
    const m = /TABLE 1\.3\.(\d+)\.4[A-Z]: [A-Z-]+ (SAVING THROW|TO-HIT)/.exec(key);
    return m ? CLASS_SECTIONS[m[1]!] : undefined;
  };
  const inExtract = new Set(blocks.map((b) => classOf(b.key)).filter(Boolean));
  const emitted = new Set<string>();

  let i = 0;
  let b = 0;
  const skipSpill = (from: number) => {
    let k = from;
    while (k < lines.length && (!lines[k]!.trim() || SPILLED_ROW.test(lines[k]!))) k++;
    return k;
  };
  while (i < lines.length) {
    const block = blocks[b];
    if (!block || i < block.start) {
      out.push(lines[i++]!);
      continue;
    }
    b++;
    const cls = classOf(block.key);
    const advancement = /TABLE 1\.3\.(\d+)\.4A:/.exec(block.key);
    const monster = monsters.find((t) => block.key.includes(`TABLE ${t.id}`) || block.key.includes(`TABLE ${t.id.replace(/(\d)([A-Z])$/, '$1$2')}`));
    if (weapons !== null && /1\.4\.2\.3B/.test(block.key)) {
      const end = lines.findIndex((l, k) => k > i && /^1\.4\.2\.3F\./.test(l));
      out.push('', weapons, '');
      i = end;
      while (blocks[b] && blocks[b]!.start < end) b++;
      continue;
    }
    if (cls || monster) {
      if (cls && !emitted.has(cls)) {
        out.push('', ...classes.get(cls)!.map(tableMarkdown));
        emitted.add(cls);
      }
      if (monster) out.push('', tableMarkdown(monster));
      i = skipSpill(block.end);
      out.push('');
      continue;
    }
    // Any other table with an id: from the layout text when its columns read cleanly.
    const id = /TABLE ([\d.]+[A-Z][\d.]*):/.exec(block.key)?.[1];
    const fromLayout = id ? layoutTable(layout, id) : null;
    if (fromLayout) {
      out.push('', fromLayout, '');
      rebuilt.push(id!);
      const spill = spilledFrom(fromLayout);
      const k = skipSpill(block.end);
      const leftovers = lines.slice(k, k + 12).filter((l) => l.trim() && !spill(l));
      out.push('', ...leftovers);
      i = Math.min(lines.length, k + 12);
    } else {
      out.push(...lines.slice(block.start, block.end));
      i = block.end;
    }
    // Classes whose tables the extract lost go after their level advancement table.
    const lost = advancement ? CLASS_SECTIONS[advancement[1]!] : undefined;
    if (lost && !inExtract.has(lost) && !emitted.has(lost)) {
      out.push('', ...classes.get(lost)!.map(tableMarkdown));
      emitted.add(lost);
    }
  }
  for (const cls of classes.keys()) {
    if (lines.some((l) => /^1\.3\.\d+\. /.test(l)) && !emitted.has(cls)) {
      throw new Error(`Tables for ${cls} were not placed.`);
    }
  }
  return out;
}

const HEADING_RE = /^(\d+(?:\.\d+)+[A-Za-z]?)\.\s+([A-Z0-9][A-Z0-9 ’'\/,()&:—–-]*)$/;
const CHAPTER_RE = /^(PART|CHAPTER) ([A-Z]+)(?::\s*(.*))?$/;

/** Markdown headings from the numbered section titles; box tables as compact rows. */
function tidy(lines: string[], partTitle: string): string {
  const out: string[] = [`# ${partTitle}`, ''];
  let inBox = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (BOX_LINE.test(line)) {
      if (!inBox) out.push('');
      inBox = true;
      if (line.startsWith('+')) continue;
      const cells = line
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      if (cells.length) out.push(`| ${cells.join(' | ')} |`);
      continue;
    }
    if (inBox) out.push('');
    inBox = false;
    const chapter = CHAPTER_RE.exec(line);
    if (chapter && chapter[1] === 'CHAPTER') {
      out.push('', `## Chapter ${titleCase(chapter[2]!)}${chapter[3] ? `: ${titleCase(chapter[3])}` : ''}`, '');
      continue;
    }
    if (chapter) continue;
    const h = HEADING_RE.exec(line);
    if (h && h[2]!.length > 2) {
      const depth = Math.min(6, h[1]!.split('.').length);
      out.push('', `${'#'.repeat(depth)} ${h[1]}. ${titleCase(h[2]!)}`, '');
      continue;
    }
    out.push(line.startsWith('#') ? `\\${line}` : line);
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── Main ────────────────────────────────────────────────────────────────────

function main(): void {
  const [pgMd, gmgMd, pgPdf, gmgPdf, outArg] = process.argv.slice(2);
  if (!pgMd || !gmgMd || !pgPdf || !gmgPdf) {
    console.error(
      'Usage: build-osric-gm-reference.ts <Player_Guide_extracted.md> <Gamemaster_Guide_extracted.md> <Player Guide PDF> <Gamemaster Guide PDF> [outDir]',
    );
    process.exit(1);
  }
  const outDir = outArg ?? path.join(__dirname, '..', 'data', 'rules', 'osricv3');
  const pg = fs.readFileSync(pgMd, 'utf-8').split('\n');
  const gmg = fs.readFileSync(gmgMd, 'utf-8').split('\n');
  const pgLayout = pdfLayout(pgPdf);
  const gmgLayout = pdfLayout(gmgPdf);
  const pgFlow = pdfFlow(pgPdf);
  const gmgFlow = pdfFlow(gmgPdf);
  const classes = classTables(pgLayout);
  const monsters = monsterTables(gmgLayout);
  const weapons = weaponsMarkdown(outDir);

  // Sections whose extracted columns were interleaved get the PDF's reading-order text.
  const check = new GarbleCheck(normWords([...pgFlow, ...gmgFlow].join('\n')));
  const repairs: RepairReport[] = [];
  const repairPg = (lines: string[]) => repairSections(lines, pgFlow, pgLayout, check, repairs);
  const repairGm = (lines: string[]) => repairSections(lines, gmgFlow, gmgLayout, check, repairs);

  const rebuiltTables: string[] = [];
  const fixPg = (lines: string[]) => replaceTables(lines, classes, monsters, weapons, pgLayout, rebuiltTables);
  const fixGm = (lines: string[]) => replaceTables(lines, classes, monsters, weapons, gmgLayout, rebuiltTables);
  const pgRules = fixPg(repairPg(slice(pg, /^CHAPTER ONE/, /^1\.8\.2\. /)));
  const gmPart = (start: RegExp, end: RegExp | null) => fixGm(repairGm(slice(gmg, start, end)));
  const gmRules = [
    ...gmPart(/^CHAPTER ONE: COMBAT/, /^CHAPTER TWO/),
    ...gmPart(/^2\.2\.3\. HENCHMEN/, /^2\.2\.6\. /),
    ...gmPart(/^CHAPTER THREE/, /^CHAPTER SIX/),
    ...gmPart(/^2\.7\.2\. TRAPS/, /^2\.7\.3\. /),
    ...gmPart(/^2\.10\.1\. /, /^2\.10\.2\. /),
    ...gmPart(/^CHAPTER TWELVE/, /^2\.13\.2\. /),
    '',
    'The descriptions of individual magic items (potions, scrolls, rings, rods, staves, wands, armour, weapons, miscellaneous magic, cursed items and artifacts) are in lookup_magic_item.',
  ];

  const reference = [
    '# OSRIC GM Reference',
    '',
    'OSRIC 3.0, from the Player Guide and Gamemaster Guide. Spell descriptions are in lookup_spell, monster descriptions in lookup_monster and magic item descriptions in lookup_magic_item. Built by scripts/build-osric-gm-reference.ts; edit that, not this file.',
    '',
    tidy(pgRules, 'Player Guide'),
    '',
    tidy(gmRules, 'Gamemaster Guide'),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'OSRIC GM Reference.md'), reference);

  const core = [
    '## Core Rules (full text from the OSRIC 3.0 Player Guide and Gamemaster Guide)',
    '',
    tidy(fixPg(repairPg([...slice(pg, /^CHAPTER FIVE/, /^1\.6\.12\. /), ...slice(pg, /^CHAPTER SEVEN/, /^CHAPTER EIGHT/)])), 'Playing the Game'),
    '',
    tidy(fixPg(repairPg(slice(pg, /^1\.8\.1\. /, /^1\.8\.2\. /))), 'Spellcasting'),
    '',
    tidy(gmPart(/^CHAPTER ONE: COMBAT/, /^CHAPTER TWO/), 'Monster Combat and Experience'),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, '_core_rules.txt'), core);

  // combat-tables.json: to-hit and saving throws from the PDF; abilities kept.
  const tablesFile = path.join(outDir, 'combat-tables.json');
  const existing = JSON.parse(fs.readFileSync(tablesFile, 'utf-8')) as Record<string, unknown>;
  const levels = (label: string): [number, number | null] => {
    if (label === '<1') return [0, 0];
    if (label.endsWith('+')) return [Number(label.slice(0, -1)), null];
    const [a, b] = label.split('-').map(Number);
    return [a!, b ?? a!];
  };
  const asc = (values: number[]) => [...values].reverse(); // stored AC -10 to 10
  const toHit: Record<string, unknown> = {};
  const saves: Record<string, unknown> = {};
  for (const [cls, [s, t]] of classes) {
    saves[cls] = s!.rows.map((r) => ({ levels: levels(r.label), saves: r.values }));
    toHit[cls] = t!.rows.map((r) => ({ levels: levels(r.label), needs: asc(r.values) }));
  }
  toHit.monster = monsters[0]!.rows.map((r) => ({ hd: r.label, needs: asc(r.values) }));
  saves.monster = monsters[1]!.rows.map((r) => ({ hd: levels(r.label), saves: r.values }));
  saves['monster-int0'] = monsters[2]!.rows.map((r) => ({ hd: levels(r.label), saves: r.values }));
  const tables = {
    source:
      'OSRIC 3.0 Player Guide and Gamemaster Guide. toHit and saves are written by scripts/build-osric-gm-reference.ts; abilities were typed by hand. tests/unit/osric-tables.test.ts checks this file against OSRIC GM Reference.md.',
    notes: [
      'toHit rows: "needs" is the d20 roll needed to hit each armour class in armourClasses (-10 to 10).',
      'Monster toHit rows are by hit dice: "<1-1" is less than 1-1 HD, "1+" is 1 HD with any plus, "2-3+" is 2 HD up to 3 HD with any plus.',
      'Monster saves rows are by hit dice, each "up to" that number: a plus counts as the next hit die (1+1 saves as 2 HD). [0, 0] is less than 1 HD.',
      'Strength: 18/xx is 18.xx (18/79 = 18.79); 18/00 is the same as 19.',
    ],
    armourClasses: [...ACS_DESCENDING].reverse(),
    saveCategories: ['aimed', 'breath', 'death', 'petrification', 'spells'],
    toHit,
    saves,
    abilities: existing.abilities,
  };
  fs.writeFileSync(tablesFile, compactJson(tables) + '\n');

  // magic-items.json for lookup_magic_item.
  const items = magicItems(gmgFlow);
  fs.writeFileSync(
    path.join(outDir, 'magic-items.json'),
    JSON.stringify(
      { kind: 'magic-items', source: 'OSRIC 3.0 Gamemaster Guide, chapter 13', generatedAt: new Date().toISOString(), entries: items.entries },
      null,
      1,
    ) + '\n',
  );
  console.log(`magic items: ${items.entries.length}`);
  for (const w of items.warnings) console.log(`  warning: ${w}`);
  const seen = new Set<string>();
  for (const r of repairs) {
    if (seen.has(r.section)) continue;
    seen.add(r.section);
    console.log(`repaired: ${r.section} (${r.before[0]}/${r.before[1]} sentences scrambled; ${r.linesReplaced} lines replaced, ${r.tablesRebuilt} tables from layout)`);
  }
  console.log(`tables rebuilt from the PDF layout: ${[...new Set(rebuiltTables)].join(', ')}`);
  const after = check.score(reference.split('\n'));
  console.log(`scrambled sentences left in the reference: ${after[0]}/${after[1]}`);

  const kb = (s: string) => `${Math.round(s.length / 1024)} KB`;
  console.log(`OSRIC GM Reference.md: ${kb(reference)}; _core_rules.txt: ${kb(core)}; combat-tables.json written`);
}

/** JSON with each table row on one line. */
function compactJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replace(/\[\s*((?:-?[\d.]+|null)(?:,\s*(?:-?[\d.]+|null))*)\s*\]/g, (_m, inner: string) => `[${inner.replace(/\s+/g, ' ')}]`)
    .replace(/\{\s*("[^{}[\]]*?(?:\[[^[\]]*\][^{}[\]]*?)*)\s*\}/g, (_m, inner: string) => `{ ${inner.replace(/\s*\n\s*/g, ' ')} }`);
}

if (require.main === module) main();
