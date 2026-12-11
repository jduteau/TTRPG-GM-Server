/** The magic item index built from the OSRIC 3.0 Gamemaster Guide (data/rules/osricv3/magic-items.json). */
import * as path from 'path';
import { ReferenceIndex } from '../../src/tools/reference-index';

const index = ReferenceIndex.load(path.join(__dirname, '../../data/rules/osricv3/magic-items.json'))!;
const first = (name: string, type?: string) => index.lookup(name, type).matches[0];

describe('magic-items.json', () => {
  it('finds items by name, and by type when names clash', () => {
    expect(first('Ring of Protection')?.category).toBe('ring');
    expect(first('Bag of Holding')?.category).toBe('miscellaneous-magic');
    expect(first('Healing', 'potion')?.category).toBe('potion');
    expect(first('Staff of Healing')?.category).toBe('rod-staff-or-wand');
  });

  it('keeps each section’s general rules as an entry', () => {
    expect(first('Potions (general rules)')?.text).toMatch(/1d4\+1 segments/);
  });

  it('says who can use an item', () => {
    expect(first('Ring of Protection')?.summary).toMatch(/usable by: any/i);
  });
});
