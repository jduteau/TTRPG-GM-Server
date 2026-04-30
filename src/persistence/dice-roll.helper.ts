import Database from 'better-sqlite3';
import { DiceRollRecord } from '../types';

/**
 * Inserts a single dice-roll record into the dice_rolls table.
 * Called directly from the coordinator — not a repository class.
 */
export function insertDiceRoll(db: Database.Database, record: DiceRollRecord): void {
  db.prepare(
    `INSERT INTO dice_rolls
       (id, session_id, turn_id, agent_id, expression, rolls_json, modifier, total, reason, secret, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.sessionId,
    record.turnId,
    record.agentId,
    record.expression,
    record.rollsJson,
    record.modifier,
    record.total,
    record.reason,
    record.secret ? 1 : 0,
    record.createdAt,
  );
}
