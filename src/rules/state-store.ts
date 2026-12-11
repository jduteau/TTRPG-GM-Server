/**
 * The tracker: server-side state for PCs, monsters, NPCs and things that aren't
 * characters (Blades clocks). What it holds is shaped by the rules module's
 * TrackerDeclaration; this file knows nothing about any game's rules. Rules that react
 * to changes (OSRIC: 0 hp is unconscious) run as the module's onChange hook.
 */
import type { StateChange, TrackerDeclaration } from './module';

export interface Counter {
  current: number;
  max?: number;
}

export interface TrackedEntity {
  name: string;
  kind?: string;
  aliases?: string[];
  counters: Record<string, Counter>;
  texts: Record<string, string>;
  lists: Record<string, unknown[]>;
  stats: Record<string, unknown>;
  notes?: string;
}

export interface TrackedStateJson {
  version: 2;
  entities: TrackedEntity[];
}

/** One entity's worth of changes, as sent by update_party_state or a rules tool. */
export interface EntityOp {
  name: string;
  kind?: string;
  aliases?: string[];
  /** Counters: a number (current) or { current, max }. Text fields: a string. */
  set?: Record<string, unknown>;
  /** Counters only: added to the current value. */
  adjust?: Record<string, number>;
  add?: Record<string, unknown[]>;
  /** Items to remove, by value or by item name. */
  remove?: Record<string, unknown[]>;
  /** Merged into stats; a null value deletes the stat. */
  stats?: Record<string, unknown>;
  notes?: string;
  delete?: boolean;
}

export interface ApplyResult {
  name: string;
  entity?: TrackedEntity;
  created: boolean;
  deleted: boolean;
  changes: StateChange[];
  warnings: string[];
}

export type ChangeHook = (change: StateChange, store: StateStore) => void;

export class StateStore {
  private readonly entities = new Map<string, TrackedEntity>();

  constructor(
    readonly declaration: TrackerDeclaration,
    private readonly hook?: ChangeHook,
  ) {}

  static normalise(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/[\s-]+/g, ' ')
      .trim();
  }

  get size(): number {
    return this.entities.size;
  }

  list(): TrackedEntity[] {
    return [...this.entities.values()];
  }

  /**
   * Finds an entity by name, alias, or (for a one-word name) a unique first word, so
   * "Hilde" finds "Hilde Brannoc". Never guesses between several candidates.
   */
  find(name: string): { entity?: TrackedEntity; error?: string } {
    const key = StateStore.normalise(name);
    if (!key) return { error: 'No name given.' };
    const exact = this.entities.get(key);
    if (exact) return { entity: exact };

    const byAlias = this.list().filter((e) => (e.aliases ?? []).some((a) => StateStore.normalise(a) === key));
    if (byAlias.length === 1) return { entity: byAlias[0] };

    if (!key.includes(' ')) {
      const byFirstWord = this.list().filter((e) => StateStore.normalise(e.name).split(' ')[0] === key);
      if (byFirstWord.length === 1) return { entity: byFirstWord[0] };
      if (byFirstWord.length > 1) {
        return { error: `"${name}" could be ${byFirstWord.map((e) => e.name).join(', ')}. Use the full name.` };
      }
    }
    const known = this.list().map((e) => e.name);
    return {
      error: `No tracked entity named "${name}".` + (known.length ? ` Tracked: ${known.join(', ')}.` : ''),
    };
  }

  /** Applies one entity's changes, then runs the rule hook for each change. */
  apply(op: EntityOp): ApplyResult {
    const warnings: string[] = [];
    const changes: StateChange[] = [];
    const name = typeof op.name === 'string' ? op.name.trim() : '';
    const result: ApplyResult = { name, created: false, deleted: false, changes, warnings };
    if (!name) {
      warnings.push('An entry had no name and was skipped.');
      return result;
    }

    const found = this.find(name);
    if (op.delete) {
      if (found.entity) {
        this.entities.delete(StateStore.normalise(found.entity.name));
        result.deleted = true;
        result.name = found.entity.name;
      } else {
        warnings.push(found.error ?? `"${name}" is not tracked.`);
      }
      return result;
    }

    // A full name that matches nothing is a new entity. A short name that is ambiguous
    // is an error, so "goblin" never silently creates a ninth goblin.
    if (!found.entity && found.error?.includes('could be')) {
      warnings.push(found.error);
      return result;
    }
    let entity = found.entity;
    if (!entity) {
      entity = { name, counters: {}, texts: {}, lists: {}, stats: {} };
      this.entities.set(StateStore.normalise(name), entity);
      result.created = true;
      changes.push({ entity, field: 'name', kind: 'created' });
    }
    result.entity = entity;
    result.name = entity.name;

    if (typeof op.kind === 'string' && op.kind) {
      const kinds = this.declaration.kinds;
      if (kinds.length > 0 && !kinds.includes(op.kind)) {
        warnings.push(`Unknown kind "${op.kind}" for ${entity.name}; kinds are ${kinds.join(', ')}.`);
      } else {
        entity.kind = op.kind;
      }
    }
    if (Array.isArray(op.aliases)) {
      const aliases = new Set([...(entity.aliases ?? []), ...op.aliases.filter((a) => typeof a === 'string')]);
      entity.aliases = [...aliases];
    }

    for (const [field, value] of Object.entries(op.set ?? {})) {
      if (field in this.declaration.counters) {
        const before = entity.counters[field] ? { ...entity.counters[field]! } : undefined;
        const next = this.counterFromValue(value, before);
        if (!next) {
          warnings.push(`${entity.name}: "${field}" needs a number or { current, max }.`);
          continue;
        }
        entity.counters[field] = this.clamp(field, next);
        changes.push({ entity, field, kind: 'counter', before, after: { ...entity.counters[field]! } });
      } else if (field in this.declaration.texts) {
        if (typeof value !== 'string') {
          warnings.push(`${entity.name}: "${field}" needs text.`);
          continue;
        }
        const before = entity.texts[field];
        entity.texts[field] = value;
        changes.push({ entity, field, kind: 'text', before, after: value });
      } else {
        warnings.push(`${entity.name}: cannot set "${field}". ${this.describeFields()}`);
      }
    }

    for (const [field, delta] of Object.entries(op.adjust ?? {})) {
      if (!(field in this.declaration.counters) || typeof delta !== 'number' || !Number.isFinite(delta)) {
        warnings.push(`${entity.name}: cannot adjust "${field}"; adjust takes a number for a counter.`);
        continue;
      }
      const existing = entity.counters[field];
      if (!existing) {
        warnings.push(`${entity.name}: "${field}" has no value yet; set it before adjusting it.`);
        continue;
      }
      const before = { ...existing };
      entity.counters[field] = this.clamp(field, { ...existing, current: existing.current + delta });
      changes.push({ entity, field, kind: 'counter', before, after: { ...entity.counters[field]! } });
    }

    for (const [field, items] of Object.entries(op.add ?? {})) {
      if (!(field in this.declaration.lists) || !Array.isArray(items)) {
        warnings.push(`${entity.name}: cannot add to "${field}". ${this.describeFields()}`);
        continue;
      }
      const before = [...(entity.lists[field] ?? [])];
      for (const item of items) this.addItem(entity, field, item, warnings);
      changes.push({ entity, field, kind: 'list', before, after: [...(entity.lists[field] ?? [])] });
    }

    for (const [field, items] of Object.entries(op.remove ?? {})) {
      if (!(field in this.declaration.lists) || !Array.isArray(items)) {
        warnings.push(`${entity.name}: cannot remove from "${field}". ${this.describeFields()}`);
        continue;
      }
      const before = [...(entity.lists[field] ?? [])];
      for (const item of items) {
        if (!this.removeItem(entity, field, item)) {
          warnings.push(`${entity.name}: "${StateStore.itemName(item)}" is not in ${field}.`);
        }
      }
      changes.push({ entity, field, kind: 'list', before, after: [...(entity.lists[field] ?? [])] });
    }

    if (op.stats && typeof op.stats === 'object') {
      const before = { ...entity.stats };
      for (const [stat, value] of Object.entries(op.stats)) {
        if (Object.keys(this.declaration.stats).length > 0 && !(stat in this.declaration.stats)) {
          warnings.push(`${entity.name}: unknown stat "${stat}"; stats are ${Object.keys(this.declaration.stats).join(', ')}.`);
          continue;
        }
        if (value === null) delete entity.stats[stat];
        else entity.stats[stat] = value;
      }
      changes.push({ entity, field: 'stats', kind: 'stats', before, after: { ...entity.stats } });
    }

    if (typeof op.notes === 'string') {
      const before = entity.notes;
      entity.notes = op.notes;
      changes.push({ entity, field: 'notes', kind: 'notes', before, after: op.notes });
    }

    if (this.hook) for (const change of changes) this.hook(change, this);
    return result;
  }

  // ── Helpers for rule hooks and tools (no hook re-entry) ──────────────────

  hasItem(entity: TrackedEntity, list: string, name: string): boolean {
    const key = name.toLowerCase();
    return (entity.lists[list] ?? []).some((i) => StateStore.itemName(i).toLowerCase() === key);
  }

  addItem(entity: TrackedEntity, list: string, item: unknown, warnings: string[] = []): void {
    const decl = this.declaration.lists[list];
    const items = (entity.lists[list] ??= []);
    if (decl?.item) {
      const obj = typeof item === 'string' ? { name: item } : item;
      if (!obj || typeof obj !== 'object' || typeof (obj as { name?: unknown }).name !== 'string') {
        warnings.push(`${entity.name}: items in ${list} need a name.`);
        return;
      }
      const name = (obj as { name: string }).name.toLowerCase();
      const at = items.findIndex((i) => StateStore.itemName(i).toLowerCase() === name);
      if (at >= 0) items[at] = { ...(items[at] as object), ...(obj as object) };
      else items.push({ ...(obj as object) });
    } else {
      const text = typeof item === 'string' ? item.trim() : StateStore.itemName(item);
      if (text && !this.hasItem(entity, list, text)) items.push(text);
    }
  }

  removeItem(entity: TrackedEntity, list: string, item: unknown): boolean {
    const items = entity.lists[list] ?? [];
    const name = StateStore.itemName(item).toLowerCase();
    const at = items.findIndex((i) => StateStore.itemName(i).toLowerCase() === name);
    if (at < 0) return false;
    items.splice(at, 1);
    return true;
  }

  static itemName(item: unknown): string {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      return (item as { name: string }).name;
    }
    return String(item);
  }

  private counterFromValue(value: unknown, before?: Counter): Counter | null {
    if (typeof value === 'number' && Number.isFinite(value)) return { ...before, current: value };
    if (typeof value === 'string') {
      // "3/3", "-2 / 8" or "5": the way HP is usually written.
      const m = /^\s*(-?\d+)\s*(?:\/\s*(\d+)\s*)?$/.exec(value);
      if (!m) return null;
      const current = Number(m[1]);
      const max = m[2] !== undefined ? Number(m[2]) : before?.max;
      return max === undefined ? { current } : { current, max };
    }
    if (value && typeof value === 'object') {
      const v = value as { current?: unknown; max?: unknown };
      const current = typeof v.current === 'number' ? v.current : before?.current;
      if (typeof current !== 'number') return null;
      const max = typeof v.max === 'number' ? v.max : before?.max;
      return max === undefined ? { current } : { current, max };
    }
    return null;
  }

  private clamp(field: string, counter: Counter): Counter {
    const decl = this.declaration.counters[field] ?? {};
    let current = counter.current;
    const max = counter.max ?? decl.max;
    if (typeof max === 'number' && current > max) current = max;
    if (typeof decl.min === 'number' && current < decl.min) current = decl.min;
    return { ...counter, current };
  }

  private describeFields(): string {
    const d = this.declaration;
    const parts = [
      Object.keys(d.counters).length ? `counters: ${Object.keys(d.counters).join(', ')}` : '',
      Object.keys(d.texts).length ? `text: ${Object.keys(d.texts).join(', ')}` : '',
      Object.keys(d.lists).length ? `lists: ${Object.keys(d.lists).join(', ')}` : '',
    ].filter(Boolean);
    return parts.length ? `Tracked fields are ${parts.join('; ')}.` : '';
  }

  // ── Display ──────────────────────────────────────────────────────────────

  static formatEntity(e: TrackedEntity, hiddenStats: string[] = []): string {
    const parts: string[] = [];
    for (const [k, c] of Object.entries(e.counters)) parts.push(c.max !== undefined ? `${k} ${c.current}/${c.max}` : `${k} ${c.current}`);
    for (const [k, v] of Object.entries(e.texts)) if (v) parts.push(`${k}: ${v}`);
    for (const [k, items] of Object.entries(e.lists)) {
      if (items.length === 0) continue;
      const shown = items.map((i) => {
        const count = i && typeof i === 'object' ? (i as { count?: unknown }).count : undefined;
        return typeof count === 'number' ? `${StateStore.itemName(i)} (${count})` : StateStore.itemName(i);
      });
      parts.push(`${k}: ${shown.join(', ')}`);
    }
    const stats = Object.entries(e.stats)
      .filter(([k]) => !hiddenStats.includes(k))
      .map(([k, v]) => `${k} ${Array.isArray(v) ? v.join('/') : String(v)}`)
      .join(', ');
    if (stats) parts.push(stats);
    if (e.notes) parts.push(e.notes);
    const label = e.kind ? `${e.name} (${e.kind})` : e.name;
    return `- ${label}: ${parts.join(' | ') || '(no details)'}`;
  }

  format(): string {
    return this.list().map((e) => StateStore.formatEntity(e, this.declaration.hiddenStats)).join('\n');
  }

  // ── Persistence ──────────────────────────────────────────────────────────

  toJSON(): TrackedStateJson {
    return { version: 2, entities: structuredClone(this.list()) };
  }

  /**
   * Restores saved state. Also reads the first tracker's format (a map of
   * { name, hp, resources, conditions, notes } strings), mapping each field to a
   * declared text field, counter or list where one exists, otherwise into notes.
   */
  static fromJSON(json: unknown, declaration: TrackerDeclaration, hook?: ChangeHook): StateStore {
    const store = new StateStore(declaration, hook);
    if (!json || typeof json !== 'object') return store;
    const saved = json as Partial<TrackedStateJson>;
    if (saved.version === 2 && Array.isArray(saved.entities)) {
      for (const e of saved.entities) {
        if (!e || typeof e.name !== 'string') continue;
        store.entities.set(StateStore.normalise(e.name), {
          ...e,
          counters: e.counters ?? {},
          texts: e.texts ?? {},
          lists: e.lists ?? {},
          stats: e.stats ?? {},
        });
      }
      return store;
    }
    for (const legacy of Object.values(json as Record<string, unknown>)) {
      if (!legacy || typeof legacy !== 'object') continue;
      const l = legacy as Record<string, unknown>;
      if (typeof l.name !== 'string') continue;
      const entity: TrackedEntity = { name: l.name, counters: {}, texts: {}, lists: {}, stats: {} };
      const notes: string[] = [];
      for (const field of ['hp', 'resources', 'conditions', 'notes']) {
        const value = l[field];
        if (typeof value !== 'string' || !value) continue;
        if (field in declaration.texts) {
          entity.texts[field] = value;
        } else if (field in declaration.counters) {
          const m = /^\s*(-?\d+)\s*(?:\/\s*(\d+))?/.exec(value);
          if (m) entity.counters[field] = m[2] ? { current: Number(m[1]), max: Number(m[2]) } : { current: Number(m[1]) };
          else notes.push(`${field}: ${value}`);
        } else if (field in declaration.lists) {
          entity.lists[field] = value.split(',').map((s) => s.trim()).filter((s) => s && s !== 'none');
        } else {
          notes.push(field === 'notes' ? value : `${field}: ${value}`);
        }
      }
      if (notes.length) entity.notes = notes.join('; ');
      store.entities.set(StateStore.normalise(entity.name), entity);
    }
    return store;
  }
}
