import Database from 'better-sqlite3';

export interface NpcRecord {
  id: string;
  campaignId: string;
  name: string;
  wikiPath: string | null;
  status: string;
  firstEncounteredSession: number | null;
  lastEncounteredSession: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface NpcRepository {
  upsert(npc: NpcRecord): void;
  getById(id: string): NpcRecord | null;
  getByCampaign(campaignId: string): NpcRecord[];
  updateStatus(id: string, status: string, sessionNumber: number): void;
  /** Finds an NPC in the campaign by name, ignoring case and hyphen/space/underscore differences. */
  findByName(campaignId: string, name: string): NpcRecord | null;
  /** Records another appearance: keeps first_encountered_session, advances last_encountered_session. */
  recordEncounter(id: string, sessionNumber: number, wikiPath?: string | null): void;
}

/** "Old-Man-Harker", "old man harker" and "Old_Man_Harker" all normalise to the same key. */
export function normalizeNpcName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

interface NpcRow {
  id: string;
  campaign_id: string;
  name: string;
  wiki_path: string | null;
  status: string;
  first_encountered_session: number | null;
  last_encountered_session: number | null;
  created_at: string;
  updated_at: string;
}

function rowToNpcRecord(row: NpcRow): NpcRecord {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    name: row.name,
    wikiPath: row.wiki_path,
    status: row.status,
    firstEncounteredSession: row.first_encountered_session,
    lastEncounteredSession: row.last_encountered_session,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * SQLite-backed NPC repository.
 * Pass the campaign-scoped DB (getDb(campaignId)) in production,
 * or a Database(':memory:') instance in tests.
 */
export class SqliteNpcRepository implements NpcRepository {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  upsert(npc: NpcRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO npcs
           (id, campaign_id, name, wiki_path, status,
            first_encountered_session, last_encountered_session, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        npc.id,
        npc.campaignId,
        npc.name,
        npc.wikiPath,
        npc.status,
        npc.firstEncounteredSession,
        npc.lastEncounteredSession,
        npc.createdAt,
        npc.updatedAt,
      );
  }

  getById(id: string): NpcRecord | null {
    const row = this.db
      .prepare('SELECT * FROM npcs WHERE id = ?')
      .get(id) as NpcRow | undefined;
    return row ? rowToNpcRecord(row) : null;
  }

  getByCampaign(campaignId: string): NpcRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM npcs WHERE campaign_id = ? ORDER BY name')
      .all(campaignId) as NpcRow[];
    return rows.map(rowToNpcRecord);
  }

  updateStatus(id: string, status: string, sessionNumber: number): void {
    this.db
      .prepare(
        `UPDATE npcs
         SET status = ?, last_encountered_session = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, sessionNumber, new Date().toISOString(), id);
  }

  findByName(campaignId: string, name: string): NpcRecord | null {
    const key = normalizeNpcName(name);
    const rows = this.db
      .prepare('SELECT * FROM npcs WHERE campaign_id = ? ORDER BY created_at')
      .all(campaignId) as NpcRow[];
    const match = rows.find((r) => normalizeNpcName(r.name) === key);
    return match ? rowToNpcRecord(match) : null;
  }

  recordEncounter(id: string, sessionNumber: number, wikiPath?: string | null): void {
    this.db
      .prepare(
        `UPDATE npcs
         SET first_encountered_session = COALESCE(first_encountered_session, ?),
             last_encountered_session  = MAX(COALESCE(last_encountered_session, ?), ?),
             wiki_path                 = COALESCE(?, wiki_path),
             updated_at                = ?
         WHERE id = ?`,
      )
      .run(sessionNumber, sessionNumber, sessionNumber, wikiPath ?? null, new Date().toISOString(), id);
  }
}
