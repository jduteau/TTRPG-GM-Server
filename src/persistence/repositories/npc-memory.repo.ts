import { NpcMemoryRecord } from '../../types';

export interface NpcMemoryRepository {
  append(memory: NpcMemoryRecord): void;
  getForSession(npcId: string, sessionId: string): NpcMemoryRecord[];
  getUnincorporatedForSession(sessionId: string): NpcMemoryRecord[];
  markAllIncorporated(sessionId: string): void;
}

// TODO: Implement using better-sqlite3 via getDb(campaignId)

export class SqliteNpcMemoryRepository implements NpcMemoryRepository {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  append(_memory: NpcMemoryRecord): void {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getForSession(_npcId: string, _sessionId: string): NpcMemoryRecord[] {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getUnincorporatedForSession(_sessionId: string): NpcMemoryRecord[] {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  markAllIncorporated(_sessionId: string): void {
    throw new Error('Not implemented');
  }
}
