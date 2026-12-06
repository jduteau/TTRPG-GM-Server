/**
 * Repository unit tests — all run against in-memory SQLite (no disk I/O).
 */
import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { SqliteCampaignRepository } from '../../src/persistence/repositories/campaign.repo';
import { SqliteSessionRepository } from '../../src/persistence/repositories/session.repo';
import { SqliteNpcRepository } from '../../src/persistence/repositories/npc.repo';
import { SqliteNpcMemoryRepository } from '../../src/persistence/repositories/npc-memory.repo';
import { insertDiceRoll } from '../../src/persistence/dice-roll.helper';
import {
  Campaign,
  Session,
  SessionState,
  SessionWriteup,
  NpcMemoryRecord,
  DiceRollRecord,
  CampaignConfig,
} from '../../src/types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SCHEMA_PATH = path.join(__dirname, '../../src/persistence/schema.sql');

function createTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
  return db;
}

const BASE_CONFIG: CampaignConfig = {
  statePageTemplate: '',
  partyLineTemplate: '- [[{wikiPath}]] — {hp_current}/{hp_max} HP',
};

function makeCampaign(id = 'camp-1'): Campaign {
  return {
    id,
    name: 'Test Campaign',
    rulesSystem: 'D&D 5e',
    createdAt: '2026-01-01T00:00:00.000Z',
    configJson: BASE_CONFIG,
  };
}

function makeSession(id = 'sess-1', campaignId = 'camp-1', sessionNumber = 1): Session {
  return {
    id,
    campaignId,
    sessionNumber,
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: null,
    status: 'active',
    writeupJson: null,
    recapMarkdown: null,
  };
}

function makeSessionState(sessionId = 'sess-1', campaignId = 'camp-1'): SessionState {
  return {
    sessionId,
    campaignId,
    gmHistory: [{ role: 'user', content: 'Begin.' }],
    activeNpcs: {},
    sceneContext: 'A dimly lit tavern.',
    turnCount: 1,
    pcStateJson: {},
    pendingOperatorItems: [],
    updatedAt: new Date().toISOString(),
  };
}

function makeNpcMemory(
  id = 'mem-1',
  npcId = 'npc-1',
  sessionId = 'sess-1',
  campaignId = 'camp-1',
): NpcMemoryRecord {
  return {
    id,
    campaignId,
    sessionId,
    npcId,
    npcName: 'Burne the Innkeeper',
    memory: 'Player asked about the missing merchant.',
    importance: 'minor',
    incorporated: false,
    createdAt: '2026-01-01T10:05:00.000Z',
  };
}

// ---------------------------------------------------------------------------
// CampaignRepository
// ---------------------------------------------------------------------------

describe('CampaignRepository', () => {
  let db: Database.Database;
  let repo: SqliteCampaignRepository;

  beforeEach(() => {
    db = createTestDb();
    repo = new SqliteCampaignRepository(db);
  });

  afterEach(() => db.close());

  it('create() inserts a campaign row', () => {
    const campaign = makeCampaign();
    repo.create(campaign);

    const row = db.prepare('SELECT * FROM campaigns WHERE id = ?').get('camp-1') as {
      id: string;
      name: string;
      config_json: string;
    };
    expect(row).toBeDefined();
    expect(row.name).toBe('Test Campaign');
    expect(JSON.parse(row.config_json)).toMatchObject({ partyLineTemplate: expect.any(String) });
  });

  it('getById() returns null for unknown id', () => {
    expect(repo.getById('nonexistent')).toBeNull();
  });

  it('getById() returns the campaign with parsed configJson', () => {
    const campaign = makeCampaign();
    repo.create(campaign);

    const result = repo.getById('camp-1');
    expect(result).not.toBeNull();
    expect(result!.id).toBe('camp-1');
    expect(result!.rulesSystem).toBe('D&D 5e');
    expect(result!.configJson.partyLineTemplate).toBeTruthy();
  });

  it('list() returns all campaigns', () => {
    repo.create(makeCampaign('camp-1'));
    repo.create(makeCampaign('camp-2'));

    const all = repo.list();
    expect(all).toHaveLength(2);
    expect(all.map((c) => c.id)).toEqual(expect.arrayContaining(['camp-1', 'camp-2']));
  });

  it('list() returns empty array when no campaigns exist', () => {
    expect(repo.list()).toEqual([]);
  });

  it('update() patches allowed fields', () => {
    repo.create(makeCampaign('camp-1'));
    repo.update('camp-1', { name: 'Updated Name', rulesSystem: 'Pathfinder 2e' });

    const result = repo.getById('camp-1');
    expect(result!.name).toBe('Updated Name');
    expect(result!.rulesSystem).toBe('Pathfinder 2e');
    expect(result!.createdAt).toBe('2026-01-01T00:00:00.000Z'); // unchanged
  });

  it('update() with no recognised fields is a no-op', () => {
    repo.create(makeCampaign('camp-1'));
    expect(() => repo.update('camp-1', {})).not.toThrow();
  });

  it('delete() removes the campaign row', () => {
    repo.create(makeCampaign('camp-1'));
    repo.delete('camp-1');
    expect(repo.getById('camp-1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// SessionRepository
// ---------------------------------------------------------------------------

describe('SessionRepository', () => {
  let db: Database.Database;
  let repo: SqliteSessionRepository;

  beforeEach(() => {
    db = createTestDb();
    // FK: sessions.campaign_id → campaigns.id — insert parent campaign first
    db.prepare(
      `INSERT INTO campaigns (id, name, rules_system, created_at, config_json)
       VALUES ('camp-1', 'Test', 'D&D 5e', '2026-01-01T00:00:00.000Z', '{}')`,
    ).run();
    repo = new SqliteSessionRepository(db);
  });

  afterEach(() => db.close());

  it('create() inserts a session row', () => {
    repo.create(makeSession());
    const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get('sess-1') as {
      id: string;
      status: string;
    };
    expect(row).toBeDefined();
    expect(row.status).toBe('active');
  });

  it('getById() returns null for unknown id', () => {
    expect(repo.getById('nonexistent')).toBeNull();
  });

  it('getById() returns the session', () => {
    repo.create(makeSession());
    const result = repo.getById('sess-1');
    expect(result).not.toBeNull();
    expect(result!.campaignId).toBe('camp-1');
    expect(result!.sessionNumber).toBe(1);
    expect(result!.status).toBe('active');
  });

  it('getLatestForCampaign() returns most recent session by session_number', () => {
    repo.create(makeSession('sess-1', 'camp-1', 1));
    repo.create(makeSession('sess-2', 'camp-1', 2));
    repo.create(makeSession('sess-3', 'camp-1', 3));

    const latest = repo.getLatestForCampaign('camp-1');
    expect(latest).not.toBeNull();
    expect(latest!.id).toBe('sess-3');
    expect(latest!.sessionNumber).toBe(3);
  });

  it('getLatestForCampaign() returns null when no sessions exist', () => {
    expect(repo.getLatestForCampaign('camp-1')).toBeNull();
  });

  it('saveState() persists session state', () => {
    repo.create(makeSession());
    const state = makeSessionState();

    repo.saveState('sess-1', state);

    const row = db.prepare('SELECT * FROM session_state WHERE session_id = ?').get('sess-1') as {
      scene_description: string;
      turn_count: number;
      gm_history_json: string;
    };
    expect(row).toBeDefined();
    expect(row.scene_description).toBe('A dimly lit tavern.');
    expect(row.turn_count).toBe(1);
    expect(JSON.parse(row.gm_history_json)).toHaveLength(1);
  });

  it('saveState() overwrites session_state on subsequent saves (UPSERT)', () => {
    repo.create(makeSession());
    repo.saveState('sess-1', makeSessionState());

    const updated = makeSessionState();
    updated.turnCount = 5;
    updated.sceneContext = 'A dungeon corridor.';
    repo.saveState('sess-1', updated);

    const row = db.prepare('SELECT * FROM session_state WHERE session_id = ?').get('sess-1') as {
      turn_count: number;
      scene_description: string;
    };
    expect(row.turn_count).toBe(5);
    expect(row.scene_description).toBe('A dungeon corridor.');
  });

  it('loadState() returns null when no state saved', () => {
    repo.create(makeSession());
    expect(repo.loadState('sess-1')).toBeNull();
  });

  it('loadState() returns full SessionState with campaignId', () => {
    repo.create(makeSession());
    const state = makeSessionState();
    repo.saveState('sess-1', state);

    const loaded = repo.loadState('sess-1');
    expect(loaded).not.toBeNull();
    expect(loaded!.sessionId).toBe('sess-1');
    expect(loaded!.campaignId).toBe('camp-1');
    expect(loaded!.sceneContext).toBe('A dimly lit tavern.');
    expect(loaded!.gmHistory).toHaveLength(1);
    expect(loaded!.pendingOperatorItems).toEqual([]);
  });

  it('complete() sets status=completed and stores writeup and recap', () => {
    repo.create(makeSession());

    const writeup: SessionWriteup = {
      sessionId: 'sess-1',
      summary: 'The party found the thieves guild.',
      narrative: 'Long narrative...',
      keyEvents: ['Found the guild entrance'],
      npcChanges: [],
      worldStateChanges: [],
      partyStateChanges: {
        characterStates: [],
        location: 'Waterdeep',
        situation: 'Investigating',
      },
      questProgress: [],
      openThreads: [],
      pendingOperatorItems: [],
    };

    repo.complete('sess-1', writeup, '# Recap\nGreat session.');

    const result = repo.getById('sess-1');
    expect(result!.status).toBe('completed');
    expect(result!.endedAt).not.toBeNull();
    expect(result!.recapMarkdown).toBe('# Recap\nGreat session.');
    expect(result!.writeupJson).not.toBeNull();
    expect(JSON.parse(result!.writeupJson!)).toMatchObject({ summary: 'The party found the thieves guild.' });
  });
});

// ---------------------------------------------------------------------------
// NpcRepository
// ---------------------------------------------------------------------------

describe('NpcRepository', () => {
  let db: Database.Database;
  let repo: SqliteNpcRepository;

  beforeEach(() => {
    db = createTestDb();
    db.prepare(
      `INSERT INTO campaigns (id, name, rules_system, created_at, config_json)
       VALUES ('camp-1', 'Test', 'D&D 5e', '2026-01-01T00:00:00.000Z', '{}')`,
    ).run();
    repo = new SqliteNpcRepository(db);
  });

  afterEach(() => db.close());

  const NPC = {
    id: 'npc-1',
    campaignId: 'camp-1',
    name: 'Burne the Innkeeper',
    wikiPath: 'Wiki/NPCs/Burne',
    status: 'alive',
    firstEncounteredSession: 1,
    lastEncounteredSession: 1,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
  };

  it('upsert() inserts new NPC', () => {
    repo.upsert(NPC);
    const result = repo.getById('npc-1');
    expect(result).not.toBeNull();
    expect(result!.name).toBe('Burne the Innkeeper');
    expect(result!.wikiPath).toBe('Wiki/NPCs/Burne');
    expect(result!.firstEncounteredSession).toBe(1);
  });

  it('upsert() updates existing NPC on conflict (INSERT OR REPLACE)', () => {
    repo.upsert(NPC);
    repo.upsert({ ...NPC, status: 'dead', lastEncounteredSession: 3 });

    const result = repo.getById('npc-1');
    expect(result!.status).toBe('dead');
    expect(result!.lastEncounteredSession).toBe(3);
    expect(result!.name).toBe('Burne the Innkeeper'); // unchanged
  });

  it('getById() returns null for unknown id', () => {
    expect(repo.getById('nonexistent')).toBeNull();
  });

  it('getByCampaign() returns all NPCs for the campaign', () => {
    repo.upsert(NPC);
    repo.upsert({ ...NPC, id: 'npc-2', name: 'Zara the Sorceress', wikiPath: null });

    const results = repo.getByCampaign('camp-1');
    expect(results).toHaveLength(2);
    expect(results.map((n) => n.id)).toEqual(expect.arrayContaining(['npc-1', 'npc-2']));
  });

  it('getByCampaign() returns empty array when no NPCs', () => {
    expect(repo.getByCampaign('camp-1')).toEqual([]);
  });

  it('updateStatus() changes status and last_encountered_session', () => {
    repo.upsert(NPC);
    repo.updateStatus('npc-1', 'fled', 4);

    const result = repo.getById('npc-1');
    expect(result!.status).toBe('fled');
    expect(result!.lastEncounteredSession).toBe(4);
    expect(result!.firstEncounteredSession).toBe(1); // unchanged
  });

  it('findByName() ignores case and hyphen/space/underscore differences', () => {
    repo.upsert({ ...NPC, name: 'Old-Man-Harker' });
    expect(repo.findByName('camp-1', 'old man harker')?.id).toBe('npc-1');
    expect(repo.findByName('camp-1', 'Old_Man_Harker')?.id).toBe('npc-1');
    expect(repo.findByName('camp-1', 'Someone Else')).toBeNull();
  });

  it('findByName() is scoped to the campaign', () => {
    db.prepare(
      `INSERT INTO campaigns (id, name, rules_system, created_at, config_json)
       VALUES ('camp-2', 'Other', 'D&D 5e', '2026-01-01T00:00:00.000Z', '{}')`,
    ).run();
    repo.upsert({ ...NPC, campaignId: 'camp-2' });
    expect(repo.findByName('camp-1', NPC.name)).toBeNull();
  });

  it('recordEncounter() keeps first session, advances last, and preserves status', () => {
    repo.upsert({ ...NPC, status: 'dead', firstEncounteredSession: 2, lastEncounteredSession: 2 });
    repo.recordEncounter('npc-1', 3);

    const result = repo.getById('npc-1');
    expect(result!.firstEncounteredSession).toBe(2);
    expect(result!.lastEncounteredSession).toBe(3);
    expect(result!.status).toBe('dead');
  });

  it('recordEncounter() never moves last_encountered_session backwards', () => {
    repo.upsert({ ...NPC, firstEncounteredSession: 1, lastEncounteredSession: 5 });
    repo.recordEncounter('npc-1', 3);
    expect(repo.getById('npc-1')!.lastEncounteredSession).toBe(5);
  });

  it('recordEncounter() keeps the existing wikiPath when none is supplied', () => {
    repo.upsert(NPC);
    repo.recordEncounter('npc-1', 2, null);
    expect(repo.getById('npc-1')!.wikiPath).toBe('Wiki/NPCs/Burne');
  });
});

// ---------------------------------------------------------------------------
// NpcMemoryRepository
// ---------------------------------------------------------------------------

describe('NpcMemoryRepository', () => {
  let db: Database.Database;
  let repo: SqliteNpcMemoryRepository;

  beforeEach(() => {
    db = createTestDb();
    // FK chain: npc_memories → campaigns, npc_memories → sessions → campaigns
    db.prepare(
      `INSERT INTO campaigns (id, name, rules_system, created_at, config_json)
       VALUES ('camp-1', 'Test', 'D&D 5e', '2026-01-01T00:00:00.000Z', '{}')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, campaign_id, session_number, started_at, status)
       VALUES ('sess-1', 'camp-1', 1, '2026-01-01T10:00:00.000Z', 'active')`,
    ).run();
    repo = new SqliteNpcMemoryRepository(db);
  });

  afterEach(() => db.close());

  it('append() inserts a memory row', () => {
    repo.append(makeNpcMemory());
    const row = db.prepare('SELECT * FROM npc_memories WHERE id = ?').get('mem-1') as {
      memory: string;
      incorporated: number;
    };
    expect(row).toBeDefined();
    expect(row.memory).toBe('Player asked about the missing merchant.');
    expect(row.incorporated).toBe(0);
  });

  it('getForSession() returns only memories for the given npcId and sessionId', () => {
    repo.append(makeNpcMemory('mem-1', 'npc-1', 'sess-1'));
    repo.append(makeNpcMemory('mem-2', 'npc-2', 'sess-1')); // different NPC
    repo.append(makeNpcMemory('mem-3', 'npc-1', 'sess-1')); // same NPC, same session

    const results = repo.getForSession('npc-1', 'sess-1');
    expect(results).toHaveLength(2);
    expect(results.every((m) => m.npcId === 'npc-1')).toBe(true);
  });

  it('getUnincorporatedForSession() returns only incorporated=0 rows', () => {
    repo.append(makeNpcMemory('mem-1'));
    repo.append({ ...makeNpcMemory('mem-2'), incorporated: true });
    repo.append(makeNpcMemory('mem-3'));

    const results = repo.getUnincorporatedForSession('sess-1');
    expect(results).toHaveLength(2);
    expect(results.every((m) => !m.incorporated)).toBe(true);
    expect(results.map((m) => m.id)).toEqual(expect.arrayContaining(['mem-1', 'mem-3']));
  });

  it('markAllIncorporated() sets incorporated=1 for all session memories', () => {
    repo.append(makeNpcMemory('mem-1'));
    repo.append(makeNpcMemory('mem-2'));

    repo.markAllIncorporated('sess-1');

    const remaining = repo.getUnincorporatedForSession('sess-1');
    expect(remaining).toHaveLength(0);

    const all = repo.getForSession('npc-1', 'sess-1');
    expect(all.every((m) => m.incorporated)).toBe(true);
  });

  it('replaceForNpc() replaces existing unincorporated row and inserts new one', () => {
    repo.append(makeNpcMemory('mem-1', 'npc-1', 'sess-1'));

    // Second consolidation for the same NPC/session — should replace mem-1
    repo.replaceForNpc({
      ...makeNpcMemory('mem-2', 'npc-1', 'sess-1'),
      memory: 'Updated summary with more detail.',
      importance: 'major',
    });

    const results = repo.getForSession('npc-1', 'sess-1');
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe('mem-2');
    expect(results[0]!.memory).toBe('Updated summary with more detail.');
  });

  it('replaceForNpc() does not remove incorporated rows for the same NPC', () => {
    // An already-incorporated memory from a prior session end must survive
    repo.append({ ...makeNpcMemory('mem-old', 'npc-1', 'sess-1'), incorporated: true });

    repo.replaceForNpc(makeNpcMemory('mem-new', 'npc-1', 'sess-1'));

    const all = repo.getForSession('npc-1', 'sess-1');
    expect(all).toHaveLength(2);
    const ids = all.map((m) => m.id);
    expect(ids).toContain('mem-old');
    expect(ids).toContain('mem-new');
  });

  it('replaceForNpc() only replaces rows for the matching NPC, not others in the session', () => {
    repo.append(makeNpcMemory('mem-npc1', 'npc-1', 'sess-1'));
    repo.append(makeNpcMemory('mem-npc2', 'npc-2', 'sess-1'));

    repo.replaceForNpc({ ...makeNpcMemory('mem-npc1-v2', 'npc-1', 'sess-1'), memory: 'Updated.' });

    expect(repo.getForSession('npc-1', 'sess-1')).toHaveLength(1);
    expect(repo.getForSession('npc-2', 'sess-1')).toHaveLength(1); // untouched
  });
});

// ---------------------------------------------------------------------------
// insertDiceRoll helper
// ---------------------------------------------------------------------------

describe('insertDiceRoll', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDb();
    db.prepare(
      `INSERT INTO campaigns (id, name, rules_system, created_at, config_json)
       VALUES ('camp-1', 'Test', 'D&D 5e', '2026-01-01T00:00:00.000Z', '{}')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, campaign_id, session_number, started_at, status)
       VALUES ('sess-1', 'camp-1', 1, '2026-01-01T10:00:00.000Z', 'active')`,
    ).run();
  });

  afterEach(() => db.close());

  it('inserts a non-secret dice roll row', () => {
    const record: DiceRollRecord = {
      id: 'roll-1',
      sessionId: 'sess-1',
      agentId: 'gm',
      turnId: null,
      expression: '1d20+5',
      rollsJson: JSON.stringify([14]),
      modifier: 5,
      total: 19,
      reason: 'Stealth check',
      secret: false,
      createdAt: '2026-01-01T10:01:00.000Z',
    };
    insertDiceRoll(db, record);

    const row = db.prepare('SELECT * FROM dice_rolls WHERE id = ?').get('roll-1') as {
      total: number;
      secret: number;
      reason: string;
    };
    expect(row).toBeDefined();
    expect(row.total).toBe(19);
    expect(row.secret).toBe(0);
    expect(row.reason).toBe('Stealth check');
  });

  it('stores secret=1 for secret rolls', () => {
    const record: DiceRollRecord = {
      id: 'roll-2',
      sessionId: 'sess-1',
      agentId: 'npc-1',
      turnId: null,
      expression: '1d20',
      rollsJson: JSON.stringify([8]),
      modifier: 0,
      total: 8,
      reason: null,
      secret: true,
      createdAt: '2026-01-01T10:02:00.000Z',
    };
    insertDiceRoll(db, record);

    const row = db.prepare('SELECT * FROM dice_rolls WHERE id = ?').get('roll-2') as {
      secret: number;
    };
    expect(row.secret).toBe(1);
  });
});

