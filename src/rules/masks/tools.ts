/**
 * The Masks tools (docs/masks-module-design.md, step 3):
 * - make_move: a hero's move, with the right Label, condition penalties, Influence,
 *   bonuses, burn and the +4/−3 cap; marks potential on a miss.
 * - after_roll: Team, defend vs a PC, and taking advantage of Influence, after the roll.
 * - shift_labels: a Label shift, with the cap rule and the Influence check.
 * - influence: give, remove, or take advantage of Influence.
 */
import type { RulesContext, RulesTool } from '../module';
import type { StateStore, TrackedEntity } from '../state-store';
import { CONDITIONS, Condition, Label, LABELS, MasksData, Move, key, signed, titleCase } from './data';

const TEAM = 'Team';

// ── Shared helpers ───────────────────────────────────────────────────────────

export interface Modifier {
  value: number;
  reason: string;
}

type Band = 'strong hit' | 'weak hit' | 'miss';
const band = (total: number): Band => (total >= 10 ? 'strong hit' : total >= 7 ? 'weak hit' : 'miss');

/** The last roll each hero made, so after_roll can change it. Not saved across restarts. */
interface LastRoll {
  who: string;
  move: string;
  dice: number[];
  parts: Modifier[];
  /** Added after the roll (Team, Influence, defend). */
  after: Modifier[];
  inverted: boolean;
  missMarked: boolean;
}
const LAST = new WeakMap<StateStore, Map<string, LastRoll>>();
const lastRolls = (state: StateStore) => {
  let m = LAST.get(state);
  if (!m) LAST.set(state, (m = new Map()));
  return m;
};

function capped(parts: Modifier[], cap: [number, number]): { mod: number; note: string } {
  const raw = parts.reduce((s, p) => s + p.value, 0);
  const mod = Math.max(cap[0], Math.min(cap[1], raw));
  return { mod, note: mod !== raw ? ` (${signed(raw)} capped at ${signed(mod)})` : '' };
}

function describe(parts: Modifier[]): string {
  return parts.map((p) => ` ${p.value < 0 ? '−' : '+'}${Math.abs(p.value)} ${p.reason}`).join('');
}

/** Same person: the entity's name or one of its aliases. */
function isSame(name: unknown, e: TrackedEntity): boolean {
  const k = key(String(name));
  return k === key(e.name) || (e.aliases ?? []).some((a) => key(a) === k);
}

/** Does `holder` have Influence over `over`? */
export function holdsInfluence(holder: TrackedEntity, over: TrackedEntity): boolean {
  return (over.lists.influence_held_by ?? []).some((i) => isSame(i, holder));
}

const conditionsOf = (e: TrackedEntity) =>
  (e.lists.conditions ?? []).map((c) => String(c).toLowerCase()).filter((c): c is Condition => (CONDITIONS as readonly string[]).includes(c));

/** Marks a condition; with all five marked, the hero is taken out instead (book p. 82). */
export function markCondition(state: StateStore, e: TrackedEntity, condition: string): string {
  const c = condition.toLowerCase();
  const marked = conditionsOf(e);
  if (marked.length >= CONDITIONS.length) {
    state.addItem(e, 'conditions', 'taken out');
    return `${e.name} has all five conditions marked and is taken out of the scene.`;
  }
  if (marked.includes(c as Condition)) return `${e.name} already has ${titleCase(c)} marked; mark a different condition.`;
  state.addItem(e, 'conditions', c);
  return `${e.name} marks ${titleCase(c)}.`;
}

function markPotential(state: StateStore, e: TrackedEntity, delta: 1 | -1): string {
  const before = e.counters.potential?.current ?? 0;
  if (delta < 0 && before === 0 && state.hasItem(e, 'pending', 'advance due')) {
    // The miss that filled the track turned into a hit: undo the advance.
    state.removeItem(e, 'pending', 'advance due');
    state.apply({ name: e.name, set: { potential: 4 } });
    return `${e.name} potential back to 4 (no advance yet).`;
  }
  state.apply({ name: e.name, adjust: { potential: delta } });
  const after = state.find(e.name).entity!;
  if (state.hasItem(after, 'pending', 'advance due') && delta > 0 && (after.counters.potential?.current ?? 0) === 0) {
    return `${e.name} marks potential: 5 of 5. The track clears and an advance is due (ask the player to choose one).`;
  }
  return `${e.name} potential ${before} → ${after.counters.potential?.current ?? 0}.`;
}

function hero(ctx: RulesContext, name: string): { e?: TrackedEntity; error?: string } {
  const found = ctx.state.find(name);
  if (!found.entity) return { error: found.error };
  if (found.entity.kind !== 'pc') {
    return { error: `${found.entity.name} is not a hero. NPCs and villains don't roll moves in Masks; make a GM move or a villain condition move instead.` };
  }
  return { e: found.entity };
}

/** A tracked entity, or a new NPC entry for someone mentioned for the first time. */
function person(ctx: RulesContext, name: string): TrackedEntity {
  const found = ctx.state.find(name);
  if (found.entity) return found.entity;
  return ctx.state.apply({ name, kind: 'npc' }).entity!;
}

function teamPool(ctx: RulesContext): TrackedEntity {
  return ctx.state.find(TEAM).entity ?? ctx.state.apply({ name: TEAM, kind: 'team', set: { team: 1 } }).entity!;
}

const resultText = (total: number, inverted: boolean): string => {
  const b = band(total);
  if (!inverted) return b.toUpperCase();
  return b === 'miss' ? 'MISS: they stand strong (the best result)' : `${b.toUpperCase()} (inverted: worse)`;
};

// ── make_move ────────────────────────────────────────────────────────────────

export interface MakeMoveInput {
  who: string;
  move: string;
  target?: string;
  /** Roll with this Label instead (act selfishly, or a ruling). */
  label?: string;
  /** Items from the hero's bonuses list used on this roll; forward ones are removed. */
  use?: string[];
  modifiers?: Modifier[];
  /** Enter battle as a team. */
  battle?: { same_purpose?: boolean; mistrust?: boolean; ill_prepared?: boolean; leader_marks_condition?: string };
}

const PLAYBOOK_MOVE = (m: Move) => !['basic', 'team', 'session'].includes(m.category);

function rollLabel(m: Move, e: TrackedEntity): { label?: Label; error?: string } {
  if (m.roll === 'mentor_embodies' || m.roll === 'mentor_denies') {
    const l = MasksData.label(e.stats[m.roll]);
    return l ? { label: l } : { error: `${e.name} has no ${m.roll} recorded; set it with update_party_state stats.` };
  }
  if (m.roll === 'mask') {
    const l = MasksData.label(e.stats.mask_label);
    return l ? { label: l } : { error: `${e.name} has no mask_label recorded; set it with update_party_state stats.` };
  }
  return MasksData.label(m.roll) ? { label: m.roll as Label } : {};
}

function enterBattle(input: MakeMoveInput, ctx: RulesContext, leader: TrackedEntity): string[] {
  const out: string[] = [];
  const heroes = ctx.state.list().filter((x) => x.kind === 'pc' && x !== leader);
  const parts: Modifier[] = [{ value: 2, reason: 'entering battle as a team' }];
  if (heroes.length && heroes.every((h) => holdsInfluence(leader, h))) parts.push({ value: 1, reason: `${leader.name} has Influence over every teammate` });
  if (input.battle?.same_purpose) parts.push({ value: 1, reason: 'everyone has the same purpose' });
  const removals: Modifier[] = [];
  if (input.battle?.mistrust) removals.push({ value: -1, reason: 'someone mistrusts the leader or team' });
  if (input.battle?.ill_prepared) removals.push({ value: -1, reason: 'ill-prepared or off-balance' });
  if (removals.length && input.battle?.leader_marks_condition) {
    const dropped = removals.pop()!;
    out.push(`${markCondition(ctx.state, leader, input.battle.leader_marks_condition)} No Team removed for "${dropped.reason}".`);
  }
  parts.push(...removals);
  if (ctx.state.hasItem(leader, 'moves', 'Captain')) {
    parts.push({ value: 1, reason: 'Captain' });
    ctx.state.addItem(leader, 'bonuses', '+1 forward (Captain)');
    out.push(`${leader.name} carries +1 forward (Captain).`);
  }
  const total = Math.max(0, parts.reduce((s, p) => s + p.value, 0));
  const pool = teamPool(ctx);
  const before = pool.counters.team?.current ?? 0;
  ctx.state.apply({ name: TEAM, adjust: { team: total } });
  out.unshift(`Enter battle as a team, led by ${leader.name}:${describe(parts)} = ${total} Team. Pool ${before} → ${before + total}.`);
  return out;
}

export function makeMove(input: MakeMoveInput, ctx: RulesContext, data: MasksData): { results: string[] } {
  const { e, error } = hero(ctx, input.who);
  if (!e) return { results: [error!] };
  const m = data.move(input.move);
  if (!m) {
    const hits = ctx.references.lookup_move?.lookup(input.move);
    const near = [...(hits?.matches.map((x) => x.name) ?? []), ...(hits?.related ?? [])].slice(0, 4);
    return { results: [`No move named "${input.move}".${near.length ? ` Did you mean: ${near.join(', ')}?` : ''}`] };
  }
  if (m.name === 'Enter battle as a team') return { results: enterBattle(input, ctx, e) };

  const known = (e.lists.moves ?? []).map(String);
  if (PLAYBOOK_MOVE(m) && known.length && !known.some((k) => key(k) === key(m.name))) {
    return { results: [`${e.name} doesn't have ${m.name} (moves: ${known.join(', ')}). If they took it, add it with update_party_state.`] };
  }

  const notes: string[] = [];
  if (m.burn) {
    const burn = e.counters.burn?.current ?? 0;
    if (burn < m.burn) return { results: [`${m.name} needs ${m.burn} burn; ${e.name} holds ${burn}. Charge up with the Burn move first.`] };
    ctx.state.apply({ name: e.name, adjust: { burn: -m.burn } });
    notes.push(`${e.name} spends ${m.burn} burn (${burn} → ${burn - m.burn}).`);
  }
  if (m.roll === null) {
    const outcome = m.name === 'Overcharge' ? ' Unleash your powers counts as a 10+ (no roll).' : '';
    return { results: [`${e.name}: ${m.name} doesn't roll.${outcome}`, ...notes, m.text] };
  }

  // The basic move this one stands for decides the condition penalty and options.
  const base = m.uses ? data.move(m.uses) : undefined;
  const penalty = m.penalty ?? base?.penalty;
  const parts: Modifier[] = [];

  let label: Label | undefined;
  if (input.label) {
    label = MasksData.label(input.label);
    if (!label) return { results: [`"${input.label}" is not a Label (${LABELS.join(', ')}).`] };
  } else {
    const r = rollLabel(m, e);
    if (r.error) return { results: [r.error] };
    label = r.label;
  }
  const marked = conditionsOf(e);
  if (label) parts.push({ value: e.counters[label]?.current ?? 0, reason: titleCase(label) });
  else if (m.roll === 'conditions') {
    let n = marked.length;
    if (m.name === 'I am not my body') n = Math.max(0, n - 2);
    parts.push({ value: n, reason: m.name === 'I am not my body' ? 'conditions marked − 2' : 'conditions marked' });
  }

  if (penalty && marked.includes(penalty)) parts.push({ value: -2, reason: titleCase(penalty) });
  const unleash = (m.uses ?? m.name) === 'Unleash your powers';
  if (unleash && marked.includes('angry') && ctx.state.hasItem(e, 'moves', 'Thick and thin skinned')) {
    parts.push({ value: 1, reason: 'Thick and thin skinned (Angry)' });
  }
  if (m.name === "Reject someone's Influence" && ctx.state.hasItem(e, 'moves', "I don't care what you think!")) {
    parts.push({ value: 2, reason: "I don't care what you think!" });
  }
  if (m.name === 'Venting frustration') {
    if (!marked.includes('angry')) return { results: [`Venting frustration needs ${e.name} to be Angry.`] };
    ctx.state.removeItem(e, 'conditions', 'angry');
    notes.push(`${e.name} clears Angry (Venting frustration).`);
  }

  if (input.target) {
    const t = ctx.state.find(input.target).entity;
    if (t && t !== e && holdsInfluence(e, t)) parts.push({ value: 1, reason: `Influence over ${t.name}` });
  }
  for (const used of input.use ?? []) {
    const item = (e.lists.bonuses ?? []).find((b) => key(String(b)).includes(key(used)) || key(used).includes(key(String(b))));
    if (!item) {
      notes.push(`No bonus "${used}" on ${e.name}'s list; not applied.`);
      continue;
    }
    const value = Number(/([+-−]\s*\d+)/.exec(String(item))?.[1]?.replace('−', '-').replace(/\s/g, '') ?? 1);
    parts.push({ value, reason: String(item) });
    if (/forward/i.test(String(item))) ctx.state.removeItem(e, 'bonuses', item);
  }
  for (const mod of input.modifiers ?? []) parts.push(mod);

  const { mod, note } = capped(parts, data.rollCap);
  const dice = ctx.dice.roll('2d6', `${e.name}: ${m.name}`);
  const total = dice.total + mod;
  const missed = band(total) === 'miss';
  const labelText = label ? ` +${titleCase(label)}` : m.roll === 'flat' ? ' (no Label)' : '';
  const lines = [
    `${e.name}: ${m.name}${labelText}. 2d6 [${dice.rolls.join(', ')}] = ${dice.total}${describe(parts)}${note} = ${total}. ${resultText(total, !!m.inverted)}.`,
  ];
  if (missed) lines.push(`${markPotential(ctx.state, e, 1)}${m.inverted ? '' : ' Make a GM move (the move\'s own miss text first, if it has one).'}`);

  if (m.name === 'Burn') {
    const gain = missed ? 2 : 3;
    ctx.state.apply({ name: e.name, adjust: { burn: gain } });
    lines.push(`${e.name} holds ${gain} more burn (${e.counters.burn?.current ?? gain} now)` +
      (missed ? ' and marks three conditions (their choice).' : band(total) === 'weak hit' ? ' and marks a condition (their choice).' : '.'));
  }

  lines.push(...notes);
  const pool = ctx.state.find(TEAM).entity?.counters.team?.current ?? 0;
  if (!m.inverted && band(total) !== 'strong hit' && pool > 0) lines.push(`Team pool ${pool}: teammates who can help may spend Team with after_roll.`);
  lines.push(`Move: ${base ? `${m.text} ${base.name}: ${base.text}` : m.text}`);

  lastRolls(ctx.state).set(key(e.name), {
    who: e.name, move: m.name, dice: dice.rolls, parts, after: [], inverted: !!m.inverted, missMarked: missed,
  });
  return { results: lines };
}

// ── after_roll ───────────────────────────────────────────────────────────────

export interface AfterRollInput {
  who: string;
  /** Teammates spending Team: a name (+1 for 1 Team) or { who, bonus, cost }. */
  team?: Array<string | { who: string; bonus?: number; cost?: number }>;
  /** Someone takes advantage of Influence over `who`: −2 to the roll they just made. */
  influence_minus_2_by?: string;
  /** `who` takes advantage of Influence over their target: +1 more on this roll. */
  influence_plus_1_over?: string;
  /** A teammate defends against `who` (a PC threat) and hits: −2. */
  defended_by?: string;
  modifiers?: Modifier[];
}

export function afterRoll(input: AfterRollInput, ctx: RulesContext, data: MasksData): { results: string[] } {
  const { e, error } = hero(ctx, input.who);
  if (!e) return { results: [error!] };
  const last = lastRolls(ctx.state).get(key(e.name));
  if (!last) return { results: [`No roll by ${e.name} to change (rolls are only remembered until the server restarts).`] };

  const notes: string[] = [];
  const added: Modifier[] = [];
  const pool = teamPool(ctx);
  const helpers = new Set<string>();
  for (const h of input.team ?? []) {
    const spec = typeof h === 'string' ? { who: h } : h;
    const helper = ctx.state.find(spec.who).entity;
    if (!helper) { notes.push(`${spec.who}: not tracked; no Team spent.`); continue; }
    if (helper === e) { notes.push(`${e.name} can't spend Team on their own roll.`); continue; }
    if (helpers.has(helper.name)) { notes.push(`${helper.name} can only spend one Team per roll.`); continue; }
    const cost = spec.cost ?? 1;
    let bonus = spec.bonus ?? 1;
    if (spec.bonus === undefined && cost === 2 && ctx.state.hasItem(helper, 'moves', "Won't let you down")) bonus = 2;
    const have = pool.counters.team?.current ?? 0;
    if (have < cost) { notes.push(`${helper.name}: the Team pool has ${have}; no Team spent.`); continue; }
    ctx.state.apply({ name: TEAM, adjust: { team: -cost } });
    helpers.add(helper.name);
    added.push({ value: bonus, reason: `Team from ${helper.name}` });
  }
  if (helpers.size) notes.push(`Team pool → ${teamPool(ctx).counters.team?.current ?? 0}.`);

  if (input.influence_minus_2_by) {
    const by = person(ctx, input.influence_minus_2_by);
    if (!holdsInfluence(by, e)) notes.push(`${by.name} has no Influence over ${e.name} recorded; nothing surrendered.`);
    else {
      ctx.state.removeItem(e, 'influence_held_by', (e.lists.influence_held_by ?? []).find((i) => isSame(i, by)));
      added.push({ value: -2, reason: `${by.name} takes advantage of Influence` });
      notes.push(`${by.name} surrenders their Influence over ${e.name}.`);
    }
  }
  if (input.influence_plus_1_over) {
    const over = person(ctx, input.influence_plus_1_over);
    if (!holdsInfluence(e, over)) notes.push(`${e.name} has no Influence over ${over.name} recorded; nothing surrendered.`);
    else {
      ctx.state.removeItem(over, 'influence_held_by', (over.lists.influence_held_by ?? []).find((i) => isSame(i, e)));
      added.push({ value: 1, reason: `takes advantage of Influence over ${over.name}` });
      notes.push(`${e.name} surrenders their Influence over ${over.name}.`);
    }
  }
  if (input.defended_by) added.push({ value: -2, reason: `defended against by ${input.defended_by}` });
  for (const mod of input.modifiers ?? []) added.push(mod);
  if (!added.length) return { results: [`Nothing changed on ${e.name}'s ${last.move}.`, ...notes] };

  const before = capped([...last.parts, ...last.after], data.rollCap).mod + last.dice.reduce((a, b) => a + b, 0);
  last.after.push(...added);
  const { mod, note } = capped([...last.parts, ...last.after], data.rollCap);
  const total = last.dice.reduce((a, b) => a + b, 0) + mod;
  const lines = [
    `${e.name}'s ${last.move}: ${before}${describe(added)}${note} = ${total}. Now ${resultText(total, last.inverted)}` +
      (band(before) !== band(total) ? ` (was ${band(before)}).` : ' (unchanged).'),
  ];
  const missed = band(total) === 'miss';
  if (missed && !last.missMarked) { lines.push(markPotential(ctx.state, e, 1)); last.missMarked = true; }
  if (!missed && last.missMarked) { lines.push(markPotential(ctx.state, e, -1)); last.missMarked = false; }
  return { results: [...lines, ...notes] };
}

// ── shift_labels ─────────────────────────────────────────────────────────────

export interface ShiftLabelsInput {
  who: string;
  up: string;
  down: string;
  /** Whose words cause the shift; they need Influence over a hero (adults have it by default). */
  source?: string;
  /** The condition to mark when the shift can't happen (GM's choice). */
  condition?: string;
}

export function shiftLabels(input: ShiftLabelsInput, ctx: RulesContext, data: MasksData): { results: string[] } {
  const { e, error } = hero(ctx, input.who);
  if (!e) return { results: [error!] };
  const up = MasksData.label(input.up);
  const down = MasksData.label(input.down);
  if (!up || !down) return { results: [`Give two Labels (${LABELS.join(', ')}); got "${input.up}" and "${input.down}".`] };
  if (up === down) return { results: ['A shift moves one Label up and a different one down.'] };

  const notes: string[] = [];
  if (input.source) {
    const src = ctx.state.find(input.source).entity;
    if (src === e) {
      // The hero's own choice: no Influence needed.
    } else if (src && src.kind === 'pc' && !holdsInfluence(src, e)) {
      return { results: [`${src.name} has no Influence over ${e.name}, so their words don't shift ${e.name}'s Labels.`] };
    } else if (src && !holdsInfluence(src, e)) {
      notes.push(`(${src.name} isn't in ${e.name}'s influence_held_by; fine if they're an adult, who has Influence by default.)`);
    }
  }

  const [lo, hi] = data.labelRange;
  const u = e.counters[up]?.current ?? 0;
  const d = e.counters[down]?.current ?? 0;
  if (u >= hi || d <= lo) {
    const why = u >= hi ? `${titleCase(up)} is already ${signed(u)}` : `${titleCase(down)} is already ${signed(d)}`;
    const line = `${e.name}: no shift (${why}). Neither Label moves; ${e.name} marks a condition, GM's choice.`;
    return { results: [input.condition ? `${line} ${markCondition(ctx.state, e, input.condition)}` : `${line} Call shift_labels again with condition, or record it with update_party_state.`, ...notes] };
  }
  ctx.state.apply({ name: e.name, set: { [up]: u + 1, [down]: d - 1 } });
  return { results: [`${e.name}: ${titleCase(up)} ${signed(u)} → ${signed(u + 1)}, ${titleCase(down)} ${signed(d)} → ${signed(d - 1)}.`, ...notes] };
}

// ── influence ────────────────────────────────────────────────────────────────

export interface InfluenceInput {
  action: 'give' | 'remove' | 'inflict_condition';
  /** Who has (or gets, or loses) the Influence. */
  holder: string;
  /** Over whom. */
  over: string;
  /** give over a PC who already gave it: the holder's shift. inflict_condition: the condition. */
  up?: string;
  down?: string;
  condition?: string;
}

export function influence(input: InfluenceInput, ctx: RulesContext, data: MasksData): { results: string[] } {
  const holder = person(ctx, input.holder);
  const over = person(ctx, input.over);
  if (holder === over) return { results: ['Influence is over someone else.'] };
  const has = holdsInfluence(holder, over);

  if (input.action === 'give') {
    if (!has) {
      ctx.state.addItem(over, 'influence_held_by', holder.name);
      return { results: [`${holder.name} now has Influence over ${over.name}.`] };
    }
    if (over.kind !== 'pc') {
      ctx.state.addItem(holder, 'bonuses', `+1 forward vs ${over.name}`);
      return { results: [`${holder.name} already has Influence over ${over.name}: +1 forward against them instead.`] };
    }
    const lead = `${holder.name} already has Influence over ${over.name}: ${holder.name} shifts one of ${over.name}'s Labels up and one down, at once (no rejecting).`;
    if (!input.up || !input.down) return { results: [`${lead} Call influence again with up and down, or shift_labels with source ${holder.name}.`] };
    return { results: [lead, ...shiftLabels({ who: over.name, up: input.up, down: input.down, source: holder.name }, ctx, data).results] };
  }

  if (!has) return { results: [`${holder.name} has no Influence over ${over.name} recorded.`] };
  ctx.state.removeItem(over, 'influence_held_by', (over.lists.influence_held_by ?? []).find((i) => isSame(i, holder)));
  if (input.action === 'remove') return { results: [`${holder.name} no longer has Influence over ${over.name}.`] };

  // Take advantage of Influence to inflict a condition (the holder picks which).
  if (!input.condition || !(CONDITIONS as readonly string[]).includes(input.condition.toLowerCase())) {
    ctx.state.addItem(over, 'influence_held_by', holder.name); // nothing happened; give it back
    return { results: [`Name the condition ${holder.name} inflicts (${CONDITIONS.join(', ')}).`] };
  }
  return { results: [`${holder.name} takes advantage of their Influence over ${over.name} and surrenders it.`, markCondition(ctx.state, over, input.condition)] };
}

// ── Tool definitions ─────────────────────────────────────────────────────────

const MOD_SCHEMA = { type: 'array', items: { type: 'object', properties: { value: { type: 'number' }, reason: { type: 'string' } }, required: ['value', 'reason'] } };
const LABEL_SCHEMA = { type: 'string', enum: [...LABELS] };

export function masksTools(data: MasksData): RulesTool[] {
  const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[], run: (i: any, c: RulesContext) => unknown): RulesTool => ({
    definition: { name, description, inputSchema: { type: 'object', properties, required } },
    countsTowardLimit: false,
    parallelSafe: false,
    run,
  });
  return [
    tool(
      'make_move',
      'Roll a Masks move for a hero (player or GM-run teammate): picks the Label the move rolls, takes −2 for each condition that penalises it, +1 with Influence over the target, and the bonuses you name; caps the total at +4/−3, rolls 2d6, marks potential on a miss, spends Nova burn, and records it all. Also "Enter battle as a team" (adds Team). Not for NPCs or villains.',
      {
        who: { type: 'string' },
        move: { type: 'string', description: "Move name as in the book, e.g. 'Directly engage a threat', 'Heroic tradition'" },
        target: { type: 'string', description: 'Who the move is aimed at (for Influence)' },
        label: { ...LABEL_SCHEMA, description: 'Only to roll a different Label than the move says (acting selfishly, a ruling)' },
        use: { type: 'array', items: { type: 'string' }, description: "Bonuses from the hero's list that apply, e.g. '+1 forward vs Mantis'" },
        modifiers: MOD_SCHEMA,
        battle: {
          type: 'object',
          description: 'Enter battle as a team: who is the leader (who), and the situation',
          properties: { same_purpose: { type: 'boolean' }, mistrust: { type: 'boolean' }, ill_prepared: { type: 'boolean' }, leader_marks_condition: { type: 'string', description: 'The leader marks this to avoid removing a Team' } },
        },
      },
      ['who', 'move'],
      (i, c) => makeMove(i as MakeMoveInput, c, data),
    ),
    tool(
      'after_roll',
      "Change a hero's last roll after the dice: teammates spending Team (+1 each, one each), someone taking advantage of Influence (−2, or the hero's own +1), or defend against a PC (−2). Recomputes the result and fixes potential.",
      {
        who: { type: 'string', description: 'Whose roll' },
        team: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { who: { type: 'string' }, bonus: { type: 'number' }, cost: { type: 'number' } }, required: ['who'] }] }, description: 'Teammates spending Team; { who, bonus: 2 } for Troublemaker, { who, cost: 2 } for Won\'t let you down' },
        influence_minus_2_by: { type: 'string', description: 'Who surrenders their Influence over the hero to give −2' },
        influence_plus_1_over: { type: 'string', description: 'The target the hero surrenders Influence over for +1' },
        defended_by: { type: 'string', description: 'A hero who defended against this PC and hit' },
        modifiers: MOD_SCHEMA,
      },
      ['who'],
      (i, c) => afterRoll(i as AfterRollInput, c, data),
    ),
    tool(
      'shift_labels',
      "Shift a hero's Labels: one up, one down. If either would pass +3 or −2, nothing shifts and the hero marks a condition (GM's choice; give condition). With a source, checks they hold Influence over the hero. Ask the player to accept or reject someone's Influence before calling this.",
      {
        who: { type: 'string' },
        up: LABEL_SCHEMA,
        down: LABEL_SCHEMA,
        source: { type: 'string', description: 'Whose words cause the shift (omit for the hero\'s own choice)' },
        condition: { type: 'string', enum: [...CONDITIONS], description: 'The condition to mark if the shift is blocked' },
      },
      ['who', 'up', 'down'],
      (i, c) => shiftLabels(i as ShiftLabelsInput, c, data),
    ),
    tool(
      'influence',
      'Give or remove Influence, or take advantage of it to inflict a condition (surrendering it). Giving Influence the holder already has shifts the PC\'s Labels instead (give up and down) or gives +1 forward against an NPC. For −2 or +1 on a roll, use after_roll.',
      {
        action: { type: 'string', enum: ['give', 'remove', 'inflict_condition'] },
        holder: { type: 'string', description: 'Who has (or gets) the Influence' },
        over: { type: 'string', description: 'Over whom' },
        up: LABEL_SCHEMA,
        down: LABEL_SCHEMA,
        condition: { type: 'string', enum: [...CONDITIONS] },
      },
      ['action', 'holder', 'over'],
      (i, c) => influence(i as InfluenceInput, c, data),
    ),
  ];
}
