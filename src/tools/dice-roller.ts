import { randomInt } from 'crypto';
import { RollDiceInput, RollDiceOutput } from '../types';

/**
 * Supported dice notation:
 *   NdX          — roll N dice with X sides
 *   NdX+M        — add flat modifier M
 *   NdX-M        — subtract flat modifier M
 *   NdXkHn       — keep highest n dice (case-insensitive)
 *   NdXkLn       — keep lowest n dice (case-insensitive)
 *   NdX!         — exploding dice (reroll and add if max result)
 *   ...*K        — multiply the whole result (dice and modifier) by K; "x" also works.
 *                  OSRIC distances are written this way: 1d3*10, (1d4+4)*10 as 1d4+4*10.
 *
 * Uses crypto.randomInt for cryptographically secure random numbers.
 */

// Matches: <count>d<sides>[kH<keep> | kL<keep> | !][+<mod> | -<mod>][*<mult> | x<mult>]
// Examples: 1d20, 2d6+3, 4d6kH3, 1d8!, 3d6-1, 2d10kL1, 1d3*10, 1d4+4x10
const DICE_REGEX =
  /^(\d+)d(\d+)(kh(\d+)|kl(\d+)|!)?([+-]\d+)?(?:[*x×](\d+))?$/i;

const MAX_DICE = 100;
const MAX_SIDES = 10_000;
const MAX_EXPLOSIONS = 20; // safety cap for exploding dice

export class DiceRollerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiceRollerError';
  }
}

/** Returns a number from 1 to `sides`. Tests inject a fixed sequence; play uses crypto. */
export type DieRoller = (sides: number) => number;

/**
 * Rolls a single die with the given number of sides using crypto.randomInt.
 */
export const secureDie: DieRoller = (sides) => randomInt(1, sides + 1);

/**
 * Parses a dice expression string and returns the individual rolls, modifier, and total.
 */
export function roll(expression: string, rollOneDie: DieRoller = secureDie): RollDiceOutput {
  const trimmed = expression.trim().replace(/\s+/g, '');
  const match = DICE_REGEX.exec(trimmed);

  if (!match) {
    throw new DiceRollerError(
      `Invalid dice expression: "${expression}". ` +
        `Supported formats: NdX, NdX+M, NdX-M, NdXkHn, NdXkLn, NdX!, and any of these followed by *K ` +
        `(e.g. 1d3*10). Other arithmetic is not supported: roll the dice, then work out the rest yourself.`
    );
  }

  const count = parseInt(match[1]!, 10);
  const sides = parseInt(match[2]!, 10);
  const keepHighStr = match[4];
  const keepLowStr = match[5];
  const exploding = match[3] === '!';
  const modStr = match[6];
  const multiplier = match[7] !== undefined ? parseInt(match[7], 10) : undefined;

  if (count < 1 || count > MAX_DICE) {
    throw new DiceRollerError(
      `Dice count must be between 1 and ${MAX_DICE}, got ${count}`
    );
  }
  if (sides < 2 || sides > MAX_SIDES) {
    throw new DiceRollerError(
      `Dice sides must be between 2 and ${MAX_SIDES}, got ${sides}`
    );
  }

  // Roll all dice
  let rolls: number[] = Array.from({ length: count }, () => rollOneDie(sides));

  // Handle exploding dice: if a die rolls its maximum value, roll again and add
  if (exploding) {
    const extras: number[] = [];
    for (const r of rolls) {
      if (r === sides) {
        let next = rollOneDie(sides);
        let explosions = 0;
        while (next === sides && explosions < MAX_EXPLOSIONS) {
          extras.push(next);
          next = rollOneDie(sides);
          explosions++;
        }
        extras.push(next);
      }
    }
    rolls = [...rolls, ...extras];
  }

  // Handle keep highest / keep lowest
  let keptRolls: number[];
  if (keepHighStr !== undefined) {
    const keepN = parseInt(keepHighStr, 10);
    if (keepN < 1 || keepN > count) {
      throw new DiceRollerError(
        `kH value must be between 1 and ${count}, got ${keepN}`
      );
    }
    keptRolls = [...rolls].sort((a, b) => b - a).slice(0, keepN);
  } else if (keepLowStr !== undefined) {
    const keepN = parseInt(keepLowStr, 10);
    if (keepN < 1 || keepN > count) {
      throw new DiceRollerError(
        `kL value must be between 1 and ${count}, got ${keepN}`
      );
    }
    keptRolls = [...rolls].sort((a, b) => a - b).slice(0, keepN);
  } else {
    keptRolls = rolls;
  }

  const modifier = modStr ? parseInt(modStr, 10) : 0;
  const diceSum = keptRolls.reduce((sum, r) => sum + r, 0);
  const total = (diceSum + modifier) * (multiplier ?? 1);

  return {
    expression,
    rolls,    // all rolled dice (before keep filter)
    modifier,
    ...(multiplier !== undefined ? { multiplier } : {}),
    total,
  };
}

/**
 * Main entry point used by the tool dispatcher.
 * Accepts a RollDiceInput and returns a RollDiceOutput with optional reason.
 */
export function rollDice(input: RollDiceInput): RollDiceOutput {
  const result = roll(input.expression);
  return {
    ...result,
    reason: input.reason,
  };
}
