import { roll, rollDice, DiceRollerError } from '../../src/tools/dice-roller';

describe('DiceRoller', () => {
  describe('roll()', () => {
    describe('basic NdX notation', () => {
      it.todo('returns correct structure for 1d6');
      it.todo('returns correct structure for 2d6');
      it.todo('rolls are within [1, sides] range');
      it.todo('total equals sum of rolls when no modifier');
    });

    describe('modifier notation NdX+M / NdX-M', () => {
      it.todo('adds positive modifier to total');
      it.todo('subtracts negative modifier from total');
      it.todo('modifier stored separately from rolls');
    });

    describe('keep highest kHn', () => {
      it.todo('4d6kH3 keeps 3 highest and sums them');
      it.todo('all rolled dice present in rolls array before filtering');
      it.todo('total reflects only kept dice + modifier');
    });

    describe('keep lowest kLn', () => {
      it.todo('2d10kL1 keeps the lowest die');
    });

    describe('exploding dice NdX!', () => {
      it.todo('1d8! rolls contain at least 1 die');
      it.todo('additional dice added when max value rolled');
    });

    describe('cryptographic randomness', () => {
      it.todo('does not use Math.random');
    });

    describe('error handling', () => {
      it.todo('throws DiceRollerError on empty string');
      it.todo('throws DiceRollerError on invalid expression like "abc"');
      it.todo('throws DiceRollerError when dice count exceeds MAX_DICE');
      it.todo('throws DiceRollerError when sides below 2');
    });
  });

  describe('rollDice()', () => {
    it.todo('passes reason through to output');
    it.todo('handles input with no reason');
  });

  // Prevent unused import warnings until tests are implemented
  it('exports are defined', () => {
    expect(typeof roll).toBe('function');
    expect(typeof rollDice).toBe('function');
    expect(DiceRollerError).toBeDefined();
  });
});
