import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';

const DB_DIR = process.env['DB_DIRECTORY'] ?? path.join(process.cwd(), 'data', 'db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

const openDatabases = new Map<string, Database.Database>();

/**
 * Returns (and caches) the SQLite database for a given campaign.
 * Creates the database file and runs the schema if it does not exist.
 */
export function getDb(campaignId: string): Database.Database {
  const existing = openDatabases.get(campaignId);
  if (existing) return existing;

  fs.mkdirSync(DB_DIR, { recursive: true });
  const dbPath = path.join(DB_DIR, `${campaignId}.sqlite`);
  const db = new Database(dbPath);

  // Enable WAL mode and foreign keys for every new connection
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  runSchema(db);
  openDatabases.set(campaignId, db);
  return db;
}

/**
 * Initialises the schema for a campaign database.
 * Safe to call on an already-initialised database (all CREATE TABLE IF NOT EXISTS).
 */
export function initDatabase(campaignId: string): void {
  getDb(campaignId);
}

/**
 * Drops and recreates all tables. For development use only (--reset-db flag).
 */
export function resetDatabase(campaignId: string): void {
  const db = getDb(campaignId);
  const dropSql = `
    DROP TABLE IF EXISTS dice_rolls;
    DROP TABLE IF EXISTS npc_memories;
    DROP TABLE IF EXISTS npcs;
    DROP TABLE IF EXISTS session_state;
    DROP TABLE IF EXISTS turns;
    DROP TABLE IF EXISTS sessions;
    DROP TABLE IF EXISTS campaigns;
  `;
  db.exec(dropSql);
  runSchema(db);
}

/**
 * Closes all open database connections. Useful for clean shutdown or tests.
 */
export function closeAll(): void {
  for (const db of openDatabases.values()) {
    db.close();
  }
  openDatabases.clear();
}

function runSchema(db: Database.Database): void {
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  db.exec(schema);
  migrate(db);
}

/** Adds columns that CREATE TABLE IF NOT EXISTS cannot add to an existing database. */
export function migrate(db: Database.Database): void {
  const columns = db.pragma('table_info(sessions)') as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'instructions')) {
    db.exec('ALTER TABLE sessions ADD COLUMN instructions TEXT');
  }
  const stateColumns = db.pragma('table_info(session_state)') as Array<{ name: string }>;
  if (stateColumns.length > 0 && !stateColumns.some((c) => c.name === 'party_state_json')) {
    db.exec("ALTER TABLE session_state ADD COLUMN party_state_json TEXT NOT NULL DEFAULT '{}'");
  }
}

// CLI entry point: `ts-node src/persistence/database.ts --reset-db <campaignId>`
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--reset-db') {
    const campaignId = args[1];
    if (!campaignId) {
      console.error('Usage: --reset-db <campaignId>');
      process.exit(1);
    }
    resetDatabase(campaignId);
    console.log(`Database reset for campaign: ${campaignId}`);
    closeAll();
  }
}
