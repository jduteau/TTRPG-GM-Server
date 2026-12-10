/**
 * Shared helpers for integration tests.
 *
 * Creates an in-memory SQLite DB with the full schema, instantiates all repos,
 * and wires up a SessionCoordinator backed by a queued mock provider.
 *
 * Pattern:
 *   const { coordinator, db, campaignRepo, sessionRepo, npcMemoryRepo } = buildTestEnv(responses);
 *   await campaignRepo.create(makeCampaign('c1'));
 *   const result = await coordinator.startSession('c1');
 */

import * as fs from 'fs';
import * as path from 'path';
import Database from 'better-sqlite3';
import { SessionCoordinator, SessionCoordinatorDeps } from '../../src/coordinator/session-coordinator';
import { SqliteCampaignRepository } from '../../src/persistence/repositories/campaign.repo';
import { SqliteNpcMemoryRepository } from '../../src/persistence/repositories/npc-memory.repo';
import { SqliteNpcRepository } from '../../src/persistence/repositories/npc.repo';
import { SqliteSessionRepository } from '../../src/persistence/repositories/session.repo';
import { WikiIndex } from '../../src/wiki/wiki-index';
import { AppConfig } from '../../src/config';
import {
  Campaign,
  CampaignConfig,
  LLMProvider,
  LLMRequest,
  LLMResponse,
} from '../../src/types';

// ── Schema ────────────────────────────────────────────────────────────────────

const SCHEMA_PATH = path.join(__dirname, '../../src/persistence/schema.sql');

export function createTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
  return db;
}

// ── Vault path for the test fixture wiki ─────────────────────────────────────

export const FIXTURE_VAULT = path.join(__dirname, '../fixtures/wiki');

// ── Minimal AppConfig for tests ───────────────────────────────────────────────

export function buildTestConfig(overrides?: Partial<AppConfig['session']>): AppConfig {
  return {
    server: { port: 3000 },
    llm: {
      provider: 'anthropic',
      apiKeyEnvVar: 'ANTHROPIC_API_KEY',
      model: 'claude-test',
      temperature: 0.8,
      maxTokens: 4096,
      agents: { rules: {}, world: {} },
    },
    session: {
      maxToolCallsPerTurn: 10,
      maxNpcAgentsPerTurn: 3,
      gmHistoryWindowSize: 20, // large default — use overrides to test summarisation
      rulesContextLimit: 8000,
      ...overrides,
    },
    wiki: {
      excludePatterns: [],
      hubPageTypes: ['hub'],
      defaultLinkDepth: 1,
      defaultMaxPages: 10,
      maxLinkDepth: 3,
      reindexOnSessionStart: true,
    },
    recap: {
      includeSummary: true,
      includeNarrative: true,
      includeKeyEvents: true,
      includeWorldStateChanges: true,
      includePartyStatus: true,
      includeNpcUpdates: true,
      includeQuestProgress: true,
      includeOpenThreads: true,
      includeOperatorItems: true,
      includeStatePageBlock: true,
      includeDiceRollSummary: false,
      includeRawTranscript: false,
    },
    persistence: { dbDirectory: 'data/db' },
    logging: { level: 'warn', logDiceRolls: false, logWikiQueries: false, logToolCalls: false },
  } as AppConfig;
}

// ── Campaign fixture ──────────────────────────────────────────────────────────

export const BASE_CONFIG: CampaignConfig = {
  statePageTemplate: '',
  partyLineTemplate: '- [[{wikiPath}]] — {hp_current}/{hp_max} HP',
};

export function makeCampaign(id = 'camp-1'): Campaign {
  return {
    id,
    name: 'Test Campaign',
    rulesSystem: 'D&D 5e',
    createdAt: '2026-01-01T00:00:00.000Z',
    configJson: BASE_CONFIG,
  };
}

// ── Mock LLM Provider ─────────────────────────────────────────────────────────

/**
 * Creates a mock provider that pops from a response queue.
 * The last response is reused if the queue is exhausted.
 */
export function makeQueuedProvider(responses: LLMResponse[]): LLMProvider {
  let idx = 0;
  return {
    complete: jest.fn(async (_req: LLMRequest): Promise<LLMResponse> => {
      const r = responses[Math.min(idx, responses.length - 1)];
      idx++;
      return r!;
    }),
    embed: jest.fn(async () => []),
  };
}

/** A simple text response with end_turn. */
export function textResp(content: string): LLMResponse {
  return {
    content,
    stopReason: 'end_turn',
    toolCalls: [],
    usage: { inputTokens: 10, outputTokens: 20 },
  };
}

/** A tool_use response that invokes a single tool. */
export function toolUseResp(
  toolId: string,
  toolName: string,
  toolInput: unknown,
): LLMResponse {
  return {
    content: '',
    stopReason: 'tool_use',
    toolCalls: [{ id: toolId, name: toolName, input: toolInput }],
    usage: { inputTokens: 15, outputTokens: 5 },
  };
}

/** Valid SessionWriteup JSON string suitable for endSession mocking. */
export function writeupJson(sessionId = 'sess-1'): string {
  return JSON.stringify({
    sessionId,
    summary: 'A tense investigation through Waterdeep.',
    narrative: 'The party explored the market.',
    keyEvents: ['Discovered a clue in the market.'],
    npcChanges: [],
    worldStateChanges: ['The market is now on high alert.'],
    partyStateChanges: { characterStates: [], location: 'Wiki/Locations/Market', situation: 'Investigating.' },
    questProgress: [],
    openThreads: ['Find the missing merchant.'],
    pendingOperatorItems: [],
  });
}

// ── Test environment builder ──────────────────────────────────────────────────

export interface TestEnv {
  db: Database.Database;
  campaignRepo: SqliteCampaignRepository;
  sessionRepo: SqliteSessionRepository;
  npcRepo: SqliteNpcRepository;
  npcMemoryRepo: SqliteNpcMemoryRepository;
  wikiIndexes: Map<string, WikiIndex>;
  coordinator: SessionCoordinator;
  /** The mock provider — check .complete.mock.calls for invocation details. */
  provider: LLMProvider;
}

/**
 * Builds a complete test environment with a fresh in-memory DB and queued mock provider.
 *
 * @param responses  Ordered list of LLMResponses to return. Last response is repeated if queue runs out.
 * @param sessionCfg Optional overrides for session config (e.g. gmHistoryWindowSize).
 */
export function buildTestEnv(
  responses: LLMResponse[],
  sessionCfg?: Partial<AppConfig['session']>,
  extraDeps?: Partial<SessionCoordinatorDeps>,
): TestEnv {
  const db = createTestDb();
  const campaignRepo = new SqliteCampaignRepository(db);
  const sessionRepo = new SqliteSessionRepository(db);
  const npcRepo = new SqliteNpcRepository(db);
  const npcMemoryRepo = new SqliteNpcMemoryRepository(db);
  const wikiIndexes = new Map<string, WikiIndex>();
  // Pre-inject the fixture vault so startSession uses it for any campaign id.
  // Tests can overwrite the entry before calling startSession if needed.
  wikiIndexes.set('c1', new WikiIndex(FIXTURE_VAULT));
  const config = buildTestConfig(sessionCfg);

  const provider = makeQueuedProvider(responses);

  const deps: SessionCoordinatorDeps = {
    config,
    wikiIndexes,
    campaignRepo,
    sessionRepo,
    npcRepo,
    npcMemoryRepo,
    getDb: () => db,
    providerFactory: () => provider,
    ...extraDeps,
  };

  const coordinator = new SessionCoordinator(deps);

  return { db, campaignRepo, sessionRepo, npcRepo, npcMemoryRepo, wikiIndexes, coordinator, provider };
}
