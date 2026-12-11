/**
 * use_ability: class abilities with limited uses outside attacks (design doc, "Class
 * abilities", kind 3). For now only the paladin's Lay on Hands; turning undead and
 * spell slots can join it later.
 *
 * Uses are recorded in the tracked "used" list, so they survive a server restart, and
 * cleared by `dawn: true`.
 */
import type { RulesContext, RulesTool } from '../module';
import type { TrackedEntity } from '../state-store';
import { parseClasses } from './combatants';

export interface UseAbilityInput {
  ability?: 'lay_on_hands';
  who?: string;
  target?: string;
  /** A new day has begun: abilities used "until dawn" are available again. */
  dawn?: boolean;
}

const LAY_ON_HANDS = 'lay on hands (until dawn)';
const UNTIL_DAWN = /\(until dawn\)$/;

const hp = (e: TrackedEntity) => e.counters.hp;
const hpText = (e: TrackedEntity) => {
  const c = hp(e);
  return c ? `${c.current}${c.max !== undefined ? `/${c.max}` : ''}` : '?';
};

function layOnHands(input: UseAbilityInput, ctx: RulesContext): string {
  if (!input.who) return 'Lay on Hands: give "who" (the paladin).';
  const found = ctx.state.find(input.who);
  if (!found.entity) return found.error!;
  const paladin = found.entity;

  const { classes } = parseClasses(paladin.stats.class, paladin.stats.level);
  const level = classes.find((c) => c.cls === 'paladin')?.level;
  if (!level) return `${paladin.name} is not a paladin; only paladins can lay on hands.`;
  if (ctx.state.hasItem(paladin, 'used', LAY_ON_HANDS)) {
    return `${paladin.name} has already used Lay on Hands today; it returns at dawn.`;
  }
  if (paladin.lists.conditions?.some((c) => /^(dead|unconscious|held|paralys|asleep)/i.test(String(c)))) {
    return `${paladin.name} can't lay on hands while ${paladin.lists.conditions.join(', ')}.`;
  }

  const targetName = input.target ?? paladin.name;
  const t = ctx.state.find(targetName);
  if (!t.entity) return t.error!;
  const target = t.entity;
  if (ctx.state.hasItem(target, 'conditions', 'dead')) return `${target.name} is dead; Lay on Hands can't help.`;
  const counter = hp(target);
  if (!counter) return `${target.name} has no tracked hit points; record them with update_party_state first.`;

  const amount = 2 * level;
  const before = hpText(target);
  ctx.state.apply({ name: target.name, adjust: { hp: amount } });
  ctx.state.addItem(paladin, 'used', LAY_ON_HANDS);
  const after = ctx.state.find(target.name).entity!;
  const healed = hp(after)!.current - counter.current;

  let line = `${paladin.name} lays on hands${target === paladin ? '' : ` on ${target.name}`}: ` +
    `heals 2 × level ${level} = ${amount}`;
  if (healed < amount) line += ` (${healed} needed to reach full)`;
  line += `. ${target.name} ${before} → ${hpText(after)}. Used until dawn.`;
  if (counter.current <= 0 && hp(after)!.current > 0 && ctx.state.hasItem(after, 'conditions', 'unconscious')) {
    line += ` ${target.name} stays unconscious for 1d6 turns; remove "unconscious" with update_party_state when they wake.`;
  }
  return line;
}

function dawn(ctx: RulesContext): string {
  const renewed: string[] = [];
  for (const e of ctx.state.list()) {
    for (const item of [...(e.lists.used ?? [])]) {
      if (UNTIL_DAWN.test(String(item)) && ctx.state.removeItem(e, 'used', item)) {
        renewed.push(`${e.name}: ${String(item).replace(UNTIL_DAWN, '').trim()}`);
      }
    }
  }
  return renewed.length ? `Dawn. Available again: ${renewed.join('; ')}.` : 'Dawn. No abilities were waiting for it.';
}

export function useAbility(input: UseAbilityInput, ctx: RulesContext): { results: string[] } {
  const results: string[] = [];
  if (input.dawn) results.push(dawn(ctx));
  if (input.ability === 'lay_on_hands') results.push(layOnHands(input, ctx));
  else if (input.ability) results.push(`Unknown ability "${String(input.ability)}". Known: lay_on_hands.`);
  if (results.length === 0) results.push('Give an ability, or dawn: true.');
  return { results };
}

export function useAbilityTool(): RulesTool {
  return {
    definition: {
      name: 'use_ability',
      description: [
        'Use a limited class ability by the rules and record the use in the tracked state.',
        'lay_on_hands: a paladin heals one creature they touch (themselves by default) by 2 hp',
        'per paladin level, once until dawn. Set dawn: true when a new day begins, to make',
        '"until dawn" abilities available again.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          ability: { type: 'string', enum: ['lay_on_hands'] },
          who: { type: 'string', description: 'Who uses the ability' },
          target: { type: 'string', description: 'Who it is used on (default: the user)' },
          dawn: { type: 'boolean', description: 'A new day has begun' },
        },
      },
    },
    countsTowardLimit: false,
    parallelSafe: false,
    run: (input: unknown, ctx: RulesContext) => useAbility(input as UseAbilityInput, ctx),
  };
}
