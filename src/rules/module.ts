/**
 * Rules modules: everything game-system specific that the GM's tools need.
 *
 * A module declares what the tracker holds (counters, lists, text fields, stats), which
 * reference indexes become lookup tools, which system tools the GM gets (resolve_attack
 * for OSRIC, resolve_move for PbtA), and rule hooks that run on every state change.
 * Everything else (the state store, update_party_state, the per-turn block, dice
 * logging) is generic. See docs/rules-calculator-design.md.
 */
import { CampaignConfig, LLMTool, PcSnapshot } from '../types';
import { ReferenceIndex } from '../tools/reference-index';
import type { StateStore, TrackedEntity } from './state-store';

// ── Tracker declaration ──────────────────────────────────────────────────────

export interface CounterDecl {
  description?: string;
  /** Lowest value the counter can take (OSRIC hp: -10). */
  min?: number;
  /** True when each entity has its own maximum (hp 3/8). */
  hasMax?: boolean;
  /** A fixed maximum for every entity (Blades stress: 9). */
  max?: number;
}

export interface ListDecl {
  description?: string;
  /**
   * Field names and short descriptions for structured items (weapons). Items must have
   * a `name`. Omit for lists of plain strings (conditions, spells).
   */
  item?: Record<string, string>;
}

export interface TrackerDeclaration {
  /** Kinds of entity (pc, monster, npc, clock). Empty means any kind. */
  kinds: string[];
  counters: Record<string, CounterDecl>;
  /** Free-text fields that replace on update (the default module's hp, resources). */
  texts: Record<string, string>;
  lists: Record<string, ListDecl>;
  /** Fixed characteristics (ac, hd, alignment), merged on update. */
  stats: Record<string, string>;
  /** Stats the tools use but the per-turn block leaves out (a PC's class, STR, armour). */
  hiddenStats?: string[];
}

// ── References ───────────────────────────────────────────────────────────────

export interface ReferenceDecl {
  /** The lookup tool's definition. Its input must have `name`. */
  tool: LLMTool;
  /** Index file in the rules directory, e.g. spells.json. */
  file: string;
  /** Input field that narrows by entry category (lookup_spell's casterClass). */
  categoryField?: string;
}

// ── Tools and context ────────────────────────────────────────────────────────

export interface RolledDice {
  expression: string;
  rolls: number[];
  modifier: number;
  total: number;
}

/** Dice for rules tools: every roll is logged like a roll_dice call. */
export interface DiceService {
  roll(expression: string, reason: string, options?: { secret?: boolean }): RolledDice;
}

export interface RulesContext {
  module: RulesModule;
  state: StateStore;
  dice: DiceService;
  references: Record<string, ReferenceIndex>;
  campaign: CampaignConfig;
  /** The campaign's adventure module text, for monster stats (read when first used). */
  moduleText?: () => string;
}

export interface RulesTool {
  definition: LLMTool;
  /** False for dice-like and bookkeeping tools a combat round needs many of. */
  countsTowardLimit: boolean;
  /** Still offered once after the per-turn tool limit, so state gets recorded. */
  bookkeeping?: boolean;
  /** False when calls must run one at a time, in the order the GM sent them. */
  parallelSafe: boolean;
  run(input: unknown, ctx: RulesContext): unknown;
}

export interface StateChange {
  entity: TrackedEntity;
  field: string;
  kind: 'counter' | 'text' | 'list' | 'stats' | 'notes' | 'created';
  before?: unknown;
  after?: unknown;
}

export interface RulesModule {
  id: string;
  tracker: TrackerDeclaration;
  references: ReferenceDecl[];
  /** System tools such as resolve_attack. */
  tools?(): RulesTool[];
  /**
   * Rule hook, run after every change made through the store. May change the entity
   * further (OSRIC: 0 hp adds "unconscious"). Changes it makes do not re-run the hook.
   */
  onChange?(change: StateChange, state: StateStore): void;
  /**
   * Fills the tracker from the PC sheets at session start. Returns problems found on
   * the sheets (AC parts that don't add up), for the operator.
   */
  seed?(pcs: PcSnapshot[], state: StateStore, page?: Record<string, unknown>): string[] | void;
  /**
   * A tracked character's current values under the sheet's own frontmatter names
   * (OSRIC hp_current; Masks label_danger, condition_afraid), plus any display fields
   * the campaign's party line uses ({conditions}). They fill the party line and the
   * recap's sheet updates, so the wiki can be brought up to date by hand.
   */
  sheetFields?(entity: TrackedEntity, state: StateStore): Record<string, unknown>;
  /**
   * Values for the state page (Masks team_pool, the Labels snapshot), filled into the
   * campaign's state page template. `page` holds the state page's frontmatter.
   */
  pageFields?(state: StateStore): Record<string, unknown>;
  /** The opening instruction when seed() has filled the tracker from the sheets. */
  seededOpening?: string;
  /** Extra prompt text explaining the module's tools, appended to the GM prompt. */
  promptNotes?: string;
}
