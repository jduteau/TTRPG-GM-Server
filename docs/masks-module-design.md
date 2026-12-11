# Design: Masks rules module

The OSRIC module (docs/rules-calculator-design.md) built a generic layer: rules
modules, a tracked state store with hooks, seeding from wiki sheets, module tools,
reference lookups, `_procedures.txt` and `_core_rules.txt`. This uses that layer for
Masks: A New Generation (campaign "The Last Resort", wiki `jduteau/HalcyonCity`).

## Why

Masks has almost no maths, but its bookkeeping is the game: Labels that shift, five
conditions with move penalties, Influence, potential, the Team pool, forward and
ongoing bonuses. Session 1 shows the GM getting the simple parts wrong:

- Cinder's comfort or support was rolled at +1. The move is +Mundane, and Cinder's
  Mundane is −1.
- Glitch's unleash your powers was rolled at +Superior (+2). The move is +Freak (0).
- No Label shift, condition, potential or Influence change was recorded, so the
  recap's party status is "—" for everyone and the state page has no team lines.
- A miss on comfort or support was a "gap" (the book's rule: a miss is a GM move and
  marks potential, as for every move).

## Who decides what

- **The GM decides:** which move the fiction triggers, who the target is, whether the
  target opens up, which options are picked, which condition the fiction calls for.
- **The code does:** the Label for the move, condition penalties, Influence +1 against
  the target, forward and ongoing bonuses, Team spent, the +4/−3 cap, the roll and the
  result band; marks potential on a miss; applies Label shifts with the cap rule;
  taken out when a sixth condition is needed; Influence gained twice becomes a shift.

## Data: `data/rules/masks/`

- `moves.json`: every basic move, adult move and playbook move from the core book:
  name, playbook, trigger, the Label rolled (or "conditions marked", or none), which
  condition penalises it, and the text for 10+, 7–9 and miss. Hand-checked against
  the book. Used by the tools and by a `lookup_move` reference.
- `playbooks.json`: each playbook's moves list, extra mechanics (Nova burn, Doomed
  doom track, Janus mask, Legacy, Protégé mentor, Transformed, Bull, Beacon, Outsider,
  Delinquent), starting Influence, team moves and Moment of Truth.
- `_core_rules.txt`: a compact rules summary for the GM prompt, written from the book
  (today there is none, so the rules agent writes one at session start).
- `_procedures.txt`: when moves trigger and when not to roll; misses are GM moves;
  entering battle as a team; start and end of session moves; when time passes (Team
  resets to 1); villain and NPC conditions; no rolls outside moves.
- `masks_ai_gm_rules_reference.md` stays for `query_rules`; checked against the book
  (so far it matches on caps, conditions and Label ranges).

## Tracker

- Kinds: `pc`, `npc`, `villain`.
- Counters: `freak`, `danger`, `savior`, `superior`, `mundane` (−2 to +3), `potential`
  (0–5), `burn` (Nova), `doom` (Doomed). The Team pool is a counter on one entity,
  "Team".
- Lists: `conditions` (afraid, angry, guilty, hopeless, insecure), `influence_held_by`,
  `bonuses` ("+1 forward vs Mantis", "+1 ongoing acting on assess answers").
- Stats: `playbook`, `gm_controlled`.
- Hook: a sixth condition marks "taken out"; potential reaching 5 adds "advance due".

## Seeding from the sheets

The sheets already have the fields: `label_*`, `condition_*`, `potential_current`,
`influence_held_by`, `playbook`. NPC Influence is on NPC pages and the state page.
Sheet check, as for OSRIC: Labels in range, a playbook the module knows, known
condition names.

## Tools

- `make_move` {who, move, target?, label? (when a playbook move rolls another Label),
  team: [who spends], use: [bonuses used], modifiers}. Looks up the move, adds the
  Label, −2 per relevant condition, +1 with Influence over the target, bonuses, Team
  (+1 each, one per teammate), caps the total at +4/−3, rolls 2d6, gives the band and
  the move's text for it, marks potential on a miss, removes used forward bonuses and
  spent Team. Take a powerful blow rolls + conditions marked and says it is inverted.
- `shift_labels` {who, up, down, source?}: applies a shift; if either Label would pass
  its limit, nothing shifts and the result says to mark a condition. With a source, it
  first checks the source has Influence (and reports whether the player may reject).
- `influence` {give | take_away | use, holder, over}: giving Influence the holder
  already has shifts Labels instead (PC) or gives +1 forward (NPC); `use` (taking
  advantage) surrenders it.
- Team: `make_move` spends it; `update_party_state` adjusts it; entering battle as a
  team is a `team` option on `make_move` or its own small tool.

## Prompt

- Use `make_move` for every rolled move and `shift_labels` for every shift; never pick
  the Label by feel. Say which move triggered before rolling.
- When someone with Influence tells a PC who they are, call `shift_labels` with the
  source; ask the player to accept or reject before applying.
- Damage, Labels, conditions and potential from the tools are already recorded.

## Recap

The party status table and the state page block get each PC's Labels, conditions,
potential and Influence from the tracker, so you can copy them to the sheets. The
partyLineTemplate uses `{conditions}` and `{potential}`, which aren't sheet fields;
they would be filled from the tracker instead.

## Build order

1. Data from the book: `moves.json`, `playbooks.json`, `_core_rules.txt`,
   `_procedures.txt`, checked against the book.
2. Module: tracker, hooks, seeding and sheet check, recap fields.
3. Tools: `make_move`, `shift_labels`, `influence`, with unit tests on session 1 cases.
4. Prompt notes and an integration test of a scene through the coordinator.
5. Play session 2.

## Decisions

1. **Team pool:** a `team_pool` field on the state page; the recap writes the end value
   there, and the start-of-session move adds 1 when the session starts.
2. **Playbooks:** all ten core book playbooks in `moves.json` and `playbooks.json`.
3. **Dice:** the server rolls every move, Vigil's included, and logs it.
4. **Playbook extras:** tracked (counters and lists recorded with `update_party_state`);
   `make_move` knows which moves need Burn spent. Full automation later.

## Status

- Step 1 is done. `data/rules/masks/` has `moves.json` (115 moves: basic, team, session,
  adult and all ten playbooks, each with its Label, condition penalty, the basic move it
  stands for, Nova burn cost and the book's text), `playbooks.json` (Labels, ranges, the
  roll cap, conditions with penalties and clearing actions, each playbook's starting
  Influence, extras and advances), `_core_rules.txt` (about 9 KB, the rules in the GM
  prompt) and `_procedures.txt`. `tests/unit/masks-data.test.ts` checks the shape and the
  cross-references. Source: `pdftotext` of the core book, read section by section.
- Step 2 is done. `src/rules/masks/` (`data.ts`, `index.ts`) is registered for the `masks`
  rules directory: the tracker (five Labels −2..+3, potential, Team on a "Team" entity,
  burn, doom; conditions, influence_held_by, bonuses, moves, pending), a hook that clears
  the fifth potential (or doom) and adds "advance due" ("doomsign due"), seeding from the
  sheets' `label_*`, `condition_*`, `potential_current`, `influence_held_by`, `playbook`,
  `mentor_primary_embodies/denies` (or `mentor_*`), `mask_label`, with sheet checks, the
  Team pool from the state page's `team_pool` plus the start of session move, and
  `lookup_move`.
- Generic additions for it: `RulesModule.sheetFields` (a character's tracked values in
  the sheet's field names, plus display fields) fills the party line and a new recap
  section, "Sheet Updates", listing each sheet field the session changed (OSRIC gets
  `hp_current` from it too); `pageFields` fills the state page template (`team_pool`,
  `labels`, `influence`); `seededOpening` is the module's opening instruction; the
  briefing now carries the state page frontmatter (`stateFields`); rules load before the
  world context is built. Reference lookups ignore accents ("Protégé" = "protege").
- The Masks `_defaults.yaml` state page template now has `team_pool`, `{labels}` and
  `{influence}`. The existing campaign's stored templates still need that change.
- Step 3 is done. `src/rules/masks/tools.ts` adds `make_move`, `after_roll`, `shift_labels`
  and `influence` (with `after_roll` split out of `make_move` so Team, Influence −2/+1 and
  defend against a PC change the roll after the dice and fix potential). The prompt notes
  now tell the GM to use them for every rolled move. Tests: `tests/unit/masks-tools.test.ts`,
  including the two session 1 mistakes (Cinder's comfort or support at Mundane −1, Glitch's
  unleash with Freak). The last roll per hero is kept in memory only, so `after_roll` can't
  change a roll made before a server restart.
- Step 4 is done. `tests/integration/masks-session.test.ts` plays an exchange through the
  coordinator with the Masks default templates: make_move (Cinder's comfort or support at
  Mundane −1, a miss), after_roll (Vigil spends Team), shift_labels (Cypher's words), and
  checks the tools offered, the prompt notes, the tracked state in the player message, the
  saved state, the dice log, and the recap (Sheet Updates, team_pool, Labels, Influence,
  party lines). It found that party line templates starting with "- " got a second bullet
  in the prompt ("- - [[...]]"); the coordinator no longer adds one to such lines.
