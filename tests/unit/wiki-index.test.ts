import { WikiIndex } from '../../src/wiki/wiki-index';

describe('WikiIndex', () => {
  describe('rebuild()', () => {
    it.todo('returns pageCount=0 when vault does not exist (does not throw)');
    it.todo('indexes all .md files in vault');
    it.todo('excludes files matching excludePatterns');
    it.todo('registers alias keys pointing to the same page');
    it.todo('atomic swap — concurrent query returns consistent state');
  });

  describe('query()', () => {
    it.todo('returns empty result for empty page map');
    it.todo('pageTitle lookup returns matching page');
    it.todo('entityType filter returns only matching pages');
  });

  describe('sessionBriefing()', () => {
    it.todo('returns empty briefing when state page is missing (does not throw)');
    it.todo('extracts PC stat fields from frontmatter');
    it.todo('collects suggestedPrewarms from current location NPC links');
    it.todo('missing PC page produces PcSnapshot with fields: {}');
  });

  it('exports are defined', () => {
    expect(WikiIndex).toBeDefined();
  });
});
