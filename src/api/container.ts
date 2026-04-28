/**
 * Application container — creates and exports all shared singletons.
 *
 * This module is the single composition root for production use.
 * All routes import their dependencies from here.
 *
 * Strategy: single shared SQLite file ("__global__") holds all tables.
 * The coordinator's getDb is wrapped to always return that shared instance,
 * so session/turn data for every campaign lives in one file — appropriate
 * for a single-user local tool.
 */

import { config } from '../config';
import { getDb } from '../persistence/database';
import { SqliteCampaignRepository } from '../persistence/repositories/campaign.repo';
import { SqliteNpcMemoryRepository } from '../persistence/repositories/npc-memory.repo';
import { SqliteNpcRepository } from '../persistence/repositories/npc.repo';
import { SqliteSessionRepository } from '../persistence/repositories/session.repo';
import { SessionCoordinator } from '../coordinator/session-coordinator';
import { WikiIndex } from '../wiki/wiki-index';

// All data lives in one shared SQLite file for this single-user tool
const sharedDb = getDb('__global__');

export const campaignRepo = new SqliteCampaignRepository(sharedDb);
export const sessionRepo = new SqliteSessionRepository(sharedDb);
export const npcRepo = new SqliteNpcRepository(sharedDb);
export const npcMemoryRepo = new SqliteNpcMemoryRepository(sharedDb);

// Wiki indexes are in-memory and per-campaign; the coordinator manages them here
export const wikiIndexes = new Map<string, WikiIndex>();

export const coordinator = new SessionCoordinator({
  config,
  wikiIndexes,
  campaignRepo,
  sessionRepo,
  npcRepo,
  npcMemoryRepo,
  // All tables live in the shared DB regardless of campaignId
  getDb: (_campaignId: string) => sharedDb,
});
