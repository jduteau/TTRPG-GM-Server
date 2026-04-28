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

// TODO: Implement using better-sqlite3 via getDb(campaignId)

export class SqliteNpcRepository implements NpcRepository {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  upsert(_npc: NpcRecord): void {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getById(_id: string): NpcRecord | null {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getByCampaign(_campaignId: string): NpcRecord[] {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  updateStatus(_id: string, _status: string, _sessionNumber: number): void {
    throw new Error('Not implemented');
  }
}
