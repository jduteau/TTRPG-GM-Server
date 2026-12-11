import * as fs from 'fs';

/**
 * Name-keyed rules reference (spells, monsters) built from the game system's books.
 * Files live at data/rules/{system}/spells.json and monsters.json and are produced
 * by a build script (see scripts/build-osric-reference.ts).
 */
export interface ReferenceEntry {
  name: string;
  aliases?: string[];
  /** Spells: caster class ("cleric", "magic-user", …). Monsters: "monster". */
  category: string;
  level?: number;
  /** One-line summary, e.g. "Arcane enchantment, level 1" or "AC 6 [14], HD 1". */
  summary?: string;
  /** Monsters: the entry holding this variant's stat block (e.g. "Ape" for "Gorilla"). */
  parent?: string;
  text: string;
}

export interface ReferenceFile {
  kind: 'spells' | 'monsters' | 'magic-items' | 'moves';
  source: string;
  generatedAt: string;
  entries: ReferenceEntry[];
}

export interface ReferenceLookupResult {
  matches: Array<Omit<ReferenceEntry, 'aliases'> & { truncated?: boolean }>;
  /** Close names when nothing matched well, or other entries in the same family. */
  related?: string[];
  note?: string;
}

const MAX_ENTRY_CHARS = 12_000;
const MAX_MATCHES = 3;

function normalise(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // Protégé → Protege
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Crude singular form so "goblins" finds "goblin" and "wolves" finds "wolf". */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ves')) return word.slice(0, -3) + 'f';
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 3 && word.endsWith('es') && /(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** True when two words are equal or one typo apart (for words of 5+ letters). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else if (a[i + 1] === b[j] && a[i] === b[j + 1]) {
      i += 2; // transposed letters
      j += 2;
    } else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function tokens(s: string): string[] {
  return normalise(s).split(' ').filter(Boolean).map(stem);
}

interface Indexed {
  entry: ReferenceEntry;
  keys: string[]; // normalised, stemmed names and aliases
  tokenSets: Array<Set<string>>;
}

export class ReferenceIndex {
  readonly kind: ReferenceFile['kind'];
  private readonly items: Indexed[];

  constructor(file: ReferenceFile) {
    this.kind = file.kind;
    this.items = file.entries.map((entry) => {
      const names = [entry.name, ...(entry.aliases ?? [])];
      const keys = names.map((n) => tokens(n).join(' '));
      return { entry, keys, tokenSets: keys.map((k) => new Set(k.split(' '))) };
    });
  }

  static load(filePath: string): ReferenceIndex | null {
    if (!fs.existsSync(filePath)) return null;
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as ReferenceFile;
    if (!Array.isArray(data.entries)) return null;
    return new ReferenceIndex(data);
  }

  get size(): number {
    return this.items.length;
  }

  lookup(name: string, category?: string): ReferenceLookupResult {
    const query = tokens(name);
    const queryKey = query.join(' ');
    if (!queryKey) return { matches: [], note: 'Give a name to look up.' };

    const wantCategory = category ? normalise(category).replace(/ /g, '-') : undefined;
    const pool = wantCategory
      ? this.items.filter((it) => it.entry.category === wantCategory)
      : this.items;

    const scored = pool
      .map((it) => ({ it, score: this.score(it, query, queryKey) }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score || a.it.entry.name.length - b.it.entry.name.length);

    const best = scored[0]?.score ?? 0;
    if (best < 50) {
      const near = scored.slice(0, 8).map((s) => this.label(s.it.entry));
      // Fall back to entries whose text mentions the name, e.g. a variant in a shared stat block.
      if (near.length < 8) {
        const phrase = normalise(name);
        for (const it of pool) {
          if (near.length >= 8) break;
          const label = this.label(it.entry);
          if (!near.includes(label) && normalise(it.entry.text).includes(phrase)) near.push(label);
        }
      }
      return {
        matches: [],
        related: near.length > 0 ? near : undefined,
        note:
          `No ${this.kind === 'spells' ? 'spell' : 'monster'} named "${name}"` +
          (wantCategory ? ` for ${wantCategory}` : '') +
          '. Check the spelling, or try one of the related names.',
      };
    }

    // Exact matches only when there are any (e.g. the cleric and druid versions of a spell).
    const top = best >= 95 ? scored.filter((s) => s.score >= 95) : scored.filter((s) => s.score >= 50);
    const chosen = top.slice(0, MAX_MATCHES);
    // Bring in the parent entry that holds a variant's stat block.
    for (const { it } of [...chosen]) {
      const parentName = it.entry.parent;
      if (!parentName || chosen.length >= MAX_MATCHES + 1) continue;
      const parent = this.items.find((p) => p.entry.name === parentName);
      if (parent && !chosen.some((c) => c.it === parent)) chosen.push({ it: parent, score: 0 });
    }
    const matches = chosen.map(({ it }) => {
      const { aliases: _aliases, ...rest } = it.entry;
      if (rest.text.length <= MAX_ENTRY_CHARS) return rest;
      return { ...rest, text: rest.text.slice(0, MAX_ENTRY_CHARS), truncated: true };
    });

    // Other entries whose names contain the query, e.g. "golem" → clay golem, iron golem.
    const chosenSet = new Set(chosen.map((c) => c.it));
    const related = pool
      .filter((it) => !chosenSet.has(it) && it.tokenSets.some((ts) => query.every((q) => ts.has(q))))
      .slice(0, 12)
      .map((it) => this.label(it.entry));

    return { matches, related: related.length > 0 ? related : undefined };
  }

  private label(e: ReferenceEntry): string {
    return this.kind === 'spells' ? `${e.name} (${e.category} ${e.level ?? ''})`.replace(' )', ')') : e.name;
  }

  private score(it: Indexed, query: string[], queryKey: string): number {
    let best = 0;
    it.keys.forEach((key, idx) => {
      const isAlias = idx > 0;
      let s = 0;
      if (key === queryKey) s = isAlias ? 95 : 100;
      else if (key.startsWith(queryKey + ' ') || queryKey.startsWith(key + ' ')) s = 80;
      else {
        const ts = it.tokenSets[idx]!;
        const words = [...ts];
        const exactHits = query.filter((q) => ts.has(q)).length;
        const hits = query.filter((q) => words.some((w) => sameWord(q, w))).length;
        if (exactHits === query.length) s = 70;
        else if (hits === query.length && query.length === ts.size) s = 75; // whole name, with a typo
        else if (hits === query.length) s = 60;
        else if (hits > 0) s = Math.round((hits / Math.max(query.length, ts.size)) * 60);
      }
      best = Math.max(best, s);
    });
    return best;
  }
}
