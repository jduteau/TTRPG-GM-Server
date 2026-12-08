import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'yaml';

// ============================================================================
// Typed config shape — mirrors config/default.yaml exactly
// ============================================================================

export interface AgentOverrideConfig {
  maxTokens?: number;
  model?: string;
  effort?: 'low' | 'medium' | 'high';
}

export interface AppConfig {
  server: {
    port: number;
  };
  llm: {
    provider: 'anthropic' | 'openai';
    apiKeyEnvVar: string;
    model: string;
    maxTokens: number;
    effort?: 'low' | 'medium' | 'high';
    agents: {
      rules: AgentOverrideConfig;
      world: AgentOverrideConfig;
    };
  };
  session: {
    maxToolCallsPerTurn: number;
    maxNpcAgentsPerTurn: number;
    gmHistoryWindowSize: number;
    rulesContextLimit: number;
  };
  wiki: {
    excludePatterns: string[];
    hubPageTypes: string[];
    defaultLinkDepth: number;
    defaultMaxPages: number;
    maxLinkDepth: number;
    reindexOnSessionStart: boolean;
  };
  recap: {
    includeSummary: boolean;
    includeNarrative: boolean;
    includeKeyEvents: boolean;
    includeWorldStateChanges: boolean;
    includePartyStatus: boolean;
    includeNpcUpdates: boolean;
    includeQuestProgress: boolean;
    includeOpenThreads: boolean;
    includeOperatorItems: boolean;
    includeStatePageBlock: boolean;
    includeDiceRollSummary: boolean;
    includeRawTranscript: boolean;
  };
  persistence: {
    dbDirectory: string;
  };
  logging: {
    level: string;
    logDiceRolls: boolean;
    logWikiQueries: boolean;
    logToolCalls: boolean;
  };
}

// ============================================================================
// Helpers
// ============================================================================

function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const key of Object.keys(override)) {
    const baseVal = base[key];
    const overrideVal = override[key];
    if (
      typeof baseVal === 'object' &&
      baseVal !== null &&
      !Array.isArray(baseVal) &&
      typeof overrideVal === 'object' &&
      overrideVal !== null &&
      !Array.isArray(overrideVal)
    ) {
      result[key] = deepMerge(
        baseVal as Record<string, unknown>,
        overrideVal as Record<string, unknown>
      );
    } else {
      result[key] = overrideVal;
    }
  }
  return result;
}

// ============================================================================
// Loader — reads default.yaml and merges optional local.yaml on top
// ============================================================================

function loadConfig(): AppConfig {
  // __dirname resolves to src/ (ts-node) or dist/ (compiled); project root is one level up
  const configDir = path.resolve(__dirname, '..', 'config');
  const defaultPath = path.join(configDir, 'default.yaml');
  const localPath = path.join(configDir, 'local.yaml');

  const raw = fs.readFileSync(defaultPath, 'utf8');
  let cfg = parse(raw) as Record<string, unknown>;

  if (fs.existsSync(localPath)) {
    const localRaw = fs.readFileSync(localPath, 'utf8');
    const local = parse(localRaw) as Record<string, unknown>;
    cfg = deepMerge(cfg, local);
  }

  return cfg as unknown as AppConfig;
}

// Singleton — loaded once at process start.
// Auth token and API keys are intentionally NOT read from YAML;
// they come from process.env directly at the call site.
export const config: AppConfig = loadConfig();
