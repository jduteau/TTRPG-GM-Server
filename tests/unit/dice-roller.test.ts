import { roll, rollDice, DiceRollerError } from '../../src/tools/dice-roller';

describe('DiceRoller', () => {
  describe('roll()', () => {
    describe('basic NdX notation', () => {
      it('returns correct structure for 1d6', () => {
        const result = roll('1d6');
        expect(result.expression).toBe('1d6');
        expect(Array.isArray(result.rolls)).toBe(true);
        expect(result.rolls).toHaveLength(1);
        expect(typeof result.modifier).toBe('number');
        expect(typeof result.total).toBe('number');
      });

      it('returns correct structure for 2d6', () => {
        const result = roll('2d6');
        expect(result.expression).toBe('2d6');
        expect(result.rolls).toHaveLength(2);
        expect(result.modifier).toBe(0);
        expect(result.total).toBe(result.rolls[0]! + result.rolls[1]!);
      });

      it('rolls are within [1, sides] range', () => {
        // Roll many dice to verify range
        for (let i = 0; i < 50; i++) {
          const result = roll('1d20');
          expect(result.rolls[0]).toBeGreaterThanOrEqual(1);
          expect(result.rolls[0]).toBeLessThanOrEqual(20);
        }
      });

      it('total equals sum of rolls when no modifier', () => {
        const result = roll('3d8');
        const sum = result.rolls.reduce((acc, r) => acc + r, 0);
        expect(result.total).toBe(sum);
        expect(result.modifier).toBe(0);
      });
    });

    describe('modifier notation NdX+M / NdX-M', () => {
      it('adds positive modifier to total', () => {
        const result = roll('1d6+5');
        expect(result.modifier).toBe(5);
        expect(result.total).toBe(result.rolls[0]! + 5);
      });

      it('subtracts negative modifier from total', () => {
        const result = roll('1d6-2');
        expect(result.modifier).toBe(-2);
        expect(result.total).toBe(result.rolls[0]! - 2);
      });

      it('modifier stored separately from rolls', () => {
        const result = roll('2d6+3');
        // rolls array should only contain die results, not include the modifier
        const diceSum = result.rolls.reduce((acc, r) => acc + r, 0);
        expect(result.total).toBe(diceSum + 3);
        expect(result.modifier).toBe(3);
      });
    });

    describe('multiplier *K', () => {
      it('multiplies the total: 1d3*10 is 10, 20 or 30', () => {
        for (let i = 0; i < 50; i++) {
          const result = roll('1d3*10');
          expect([10, 20, 30]).toContain(result.total);
          expect(result.rolls).toHaveLength(1);
          expect(result.total).toBe(result.rolls[0]! * 10);
          expect(result.multiplier).toBe(10);
        }
      });

      it('applies the multiplier after the modifier: 1d4+4x10', () => {
        const result = roll('1d4+4x10', () => 3);
        expect(result.modifier).toBe(4);
        expect(result.total).toBe(70);
      });

      it('leaves multiplier unset when there is none', () => {
        expect(roll('1d6').multiplier).toBeUndefined();
      });

      it('rejects other arithmetic', () => {
        expect(() => roll('1d3/2')).toThrow(DiceRollerError);
        expect(() => roll('2*1d6')).toThrow(DiceRollerError);
      });
    });

    describe('keep highest kHn', () => {
      it('4d6kH3 keeps 3 highest and sums them', () => {
        const result = roll('4d6kH3');
        // rolls contains all 4 dice
        expect(result.rolls).toHaveLength(4);
        // total must equal the sum of the top 3 dice
        const top3 = [...result.rolls].sort((a, b) => b - a).slice(0, 3);
        expect(result.total).toBe(top3.reduce((acc, r) => acc + r, 0));
      });

      it('all rolled dice present in rolls array before filtering', () => {
        const result = roll('4d6kH3');
        // The full set of 4 rolls is preserved
        expect(result.rolls).toHaveLength(4);
      });

      it('total reflects only kept dice + modifier', () => {
        const result = roll('4d6kH3');
        const top3 = [...result.rolls].sort((a, b) => b - a).slice(0, 3);
        const expectedTotal = top3.reduce((acc, r) => acc + r, 0) + result.modifier;
        expect(result.total).toBe(expectedTotal);
      });
    });

    describe('keep lowest kLn', () => {
      it('2d10kL1 keeps the lowest die', () => {
        const result = roll('2d10kL1');
        expect(result.rolls).toHaveLength(2);
        const lowest = Math.min(...result.rolls);
        expect(result.total).toBe(lowest);
      });
    });

    describe('exploding dice NdX!', () => {
      it('1d8! rolls contain at least 1 die', () => {
        const result = roll('1d8!');
        expect(result.rolls.length).toBeGreaterThanOrEqual(1);
      });

      it('additional dice added when max value rolled', () => {
        // Run many trials; with a d2, explosion probability is 50% per roll.
        // After enough rolls we should observe at least one explosion.
        let seenExplosion = false;
        for (let i = 0; i < 200; i++) {
          const result = roll('1d2!');
          if (result.rolls.length > 1) {
            seenExplosion = true;
            // Every extra die came from an explosion chain
            expect(result.rolls.length).toBeGreaterThan(1);
            break;
          }
        }
        expect(seenExplosion).toBe(true);
      });
    });

    describe('cryptographic randomness', () => {
      it('does not use Math.random', () => {
        const spy = jest.spyOn(Math, 'random');
        roll('10d20');
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
      });
    });

    describe('error handling', () => {
      it('throws DiceRollerError on empty string', () => {
        expect(() => roll('')).toThrow(DiceRollerError);
      });

      it('throws DiceRollerError on invalid expression like "abc"', () => {
        expect(() => roll('abc')).toThrow(DiceRollerError);
        expect(() => roll('d6')).toThrow(DiceRollerError);
        expect(() => roll('1d')).toThrow(DiceRollerError);
      });

      it('throws DiceRollerError when dice count exceeds MAX_DICE', () => {
        expect(() => roll('101d6')).toThrow(DiceRollerError);
      });

      it('throws DiceRollerError when sides below 2', () => {
        expect(() => roll('1d1')).toThrow(DiceRollerError);
        expect(() => roll('1d0')).toThrow(DiceRollerError);
      });
    });
  });

  describe('rollDice()', () => {
    it('passes reason through to output', () => {
      const result = rollDice({ expression: '1d20', reason: 'Attack roll' });
      expect(result.reason).toBe('Attack roll');
      expect(result.rolls).toHaveLength(1);
      expect(result.total).toBeGreaterThanOrEqual(1);
    });

    it('handles input with no reason', () => {
      const result = rollDice({ expression: '2d6' });
      expect(result.reason).toBeUndefined();
      expect(result.rolls).toHaveLength(2);
    });
  });

  it('exports are defined', () => {
    expect(typeof roll).toBe('function');
    expect(typeof rollDice).toBe('function');
    expect(DiceRollerError).toBeDefined();
  });
});
