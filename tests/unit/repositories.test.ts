// Repository unit tests use in-memory SQLite (better-sqlite3 with :memory: path)

describe('Repositories', () => {
  describe('SessionRepository', () => {
    it.todo('create() inserts a session row');
    it.todo('getById() returns null for unknown id');
    it.todo('getLatestForCampaign() returns most recent active session');
    it.todo('saveState() overwrites session_state for the session');
    it.todo('loadState() returns null when no state saved');
    it.todo('complete() sets status=completed and stores writeup and recap');
  });

  describe('NpcMemoryRepository', () => {
    it.todo('append() inserts a memory row');
    it.todo('getForSession() returns only memories for the given npcId and sessionId');
    it.todo('getUnincorporatedForSession() returns only incorporated=0 rows');
    it.todo('markAllIncorporated() sets incorporated=1 for all session memories');
  });

  describe('CampaignRepository', () => {
    it.todo('create() inserts a campaign row');
    it.todo('getById() returns null for unknown id');
    it.todo('list() returns all campaigns');
    it.todo('update() patches allowed fields');
    it.todo('delete() removes the campaign row');
  });

  describe('NpcRepository', () => {
    it.todo('upsert() inserts new NPC');
    it.todo('upsert() updates existing NPC on conflict');
    it.todo('updateStatus() changes status and last_encountered_session');
  });
});
