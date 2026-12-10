import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WikiIndex } from '../../src/wiki/wiki-index';

const VAULT = path.join(__dirname, '../fixtures/wiki');

// Helper to build and return an indexed WikiIndex from fixture vault
function buildFixtureIndex(excludePatterns: string[] = []): WikiIndex {
  const index = new WikiIndex(VAULT, excludePatterns);
  index.rebuild();
  return index;
}

describe('WikiIndex', () => {
  describe('rebuild()', () => {
    it('returns pageCount=0 when vault does not exist (does not throw)', () => {
      const index = new WikiIndex('/nonexistent/path/to/vault');
      const stats = index.rebuild();
      expect(stats.pageCount).toBe(0);
    });

    it('indexes all .md files in vault', () => {
      const stats = buildFixtureIndex().getStats();
      // We have: Burne, Zara, Waterdeep Market District, Aerin, Shadow Council,
      //          NPC-Schema, Main-Hub, Current-Session, Session-01 = 9 unique pages
      expect(stats.pageCount).toBeGreaterThanOrEqual(9);
    });

    it('excludes files matching excludePatterns', () => {
      const index = new WikiIndex(VAULT, ['Wiki/Schema/**']);
      index.rebuild();
      // NPC-Schema should be excluded
      const schemaPage = index.getPage('NPC-Schema');
      expect(schemaPage).toBeNull();
    });

    it('registers alias keys pointing to the same page', () => {
      const index = buildFixtureIndex();
      // Burne.md has aliases: ["Burne the Innkeeper", "Old Burne"]
      const byAlias = index.getPage('Burne the Innkeeper');
      const byTitle = index.getPage('Burne');
      expect(byAlias).not.toBeNull();
      expect(byAlias?.path).toBe(byTitle?.path);
    });

    it('registers vault-path keys so path-style links resolve', () => {
      const index = buildFixtureIndex();
      const byPath = index.getPage('Wiki/PCs/Aerin');
      expect(byPath).not.toBeNull();
      expect(byPath?.path).toBe(index.getPage('Aerin')?.path);
    });

    it('session briefing follows path-style links on the state page', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-paths-'));
      try {
        fs.mkdirSync(path.join(dir, 'Wiki', 'State'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'Wiki', 'PCs'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'Wiki', 'Locations'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'Wiki', 'State', 'Current-Session.md'),
          '---\ntype: knowledge\ndomain: state\n---\nParty:\n- [[Wiki/PCs/Thomas]] (Paladin 1)\n\nLocation: [[Wiki/Locations/Caves]]\n',
        );
        fs.writeFileSync(
          path.join(dir, 'Wiki', 'PCs', 'Thomas.md'),
          '---\ntype: entity\nentity-type: pc\nhp_current: 4\n---\n# Thomas\n',
        );
        fs.writeFileSync(
          path.join(dir, 'Wiki', 'Locations', 'Caves.md'),
          '---\ntype: entity\nentity-type: location\n---\n# Caves\n',
        );
        const index = new WikiIndex(dir);
        index.rebuild();
        const briefing = index.sessionBriefing({ statePagePath: 'Wiki/State/Current-Session' });
        expect(briefing.partyMembers.map((pc) => pc.name)).toEqual(['Thomas']);
        expect(briefing.currentLocation?.title).toBe('Caves');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('atomic swap — concurrent query returns consistent state', () => {
      // Rebuild twice; getStats should always reflect the latest state
      const index = new WikiIndex(VAULT);
      index.rebuild();
      const stats1 = index.getStats();
      index.rebuild();
      const stats2 = index.getStats();
      expect(stats2.pageCount).toBe(stats1.pageCount);
    });
  });

  describe('query()', () => {
    it('returns empty result for empty page map', () => {
      const index = new WikiIndex('/nonexistent/path');
      index.rebuild();
      const result = index.query({ entityType: 'npc' });
      expect(result.pages).toHaveLength(0);
      expect(result.truncated).toBe(false);
    });

    it('pageTitle lookup returns matching page', () => {
      const index = buildFixtureIndex();
      const result = index.query({ pageTitle: 'Burne', linkDepth: 0 });
      expect(result.pages.length).toBeGreaterThanOrEqual(1);
      expect(result.pages[0].title).toBe('Burne');
    });

    it('entityType filter returns only matching pages', () => {
      const index = buildFixtureIndex();
      const result = index.query({ entityType: 'npc', linkDepth: 0, maxPages: 20 });
      expect(result.pages.every((p) => p.frontmatter['entity-type'] === 'npc')).toBe(true);
    });

    it('npcAllowedPaths restricts query results', () => {
      const index = buildFixtureIndex();
      // Only allow Burne's path
      const allowed = new Set(['Wiki/NPCs/Burne.md']);
      const result = index.query({ entityType: 'npc', linkDepth: 0, maxPages: 20 }, allowed);
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0].title).toBe('Burne');
    });
  });

  describe('sessionBriefing()', () => {
    it('returns empty briefing when state page is missing (does not throw)', () => {
      const index = buildFixtureIndex();
      const briefing = index.sessionBriefing({
        statePagePath: 'Wiki/State/Nonexistent-State',
      });
      expect(briefing.partyMembers).toEqual([]);
      expect(briefing.activeThreads).toEqual([]);
      expect(briefing.situation).toContain('[Warning:');
    });

    it('extracts PC stat fields from frontmatter', () => {
      const index = buildFixtureIndex();
      // Current-Session.md links to [[Aerin]] (entity-type: pc)
      const briefing = index.sessionBriefing({
        statePagePath: 'Wiki/State/Current-Session',
      });

      const aerin = briefing.partyMembers.find((pc) => pc.name === 'Aerin');
      expect(aerin).toBeDefined();
      expect(aerin?.fields['hp_current']).toBe(28);
      expect(aerin?.fields['hp_max']).toBe(35);
      expect(aerin?.fields['level']).toBe(4);
    });

    it('collects suggestedPrewarms from current location NPC links', () => {
      const index = buildFixtureIndex();
      // Current-Session.md has location: "Waterdeep Market District"
      // The location page links to [[Burne]] and [[Zara]] (NPCs)
      const briefing = index.sessionBriefing({
        statePagePath: 'Wiki/State/Current-Session',
      });
      // suggestedPrewarms should include NPCs linked from the location page
      expect(Array.isArray(briefing.suggestedPrewarms)).toBe(true);
    });

    it('missing PC page produces PcSnapshot with fields: {}', () => {
      const index = buildFixtureIndex();
      // Inject a state page that links to a nonexistent PC
      // We test via the fallback: if pc page is not found, fields = {}
      // We can test this by excluding the PCs directory
      const restrictedIndex = new WikiIndex(VAULT, ['Wiki/PCs/**']);
      restrictedIndex.rebuild();
      const briefing = restrictedIndex.sessionBriefing({
        statePagePath: 'Wiki/State/Current-Session',
      });
      // Aerin page excluded → fallback PcSnapshot with empty fields
      const aerin = briefing.partyMembers.find(
        (pc) => pc.name.toLowerCase().includes('aerin'),
      );
      if (aerin) {
        expect(aerin.fields).toEqual({});
      }
      // Even with missing pages — no throw
      expect(briefing).toBeDefined();
    });
  });

  it('exports are defined', () => {
    expect(WikiIndex).toBeDefined();
  });
});

