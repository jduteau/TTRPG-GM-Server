import * as path from 'path';
import { parsePage, extractLinks, deriveNamespace } from '../../src/wiki/wiki-parser';

const FIXTURES = path.join(__dirname, '../fixtures/wiki');
const BURNE_PATH = path.join(FIXTURES, 'Wiki/NPCs/Burne.md');
const AERIN_PATH = path.join(FIXTURES, 'Wiki/PCs/Aerin.md');
const ZARA_PATH = path.join(FIXTURES, 'Wiki/NPCs/Zara.md');
const LOCATION_PATH = path.join(FIXTURES, 'Wiki/Locations/Waterdeep Market District.md');

describe('WikiParser', () => {
  describe('extractLinks()', () => {
    it('extracts [[simple link]]', () => {
      const links = extractLinks('See [[Burne]] for details.');
      expect(links).toContain('burne');
    });

    it('extracts [[Link|Display Text]] — uses target not display', () => {
      const links = extractLinks('Talk to [[Burne|the innkeeper]] today.');
      expect(links).toContain('burne');
      expect(links).not.toContain('the innkeeper');
    });

    it('extracts [[Link#Heading]] — strips heading anchor', () => {
      const links = extractLinks('See [[Shadow Council#History]].');
      expect(links).toContain('shadow council');
    });

    it('ignores ![[embedded images]]', () => {
      const links = extractLinks('![[portrait.png]] is an image. See [[Burne]].');
      expect(links).not.toContain('portrait.png');
      expect(links).toContain('burne');
    });

    it('deduplicates repeated links', () => {
      const links = extractLinks('[[Burne]] said hello and [[Burne]] waved.');
      expect(links.filter((l) => l === 'burne')).toHaveLength(1);
    });

    it('normalises links to lowercase', () => {
      const links = extractLinks('Speak to [[BURNE]] and [[Zara]].');
      expect(links).toContain('burne');
      expect(links).toContain('zara');
    });

    it('returns empty array for body with no links', () => {
      expect(extractLinks('No links here, just plain text.')).toEqual([]);
    });
  });

  describe('deriveNamespace()', () => {
    it('Wiki/NPCs/Burne.md → Wiki/NPCs', () => {
      expect(deriveNamespace('Wiki/NPCs/Burne.md')).toBe('Wiki/NPCs');
    });

    it('Wiki/Sessions/Session-01.md → Wiki/Sessions', () => {
      expect(deriveNamespace('Wiki/Sessions/Session-01.md')).toBe('Wiki/Sessions');
    });

    it('TopLevel.md → .', () => {
      expect(deriveNamespace('TopLevel.md')).toBe('.');
    });
  });

  describe('parsePage()', () => {
    it('parses frontmatter fields correctly', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(page.title).toBe('Burne');
      expect(page.path).toBe('Wiki/NPCs/Burne.md');
      expect(page.namespace).toBe('Wiki/NPCs');
      expect(page.entityType).toBe('npc');
      expect(page.pageType).toBe('entity');
    });

    it('sets gmOnly=true when gm_only: true in frontmatter', () => {
      const page = parsePage(ZARA_PATH, FIXTURES);
      expect(page.gmOnly).toBe(true);
    });

    it('sets gmOnly=false when gm_only absent', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(page.gmOnly).toBe(false);
    });

    it('resolves npc_status into status field', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(page.status).toBe('alive');
    });

    it('resolves pc_status into status field', () => {
      const page = parsePage(AERIN_PATH, FIXTURES);
      expect(page.status).toBe('active');
    });

    it('resolves location_status into status field', () => {
      const page = parsePage(LOCATION_PATH, FIXTURES);
      expect(page.status).toBe('active');
    });

    it('extracts aliases from frontmatter', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(page.aliases).toEqual(expect.arrayContaining(['Burne the Innkeeper', 'Old Burne']));
    });

    it('sets entityType from entity-type field', () => {
      const page = parsePage(AERIN_PATH, FIXTURES);
      expect(page.entityType).toBe('pc');
    });

    it('sets domain from domain field', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(page.domain).toBe('world');
    });

    it('sets pageType from type field', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(page.pageType).toBe('entity');
    });

    it('extracts outbound links from body', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      // Burne.md body links to [[Zara]] and [[Waterdeep Market District]]
      expect(page.outboundLinks).toContain('zara');
      expect(page.outboundLinks).toContain('waterdeep market district');
    });

    it('records lastModified as a number (mtime ms)', () => {
      const page = parsePage(BURNE_PATH, FIXTURES);
      expect(typeof page.lastModified).toBe('number');
      expect(page.lastModified).toBeGreaterThan(0);
    });
  });

  it('exports are defined', () => {
    expect(typeof parsePage).toBe('function');
    expect(typeof extractLinks).toBe('function');
    expect(typeof deriveNamespace).toBe('function');
  });
});

