import { Campaign } from '../../types';

export interface CampaignRepository {
  create(campaign: Campaign): void;
  getById(id: string): Campaign | null;
  list(): Campaign[];
  update(id: string, fields: Partial<Omit<Campaign, 'id' | 'createdAt'>>): void;
  delete(id: string): void;
}

// TODO: Implement using better-sqlite3 via getDb(campaignId)
// Note: campaigns table lives in a shared db or each campaign's own db.
// For simplicity, use a single shared db (e.g. "global") for the campaigns table
// and per-campaign dbs for session/npc/dice data.

export class SqliteCampaignRepository implements CampaignRepository {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  create(_campaign: Campaign): void {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getById(_id: string): Campaign | null {
    throw new Error('Not implemented');
  }

  list(): Campaign[] {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  update(_id: string, _fields: Partial<Omit<Campaign, 'id' | 'createdAt'>>): void {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  delete(_id: string): void {
    throw new Error('Not implemented');
  }
}
