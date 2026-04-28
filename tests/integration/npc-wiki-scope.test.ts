/**
 * NPC wiki scope integration test.
 * Verifies that NPC agents only receive wiki pages they are entitled to see.
 * Spec §6.4 NPC wiki access restriction.
 */
describe('NPC Wiki Scope', () => {
  it.todo('NPC agent only receives pages within its allowedWikiPaths');
  it.todo('NPC cannot query a gm_only: true page');
  it.todo('NPC cannot query a page outside its allowed path set');
  it.todo('GM agent receives gm_only pages when querying wiki');
  it.todo('allowedWikiPaths is derived from NPC wiki_path field');
  it.todo('NPC with no wiki_path gets empty allowedWikiPaths (no wiki access)');
  it.todo('npc_query_wiki tool restricts to allowed paths before forwarding to WikiIndex');
  it.todo('GM spawn_npc tool sets allowedWikiPaths based on NPC page namespace');
});
