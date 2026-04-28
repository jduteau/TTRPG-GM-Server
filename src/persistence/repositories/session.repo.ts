import { Session, SessionState, SessionWriteup } from '../../types';

export interface SessionRepository {
  create(session: Session): void;
  getById(id: string): Session | null;
  getLatestForCampaign(campaignId: string): Session | null;
  saveState(sessionId: string, state: SessionState): void;
  loadState(sessionId: string): SessionState | null;
  complete(sessionId: string, writeup: SessionWriteup, recap: string): void;
}

// TODO: Implement using better-sqlite3 via getDb(campaignId)

export class SqliteSessionRepository implements SessionRepository {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  create(_session: Session): void {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getById(_id: string): Session | null {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  getLatestForCampaign(_campaignId: string): Session | null {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  saveState(_sessionId: string, _state: SessionState): void {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  loadState(_sessionId: string): SessionState | null {
    throw new Error('Not implemented');
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  complete(_sessionId: string, _writeup: SessionWriteup, _recap: string): void {
    throw new Error('Not implemented');
  }
}
