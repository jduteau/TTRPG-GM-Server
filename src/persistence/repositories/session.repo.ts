import Database from 'better-sqlite3';
import {
  Session,
  SessionState,
  SessionWriteup,
  LLMMessage,
  NpcAgentState,
  PcSnapshot,
  PendingOperatorItem,
  TrackedCharacter,
} from '../../types';

export interface SessionRepository {
  create(session: Session): void;
  getById(id: string): Session | null;
  listForCampaign(campaignId: string): Session[];
  getLatestForCampaign(campaignId: string): Session | null;
  saveState(sessionId: string, state: SessionState): void;
  loadState(sessionId: string): SessionState | null;
  complete(sessionId: string, writeup: SessionWriteup, recap: string): void;
  delete(sessionId: string): void;
}

interface SessionRow {
  id: string;
  campaign_id: string;
  session_number: number;
  started_at: string;
  ended_at: string | null;
  status: 'active' | 'completed' | 'abandoned';
  writeup_json: string | null;
  recap_markdown: string | null;
  instructions: string | null;
}

interface SessionStateRow {
  session_id: string;
  campaign_id: string; // joined from sessions
  gm_history_json: string;
  active_npcs_json: string;
  scene_description: string | null;
  turn_count: number;
  pc_state_json: string;
  pending_operator_items_json: string;
  party_state_json: string | null;
  updated_at: string;
}

function rowToSession(row: SessionRow): Session {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    sessionNumber: row.session_number,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    writeupJson: row.writeup_json,
    recapMarkdown: row.recap_markdown,
    instructions: row.instructions,
  };
}

function rowToSessionState(row: SessionStateRow): SessionState {
  return {
    sessionId: row.session_id,
    campaignId: row.campaign_id,
    gmHistory: JSON.parse(row.gm_history_json) as LLMMessage[],
    activeNpcs: JSON.parse(row.active_npcs_json) as Record<string, NpcAgentState>,
    sceneContext: row.scene_description ?? '',
    turnCount: row.turn_count,
    pcStateJson: JSON.parse(row.pc_state_json) as Record<string, PcSnapshot>,
    pendingOperatorItems: JSON.parse(
      row.pending_operator_items_json,
    ) as PendingOperatorItem[],
    partyState: JSON.parse(row.party_state_json ?? '{}') as Record<string, TrackedCharacter>,
    updatedAt: row.updated_at,
  };
}

/**
 * SQLite-backed session repository.
 * Pass the campaign-scoped DB (getDb(campaignId)) in production,
 * or a Database(':memory:') instance in tests.
 */
export class SqliteSessionRepository implements SessionRepository {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  create(session: Session): void {
    this.db
      .prepare(
        `INSERT INTO sessions
           (id, campaign_id, session_number, started_at, ended_at, status, writeup_json, recap_markdown, instructions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.campaignId,
        session.sessionNumber,
        session.startedAt,
        session.endedAt,
        session.status,
        session.writeupJson,
        session.recapMarkdown,
        session.instructions ?? null,
      );
  }

  getById(id: string): Session | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(id) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  listForCampaign(campaignId: string): Session[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE campaign_id = ?
         ORDER BY session_number ASC`,
      )
      .all(campaignId) as SessionRow[];
    return rows.map(rowToSession);
  }

  getLatestForCampaign(campaignId: string): Session | null {
    const row = this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE campaign_id = ?
         ORDER BY session_number DESC
         LIMIT 1`,
      )
      .get(campaignId) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  saveState(sessionId: string, state: SessionState): void {
    this.db
      .prepare(
        `INSERT INTO session_state
           (session_id, gm_history_json, active_npcs_json,
            scene_description, turn_count, pc_state_json, pending_operator_items_json,
            party_state_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           gm_history_json          = excluded.gm_history_json,
           active_npcs_json         = excluded.active_npcs_json,
           scene_description        = excluded.scene_description,
           turn_count               = excluded.turn_count,
           pc_state_json            = excluded.pc_state_json,
           pending_operator_items_json = excluded.pending_operator_items_json,
           party_state_json         = excluded.party_state_json,
           updated_at               = excluded.updated_at`,
      )
      .run(
        sessionId,
        JSON.stringify(state.gmHistory),
        JSON.stringify(state.activeNpcs),
        state.sceneContext,
        state.turnCount,
        JSON.stringify(state.pcStateJson),
        JSON.stringify(state.pendingOperatorItems),
        JSON.stringify(state.partyState ?? {}),
        state.updatedAt,
      );
  }

  loadState(sessionId: string): SessionState | null {
    const row = this.db
      .prepare(
        `SELECT ss.*, s.campaign_id
         FROM session_state ss
         JOIN sessions s ON ss.session_id = s.id
         WHERE ss.session_id = ?`,
      )
      .get(sessionId) as SessionStateRow | undefined;
    return row ? rowToSessionState(row) : null;
  }

  complete(sessionId: string, writeup: SessionWriteup, recap: string): void {
    this.db
      .prepare(
        `UPDATE sessions
         SET status = 'completed',
             ended_at = ?,
             writeup_json = ?,
             recap_markdown = ?
         WHERE id = ?`,
      )
      .run(new Date().toISOString(), JSON.stringify(writeup), recap, sessionId);
  }

  delete(sessionId: string): void {
    this.db.prepare('DELETE FROM session_state WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  }
}
