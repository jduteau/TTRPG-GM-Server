/**
 * Builds the spell and monster lookup indexes for OSRIC from the extracted
 * Player Guide and Gamemaster Guide text.
 *
 * Usage:
 *   npx ts-node --transpile-only scripts/build-osric-reference.ts \
 *     <Player_Guide_extracted.md> <Gamemaster_Guide_extracted.md> [outDir]
 *
 * outDir defaults to data/rules/osricv3. Writes spells.json and monsters.json,
 * which the GM reaches through the lookup_spell and lookup_monster tools.
 *
 * The extracted text came from a two-column PDF, so a few entries have text from a
 * neighbouring column mixed in. The script reports headings it could not place.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ReferenceEntry, ReferenceFile } from '../src/tools/reference-index';

// ── Spells ──────────────────────────────────────────────────────────────────

const CLASS_SECTION_RE = /^1\.8\.(\d+)\. (CLERIC|DRUID|ILLUSIONIST|MAGIC-USER) SPELLS BY LEVEL/;
const SECTION_HEADING_RE = /^1\.8\.\d+(\.\d+)*\. /;
const SCHOOL_RE = /^(Arcane|Divine|Druidic|Phantasmal|Clerical)\s+([a-z/ -]+?),\s*level\s+(\d+)\s*$/i;
const INLINE_SCHOOL_RE = /(Arcane|Divine|Druidic|Phantasmal|Clerical)\s+([a-z/]+(?:\s[a-z/]+)?),\s*level\s+(\d+)/;
const CAPS_NAME_RE = /^[A-Z][A-Z0-9 ’'\/,()–-]*[A-Z)]$/;
const RUNNING_HEADER_RE = /^((CLERIC|DRUID|DRUIDIC|ILLUSIONIST|MAGIC-USER)\s+)?SPELLS$/;
const STAT_LABELS = new Set([
  'RANGE', 'DURATION', 'AREA OF EFFECT', 'COMPONENTS', 'CASTING TIME', 'SAVING THROW',
  'SPELLS', 'DETAILS', 'REVERSE',
]);

const CLASS_KEYS: Record<string, string> = {
  CLERIC: 'cleric',
  DRUID: 'druid',
  ILLUSIONIST: 'illusionist',
  'MAGIC-USER': 'magic-user',
};

export function titleCase(name: string): string {
  return name
    .toLowerCase()
    .replace(/(^|[\s(/–-])([a-z])/g, (_m, sep: string, c: string) => sep + c.toUpperCase())
    .replace(/’/g, "'");
}

/** Last run of capitalised words in a line that is not a stat-block label. */
function lastCapsRun(text: string): string | null {
  // No leading word boundary: the column merge can glue a heading onto a word ("reWORG").
  const runs = text.match(/\p{Lu}[\p{Lu}’']{2,}(?:\s+\p{Lu}[\p{Lu}’']+)*/gu) ?? [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]!.trim();
    if (!STAT_LABELS.has(run)) return run;
  }
  return null;
}

interface Draft {
  name: string;
  category: string;
  level: number;
  school: string;
  lines: string[];
}

export function parseSpells(text: string): { entries: ReferenceEntry[]; warnings: string[] } {
  const lines = text.split('\n');
  const entries: ReferenceEntry[] = [];
  const warnings: string[] = [];
  let casterClass: string | null = null;
  let current: Draft | null = null;

  const finish = () => {
    if (!current) return;
    const body = current.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    entries.push({
      name: titleCase(current.name),
      category: current.category,
      level: current.level,
      summary: `${current.school}, level ${current.level}`,
      text: body,
    });
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const classMatch = CLASS_SECTION_RE.exec(line);
    if (classMatch) {
      finish();
      casterClass = CLASS_KEYS[classMatch[2]!]!;
      continue;
    }
    if (!casterClass) continue;

    if (SECTION_HEADING_RE.test(line)) {
      // Level headings are followed by spell-list tables; drop text until the next spell.
      finish();
      continue;
    }

    const next = lines[i + 1] ?? '';
    const schoolNext = SCHOOL_RE.exec(next.trim());
    if (schoolNext && CAPS_NAME_RE.test(line.trim()) && !STAT_LABELS.has(line.trim())) {
      finish();
      current = {
        name: line.trim(),
        category: casterClass,
        level: Number(schoolNext[3]),
        school: `${schoolNext[1]} ${schoolNext[2]!.trim()}`,
        lines: [line.trim(), next.trim()],
      };
      i++;
      continue;
    }

    // A heading merged into a prose line by the column extraction.
    if (!SCHOOL_RE.test(line.trim())) {
      const inline = INLINE_SCHOOL_RE.exec(line);
      if (inline) {
        const name = lastCapsRun(line.slice(0, inline.index));
        if (name) {
          finish();
          current = {
            name,
            category: casterClass,
            level: Number(inline[3]),
            school: `${inline[1]} ${inline[2]!.trim()}`,
            lines: [line],
          };
          warnings.push(`spell "${titleCase(name)}" was merged with other text; its entry may be garbled`);
          continue;
        }
        warnings.push(`could not name the spell on line ${i + 1}: ${line.slice(0, 80)}`);
      }
    }

    if (current && !RUNNING_HEADER_RE.test(line.trim())) {
      current.lines.push(line);
    }
  }
  finish();
  moveLeadingTables(entries, warnings);
  return { entries, warnings };
}

const TABLE_LINE_RE = /^\s*[+|]/;

/**
 * Tables the extraction placed inside the wrong spell, checked by hand against the
 * Player Guide. Each moves the first table found in `from` to the end of `to`.
 * Not yet resolved (a table that looks like another spell's, owner unknown): Create Water,
 * Cure Serious Wounds and Air Breathing (druid); Emotion (illusionist); Phantasmal Force,
 * Plant Growth, Hound, Murkenvain's Sword and Power Word Kill (magic-user; Monster
 * Summoning tables).
 */
const TABLE_MOVES: Array<{ category: string; from: string; to: string }> = [
  { category: 'magic-user', from: 'Spider Climb', to: 'Sleep' },
  { category: 'magic-user', from: 'Dig', to: 'Confusion' },
  { category: 'druid', from: 'Dismiss Fire Elemental', to: 'Conjure Fire Elemental' },
];

function moveLeadingTables(entries: ReferenceEntry[], warnings: string[]): void {
  for (const move of TABLE_MOVES) {
    const find = (name: string) => entries.find((e) => e.category === move.category && e.name === name);
    const from = find(move.from);
    const to = find(move.to);
    const lines = from?.text.split('\n') ?? [];
    const start = lines.findIndex((l) => TABLE_LINE_RE.test(l));
    if (!from || !to || start < 0) {
      warnings.push(`table move ${move.from} -> ${move.to} did not apply; check the extraction`);
      continue;
    }
    let end = start;
    while (end < lines.length && TABLE_LINE_RE.test(lines[end]!)) end++;
    const table = lines.splice(start, end - start);
    from.text = lines.join('\n');
    to.text = `${to.text}\n\n${table.join('\n')}`;
  }
}

// ── Monsters ────────────────────────────────────────────────────────────────

const MONSTER_SECTION_START = /^2\.10\.2\. MONSTER DESCRIPTION/;
const MONSTER_SECTION_END = /^2\.1[1-9]\.|^2\.[2-9]\d*\.\d+\. /;
const MONSTER_HEADING_RE = /^[\p{Lu}(][\p{Lu}0-9 ’',()\/;–-]*[\p{Lu})–-]$/u;
const STAT_LINE_RE =
  /^(FREQUENCY|NO\. ENCOUNTERED|SIZE|ALIGNMENT|MOVE|ARMOUR CLASS|HIT DICE|MELEE ATTACKS|SENSES|LAIR CHANCE|INTELLIGENCE|MORALE|LOOT|EXPERIENCE|SPECIAL)\b/;

function isMonsterHeading(lines: string[], i: number): boolean {
  const line = lines[i]!.trim();
  if (!MONSTER_HEADING_RE.test(line) || STAT_LINE_RE.test(line)) return false;
  if ((line.match(/\p{Lu}/gu) ?? []).length < 3) return false;
  // A real heading opens a stat block or a paragraph of prose.
  for (let j = i + 1, seen = 0; j < lines.length && seen < 3; j++) {
    const next = lines[j]!.trim();
    if (!next) continue;
    seen++;
    if (next.startsWith('FREQUENCY')) return true;
    if (seen === 1 && /[a-z]/.test(next) && next.length > 40) return true;
  }
  return false;
}

function aliasesFor(heading: string): { name: string; aliases: string[] } {
  const paren = /^(.*?)\s*\(([^)]*)\)\s*(.*)$/.exec(heading);
  if (!paren) return { name: titleCase(heading), aliases: [] };
  const base = `${paren[1]} ${paren[3]}`.trim();
  const inner = paren[2]!.split(/;|,/).map((s) => s.trim()).filter(Boolean);
  // "(MASTIFF) DOG" → "Mastiff Dog" with alias "Dog"
  if (!paren[1]!.trim()) {
    return { name: titleCase(`${paren[2]} ${paren[3]}`.trim()), aliases: [titleCase(paren[3]!.trim())] };
  }
  return { name: titleCase(base), aliases: inner.map(titleCase) };
}

export function parseMonsters(text: string): { entries: ReferenceEntry[]; warnings: string[] } {
  const all = text.split('\n');
  const start = all.findIndex((l) => MONSTER_SECTION_START.test(l));
  if (start < 0) return { entries: [], warnings: ['monster section 2.10.2 not found'] };
  let end = all.findIndex((l, idx) => idx > start && MONSTER_SECTION_END.test(l));
  if (end < 0) end = all.length;
  // Skip the introduction: entries begin after the line that reads exactly "MONSTERS".
  const firstEntry = all.findIndex((l, idx) => idx > start && l.trim() === 'MONSTERS');
  const lines = all.slice(firstEntry > 0 ? firstEntry + 1 : start + 1, end);

  const warnings: string[] = [];
  const drafts: Array<{ heading: string; lines: string[] }> = [];
  let current: { heading: string; lines: string[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trim();

    if (/^[A-Z]\.$/.test(line)) continue; // alphabet dividers "A.", "B."

    if (isMonsterHeading(lines, i)) {
      // A caps line right after a heading labels the columns of a multi-variant stat
      // block ("APE" then "GORILLA CARNIVOROUS GIANT"); it belongs to that entry.
      if (current && current.lines.filter((l) => l.trim()).length === 1) {
        current.lines.push(raw);
        continue;
      }
      current = { heading: line, lines: [line] };
      drafts.push(current);
      continue;
    }

    // FREQUENCY at the start of a line whose heading was merged into the line above.
    if (line.startsWith('FREQUENCY') && current) {
      const prev: string = current.lines[current.lines.length - 1]?.trim() ?? '';
      const sinceHeading = current.lines.filter((l) => l.trim()).length;
      // A line with no lower-case letters just before FREQUENCY labels stat-block columns
      // ("5-6 HEADED 7-10"); only prose with a heading glued into it starts a new entry.
      const columnLabels = !/[a-z]/.test(prev);
      if (prev !== current.heading && sinceHeading > 2 && !columnLabels) {
        const name = lastCapsRun(prev);
        if (name && name.length >= 4) {
          current.lines.pop();
          current = { heading: name, lines: [name, prev, raw] };
          drafts.push(current);
          warnings.push(`monster "${titleCase(name)}" was merged with other text; its entry may be garbled`);
          continue;
        }
        warnings.push(`stat block without a heading near: ${prev.slice(0, 80)}`);
      }
    } else if (/\S\s+FREQUENCY\b/.test(line)) {
      warnings.push(`multi-column stat block left inside "${current?.heading ?? '?'}": ${line.slice(0, 60)}`);
    }

    if (current) current.lines.push(raw);
  }

  // Merge consecutive drafts with the same heading (stat block, then description).
  const merged: Array<{ heading: string; lines: string[] }> = [];
  for (const d of drafts) {
    const last = merged[merged.length - 1];
    if (last && last.heading === d.heading) last.lines.push(...d.lines.slice(1));
    else merged.push({ heading: d.heading, lines: [...d.lines] });
  }

  let lastWithStats: { name: string; text: string } | undefined;
  const entries = merged.map((d) => {
    const { name, aliases } = aliasesFor(d.heading);
    const hasStats = d.lines.some((l) => l.trim().startsWith('FREQUENCY'));
    // Variant descriptions ("Gorilla" under "Ape") keep their stats in the parent's block,
    // whose column labels name the variant.
    const firstWord = d.heading.split(/[\s,]+/)[0] ?? d.heading;
    const parent =
      !hasStats && lastWithStats && lastWithStats.text.toUpperCase().includes(firstWord.toUpperCase())
        ? lastWithStats.name
        : undefined;
    if (hasStats) lastWithStats = { name, text: d.lines.join('\n') };
    const body = d.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const hd = /^HIT DICE (.*)$/m.exec(body)?.[1];
    const ac = /^ARMOUR CLASS (.*)$/m.exec(body)?.[1];
    const summary = [ac ? `AC ${ac}` : '', hd ? `HD ${hd}` : ''].filter(Boolean).join(', ');
    return { name, aliases, category: 'monster', summary: summary || undefined, parent, text: body } as ReferenceEntry;
  });
  return { entries, warnings };
}

// ── Main ────────────────────────────────────────────────────────────────────

function main(): void {
  const [playerGuide, gmGuide, outArg] = process.argv.slice(2);
  if (!playerGuide || !gmGuide) {
    console.error('Usage: build-osric-reference.ts <Player_Guide_extracted.md> <Gamemaster_Guide_extracted.md> [outDir]');
    process.exit(1);
  }
  const outDir = outArg ?? path.join(__dirname, '..', 'data', 'rules', 'osricv3');
  const source = 'OSRIC';

  const spells = parseSpells(fs.readFileSync(playerGuide, 'utf-8'));
  const monsters = parseMonsters(fs.readFileSync(gmGuide, 'utf-8'));

  const write = (file: string, kind: ReferenceFile['kind'], entries: ReferenceEntry[]) => {
    const data: ReferenceFile = { kind, source, generatedAt: new Date().toISOString(), entries };
    fs.writeFileSync(path.join(outDir, file), JSON.stringify(data, null, 1));
  };
  write('spells.json', 'spells', spells.entries);
  write('monsters.json', 'monsters', monsters.entries);

  const byClass = new Map<string, number>();
  for (const e of spells.entries) byClass.set(e.category, (byClass.get(e.category) ?? 0) + 1);
  console.log(`spells: ${spells.entries.length} (${[...byClass].map(([k, v]) => `${k} ${v}`).join(', ')})`);
  console.log(`monsters: ${monsters.entries.length}`);
  for (const w of [...spells.warnings, ...monsters.warnings]) console.log(`  warning: ${w}`);
}

if (require.main === module) main();
