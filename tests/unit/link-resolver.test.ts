import { filterPages, resolveLinks } from '../../src/wiki/link-resolver';

describe('LinkResolver', () => {
  describe('filterPages()', () => {
    it.todo('returns all pages when no filters specified');
    it.todo('filters by entityType');
    it.todo('filters by domain');
    it.todo('filters by pageType');
    it.todo('filters by namespace prefix');
    it.todo('filters by status');
    it.todo('AND logic: entityType + status must both match');
    it.todo('pageTitle exact match returns matching page');
    it.todo('pageTitle fuzzy match (Levenshtein ≤ 2) returns near match');
    it.todo('searchText returns pages containing all search terms');
  });

  describe('resolveLinks()', () => {
    it.todo('linkDepth=0 returns seeds only, no expansion');
    it.todo('linkDepth=1 follows links from seeds');
    it.todo('applies relevance filter — entity:npc may not follow knowledge:state');
    it.todo('never follows hub or schema pages');
    it.todo('deduplicates pages reachable via multiple paths');
    it.todo('truncates at maxPages and sets truncated=true');
    it.todo('npcAllowedPaths restricts which pages are included');
  });

  it('exports are defined', () => {
    expect(typeof filterPages).toBe('function');
    expect(typeof resolveLinks).toBe('function');
  });
});
