/**
 * Repairs for the extracted OSRIC text, used by build-osric-gm-reference.ts.
 *
 * The extracts came from a two-column PDF; in some sections the two columns were
 * interleaved line by line. Those sections are found by checking each sentence against
 * the PDF's own reading-order text (`pdftotext`), and their prose is replaced with that
 * text. Tables in a repaired section are rebuilt from the layout text (`pdftotext
 * -layout`) when their columns can be read cleanly, and otherwise kept as extracted.
 */
import { execFileSync } from 'child_process';
import type { ReferenceEntry } from '../../src/tools/reference-index';

// ── PDF text ────────────────────────────────────────────────────────────────

const PAGE_FURNITURE = /^\s*(\d+ \| OSRIC 3\.0\b.*|.*\| \d+)\s*$/;

/** Reading-order text without page headers and footers. */
export function pdfFlow(pdf: string): string[] {
  const text = execFileSync('pdftotext', [pdf, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf-8');
  return text
    .replace(/﻿/g, '')
    .replace(/\f/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => !PAGE_FURNITURE.test(l));
}

export function normWords(text: string): string {
  return text
    .replace(/-\n/g, '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9']+/g, ' ')
    .trim();
}

// ── Finding scrambled sentences ─────────────────────────────────────────────

export class GarbleCheck {
  constructor(private readonly flowNorm: string) {}

  /** True when fewer than 80% of a sentence's five-word windows occur in the PDF text. */
  garbled(sentence: string): boolean {
    const w = normWords(sentence).split(' ');
    if (w.length < 8) return false;
    const windows: string[] = [];
    for (let i = 0; i + 5 <= w.length; i += 2) windows.push(w.slice(i, i + 5).join(' '));
    const found = windows.filter((x) => this.flowNorm.includes(x)).length;
    return found / windows.length < 0.8;
  }

  /** [garbled sentences, all sentences] in prose lines (not tables or headings). */
  score(lines: string[]): [number, number] {
    let bad = 0;
    let all = 0;
    for (const line of lines) {
      if (/^[|+#]/.test(line) || !line.trim()) continue;
      for (const s of line.split(/(?<=[.!?])\s+/)) {
        if (normWords(s).split(' ').length < 8) continue;
        all++;
        if (this.garbled(s)) bad++;
      }
    }
    return [bad, all];
  }
}

// ── Reading-order text to paragraphs ────────────────────────────────────────

const NUMBERED_HEADING = /^(\d+\.\d+(?:\.\d+)*[A-Za-z]?)\.\s+(\S.*)$/;
/** Section boundaries: numbered headings (not table ids like 1.4.2.4A) and chapter titles. */
const SECTION_HEADING = /^(\d+\.\d+(?:\.\d+)*\.\s+[A-Z]|CHAPTER [A-Z]+\b)/;

function key(heading: string): string {
  return normWords(heading);
}

/** Headings match when equal, or when one starts with the other (a word glued on). */
function sameHeading(a: string, b: string): boolean {
  const x = key(a);
  const y = key(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= 12 && long.startsWith(short);
}

type Piece = { kind: 'para'; text: string } | { kind: 'table'; title?: string; cells: string[] };

/**
 * Paragraphs from reading-order lines. A run of three or more short lines separated by
 * blank lines is a table (one cell per line in this text) and becomes a table marker.
 */
function paragraphs(lines: string[]): Piece[] {
  const pieces: Piece[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) pieces.push({ kind: 'para', text: joinLines(para) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const title = /^TABLE [\d.]+[A-Z.\d]*:/.test(line);
    if (title || isCellRun(lines, i)) {
      flush();
      let j = i + (title ? 1 : 0);
      while (j < lines.length && (lines[j]!.trim() === '' || isCell(lines[j]!))) j++;
      const cells = lines.slice(i + (title ? 1 : 0), j).map((l) => l.trim()).filter(Boolean);
      pieces.push({ kind: 'table', title: title ? line : undefined, cells });
      i = j - 1;
      continue;
    }
    if (!line) {
      flush();
      continue;
    }
    if (/^[•●]/.test(line)) flush();
    para.push(line);
  }
  flush();
  return pieces;
}

function isCell(line: string): boolean {
  const t = line.trim();
  return t.length > 0 && t.length < 40 && !/[.:]$/.test(t.replace(/\.\.\.$/, ''));
}

function isCellRun(lines: string[], i: number): boolean {
  let cells = 0;
  for (let j = i; j < lines.length && cells < 3; j++) {
    const t = lines[j]!.trim();
    if (!t) continue;
    if (!isCell(t)) return false;
    // A cell stands alone: blank lines (or other cells) on both sides.
    if (j > 0 && lines[j - 1]!.trim() && !isCell(lines[j - 1]!) && cells === 0) return false;
    cells++;
  }
  return cells >= 3;
}

function joinLines(lines: string[]): string {
  let out = '';
  for (const l of lines) {
    if (!out) out = l;
    else if (/[a-z]-$/.test(out) && /^[a-z]/.test(l)) out = out.slice(0, -1) + l;
    else out += ' ' + l;
  }
  return out;
}

// ── Tables from the layout text ─────────────────────────────────────────────

/**
 * Reads a table from `pdftotext -layout` text by its id ("1.6.4A"), using the columns of
 * its data rows. Returns null unless every row splits into the same number of columns.
 */
export function layoutTable(layout: string[], id: string): string | null {
  const at = layout.findIndex((l) => l.includes(`TABLE ${id}:`));
  if (at < 0) return null;
  const title = /TABLE [\d.]+[A-Z.\d]*:\s*(.*?)\s*$/.exec(layout[at]!.trim())?.[1] ?? '';
  // A table on half a page shares its lines with the other column's prose.
  if (layout[at]!.search(/\S/) > 20 || layout[at]!.trim().length > title.length + 30) return null;
  const cells = (l: string) => {
    const out: Array<{ start: number; text: string }> = [];
    const re = /\S+(?: \S+)*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(l))) out.push({ start: m.index, text: m[0] });
    return out;
  };
  const lines = layout.slice(at + 1, at + 80);
  const rowIdx: number[] = [];
  let blanks = 0;
  let width = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim()) {
      if (++blanks >= 3 && rowIdx.length) break;
      continue;
    }
    blanks = 0;
    if (/^\s*TABLE /.test(l) || NUMBERED_HEADING.test(l.trim())) break;
    const c = cells(l);
    // Numbers, or the placeholders a numeric column uses ("n/a", "—").
    const numeric = c.slice(1).filter((x) => /^[-+–]?[\d½]|^(n\/a|—|–|-)$/i.test(x.text)).length;
    if (c.length >= 3 && numeric >= c.length - 2) {
      if (width && c.length !== width) return null;
      width = c.length;
      rowIdx.push(i);
    } else if (rowIdx.length) {
      // Text between rows (a wrapped label) or after them: stop at prose.
      if (c.length === 1 && c[0]!.text.length < 25) continue;
      break;
    }
  }
  if (rowIdx.length < 3) return null;
  const starts = cells(lines[rowIdx[0]!]!).map((c) => c.start);
  const header: string[] = starts.map(() => '');
  for (let i = 0; i < rowIdx[0]!; i++) {
    for (const c of cells(lines[i]!)) {
      let col = 0;
      for (let k = 0; k < starts.length; k++) if (c.start >= starts[k]! - 3) col = k;
      header[col] = `${header[col]} ${c.text}`.trim();
    }
  }
  const body = rowIdx.map((i) => cells(lines[i]!).map((c) => c.text));
  return [
    `**Table ${id}: ${title}**`,
    '',
    `| ${header.map((h, i) => h || (i === 0 ? ' ' : '')).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
    '',
  ].join('\n');
}

/** A short line whose words are all in a rebuilt table: a row the extract left outside its box. */
export function spilledFrom(table: string): (line: string) => boolean {
  const words = new Set(normWords(table).split(' '));
  return (line) => {
    const w = normWords(line).split(' ').filter(Boolean);
    return line.length < 40 && w.length > 0 && w.every((x) => words.has(x));
  };
}

// ── Repairing sections ──────────────────────────────────────────────────────

const BOX_LINE = /^[|+]/;

export interface RepairReport {
  section: string;
  before: [number, number];
  linesReplaced: number;
  tablesRebuilt: number;
}

function grams(text: string, n: number): string[] {
  const w = normWords(text).split(' ').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(' '));
  return out;
}

/**
 * Repairs sections where some sentences are scrambled. The extract's order is kept:
 * each scrambled line is replaced by the whole paragraphs of the PDF's reading-order
 * text that its words come from (looked for near the section's heading), each paragraph
 * once. Clean lines stay as they are. Tables with an id are rebuilt from the layout
 * text when their columns read cleanly.
 */
export function repairSections(
  lines: string[],
  flow: string[],
  layout: string[],
  check: GarbleCheck,
  report: RepairReport[],
): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i + 1;
    while (j < lines.length && !SECTION_HEADING.test(lines[j]!)) j++;
    const section = lines.slice(i, j);
    i = j;
    const [bad, all] = check.score(section.slice(1));
    if (bad === 0) {
      out.push(...section);
      continue;
    }
    // The PDF paragraphs near this section.
    const at = flow.findIndex((l) => !l.includes('....') && sameHeading(l, section[0]!));
    const from = at >= 0 ? Math.max(0, at - 150) : 0;
    const to = at >= 0 ? Math.min(flow.length, at + 150 + section.length * 3) : flow.length;
    const paras = paragraphs(flow.slice(from, to))
      .filter((p): p is { kind: 'para'; text: string } => p.kind === 'para')
      // A paragraph can start with the heading it follows ("1.6.4. ITEM SAVING THROWS In …").
      .map((p) => p.text.replace(/^\d+(?:\.\d+)+\.\s+[A-Z’'\s,&-]+?\s(?=[A-Z][a-z])/, ''))
      .map((text) => ({ text, grams: new Set(grams(text, 4)) }));
    // Paragraphs already present as clean lines are not added again.
    const cleanText = new Set(
      section.filter((l) => !BOX_LINE.test(l) && check.score([l])[0] === 0).flatMap((l) => grams(l, 4)),
    );
    const used = new Set<number>();
    paras.forEach((p, k) => {
      const g = [...p.grams];
      if (g.length && g.filter((x) => cleanText.has(x)).length / g.length > 0.5) used.add(k);
    });

    const fixed: string[] = [];
    let replaced = 0;
    let rebuilt = 0;
    for (let k = 0; k < section.length; k++) {
      const line = section[k]!;
      if (BOX_LINE.test(line)) {
        // A whole box: rebuild from the layout text if it has a table id.
        let e = k;
        while (e < section.length && BOX_LINE.test(section[e]!)) e++;
        const box = section.slice(k, e);
        const id = /TABLE ([\d.]+[A-Z][\d.]*):/.exec(box.join(' ').replace(/[|\s]+/g, ' '))?.[1];
        const fromLayout = id && !/^(1\.3\.|1\.4\.2\.3|2\.1\.[23])/.test(id) ? layoutTable(layout, id) : null;
        if (fromLayout) {
          fixed.push('', fromLayout, '');
          rebuilt++;
          const spill = spilledFrom(fromLayout);
          for (let m = e; m < Math.min(section.length, e + 12); m++) if (spill(section[m]!)) section[m] = '';
        } else {
          fixed.push(...box);
        }
        k = e - 1;
        continue;
      }
      if (k === 0 || !line.trim() || check.score([line])[0] === 0) {
        fixed.push(line);
        continue;
      }
      // Which paragraphs does this line draw on? Short lines need one shared phrase.
      const lineGrams = grams(line, 4);
      const need = lineGrams.length < 6 ? 1 : 2;
      const hits = paras
        .map((p, idx) => ({ idx, n: lineGrams.filter((g) => p.grams.has(g)).length }))
        .filter((h) => h.n >= need)
        .sort((x, y) => x.idx - y.idx);
      if (hits.length === 0) {
        fixed.push(line);
        continue;
      }
      replaced++;
      for (const h of hits) {
        if (used.has(h.idx)) continue;
        used.add(h.idx);
        fixed.push(paras[h.idx]!.text, '');
      }
    }
    // Drop fragments of scrambled lines that a restored paragraph now contains.
    const restored = [...used].filter((u) => fixed.includes(paras[u]!.text)).map((u) => normWords(paras[u]!.text));
    const tidy = replaced
      ? fixed.filter((l) => {
          if (!l.trim() || BOX_LINE.test(l) || l.startsWith('**') || l === section[0]) return true;
          const n = normWords(l);
          return !restored.some((r) => r !== n && r.includes(n));
        })
      : fixed;
    out.push(...tidy);
    if (replaced || rebuilt) report.push({ section: section[0]!, before: [bad, all], linesReplaced: replaced, tablesRebuilt: rebuilt });
  }
  return out;
}

// ── Magic items ─────────────────────────────────────────────────────────────

const ITEM_START = /^([A-Z][A-Za-z0-9 ,’'+\-/&.]{2,70}?) \(([A-Za-z, /]{1,25})\):\s*(.*)$/;
const MAGIC_SECTIONS: Array<{ number: string; category: string }> = [
  { number: '2.13.2', category: 'potion' },
  { number: '2.13.3', category: 'scroll' },
  { number: '2.13.4', category: 'rod-staff-or-wand' },
  { number: '2.13.5', category: 'armour-or-shield' },
  { number: '2.13.6', category: 'sword' },
  { number: '2.13.7', category: 'weapon' },
  { number: '2.13.8', category: 'miscellaneous-magic' },
  { number: '2.13.9', category: 'ring' },
  { number: '2.13.10', category: 'cursed-item' },
  { number: '2.13.11', category: 'artifact' },
];

/**
 * Magic item entries from the Gamemaster Guide's reading-order text: each starts with
 * "Name (classes): …". The text before a section's first entry becomes "<Section>
 * (general rules)". Tables inside entries are kept as "cell | cell" lines.
 */
export function magicItems(flow: string[]): { entries: ReferenceEntry[]; warnings: string[] } {
  const entries: ReferenceEntry[] = [];
  const warnings: string[] = [];
  for (let s = 0; s < MAGIC_SECTIONS.length; s++) {
    const { number, category } = MAGIC_SECTIONS[s]!;
    const next = MAGIC_SECTIONS[s + 1]?.number;
    const at = flow.findIndex((l) => l.startsWith(`${number}. `) && !l.includes('....'));
    const end = next
      ? flow.findIndex((l, k) => k > at && l.startsWith(`${next}. `))
      : flow.findIndex((l, k) => k > at && /^(CHAPTER FOURTEEN|2\.14\.1\. )/.test(l));
    if (at < 0 || end < 0) {
      warnings.push(`magic items: section ${number} not found`);
      continue;
    }
    const title = flow[at]!.replace(/^[\d.]+\s+/, '');
    let current: { name: string; classes?: string; lines: string[] } = {
      name: `${titleCaseWords(title)} (general rules)`,
      lines: [],
    };
    const finish = () => {
      const text = tidyEntry(current.lines);
      if (text.length > 40) {
        // Rods, staves and wands are listed by bare name ("Healing"); the text says which.
        let name = current.name;
        let aliases: string[] | undefined;
        if (category === 'rod-staff-or-wand' && current.classes) {
          const kind = /\b(rod|staff|wand)\b/i.exec(text.slice(0, 400))?.[1]?.toLowerCase();
          if (kind) {
            aliases = [name];
            name = `${kind[0]!.toUpperCase()}${kind.slice(1)} of ${name}`;
          }
        }
        entries.push({
          name,
          ...(aliases ? { aliases } : {}),
          category,
          ...(current.classes ? { summary: `${category.replace(/-/g, ' ')}; usable by: ${current.classes}` } : {}),
          text,
        });
      }
    };
    for (const line of flow.slice(at + 1, end)) {
      const m = ITEM_START.exec(line.trim());
      if (m && !/^(TABLE|Note|Example)/.test(m[1]!)) {
        finish();
        current = { name: m[1]!.trim(), classes: m[2]!.trim(), lines: [m[3]!] };
      } else {
        current.lines.push(line);
      }
    }
    finish();
  }
  return { entries, warnings };
}

function titleCaseWords(s: string): string {
  return s.toLowerCase().replace(/(^|[\s,])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}

/** Paragraphs joined; tables (one cell per line in this text) as "cell | cell" lines. */
function tidyEntry(lines: string[]): string {
  return paragraphs(lines)
    .map((p) => (p.kind === 'para' ? p.text : [p.title, p.cells.join(' | ')].filter(Boolean).join('\n')))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}
