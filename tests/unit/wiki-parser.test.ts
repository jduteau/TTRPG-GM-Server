import { parsePage, extractLinks, deriveNamespace } from '../../src/wiki/wiki-parser';

describe('WikiParser', () => {
  describe('extractLinks()', () => {
    it.todo('extracts [[simple link]]');
    it.todo('extracts [[Link|Display Text]] — uses target not display');
    it.todo('extracts [[Link#Heading]] — strips heading anchor');
    it.todo('ignores ![[embedded images]]');
    it.todo('deduplicates repeated links');
    it.todo('normalises links to lowercase');
    it.todo('returns empty array for body with no links');
  });

  describe('deriveNamespace()', () => {
    it.todo('Wiki/NPCs/Burne.md → Wiki/NPCs');
    it.todo('Wiki/Sessions/Session-01.md → Wiki/Sessions');
    it.todo('TopLevel.md → .');
  });

  describe('parsePage()', () => {
    it.todo('parses frontmatter fields correctly');
    it.todo('sets gmOnly=true when gm_only: true in frontmatter');
    it.todo('sets gmOnly=false when gm_only absent');
    it.todo('resolves npc_status into status field');
    it.todo('resolves pc_status into status field');
    it.todo('resolves location_status into status field');
    it.todo('extracts aliases from frontmatter');
    it.todo('sets entityType from entity-type field');
    it.todo('sets domain from domain field');
    it.todo('sets pageType from type field');
  });

  it('exports are defined', () => {
    expect(typeof parsePage).toBe('function');
    expect(typeof extractLinks).toBe('function');
    expect(typeof deriveNamespace).toBe('function');
  });
});
