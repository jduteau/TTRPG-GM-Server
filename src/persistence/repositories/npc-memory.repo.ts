import Database from 'better-sqlite3';
import { NpcMemoryRecord } from '../../types';

export interface NpcMemoryRepository {
  append(memory: NpcMemoryRecord): void;
  /**
   * Replaces any existing unincorporated memory for this NPC+session with the new record.
   * Use this for per-turn consolidation so only the latest (most complete) summary is kept.
   */
  replaceForNpc(memory: NpcMemoryRecord): void;
  getForSession(npcId: string, sessionId: string): NpcMemoryRecord[];
  getUnincorporatedForSession(sessionId: string): NpcMemoryRecord[];
  markAllIncorporated(sessionId: string): void;
}

interface NpcMemoryRow {
  id: string;
  campaign_id: string;
  session_id: string;
  npc_id: string;
  npc_name: string;
  memory: string;
  importance: 'minor' | 'major';
  incorporated: number; // 0 | 1 in SQLite
  created_at: string;
}

function rowToNpcMemoryRecord(row: NpcMemoryRow): NpcMemoryRecord {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    sessionId: row.session_id,
    npcId: row.npc_id,
    npcName: row.npc_name,
    memory: row.memory,
    importance: row.importance,
    incorporated: row.incorporated === 1,
    createdAt: row.created_at,
  };
}

/**
 * SQLite-backed NPC memory repository.
 * Pass the campaign-scoped DB (getDb(campaignId)) in production,
 * or a Database(':memory:') instance in tests.
 */
export class SqliteNpcMemoryRepository implements NpcMemoryRepository {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  append(memory: NpcMemoryRecord): void {
    this.db
      .prepare(
        `INSERT INTO npc_memories
           (id, campaign_id, session_id, npc_id, npc_name, memory, importance, incorporated, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        memory.id,
        memory.campaignId,
        memory.sessionId,
        memory.npcId,
        memory.npcName,
        memory.memory,
        memory.importance,
        memory.incorporated ? 1 : 0,
        memory.createdAt,
      );
  }

  replaceForNpc(memory: NpcMemoryRecord): void {
    // Delete any existing unincorporated rows for this NPC in this session, then insert.
    // This ensures only the latest (most complete) consolidation summary is kept per NPC per session.
    const replace = this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM npc_memories
           WHERE npc_id = ? AND session_id = ? AND incorporated = 0`,
        )
        .run(memory.npcId, memory.sessionId);
      this.db
        .prepare(
          `INSERT INTO npc_memories
             (id, campaign_id, session_id, npc_id, npc_name, memory, importance, incorporated, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          memory.id,
          memory.campaignId,
          memory.sessionId,
          memory.npcId,
          memory.npcName,
          memory.memory,
          memory.importance,
          memory.incorporated ? 1 : 0,
          memory.createdAt,
        );
    });
    replace();
  }

  getForSession(npcId: string, sessionId: string): NpcMemoryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM npc_memories
         WHERE npc_id = ? AND session_id = ?
         ORDER BY created_at`,
      )
      .all(npcId, sessionId) as NpcMemoryRow[];
    return rows.map(rowToNpcMemoryRecord);
  }

  getUnincorporatedForSession(sessionId: string): NpcMemoryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM npc_memories
         WHERE session_id = ? AND incorporated = 0
         ORDER BY created_at`,
      )
      .all(sessionId) as NpcMemoryRow[];
    return rows.map(rowToNpcMemoryRecord);
  }

  markAllIncorporated(sessionId: string): void {
    this.db
      .prepare(`UPDATE npc_memories SET incorporated = 1 WHERE session_id = ?`)
      .run(sessionId);
  }
}
