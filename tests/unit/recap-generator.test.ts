import { generateRecap } from '../../src/recap/recap-generator';

describe('RecapGenerator', () => {
  describe('generateRecap()', () => {
    it.todo('generates header with session number, campaign name, dates, turn count');
    it.todo('includes summary when includeSummary=true (default)');
    it.todo('omits summary when includeSummary=false');
    it.todo('includes narrative section');
    it.todo('includes key events as bullet list');
    it.todo('groups NPC memories by npcId');
    it.todo('marks major memories with [MAJOR]');
    it.todo('includes emergent NPCs (no wiki page) in NPC Updates section');
    it.todo('omits operator items section when pendingOperatorItems is empty');
    it.todo('includes rules gap table when PendingRuling items present');
    it.todo('includes wiki pages needed section when PendingWikiPage items present');
    it.todo('omits secret dice rolls from dice roll summary');
    it.todo('raw transcript contains all turns in order');
    it.todo('state page block is pre-formatted and wrapped in code fence');
  });

  it('exports are defined', () => {
    expect(typeof generateRecap).toBe('function');
  });
});
