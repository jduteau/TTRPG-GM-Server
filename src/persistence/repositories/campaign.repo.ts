import Database from 'better-sqlite3';
import { Campaign, CampaignConfig } from '../../types';

export interface CampaignRepository {
  create(campaign: Campaign): void;
  getById(id: string): Campaign | null;
  list(): Campaign[];
  update(id: string, fields: Partial<Omit<Campaign, 'id' | 'createdAt'>>): void;
  delete(id: string): void;
}

interface CampaignRow {
  id: string;
  name: string;
  setting: string | null;
  rules_system: string;
  created_at: string;
  config_json: string;
}

function rowToCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    name: row.name,
    setting: row.setting,
    rulesSystem: row.rules_system,
    createdAt: row.created_at,
    configJson: JSON.parse(row.config_json) as CampaignConfig,
  };
}

/**
 * SQLite-backed campaign repository.
 * In production, pass getDb('__global__') so all campaigns share one DB file.
 * In tests, pass a Database(':memory:') instance.
 */
export class SqliteCampaignRepository implements CampaignRepository {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  create(campaign: Campaign): void {
    this.db
      .prepare(
        `INSERT INTO campaigns (id, name, setting, rules_system, created_at, config_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        campaign.id,
        campaign.name,
        campaign.setting,
        campaign.rulesSystem,
        campaign.createdAt,
        JSON.stringify(campaign.configJson),
      );
  }

  getById(id: string): Campaign | null {
    const row = this.db
      .prepare('SELECT * FROM campaigns WHERE id = ?')
      .get(id) as CampaignRow | undefined;
    return row ? rowToCampaign(row) : null;
  }

  list(): Campaign[] {
    const rows = this.db
      .prepare('SELECT * FROM campaigns ORDER BY created_at')
      .all() as CampaignRow[];
    return rows.map(rowToCampaign);
  }

  update(id: string, fields: Partial<Omit<Campaign, 'id' | 'createdAt'>>): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (fields.name !== undefined) {
      sets.push('name = ?');
      values.push(fields.name);
    }
    if (fields.setting !== undefined) {
      sets.push('setting = ?');
      values.push(fields.setting);
    }
    if (fields.rulesSystem !== undefined) {
      sets.push('rules_system = ?');
      values.push(fields.rulesSystem);
    }
    if (fields.configJson !== undefined) {
      sets.push('config_json = ?');
      values.push(JSON.stringify(fields.configJson));
    }
    if (sets.length === 0) return;
    values.push(id);
    this.db
      .prepare(`UPDATE campaigns SET ${sets.join(', ')} WHERE id = ?`)
      .run(...(values as Parameters<Database.Statement['run']>));
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(id);
  }
}
