import { filterPages, resolveLinks } from '../../src/wiki/link-resolver';
import { IndexedPage, PageMap, WikiQueryInput } from '../../src/types';

// ─── Test Helpers ─────────────────────────────────────────────────────────────

function makePage(overrides: Partial<IndexedPage> & { title: string }): IndexedPage {
  return {
    path: `Wiki/${overrides.title}.md`,
    namespacePath: `Wiki/${overrides.title}.md`,
    frontmatter: {},
    body: '',
    outboundLinks: [],
    pageType: null,
    entityType: null,
    domain: null,
    namespace: 'Wiki',
    status: null,
    gmOnly: false,
    aliases: [],
    confidence: null,
    lastModified: Date.now(),
    ...overrides,
  };
}

function buildMap(pages: IndexedPage[]): PageMap {
  const map: PageMap = new Map();
  for (const page of pages) {
    map.set(page.title.toLowerCase(), page);
    for (const alias of page.aliases) {
      map.set(alias.toLowerCase(), page);
    }
  }
  return map;
}

// ─── Fixture pages ────────────────────────────────────────────────────────────

const npcBurne = makePage({
  title: 'Burne',
  pageType: 'entity',
  entityType: 'npc',
  domain: 'world',
  status: 'alive',
  namespace: 'Wiki/NPCs',
  path: 'Wiki/NPCs/Burne.md',
  aliases: ['Burne the Innkeeper'],
  body: 'Known associate of [[Market District]].',
  outboundLinks: ['market district'],
});

const npcZara = makePage({
  title: 'Zara',
  pageType: 'entity',
  entityType: 'npc',
  domain: 'conspiracy',
  status: 'unknown',
  namespace: 'Wiki/NPCs',
  path: 'Wiki/NPCs/Zara.md',
  gmOnly: true,
  outboundLinks: [],
});

const locationMarket = makePage({
  title: 'Market District',
  pageType: 'entity',
  entityType: 'location',
  domain: 'world',
  status: 'active',
  namespace: 'Wiki/Locations',
  path: 'Wiki/Locations/Market District.md',
  outboundLinks: ['burne'],
});

const conspiracyShadow = makePage({
  title: 'Shadow Council',
  pageType: 'knowledge',
  entityType: null,
  domain: 'conspiracy',
  namespace: 'Wiki/Conspiracies',
  path: 'Wiki/Conspiracies/Shadow Council.md',
  outboundLinks: ['zara'],
});

const hubPage = makePage({
  title: 'Main Hub',
  pageType: 'hub',
  namespace: 'Wiki/Hub',
  path: 'Wiki/Hub/Main-Hub.md',
  outboundLinks: ['burne', 'zara'],
});

const schemaPage = makePage({
  title: 'NPC Schema',
  pageType: 'schema',
  namespace: 'Wiki/Schema',
  path: 'Wiki/Schema/NPC-Schema.md',
  outboundLinks: ['burne'],
});

const statePageKnowledge = makePage({
  title: 'Current-Session',
  pageType: 'knowledge',
  domain: 'state',
  namespace: 'Wiki/State',
  path: 'Wiki/State/Current-Session.md',
  outboundLinks: [],
});

const pcAerin = makePage({
  title: 'Aerin',
  pageType: 'entity',
  entityType: 'pc',
  domain: 'world',
  status: 'active',
  namespace: 'Wiki/PCs',
  path: 'Wiki/PCs/Aerin.md',
  outboundLinks: ['burne'],
});

const ALL_PAGES = [npcBurne, npcZara, locationMarket, conspiracyShadow, hubPage, schemaPage, statePageKnowledge, pcAerin];

function fullMap(): PageMap {
  return buildMap(ALL_PAGES);
}

// ─── filterPages() tests ─────────────────────────────────────────────────────

describe('LinkResolver', () => {
  describe('filterPages()', () => {
    it('returns all pages when no filters specified', () => {
      const map = fullMap();
      const query: WikiQueryInput = {};
      const results = filterPages(query, map);
      // Should have all unique pages (deduped)
      expect(results.length).toBe(ALL_PAGES.length);
    });

    it('filters by entityType', () => {
      const results = filterPages({ entityType: 'npc' }, fullMap());
      expect(results.every((p) => p.entityType === 'npc')).toBe(true);
      expect(results.map((p) => p.title)).toEqual(expect.arrayContaining(['Burne', 'Zara']));
    });

    it('filters by domain', () => {
      const results = filterPages({ domain: 'conspiracy' }, fullMap());
      expect(results.every((p) => p.domain === 'conspiracy')).toBe(true);
    });

    it('filters by pageType', () => {
      const results = filterPages({ pageType: 'entity' }, fullMap());
      expect(results.every((p) => p.pageType === 'entity')).toBe(true);
    });

    it('filters by namespace prefix', () => {
      const results = filterPages({ namespace: 'Wiki/NPCs' }, fullMap());
      expect(results.every((p) => p.namespace === 'Wiki/NPCs')).toBe(true);
      expect(results.map((p) => p.title)).toEqual(expect.arrayContaining(['Burne', 'Zara']));
    });

    it('filters by status', () => {
      const results = filterPages({ status: 'alive' }, fullMap());
      expect(results.every((p) => p.status === 'alive')).toBe(true);
      expect(results.map((p) => p.title)).toContain('Burne');
      expect(results.map((p) => p.title)).not.toContain('Zara');
    });

    it('AND logic: entityType + status must both match', () => {
      const results = filterPages({ entityType: 'npc', status: 'alive' }, fullMap());
      expect(results).toHaveLength(1);
      expect(results[0].title).toBe('Burne');
    });

    it('pageTitle exact match returns matching page', () => {
      const results = filterPages({ pageTitle: 'Burne' }, fullMap());
      expect(results).toHaveLength(1);
      expect(results[0].title).toBe('Burne');
    });

    it('pageTitle alias match returns the page', () => {
      const results = filterPages({ pageTitle: 'Burne the Innkeeper' }, fullMap());
      expect(results).toHaveLength(1);
      expect(results[0].title).toBe('Burne');
    });

    it('pageTitle fuzzy match (Levenshtein ≤ 2) returns near match', () => {
      // 'Burn' is distance 1 from 'Burne'
      const results = filterPages({ pageTitle: 'Burn' }, fullMap());
      expect(results.map((p) => p.title)).toContain('Burne');
    });

    it('searchText returns pages containing all search terms', () => {
      // Burne.md body contains "Market District"
      const results = filterPages({ searchText: 'associate market' }, fullMap());
      expect(results.map((p) => p.title)).toContain('Burne');
    });

    it('searchText requires ALL terms to match', () => {
      // No page contains both "associate" and "shadow"
      const results = filterPages({ searchText: 'associate shadow' }, fullMap());
      expect(results).toHaveLength(0);
    });

    it('returns empty array when pageTitle has no match', () => {
      const results = filterPages({ pageTitle: 'zzzznonexistent' }, fullMap());
      expect(results).toHaveLength(0);
    });
  });

  describe('resolveLinks()', () => {
    it('linkDepth=0 returns seeds only, no expansion', () => {
      const pages = resolveLinks([npcBurne], fullMap(), 0, 10);
      expect(pages).toHaveLength(1);
      expect(pages[0].title).toBe('Burne');
    });

    it('linkDepth=1 follows links from seeds', () => {
      // Burne links to 'Market District' → entity:location ✓ allowed from entity:npc
      const pages = resolveLinks([npcBurne], fullMap(), 1, 10);
      const titles = pages.map((p) => p.title);
      expect(titles).toContain('Burne');
      expect(titles).toContain('Market District');
    });

    it('applies relevance filter — entity:npc cannot follow knowledge:state domain pages', () => {
      const mapWithState = buildMap([npcBurne, statePageKnowledge]);
      // Manually make Burne link to state page
      const burneWithStateLink = {
        ...npcBurne,
        outboundLinks: ['current-session'],
        body: 'See [[Current-Session]].',
      };
      const testMap = buildMap([burneWithStateLink, statePageKnowledge]);
      const pages = resolveLinks([burneWithStateLink], testMap, 1, 10);
      const titles = pages.map((p) => p.title);
      // State domain page should not be followed
      expect(titles).not.toContain('Current-Session');
    });

    it('never follows hub pages', () => {
      // hubPage links to burne and zara
      const testMap = buildMap([hubPage, npcBurne, npcZara]);
      const pages = resolveLinks([hubPage], testMap, 1, 10);
      const titles = pages.map((p) => p.title);
      // Hub itself is a seed and included, but its links not followed
      expect(titles).toContain('Main Hub');
      expect(titles).not.toContain('Burne');
    });

    it('never follows schema pages', () => {
      const testMap = buildMap([schemaPage, npcBurne]);
      const pages = resolveLinks([schemaPage], testMap, 1, 10);
      const titles = pages.map((p) => p.title);
      expect(titles).toContain('NPC Schema');
      expect(titles).not.toContain('Burne');
    });

    it('deduplicates pages reachable via multiple paths', () => {
      // Both Burne and Market District link to each other via different hops
      const pages = resolveLinks([npcBurne, locationMarket], fullMap(), 1, 20);
      const titleList = pages.map((p) => p.title);
      const deduped = new Set(titleList);
      expect(titleList.length).toBe(deduped.size);
    });

    it('truncates at maxPages', () => {
      // Request 1 page max from seeds that would normally return more
      const pages = resolveLinks([npcBurne, npcZara, locationMarket], fullMap(), 1, 1);
      expect(pages).toHaveLength(1);
    });

    it('npcAllowedPaths restricts which pages are included', () => {
      const allowed = new Set(['Wiki/NPCs/Burne.md']); // only Burne
      const pages = resolveLinks([npcBurne, npcZara], fullMap(), 0, 10, allowed);
      const titles = pages.map((p) => p.title);
      expect(titles).toContain('Burne');
      expect(titles).not.toContain('Zara');
    });
  });

  it('exports are defined', () => {
    expect(typeof filterPages).toBe('function');
    expect(typeof resolveLinks).toBe('function');
  });
});

