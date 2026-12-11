/**
 * saving_throw: OSRIC saves for any number of PCs, monsters and NPCs, with one damage
 * roll shared by everyone caught (a fireball), applied to the tracked state.
 */
import type { RulesContext, RulesTool } from '../module';
import { combatant } from './combatants';
import { findOrRegister, type Modifier } from './attack';
import { OsricTables, SaveCategory } from './tables';

export interface SaveInput {
  who: string;
  /** Extra modifiers for this one creature. */
  modifiers?: Modifier[];
}

export interface SavingThrowInput {
  category: string;
  saves: Array<SaveInput | string>;
  /** DEX adjusts the save: area spells, breath, aimed magic items, falls. */
  agility?: boolean;
  /** WIS adjusts the save: charm, fear, illusions, mind control. */
  mental?: boolean;
  /** A poison (death category): dwarves, gnomes and halflings add their stalwart bonus. */
  poison?: boolean;
  /** Sleep or charm: elves and half-elves resist first (90% / 30%). */
  effect?: 'sleep' | 'charm';
  /** The source is evil: a paladin's Protection from Evil adds +2. */
  evilSource?: boolean;
  /** 25% cover or more: +2 when DEX applies. */
  cover?: boolean;
  /** Modifiers for everyone, e.g. { value: -2, reason: "wand's own penalty" }. */
  modifiers?: Modifier[];
  /** Damage rolled once for everyone: "6d6". */
  damage?: string;
  /** What a successful save takes: half (default when damage is given), none or full. */
  onSave?: 'half' | 'none' | 'full';
  /** Roll in secret (results are still returned to the GM). */
  secret?: boolean;
}

const CATEGORY: Record<string, SaveCategory> = {
  aimed: 'aimed', aimed_magic: 'aimed', aimed_magic_items: 'aimed', wand: 'aimed', rod: 'aimed', staff: 'aimed',
  breath: 'breath', breath_weapon: 'breath',
  death: 'death', paralysis: 'death', poison: 'death', death_paralysis_poison: 'death',
  petrification: 'petrification', polymorph: 'petrification', petrification_polymorph: 'petrification',
  spells: 'spells', spell: 'spells',
};

const NAMES: Record<SaveCategory, string> = {
  aimed: 'aimed magic items',
  breath: 'breath weapons',
  death: 'death, paralysis and poison',
  petrification: 'petrification and polymorph',
  spells: 'spells',
};

const signed = (n: number) => (n >= 0 ? `+${n}` : `−${-n}`);

export function savingThrows(input: SavingThrowInput, ctx: RulesContext, tables: OsricTables): { results: string[] } {
  const out: string[] = [];
  const category = CATEGORY[String(input.category ?? '').toLowerCase().replace(/[\s,/&-]+/g, '_').replace(/_and_/g, '_')];
  if (!category) {
    return { results: [`Unknown save category "${input.category}". Use aimed, breath, death, petrification or spells.`] };
  }
  const house = ctx.campaign.houseRules ?? {};
  const secret = !!input.secret;
  const onSave = input.onSave ?? 'half';
  let damage: number | undefined;
  if (input.damage) {
    const expr = input.damage.replace(/\s+/g, '');
    damage = /^\d+$/.test(expr) ? Number(expr) : ctx.dice.roll(expr, `${NAMES[category]} damage`, { secret }).total;
    out.push(`Damage ${input.damage} = ${damage}.`);
  }

  for (const raw of Array.isArray(input.saves) ? input.saves : []) {
    const save: SaveInput = typeof raw === 'string' ? { who: raw } : raw;
    const notes: string[] = [];
    const found = findOrRegister(ctx, save.who, notes);
    out.push(...notes);
    if (!found.entity) {
      out.push(`${save.who}: ${found.error}`);
      continue;
    }
    const built = combatant(found.entity, tables);
    if (!built.combatant) {
      out.push(built.error!);
      continue;
    }
    const c = built.combatant;
    if (c.conditions.some((x) => /\bdead\b/i.test(x))) {
      out.push(`${c.name} is dead; no save.`);
      continue;
    }

    // Elves and half-elves resist sleep and charm before any save.
    const resist = input.effect && c.race ? tables.race(c.race)?.resist?.[input.effect] : undefined;
    if (resist) {
      const d100 = ctx.dice.roll('1d100', `${c.name} ${c.race} resists ${input.effect} (${resist}%)`, { secret }).total;
      if (d100 <= resist) {
        out.push(`${c.name} resists the ${input.effect} (${c.race!.toLowerCase()} ${resist}%: d100 ${d100}). Unaffected.`);
        continue;
      }
      notes.push(`${c.race!.toLowerCase()} resistance failed (d100 ${d100} > ${resist})`);
    }

    // The number needed: best of the character's classes, or the monster tables.
    let needed: number;
    try {
      if (c.classes.length && !c.hd) {
        needed = Math.min(...c.classes.map((k) => (k.level === 0 ? tables.monsterSaveNeeded({ dice: 0, plus: 0 }, category) : tables.saveNeeded(k.cls, k.level, category))));
      } else if (c.savesAs) {
        needed = c.savesAs.level === 0
          ? tables.monsterSaveNeeded({ dice: 0, plus: 0 }, category)
          : tables.saveNeeded(c.savesAs.cls, c.savesAs.level, category);
      } else {
        needed = tables.monsterSaveNeeded(c.hd!, category, c.int0);
      }
    } catch (err) {
      out.push(`${c.name}: ${(err as Error).message}`);
      continue;
    }

    const mods: Modifier[] = [];
    const add = (value: number, reason: string) => {
      if (value) mods.push({ value, reason });
    };
    if (input.agility && c.dex !== undefined) add(tables.dexterity(c.dex).agilitySave, `Dex ${c.dex}`);
    if (input.agility && input.cover) add(2, 'cover');
    if (input.mental && c.wis !== undefined) add(tables.wisdomMentalSave(c.wis), `Wis ${c.wis}`);
    const race = c.race ? tables.race(c.race) : undefined;
    const stalwartApplies = tables.abilities.stalwart.appliesTo;
    if (race?.stalwart && c.con !== undefined) {
      const applies = (category === 'aimed' && stalwartApplies.includes('aimed')) ||
        (category === 'spells' && stalwartApplies.includes('spells')) ||
        (category === 'death' && input.poison && stalwartApplies.includes('poison'));
      if (applies) add(tables.stalwartBonus(c.con), `${c.race!.toLowerCase()} (Con ${c.con})`);
    }
    if (input.evilSource && c.classes.some((k) => k.cls === 'paladin')) {
      add(tables.classAbilities('paladin').protectionFromEvil?.saveBonusVsEvil ?? 2, 'Protection from Evil');
    }
    if (c.conditions.some((x) => /\binvisible\b/i.test(x))) add(4, 'invisible');
    if (c.conditions.some((x) => /\bblind(ed)?\b/i.test(x))) add(-4, 'blinded');
    for (const m of [...(input.modifiers ?? []), ...(save.modifiers ?? [])]) if (typeof m?.value === 'number') add(m.value, m.reason || 'GM');

    const d20 = ctx.dice.roll('1d20', `${c.name} saves vs ${NAMES[category]} (needs ${needed})`, { secret }).total;
    const total = d20 + mods.reduce((n, m) => n + m.value, 0);
    let saved = total >= needed;
    let why = '';
    if (d20 === 1) {
      saved = false;
      why = ' (a natural 1 always fails)';
    } else if (d20 === 20 && house.naturalTwentySaves) {
      saved = true;
      why = ' (natural 20, house rule)';
    }
    const modText = mods.map((m) => ` ${signed(m.value)} ${m.reason}`).join('');
    let line = `${c.name} saves vs ${NAMES[category]}: needs ${needed}. d20 ${d20}${modText} = ${total}. ${saved ? 'SAVED' : 'FAILED'}${why}.`;
    if (notes.length) line += ` (${notes.join('; ')})`;

    if (damage !== undefined) {
      const taken = !saved ? damage : onSave === 'none' ? 0 : onSave === 'full' ? damage : Math.floor(damage / 2);
      if (taken > 0) {
        const before = found.entity.counters.hp;
        if (!before) {
          line += ` Takes ${taken}; no hp tracked.`;
        } else {
          const wasOut = c.kind === 'pc' && c.conditions.some((x) => /\bunconscious\b/i.test(x));
          if (wasOut) ctx.state.apply({ name: c.name, set: { hp: -10 } });
          else ctx.state.apply({ name: c.name, adjust: { hp: -taken } });
          const after = ctx.state.find(c.name).entity!;
          const cond = (after.lists.conditions ?? []).map(String).find((x) => /\b(unconscious|dead)\b/.test(x));
          line += ` Takes ${taken}${saved ? ` (${onSave})` : ''}. ${c.name} ${before.current} → ${after.counters.hp!.current}${cond ? `: ${cond.toUpperCase()}` : '.'}`;
        }
      } else if (saved) {
        line += ' No damage.';
      }
    }
    out.push(line);
  }
  return { results: out };
}

export function savingThrowTool(tables: OsricTables): RulesTool {
  return {
    definition: {
      name: 'saving_throw',
      description: [
        'Roll OSRIC saving throws for one or more PCs, monsters or NPCs by the save tables, with',
        'Dex, Wis, racial and Protection from Evil adjustments, and apply any damage to the',
        'tracked state. Damage is rolled once for everyone caught. Conditions such as "held" are',
        'yours to record with update_party_state, because they depend on the effect.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['aimed', 'breath', 'death', 'petrification', 'spells'], description: 'aimed = aimed magic items (wands, rods, staves); death = death, paralysis and poison; petrification = petrification and polymorph' },
          saves: {
            type: 'array',
            items: {
              anyOf: [
                { type: 'string' },
                { type: 'object', properties: { who: { type: 'string' }, modifiers: { type: 'array', items: { type: 'object', properties: { value: { type: 'number' }, reason: { type: 'string' } } } } }, required: ['who'] },
              ],
            },
            description: 'Who saves: names, or { who, modifiers } for one creature’s own adjustments',
          },
          agility: { type: 'boolean', description: 'Dex applies (dodging: area spells, breath, aimed items, falls)' },
          mental: { type: 'boolean', description: 'Wis applies (charm, fear, illusion, mind control)' },
          poison: { type: 'boolean', description: 'A poison: stalwart races add their Con bonus' },
          effect: { type: 'string', enum: ['sleep', 'charm'], description: 'Elves and half-elves resist these first' },
          evilSource: { type: 'boolean', description: 'The source is evil (Protection from Evil +2 for paladins)' },
          cover: { type: 'boolean', description: '25%+ cover: +2 to Dex-based saves' },
          modifiers: { type: 'array', items: { type: 'object', properties: { value: { type: 'number' }, reason: { type: 'string' } }, required: ['value', 'reason'] } },
          damage: { type: 'string', description: "Damage rolled once for everyone, e.g. '6d6'" },
          onSave: { type: 'string', enum: ['half', 'none', 'full'], description: 'Damage on a successful save (default half)' },
          secret: { type: 'boolean' },
        },
        required: ['category', 'saves'],
      },
    },
    countsTowardLimit: false,
    parallelSafe: false,
    run(input: unknown, ctx: RulesContext) {
      return savingThrows((input ?? {}) as SavingThrowInput, ctx, tables);
    },
  };
}
