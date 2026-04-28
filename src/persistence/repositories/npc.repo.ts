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
}
