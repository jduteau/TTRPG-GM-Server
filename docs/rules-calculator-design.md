# Design: rules calculator (`resolve_attack`, `saving_throw`)

Status: draft, not built. Scope: OSRIC v3 first, built on a rules-module layer that
other systems (Pathfinder, 5e, PbtA, Blades, Fate) can plug into. See "Architecture".

## Why

In session 2 the GM made every attack and save by reading tables from its prompt,
adding modifiers in its head, calling `roll_dice`, then narrating. That mostly worked
(its "needs 14" and "needs 17" numbers check out against the tables), but:

- nobody could check a result without redoing the sums, because the log only had `1d20+4 = 18` and a free-text reason;
- the GM rationed rolls under the tool limit and folded four crossbow shots into one `4d20`;
- damage was never applied anywhere, so HP lived only in the narration;
- the goblins' fixed 3 hp from B2 was ignored and HP was re-rolled.

The calculator moves table lookups, sums, damage and HP into code. The GM keeps every
judgement call.

## Who decides what

| The GM (model) decides | The calculator (code) does |
|---|---|
| Who attacks whom, and in which segment | Looks up the to-hit number from the class or monster table |
| Situational factors: rear attack, charge, cover, invisible | Adds STR, DEX, racial and condition modifiers |
| Ongoing effects it has cast: Bless, Protection from Evil | Rolls d20 and damage, picks random targets |
| Which save category a threat uses, and if DEX or WIS applies | Looks up the save number by class/level or HD |
| Rulings the rules don't cover | Applies damage to tracked HP and sets unconscious/dead |
| Narration | Logs every die with a full breakdown |

## Latency

Both tools take a list, so a whole round is one tool call and one model round trip.
The code itself runs in microseconds. One `resolve_attack` replaces the three calls
an attack takes today (attack roll, damage roll, `update_party_state`).

## Architecture: rules modules

Three layers. Only the top one is OSRIC-specific.

| Layer | Generic (all systems) | Per system (the rules module) |
|---|---|---|
| Tools the GM sees | `roll_dice`, `query_wiki`, `update_party_state`, reference lookups | `resolve_attack`, `saving_throw` (OSRIC); `resolve_move` (PbtA); `action_roll` (Blades) |
| Tracked state | entities, counters, lists, stats; generic operations; the per-turn block; the recap diff | which counters and lists exist, and their item shapes |
| Rules | none | hooks on state changes (OSRIC: 0 hp unconscious, −10 dead) |

The model sees tools in the game's own vocabulary (`segment`, `situation: rear`). It
does not get one universal `check(type, params)` tool: a specific schema gets fewer
mistakes.

### The rules module

```ts
interface RulesModule {
  id: string;                                   // 'osricv3'
  tracker: TrackerDeclaration;                  // what the state store holds
  references?: Record<string, string>;          // tool name → index file: { lookup_spell: 'spells.json' }
  tools(ctx: RulesContext): RulesTool[];        // system tools, e.g. resolve_attack
  onChange?(change: StateChange, ctx: RulesContext): StateChange[];  // rule hooks
  seed?(pcs: WikiPage[], ctx: RulesContext): void;                  // fill the tracker at session start
}

interface RulesTool {
  definition: LLMTool;                          // name, description, input schema
  countsTowardLimit: boolean;                   // false for resolve_attack, saving_throw
  parallelSafe: boolean;
  run(input: unknown, ctx: RulesContext): Promise<string>;
}

interface RulesContext {
  dice: DiceRoller;                             // shared: logging, secret rolls
  state: StateStore;                            // generic operations below
  references: Record<string, ReferenceIndex>;
  campaign: CampaignConfig;                     // house-rule flags
  tables: unknown;                              // the module's own data files
}
```

The coordinator stops hard-coding game tools. It loads the module for the campaign's
rules directory, registers `module.tools()`, and uses each tool's flags for the limit
and the parallel group. `lookup_spell` and `lookup_monster` become entries in
`references`, so a PbtA module can offer `lookup_move` from a `moves.json` with no new
code.

A campaign whose rules directory has no module gets the **default module**: today's
free-text tracker (hp, resources, conditions, notes) and no system tools. Every
existing campaign keeps working.

### The tracker declaration

Each module declares what it tracks. Everything tracked is an **entity**: a PC, a
monster, an NPC, or something that isn't a character, such as a Blades clock or a
faction.

```jsonc
// osricv3
{
  "kinds": ["pc", "monster", "npc"],
  "counters": { "hp": { "min": -10, "hasMax": true } },
  "lists": {
    "weapons":    { "item": { "name": "string", "damage": "string", "kind": "string",
                              "speed": "number?", "bonus": "number?", "count": "number?" } },
    "spells":     { "item": "string" },
    "conditions": { "item": "string" }
  },
  "stats": ["ac", "hd", "size", "alignment", "tags", "int0"]
}

// blades (for comparison)
{
  "kinds": ["pc", "npc", "clock", "faction"],
  "counters": { "stress": { "max": 9 }, "trauma": { "max": 4 },
                "ticks": { "hasMax": true }, "status": { "min": -3, "max": 3 } },
  "lists": { "harm": { "item": "string" }, "conditions": { "item": "string" } }
}

// pbta (for comparison)
{
  "kinds": ["pc", "npc", "threat"],
  "counters": { "harm": { "max": 6 }, "hold": {}, "forward": {}, "ongoing": {}, "xp": {} },
  "lists": { "conditions": { "item": "string" } }
}
```

A Blades clock is just an entity of kind `clock` with a `ticks` counter; there is no
special clock type.

### Generic `update_party_state`

The tool built in this round has fixed fields. It becomes generic operations, with
its input schema generated from the declaration, so the model sees `hp` in OSRIC and
`stress` in Blades:

```jsonc
{ "entities": [
  { "name": "goblin 2", "kind": "monster",
    "set":    { "hp": { "current": 3, "max": 3 } },
    "stats":  { "ac": 6, "hd": "1-1" } },
  { "name": "Hilde",
    "adjust": { "hp": -3 },
    "add":    { "conditions": ["prone"] },
    "remove": { "weapons": ["dagger"] } },
  { "name": "Bluecoats closing in", "kind": "clock",
    "set": { "ticks": { "current": 2, "max": 6 } } },
  { "name": "goblin 1", "delete": true }
] }
```

`notes` stays as free text on every entity, for anything the declaration doesn't
cover. The system tools call the same operations on `ctx.state`, so a hit from
`resolve_attack` and a correction from the GM go through one path.

### Rules as hooks

The store knows `hp` is a counter, not what 0 hp means. After every change the store
calls the module's `onChange`, which can return follow-on changes:

- OSRIC: a PC at 0 to −9 gets `unconscious`; at −10 or below, `dead`; a monster at 0 or
  below, `dead`. (A blow to an unconscious PC kills outright, but the hook can't tell a
  blow from the GM's 1-a-round bleeding, so `resolve_attack` applies that rule.)
- Blades: `stress` reaching 9 adds a trauma and resets stress.

Because hooks run on every change, the rule holds whether the damage came from
`resolve_attack` or from the GM's own `update_party_state`.

### Shown to the GM, and in the recap

The per-turn "[Tracked state]" block is built from the declaration (counters as
`hp 3/8`, lists as comma lists, monster stats on one line). At session end the store
compares each PC's final state with what was seeded from the sheet, and the recap
lists the differences, for you to apply to the wiki by hand.

## Where the state lives

HP, conditions and weapons are not passed back and forth through the model. They live
on the server, in the party tracker that `update_party_state` already writes to:

```
wiki sheets ──(session start, code)──▶ runtime.partyState ◀──▶ resolve_attack / saving_throw
                                         │        ▲                (read HP/AC/weapons,
                                         │        └── update_party_state (GM's own changes)
                                         ├──▶ saved to session_state.party_state_json after every change
                                         ├──▶ "[Tracked state]" block at the top of each player turn
                                         └──▶ end-of-session writeup ──▶ state page / sheet updates
```

- **One copy.** The tools read the target's HP from `partyState`, subtract damage and
  write it back in the same call. The model only sees the result line and, next turn,
  the tracked-state block. It never has to carry HP forward itself.
- **Seeded by code, not the model.** Today the opening prompt asks the GM to copy HP
  and spells from the sheets into the tracker. With the calculator, the coordinator
  does this at session start from the frontmatter (`hp_current`, `hp_max`, `ac`,
  `weapons`). The model can still correct it with `update_party_state`.
- **Numbers, not text.** `TrackedCharacter.hp` is free text today ("-1/4"). In the
  OSRIC module it is an `hp` counter with a max, so code can do sums on it.
- **Survives restarts.** It is saved with the session state, so a resumed session
  carries on with the same HP.
- **Back to the wiki: by hand, on purpose.** At session end, the writeup gets each
  PC's final HP and weapon changes and the recap lists them. The server never writes
  to the sheets. You update the wiki from the recap, which is where you correct
  anything that went wrong and lint the wiki.

## Data the calculator needs

### PCs: already on the wiki sheets

All eight sheets have `race`, `class`, `level`, `str`, `dex`, `con`, `wis`, `ac` in
frontmatter, plus `str_exceptional` for Hilde. Weapons are in the Equipment section
in one consistent form, which a regex can read:

```
Heavy warhammer (1d6+1/1d6), ...       → name, damage vs S/M, damage vs L
Long bow (1d6/1d6, 70 ft range increment)
```

Each sheet gets a `weapons:` list in its frontmatter. The Equipment line stays as the
prose description; the list is what the calculator reads. A one-off script can write
the first version of each list from the Equipment line, for you to check.

```yaml
weapons:
  - { name: heavy warhammer, damage: 1d6+1/1d6, kind: melee }
  - { name: long bow, damage: 1d6/1d6, kind: missile, range: 70 }
  - { name: long sword +1, damage: 1d8/1d12, kind: melee, bonus: 1 }
  - { name: dagger, damage: 1d4/1d3, kind: melee-or-thrown }
```

`kind` decides which bonuses apply: STR to melee and thrown, DEX to missile and
thrown. Ability bonuses are computed from the scores, never stored.

### Armour class: components on the sheet

Rear and flank attacks remove the shield (and for rear, DEX), so the code needs AC in
parts. The sheets keep `ac` as the total and gain the parts in frontmatter:

```yaml
ac: 3
armour: studded leather        # name from the armour table; "chain mail +1" for magic
shield: medium                 # none | small | medium | large; "medium +1" for magic
ac_other: []                   # rings, bracers: [{ name: ring of protection +1, value: -1 }]
```

DEX comes from the `dex` score. The body gets a table in the same style as the
Saving Throws table, so a player can read it:

```markdown
## Armour Class

| | AC |
|---|---|
| Studded leather | 7 |
| Medium shield (blocks 2 attacks a round) | −1 |
| DEX 17 | −3 |
| **Total** | **3** |
| Rear attack (no shield, no DEX) | 7 |
| Flank, or attacker unseen (no shield) | 4 |
```

Shield size matters. OSRIC: a small shield counts against one attack a round, medium
two, large three, and only against attackers in front or on the shield side that the
bearer is aware of. The sheets just say "shield", so each needs a size. The calculator
counts shield uses per round and applies the shield to the first attacks it can block.

At session start the code adds the parts up and warns when they don't match `ac`.
Against the current sheets, seven of eight match. **Michael** has `ac: 9` but no armour
or shield in his equipment and DEX 11, which comes to AC 10.

### Names

The sheets' `name` is the full name ("Hilde Brannoc", "Brother Oswin"), and play uses
the short one. Each sheet gets `aliases: [Hilde]`; the wiki index already reads
`aliases`. Matching is on normalised names and aliases, plus a unique first word. An
unknown or ambiguous name is an error listing the known names, never a guess.

### Weapons that change during a session

The sheet's list is copied into the tracked state at session start. After that the
tracked list is what counts:

- **Picked up or bought:** `update_party_state` with
  `add: { weapons: [{ name: "goblin spear", damage: "1d6/1d8", kind: "melee-or-thrown" }] }`.
  If the GM leaves out the damage, the calculator fills it from the OSRIC weapon table
  by name.
- **Lost, broken, thrown and not recovered:** `remove: { weapons: ["dagger"] }`.
- **Grabbed for one blow** (a chair, a torch): `resolve_attack` takes an inline
  `weapon: { name, damage, kind }` without adding it to the list.
- **Ammunition:** an optional `count` on missile weapons; each missile attack takes
  one off, and the result line warns when it reaches 0.

At session end, the writeup lists each PC's weapon changes against the sheet, so the
sheet can be updated before the next session.

`thac0` in the frontmatter is not used. OSRIC's tables are not a straight THAC0 line:
they hold at 20 for six AC steps (Fighter 1 needs 20 against AC 0 and also against
AC −4). The calculator uses the tables.

The sheets' own saving-throw tables are also not used. The calculator computes saves
from class and level, and at session start it warns if a sheet disagrees, which
catches sheet mistakes.

### Monsters and NPCs: registered by the GM

Monsters have no wiki frontmatter. The GM registers them once, when the encounter
starts, through `update_party_state`, from the module stat block (which is canon):

```json
{ "name": "goblin 2", "kind": "monster",
  "set": { "hp": { "current": 3, "max": 3 } },
  "stats": { "ac": 6, "hd": "1-1", "size": "S", "alignment": "LE",
             "tags": ["humanoid"], "int0": false },
  "add": { "weapons": [{ "name": "spear", "damage": "1d6/1d8", "kind": "melee-or-thrown" }] } }
```

`tags` and `alignment` are what class and racial abilities check: a ranger's bonus
against humanoids and giants, a dwarf's against goblins, Protection from Evil against
evil attackers.

After that, attacks and saves refer to the monster by name. Fixed hit points from the
module go in `hp`, so a 3-damage hit on a 3-hp goblin kills it.

For a mob, the GM can register "goblin 1".."goblin 6" in one call. A wildcard
`"goblin *"` shorthand is possible later.

**Auto-registration.** When an attack or save names an entity that isn't tracked, the
code registers it rather than refusing. It takes the name's base ("goblin 4" →
Goblin) and looks for stats in this order:

1. **The module text** for the current area: the first stat line naming the creature
   (`Wandering Goblins: 6 males (AC 6, HD 1-1, hp 3 each, ...)`). Fixed HP comes from
   here. Session 3 showed why this comes first: the GM rolled the wandering goblins'
   HP (6, 4, 1, 1, 1, 4) although B2 gives "hp 3 each", because the wiki summary
   left the stat line out and the GM didn't go back to the module text.
2. **`monsters.json`** for anything the module doesn't give; HP is then rolled.

The result says where the stats came from ("goblin 4 registered from B2: AC 6,
HD 1-1, hp 3" or "from the OSRIC entry; HP rolled 4"). If the name matches nothing,
that attack is an error.

**Module stat formats.** B2 is a Basic D&D module; the others will be AD&D modules.

- Basic D&D (B-series): `AC 6, HD 1-1, hp 3, #AT 1, D 1-6, Save NM, ML 7`. "Save NM"
  (normal man) maps to the lowest save row, "F1" to Fighter 1, "C2" to Cleric 2, and
  so on. Morale is on 2–12 and stays with the GM.
- AD&D (T1 and later): `AC 6, MV 6", HD 1-1, hp 3, #AT 1, D 1-6`. Saves come from HD,
  as for any monster.

Each module's format is a setting on the module, so the GM gets the right reading.

### Rules tables: a hand-checked JSON file

`data/rules/osricv3/combat-tables.json`, hand-transcribed rather than parsed (the
two-column extraction garbles tables, as the monster parser showed). It contains:

- to-hit tables for four class groups (fighter/paladin/ranger; cleric/druid/monk;
  thief/assassin; magic-user/illusionist) and the monster table by HD;
- saving throws for each class, normal monsters, and INT 0 monsters;
- STR (including 18/xx), DEX, WIS and CON modifier tables;
- racial features: elf +1 with bows and long/short swords, dwarf and gnome bonuses
  against goblins and similar, giants −4 to hit dwarves and gnomes, halfling +3 with
  bows and slings, stalwart save bonuses by CON.

Unit tests check sample cells against the GM Reference, for example Fighter 1 vs AC 6
= 14, HD 1-1 vs AC 3 = 17, Paladin 1 death save = 12.

## Tool: `resolve_attack`

```jsonc
{
  "attacks": [
    {
      "attacker": "Hilde",
      "target": "spear-guard B",              // or { "randomFrom": ["Lance", "Hilde"] }
      "weapon": "heavy warhammer",            // optional: defaults to the first melee weapon
      "situation": ["rear"],                  // known OSRIC situations, values from the rules
      "modifiers": [ { "value": 1, "reason": "Bless" } ]  // anything else
    }
  ],
  "round": 3                                  // for bonus attacks on odd rounds
}
```

`situation` is an enum the code knows the values for, so the GM picks the rule and the
code supplies the number:

| situation | effect |
|---|---|
| `rear` | +2, target loses shield and DEX |
| `flank` | target loses shield |
| `charge` | +2 attacker; attacker loses DEX AC (handled on the return attack) |
| `fleeing_target` | +4 |
| `cover_25` … `cover_90` | target AC −2 / −4 / −7 / −10 |
| `concealed_25` … `concealed_90` | target AC −1 … −4 |
| `invisible_target` | −4 |
| `two_weapon_main` / `two_weapon_off` | −2 / −4 plus DEX missile modifier, never a net bonus |

Applied automatically from tracked state, with no GM input:

- target **asleep (magical), held or unconscious** → automatic hit; the GM can ask for
  maximum damage (OSRIC Conditions);
- target **prone or stunned** → +4, no shield or DEX;
- target **staggered** → +2;
- attacker **blinded** → −4;
- racial bonuses (Hilde's +1 against goblins);
- class abilities (next section).

## Class abilities

Class abilities are data in the rules module (`class-abilities.json`), not prompt
text. They come in three kinds.

### 1. Always on: the code applies them

| Ability | Rule (GM Reference) | Needs |
|---|---|---|
| Fighter: Fighting the Unskilled | attacks per round = level against creatures under 1 HD | target `hd` |
| Fighter: Bonus Attacks | 3/2 at 7th, 2/1 at 13th; the extra attack on odd rounds | round number |
| Paladin, Ranger: Bonus Attacks | 3/2 at 8th, 2/1 at 15th | round number |
| Ranger: Damage vs Humanoids | +1 damage per level against evil humanoids and giants, **melee only** | target `tags`, `alignment`; weapon `kind` |
| Paladin: Protection from Evil 10' | evil attackers −2 to hit the paladin and those within 10' | attacker `alignment`; who is in the aura |
| Elf, dwarf, gnome, halfling | racial to-hit and save bonuses | target `tags`, weapon |

Extra attacks against several opponents:

- The GM gives the eligible targets: those actually within reach, which it judges from
  the scene (in a narrow tunnel, maybe one or two). A single target is fine too.
- Each attack goes to a random living target from that list. When a target dies, the
  next attack moves to another; when none are left, the remaining attacks are lost.
- Fighting the Unskilled attacks all resolve together in the fighter's segment.
  Only level-based bonus attacks (3/2, 2/1) use the segment 1 / segment 10 timing.
- The tracker counts attacks used per combatant per round. A second call that would
  give someone more attacks than they have is refused for that combatant, with the
  count ("Hilde has already made 1 of 1 attacks in round 3").

The extra attacks are why `attacks` drops out of the input: the code works out how
many attacks the attacker gets this round. The GM passes the round number, which it
already counts.

For the paladin aura, the code knows the paladin is covered. Who else stands within
10 feet is a positional judgement, so the GM marks them: `"conditions": "in Thomas's
aura"` in the tracker, or `situation: ["paladin_aura"]` on a single attack.

This kind catches real mistakes. In session 2 the GM added Lance's ranger bonus to a
bow shot ("1d6+1 Lance arrow damage +1"), but the rule is melee only.

### 2. Declared by the GM: the code checks and applies them

The GM names the ability as a `situation`. The code checks the attacker can use it,
then applies the numbers:

| situation | effect |
|---|---|
| `backstab` | thief or assassin only, melee only: +4 to hit instead of +2 for rear; damage ×2, ×3 at 5th, ×4 at 9th, ×5 at 13th |
| `set_vs_charge` | spear, pole arm or similar only: double damage against a charging attacker |
| `lance_charge` | mounted with a lance: double weapon damage, bonuses not doubled |

If the attacker can't use it, the attack still resolves, without the ability, and the
result says why ("backstab ignored: Lance is not a thief").

### 3. Limited uses outside attacks: a third tool, `use_ability`

Lay on Hands, Cure Disease (once a week), turning undead, and casting a memorised
spell are not attacks or saves, but they have the same bookkeeping problem: uses run
out, and the GM lost track in session 2 (Aldric's second Cure Light Wounds). A
`use_ability` tool would:

- check a use is left (from the class table and the tracked state), and refuse if not;
- roll any healing and add it to tracked HP, capped at the maximum;
- mark the use spent (Lay on Hands: once per day, 2 HP per level);
- for spells, strike it from the memorised list in the tracker.

This is the second version. The first version covers kinds 1 and 2.

Steps for each attack:

1. Resolve the target (roll it in code if `randomFrom`).
2. Look up the needed number: the class table by level, or the monster table by HD,
   against the target's AC after adjustments. Multi-class characters such as Sirel
   use the best of their tables.
3. Add modifiers. Roll d20. Hit if total ≥ needed. By the book, a natural 20 or 1
   has no special effect on an attack. Campaign config flags `naturalTwentyHits` /
   `naturalOneMisses` exist for house rules, off by default.
4. On a hit, roll weapon damage: S/M or L column by target size, plus STR for melee
   and thrown, plus weapon bonus, minimum 1.
5. Subtract it from tracked HP. Monsters at 0 are dead. PCs at 0 to −9 are
   unconscious (and bleeding); at −10 dead; any further hit on an unconscious PC kills
   (OSRIC rule).

Result, one line per attack, which the GM narrates from. The whole breakdown is
visible to the player, monster attacks included. (At a table the player would say "18"
and the GM "hit"; here you already know the modules, so seeing AC and bonuses costs
nothing and makes every result checkable.)

```
Hilde → spear-guard B (AC 6): needs 14. d20 14 +2 Str +1 goblins +1 Bless = 18. HIT.
  1d6+1 = 5, +4 Str = 9. Spear-guard B 5/5 → −4: DEAD.
Crossbow 1 → Lance (AC 5): needs 15. d20 12 = 12. miss.
```

Every die goes into `dice_rolls` as now, with the breakdown as the reason. The recap
dice table then shows each attack and why it hit or missed.

## Ascending AC (later option)

OSRIC allows ascending AC as an alternative. It is two separate settings, both in
campaign config:

- `acDisplay: descending | ascending`: only how AC is written ("AC 3" or "AC [17]",
  ascending = 20 − descending). Sheets and module stats stay descending; the code
  converts when it shows them.
- `toHit: tables | formula`: how a hit is decided. The formula is d20 + base to-hit
  bonus + modifiers ≥ ascending AC, and by the Player Guide a natural 20 then gets +5,
  standing in for the tables' run of 20s. The formula and the tables differ slightly at
  the edges, so this changes odds, not just notation.

The engine works internally in one form either way. The GM prompt and core rules
would need the matching wording, since the GM still narrates AC to the player.

## Segments and weapon speed factors

The GM decides who acts in which segment, from initiative and casting times. The code
decides the order of events inside a segment, because that needs the weapon speed
factors, which the GM doesn't have: they are in the Player Guide's weapon table and
not in the GM Reference.

Each attack carries the segment it happens in:

```jsonc
{ "round": 2, "attacks": [
  { "attacker": "goblin 1", "target": "Hilde", "segment": 3 },
  { "attacker": "Hilde", "target": "goblin 1", "segment": 3 },
  { "attacker": "Lance", "target": "goblin 2", "segment": 1, "weapon": "long bow" }
] }
```

The code then:

1. **Sorts by segment.** A combatant killed in an earlier segment loses its later
   attacks. The result says so ("goblin 2 died in segment 1; its attack is skipped").
   This lets the GM send the whole round in one call instead of waiting to see who
   survives.
2. **Same segment, both sides armed:** OSRIC's tie rule. Attacks resolve in speed
   factor order, lowest first. If an attacker kills an armed enemy with a faster
   weapon, that enemy's attack on the attacker does no damage.
3. **Same segment, otherwise:** simultaneous. Everyone's damage lands, even from a
   combatant who dies in that segment (the wolf example in the rules).

Weapon speed factors come from the weapon table that already supplies damage for
picked-up weapons. Monster natural attacks (claw, bite) have no speed factor, so the
tie rule doesn't apply to them. Fighters' extra attacks follow OSRIC's timing: the
first in segment 1, the second at the end of the round, whatever the GM's segment.

The GM still works out the segments: initiative, DEX adjustments to missile segments,
spell casting times. If a later version wants those in code too, `segment` becomes
optional and the code computes it from the initiative rolls.

## Tool: `saving_throw`

```jsonc
{
  "saves": [
    {
      "who": "goblin 3",
      "category": "spells",       // aimed_magic | breath | death_paralysis_poison | petrification_polymorph | spells
      "agility": true,             // DEX applies (area spells, aimed magic items, falls)
      "mental": false,             // WIS applies (charm, fear, illusions)
      "modifiers": [ { "value": 2, "reason": "Protection from Evil" } ],
      "onFail": { "damage": "6d6" },
      "onSave": { "damage": "half" },
      "secret": false
    }
  ]
}
```

1. Look up the save number: class table by level (best of multi-class) or monster
   table by HD (INT 0 table if `int0`).
2. Add DEX (if `agility`), WIS (if `mental`), racial stalwart bonus by CON (for aimed
   magic, poison and spells), invisible +4, blinded −4, and GM modifiers.
3. Roll d20. A natural 1 always fails (OSRIC). By the book a natural 20 is not an
   automatic success; `naturalTwentySaves` is a house-rule flag, off by default.
4. Apply `onFail` / `onSave` damage to tracked HP, the same way as attacks. Conditions
   such as "held" are written by the GM with `update_party_state`, because the effect
   depends on the spell.

Result:

```
goblin 3 saves vs spells: needs 17. d20 9 = 9. FAILED. 6d6 = 21. goblin 3 3/3 → −18: DEAD.
Hilde saves vs spells: needs 17. d20 15 +4 dwarf (CON 16) = 19. SAVED. Half damage: 10. Hilde 8/8 → −2: unconscious.
```

## Code layout

```
src/rules/module.ts            RulesModule, RulesTool, RulesContext, TrackerDeclaration
src/rules/state-store.ts       entities, counters, lists, stats; operations; hooks;
                               per-turn block; end-of-session diff
src/rules/registry.ts          rules directory → module; the default module
src/rules/default/index.ts     today's free-text tracker, no system tools
src/rules/osric/index.ts       OSRIC module: declaration, references, tools, hooks, seed
src/rules/osric/combatants.ts  combatants from tracked state (seeded from sheets)
src/rules/osric/attack.ts      resolve_attack, segment ordering, class abilities
src/rules/osric/saves.ts       saving_throw
src/rules/osric/tables.ts      loads and validates the data files
data/rules/osricv3/combat-tables.json
data/rules/osricv3/class-abilities.json
data/rules/osricv3/weapons.json      damage, kind and speed factor by name
```

- The coordinator's switch on tool names shrinks to the generic tools. Everything
  else is dispatched to `module.tools()`.
- `UNCOUNTED_TOOLS` and `SERIAL_TOOLS` are replaced by the flags on each tool.
- `session_state.party_state_json` stores the state store's entities. It is only a
  day old and no session has used it, so the format can change without converting
  old data.

## Prompt changes

- Use `resolve_attack` for every attack and `saving_throw` for every save. Use
  `roll_dice` only for initiative, surprise, morale and rulings outside the tables.
- Put a whole round's attacks in one call, in segment order. Make a second call only
  for things that depend on results (morale after a death).
- Register monsters with their module stats before the first attack against them.
- Narrate from the result; don't re-check the maths.

## Not in the first version

- Weapon-type vs armour-type adjustments (optional rule; off).
- Ongoing effects tracked automatically (Bless, Protection from Evil). The GM passes
  them as modifiers each round, as it already did correctly in session 2.
- `use_ability` (Lay on Hands, turning undead, spell slots), then thief skills and
  morale.

## Build order

0. The generic layer: `RulesModule`, the state store with the operations and hooks,
   the generic `update_party_state`, and the default module. Move `lookup_spell` and
   `lookup_monster` onto module references. Tests: existing behaviour unchanged for a
   campaign with no module.
1. `combat-tables.json` plus table tests. About half the work is transcribing and
   checking tables.
2. Add `weapons:` to the eight sheets (script drafts, you check). Combatant building
   from sheets and tracked stats; seeding the tracker at session start; the sheet check.
3. `resolve_attack` with kind 1 and 2 class abilities, then `saving_throw`, with unit
   tests on fixed dice. Test cases from session 2: Hilde vs spear-guard (needs 14,
   +2 Str +1 goblins), Lance's arrow (no ranger bonus).
4. Wire into the coordinator and prompts; integration test for a full round in one call.
   Test cases for segment order: a goblin killed in segment 1 loses its segment 5
   attack; dagger vs short sword on a tie; a wolf and a fighter both hit on a tie.
5. Play a combat session and compare seconds per combat turn and tool calls per turn
   against session 2.

### Status

- Steps 0–2 are built. Step 1 grew into regenerating the OSRIC GM Reference from the
  3.0 books (`scripts/build-osric-gm-reference.ts`); the old one was mostly OSRIC 2.
  The 3.0 rules that differ are in `class-abilities.json`: Heroic Assault (segment 1,
  one attack per weak enemy up to level) replaces Fighting the Unskilled; Melee Attack
  Combination (fighter and paladin 3/2 at 7th, 2/1 at 13th; ranger 8th and 15th);
  Mighty Blow at 8th; monster saves count a plus as the next die; the monk is a class.
- Step 2: `src/rules/osric/` has the module (`index.ts`), sheet seeding, the AC check
  and combatants (`combatants.ts`), and stat lines for registration from the module
  text or `monsters.json` (`stat-lines.ts`). Sheet problems go to the recap under
  "Character Sheet Checks". All eight current sheets pass.
- Step 3: `attack.ts` (resolve_attack) and `saves.ts` (saving_throw), registered by the
  module with prompt notes. Differences from the plan above, from the 3.0 text:
  Heroic Assault (declared as a situation) replaces Fighting the Unskilled; 3.0 has no
  flank rule (the `flank` situation removes the shield, from the shield note);
  concealment is −1 to −4 to the attack; range is −2 per increment after the first, none
  past five; Mighty Blow adds a negative roll-needed to damage. A missed rule worth
  knowing: natural attacks have no speed factor, so they resolve first in a segment and
  land simultaneously with anything else in it. A thrown weapon without a `count` gets
  one throw. Attacks and shield blocks per round are counted in memory (not saved).
- Step 4: the tools were already dispatched through `module.tools()` with their flags
  (no coordinator switch cases; `countsTowardLimit` and `parallelSafe` replace the old
  sets). Prompt: the base prompt's damage-tracking and `roll_dice` lines now defer to the
  combat tools, and the OSRIC notes say damage from them is already recorded, so
  `update_party_state` adjust doesn't subtract it twice. `_procedures.txt` was rewritten
  from the 3.0 books. `tests/integration/osric-combat.test.ts` plays a round through the
  coordinator on the real `osricv3` data and a seeded sheet. It found and fixed: counters
  now accept "3/3" strings, and a PC is tracked under the sheet's `name` (the page title
  from the file name stays as an alias).
- `use_ability` (`abilities.ts`) has Lay on Hands only: paladin level from the sheet,
  2 hp per level to one creature (self by default), once until dawn. Uses go in a tracked
  `used` list, so they are saved and show in the per-turn block; `dawn: true` clears the
  "until dawn" ones. Turning undead and spell slots wait until they are needed.
- B-series stat lines and AD&D ones are read by one parser, so no per-module format
  setting is needed. Normal men ("NM", "LVL 0") fight as level-0 fighters and save on
  the lowest monster row.

## Decisions

1. **Natural 20 and 1:** by the book. No effect on attacks; a natural 1 fails a save;
   a natural 20 is not an automatic save. House-rule flags exist, off.
2. **Damage:** applied automatically, to the server-side tracker (see "Where the state
   lives").
3. **Weapons:** a `weapons:` list in sheet frontmatter, copied into the tracker at
   session start and changed there during play.
4. **Extra attacks:** worked out by the code, along with the other always-on class
   abilities.
5. **Back to the wiki:** never automatic. The recap lists HP and weapon changes; you
   update the sheets by hand.
6. **Segments:** the GM assigns each attack's segment; the code orders attacks inside
   a segment by weapon speed factor and skips attacks by combatants already dead.
7. **Layering:** system tools in a rules module; tracked state, its operations, the
   per-turn block and the recap diff are generic, shaped by the module's declaration.
8. **Extra attacks:** spread over the GM's list of targets in reach, moving to a new
   random living target after a kill; all resolved in the fighter's segment.
   Level-based bonus attacks keep segments 1 and 10.
9. **Visibility:** the full breakdown is shown to the player, monsters included.
10. **Unregistered monsters:** auto-registered from `monsters.json`, flagged in the
    result.
11. **AC:** `armour`, `shield` (with size) and `ac_other` in frontmatter, plus an
    Armour Class table in the sheet body; the code checks the parts against `ac`.
12. **Module formats:** Basic D&D stat lines for B-series modules, AD&D for the rest.
13. **Names:** `aliases` on each sheet for the short names used in play.

## Sequencing

1. Commit the current changes. Play session 3 on master as the baseline.
2. Build this on a branch. The wiki sheet changes (`weapons`, `armour`, `shield`,
   `aliases`, the Armour Class table) are harmless on master too, so they can go in
   before session 3.
3. Play session 4 on the branch and compare per combat round: seconds, tool calls,
   and the mistakes you catch in the recap.
