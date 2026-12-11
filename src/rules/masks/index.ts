/**
 * The Masks: A New Generation rules module (docs/masks-module-design.md): what the
 * tracker holds, the rules that run on every change, seeding heroes from their wiki
 * sheets, the values written back to the sheets and the state page, and lookup_move.
 */
import type { PcSnapshot } from '../../types';
import type { ReferenceDecl, RulesModule, StateChange, TrackerDeclaration } from '../module';
import type { EntityOp, StateStore, TrackedEntity } from '../state-store';
import { CONDITIONS, LABELS, MasksData, labelValue, signed, titleCase } from './data';
import { masksTools } from './tools';

export const TEAM = 'Team';

export const MASKS_TRACKER: TrackerDeclaration = {
  kinds: ['pc', 'npc', 'villain', 'team'],
  counters: {
    danger: { description: 'Label, −2 to +3', min: -2, max: 3 },
    freak: { description: 'Label, −2 to +3', min: -2, max: 3 },
    savior: { description: 'Label, −2 to +3', min: -2, max: 3 },
    superior: { description: 'Label, −2 to +3', min: -2, max: 3 },
    mundane: { description: 'Label, −2 to +3', min: -2, max: 3 },
    potential: { description: 'Potential marked, 0–5; at 5 the track clears and an advance is due', min: 0, max: 5 },
    team: { description: `The Team pool (on the "${TEAM}" entity)`, min: 0 },
    burn: { description: 'Nova: burn held, lost at the end of the scene', min: 0 },
    doom: { description: 'Doomed: doom track, 0–5; when it fills it clears and a doomsign is due', min: 0, max: 5 },
  },
  texts: {},
  lists: {
    conditions: { description: "Marked conditions: afraid, angry, guilty, hopeless, insecure (villains: their own); 'taken out' when a sixth is needed" },
    influence_held_by: { description: 'Who holds Influence over this character (adult NPCs have it by default; list them when it matters)' },
    bonuses: { description: "e.g. '+1 forward vs Mantis', '+1 ongoing acting on assess answers'" },
    moves: { description: 'Playbook moves the hero has taken' },
    pending: { description: "Things to resolve: 'advance due', 'doomsign due'" },
  },
  stats: {
    playbook: 'Heroes: from the sheet',
    hero_name: 'Heroes: from the sheet',
    real_name: 'Heroes: from the sheet',
    mentor_embodies: 'Protégé: the Label the mentor embodies',
    mentor_denies: 'Protégé: the Label the mentor denies',
    mask_label: "Janus: the mask's Label",
    gm_controlled: 'Heroes the GM plays',
  },
  hiddenStats: ['real_name', 'hero_name', 'gm_controlled'],
};

/**
 * Potential and doom (book p. 85, 110): the fifth mark clears the track and an advance
 * (or doomsign) is due.
 */
export function masksRules(change: StateChange, state: StateStore): void {
  if (change.kind !== 'counter') return;
  const e = change.entity;
  const reset = (field: string, due: string) => {
    const c = e.counters[field];
    if (!c || c.current < 5) return;
    e.counters[field] = { ...c, current: 0 };
    state.addItem(e, 'pending', due);
  };
  if (change.field === 'potential') reset('potential', 'advance due');
  if (change.field === 'doom') reset('doom', 'doomsign due');
}

export const LOOKUP_MOVE_TOOL = {
  name: 'lookup_move',
  description:
    "Look up a Masks move's text from the core book: basic, adult, team and session moves and every playbook move (Nova flares and Doomed doomsigns too). Shows the Label it rolls and the condition that penalises it. Use it before ruling on any playbook move.",
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: "Move name, e.g. 'Heroic tradition' or 'Directly engage a threat'" },
      playbook: {
        type: 'string',
        enum: ['basic', 'adult', 'team', 'session', 'beacon', 'bull', 'delinquent', 'doomed', 'janus', 'legacy', 'nova', 'outsider', 'protege', 'transformed'],
        description: 'Narrow to one playbook, or basic, adult, team or session moves',
      },
    },
    required: ['name'],
  },
};

export const MASKS_REFERENCES: ReferenceDecl[] = [{ tool: LOOKUP_MOVE_TOOL, file: 'moves.json', categoryField: 'playbook' }];

const first = (...values: unknown[]) => values.find((v) => v !== undefined && v !== null && v !== '');
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : [];

/** A hero's sheet → the tracker operation, and anything on the sheet the module can't use. */
export function heroSeed(pc: PcSnapshot, data: MasksData): { op: EntityOp; problems: string[] } {
  const f = pc.fields;
  const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : pc.name;
  const problems: string[] = [];
  const op: EntityOp = { name, kind: 'pc', set: {}, add: {}, stats: {} };
  const aliases = new Set([pc.name, ...strings([f.hero_name, f.real_name]), ...strings(f.aliases)]);
  aliases.delete(name);
  if (aliases.size) op.aliases = [...aliases];

  const [lo, hi] = data.labelRange;
  for (const label of LABELS) {
    const raw = f[`label_${label}`];
    const v = labelValue(raw);
    if (v === undefined) problems.push(`${name}: label_${label} is ${raw === undefined ? 'missing' : `"${String(raw)}", not a number`}.`);
    else if (v < lo || v > hi) problems.push(`${name}: label_${label} ${signed(v)} is outside ${lo} to +${hi}.`);
    else op.set![label] = v;
  }

  const marked = CONDITIONS.filter((c) => f[`condition_${c}`] === true || f[`condition_${c}`] === 'true');
  if (marked.length) op.add!.conditions = marked;

  const potential = labelValue(first(f.potential_current, f.potential)) ?? 0;
  if (potential < 0 || potential >= data.potentialTrack) problems.push(`${name}: potential ${potential} should be 0 to ${data.potentialTrack - 1}.`);
  else op.set!.potential = potential;

  const influence = strings(f.influence_held_by);
  if (influence.length) op.add!.influence_held_by = influence;
  const moves = strings(f.moves);
  if (moves.length) {
    op.add!.moves = moves;
    for (const m of moves) if (!data.move(m)) problems.push(`${name}: move "${m}" is not in the core book's moves (lookup_move).`);
  }

  const playbook = data.playbook(f.playbook);
  if (!playbook) {
    problems.push(`${name}: playbook "${String(f.playbook ?? '')}" is not one of the ten core playbooks.`);
  } else {
    op.stats!.playbook = playbook.name;
    if (playbook.name === 'Protégé') {
      for (const which of ['embodies', 'denies'] as const) {
        const raw = first(f[`mentor_${which}`], f[`mentor_primary_${which}`]);
        const label = MasksData.label(raw);
        if (label) op.stats![`mentor_${which}`] = label;
        else problems.push(`${name}: the Protégé needs mentor_${which} (the Label the mentor ${which}).`);
      }
    }
    if (playbook.name === 'Janus') {
      const label = MasksData.label(f.mask_label);
      if (label) op.stats!.mask_label = label;
      else problems.push(`${name}: the Janus needs mask_label (the Label the mask embodies).`);
    }
    if (playbook.name === 'Nova') op.set!.burn = 0;
    if (playbook.name === 'Doomed') op.set!.doom = labelValue(first(f.doom_track, f.doom)) ?? 0;
  }
  for (const k of ['hero_name', 'real_name'] as const) if (typeof f[k] === 'string') op.stats![k] = f[k];
  if (f.gm_controlled === true) op.stats!.gm_controlled = true;
  return { op, problems };
}

/** The values a hero's sheet holds, from the tracker, plus the party line's display fields. */
export function heroSheetFields(e: TrackedEntity): Record<string, unknown> {
  if (e.kind !== 'pc') return {};
  const out: Record<string, unknown> = {};
  for (const label of LABELS) {
    const c = e.counters[label];
    if (c) out[`label_${label}`] = signed(c.current);
  }
  const conditions = (e.lists.conditions ?? []).map((c) => String(c).toLowerCase());
  for (const c of CONDITIONS) out[`condition_${c}`] = conditions.includes(c);
  if (e.counters.potential) out.potential_current = e.counters.potential.current;
  out.influence_held_by = [...(e.lists.influence_held_by ?? [])].map(String);
  if (e.counters.doom) out.doom_track = e.counters.doom.current;
  // Display fields for the party line template.
  out.conditions = conditions.length ? conditions.map(titleCase).join(', ') : 'none';
  out.potential = e.counters.potential?.current ?? 0;
  out.labels = labelLine(e);
  return out;
}

function labelLine(e: TrackedEntity): string {
  return LABELS.map((l) => `${titleCase(l)} ${signed(e.counters[l]?.current ?? 0)}`).join(' | ');
}

/** The state page's Team pool, Labels snapshot and Influence list. */
export function masksPageFields(state: StateStore): Record<string, unknown> {
  const heroes = state.list().filter((e) => e.kind === 'pc');
  const influence = heroes.flatMap((h) => (h.lists.influence_held_by ?? []).map((who) => `- ${String(who)} holds Influence over ${h.name}`));
  return {
    team_pool: state.find(TEAM).entity?.counters.team?.current ?? 1,
    labels: heroes.map((h) => `- ${h.name}: ${labelLine(h)}`).join('\n'),
    influence: influence.join('\n') || '- none recorded',
  };
}

export const MASKS_OPENING =
  'A new session is beginning. Labels, conditions, potential and Influence are already recorded ' +
  "from the character sheets, and the start of session move has added 1 Team to the pool (see " +
  'Tracked state). Greet the player and set the scene.';

export const MASKS_PROMPT_NOTES = `## Tracked State (Masks)
- Each hero is tracked with their five Labels, conditions, potential, who holds Influence over
  them (influence_held_by), forward and ongoing bonuses, moves and pending items. The Team pool
  is the "${TEAM}" entity's team counter. The move tools below record their own changes; use
  update_party_state for the rest: conditions marked or cleared by the fiction, bonuses gained
  (add '+1 forward vs Mantis' to bonuses), Team added by moves, burn, doom. If a hero with all
  five conditions must mark another, add 'taken out'.
- The fifth potential clears the track and adds "advance due" to pending: ask the player to
  choose an advance, then remove it. A full doom track does the same with "doomsign due".
- Use lookup_move for a move's exact text before ruling on a move that doesn't roll.

## Move Tools (Masks)
- Name the move the fiction triggers, then call make_move for every rolled move, for the
  player's hero and GM-run teammates alike. It picks the Label, applies condition penalties,
  Influence (give target), the bonuses you name in use, burn and the +4/−3 cap, rolls, and
  marks potential on a miss. Never choose the Label or add the numbers yourself. NPCs and
  villains don't roll: make a GM move.
- After the roll, offer Team: teammates who can help in the fiction spend it with after_roll
  (one each). after_roll also applies taking advantage of Influence (−2 to the roller, or +1
  to their own move against someone) and defending against a PC (−2), and fixes potential.
- Labels: when someone with Influence tells a hero who they are, say which Labels would
  shift and ask the player to accept or reject. Accept: shift_labels with the source. Reject:
  make_move "Reject someone's Influence" with that person as target. Every other shift (comfort
  or support, end of session, moves) is shift_labels too. A blocked shift marks a condition.
- Influence changes (defend, provoke, team moves, end of session) go through influence; it
  turns Influence gained twice into a Label shift or +1 forward.
- "Enter battle as a team" is make_move with the leader as who and battle options; it adds
  the Team. Record other gains of Team with update_party_state on the "${TEAM}" entity.
- Narrate from the result lines; don't recompute them.`;

export function createMasksModule(rulesDir: string): RulesModule {
  const data = MasksData.load(rulesDir);
  return {
    id: 'masks',
    tracker: MASKS_TRACKER,
    references: MASKS_REFERENCES,
    onChange: masksRules,
    promptNotes: MASKS_PROMPT_NOTES,
    tools: () => masksTools(data),
    seededOpening: MASKS_OPENING,
    seed(pcs, state, page) {
      const problems: string[] = [];
      for (const pc of pcs) {
        const { op, problems: found } = heroSeed(pc, data);
        problems.push(...found);
        problems.push(...state.apply(op).warnings.map((w) => `${pc.name}: ${w}`));
      }
      const pool = labelValue(page?.team_pool);
      if (page?.team_pool !== undefined && pool === undefined) problems.push(`State page: team_pool "${String(page.team_pool)}" is not a number.`);
      // The start of session move: +1 Team.
      state.apply({ name: TEAM, kind: 'team', set: { team: (pool ?? 1) + 1 } });
      return problems;
    },
    sheetFields: heroSheetFields,
    pageFields: masksPageFields,
  };
}

export { MasksData };
