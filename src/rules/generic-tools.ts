/**
 * Tools every rules module gets: update_party_state, built from the module's tracker
 * declaration, and one lookup tool per reference index.
 */
import { LLMTool } from '../types';
import type { ReferenceDecl, RulesContext, RulesModule, RulesTool, TrackerDeclaration } from './module';
import type { EntityOp } from './state-store';

// ── Lookup tool definitions ──────────────────────────────────────────────────

export const LOOKUP_SPELL_TOOL: LLMTool = {
  name: 'lookup_spell',
  description:
    "Look up a spell's full description from the game system's books: range, duration, area of effect, casting time, saving throw and effect. Use it for every spell anyone casts — PC, NPC or monster — instead of query_rules or memory. Spells with the same name can differ by class, so give casterClass when you know it.",
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: "Spell name, e.g. 'Sleep'" },
      casterClass: {
        type: 'string',
        enum: ['cleric', 'druid', 'illusionist', 'magic-user'],
        description: 'Class casting the spell',
      },
    },
    required: ['name'],
  },
};

export const LOOKUP_MONSTER_TOOL: LLMTool = {
  name: 'lookup_monster',
  description:
    "Look up a monster's standard entry from the game system's books: stats, special abilities, immunities, morale and treasure. A module or wiki stat block for a particular creature or lair (fixed hit points, numbers, treasure) overrides this standard entry.",
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: "Monster name, e.g. 'Goblin'" },
    },
    required: ['name'],
  },
};

export const LOOKUP_MAGIC_ITEM_TOOL: LLMTool = {
  name: 'lookup_magic_item',
  description:
    "Look up a magic item's description from the game system's books: potions, scrolls, rings, rods, staves, wands, magic armour and weapons, miscellaneous magic, cursed items and artifacts. Use it whenever a magic item is found, identified or used. Results show which classes can use the item.",
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: "Item name, e.g. 'Ring of Protection' or 'Healing'" },
      type: {
        type: 'string',
        enum: [
          'potion',
          'scroll',
          'rod-staff-or-wand',
          'armour-or-shield',
          'sword',
          'weapon',
          'miscellaneous-magic',
          'ring',
          'cursed-item',
          'artifact',
        ],
        description: 'Kind of item, when names could clash (a Healing potion and a Staff of Healing)',
      },
    },
    required: ['name'],
  },
};

/** The spell, monster and magic item indexes, for any rules directory that has the files. */
export const STANDARD_REFERENCES: ReferenceDecl[] = [
  { tool: LOOKUP_SPELL_TOOL, file: 'spells.json', categoryField: 'casterClass' },
  { tool: LOOKUP_MONSTER_TOOL, file: 'monsters.json' },
  { tool: LOOKUP_MAGIC_ITEM_TOOL, file: 'magic-items.json', categoryField: 'type' },
];

export function lookupTool(ref: ReferenceDecl): RulesTool {
  return {
    definition: ref.tool,
    countsTowardLimit: false,
    parallelSafe: true,
    run(input: unknown, ctx: RulesContext) {
      const index = ctx.references[ref.tool.name];
      if (!index) return { error: 'No reference index is installed for this game system.' };
      const i = (input ?? {}) as Record<string, unknown>;
      const category = ref.categoryField ? i[ref.categoryField] : undefined;
      return index.lookup(String(i.name ?? ''), typeof category === 'string' ? category : undefined);
    },
  };
}

// ── update_party_state ───────────────────────────────────────────────────────

function counterSchema(): Record<string, unknown> {
  return {
    anyOf: [
      { type: 'number' },
      { type: 'string', description: 'current/max, e.g. "3/3"' },
      {
        type: 'object',
        properties: { current: { type: 'number' }, max: { type: 'number' } },
      },
    ],
  };
}

function itemSchema(decl: TrackerDeclaration, list: string): Record<string, unknown> {
  const item = decl.lists[list]?.item;
  if (!item) return { type: 'string' };
  const properties: Record<string, unknown> = {};
  for (const [field, description] of Object.entries(item)) {
    properties[field] = { description };
  }
  return { type: 'object', properties, required: ['name'] };
}

export function updatePartyStateDefinition(decl: TrackerDeclaration): LLMTool {
  const counters = Object.keys(decl.counters);
  const texts = Object.keys(decl.texts);
  const lists = Object.keys(decl.lists);

  const setProps: Record<string, unknown> = {};
  for (const c of counters) setProps[c] = { ...counterSchema(), description: decl.counters[c]!.description ?? c };
  for (const t of texts) setProps[t] = { type: 'string', description: decl.texts[t] };
  const adjustProps: Record<string, unknown> = {};
  for (const c of counters) adjustProps[c] = { type: 'number', description: `Change to current ${c}, e.g. -3` };
  const addProps: Record<string, unknown> = {};
  const removeProps: Record<string, unknown> = {};
  for (const l of lists) {
    addProps[l] = { type: 'array', items: itemSchema(decl, l), description: decl.lists[l]!.description ?? l };
    removeProps[l] = { type: 'array', items: { type: 'string' }, description: `Names to remove from ${l}` };
  }
  const statProps: Record<string, unknown> = {};
  for (const [s, description] of Object.entries(decl.stats)) statProps[s] = { description };

  const entity: Record<string, unknown> = {
    name: { type: 'string', description: 'Name as on the sheet or as you introduced it ("goblin 2")' },
    ...(decl.kinds.length ? { kind: { type: 'string', enum: decl.kinds } } : {}),
    ...(counters.length + texts.length ? { set: { type: 'object', properties: setProps } } : {}),
    ...(counters.length ? { adjust: { type: 'object', properties: adjustProps } } : {}),
    ...(lists.length
      ? { add: { type: 'object', properties: addProps }, remove: { type: 'object', properties: removeProps } }
      : {}),
    ...(Object.keys(statProps).length ? { stats: { type: 'object', properties: statProps } } : {}),
    notes: { type: 'string', description: 'Anything else to remember (replaces the previous note)' },
    delete: { type: 'boolean', description: 'Stop tracking this entity (e.g. a dead foe)' },
  };

  const fieldSummary = [
    counters.length ? `counters (set or adjust): ${counters.join(', ')}` : '',
    texts.length ? `text (set): ${texts.join(', ')}` : '',
    lists.length ? `lists (add/remove): ${lists.join(', ')}` : '',
    Object.keys(decl.stats).length ? `stats: ${Object.keys(decl.stats).join(', ')}` : '',
  ].filter(Boolean);

  return {
    name: 'update_party_state',
    description: [
      'Bookkeeping: record the state of everything whose numbers you must not lose — every PC',
      'and retainer, plus any foe you are tracking. The tracked state is shown to you at the top',
      'of every player turn, so it survives history summaries. Update it whenever it changes:',
      'damage or healing, a spell cast, ammunition used, someone falling or being bound. Send',
      'only what changed; everything else keeps its value. A new name starts a new entry.',
      fieldSummary.length ? `Tracked: ${fieldSummary.join('; ')}.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        entities: { type: 'array', items: { type: 'object', properties: entity, required: ['name'] } },
      },
      required: ['entities'],
    },
  };
}

export function updatePartyStateTool(decl: TrackerDeclaration): RulesTool {
  return {
    definition: updatePartyStateDefinition(decl),
    countsTowardLimit: false,
    bookkeeping: true,
    parallelSafe: true,
    run(input: unknown, ctx: RulesContext) {
      const raw = (input ?? {}) as { entities?: unknown };
      const ops = Array.isArray(raw.entities) ? (raw.entities as EntityOp[]) : [];
      const updated: string[] = [];
      const removed: string[] = [];
      const warnings: string[] = [];
      for (const op of ops) {
        const r = ctx.state.apply(op ?? ({} as EntityOp));
        warnings.push(...r.warnings);
        if (r.deleted) removed.push(r.name);
        else if (r.entity) updated.push(r.name);
      }
      return {
        acknowledged: true,
        ...(updated.length ? { updated } : {}),
        ...(removed.length ? { removed } : {}),
        ...(warnings.length ? { warnings } : {}),
        tracked: ctx.state.size,
      };
    },
  };
}

/** Every tool the module gives the GM: update_party_state, lookups, then system tools. */
export function moduleTools(module: RulesModule, available: Set<string>): RulesTool[] {
  return [
    updatePartyStateTool(module.tracker),
    ...module.references.filter((r) => available.has(r.tool.name)).map(lookupTool),
    ...(module.tools?.() ?? []),
  ];
}
