import * as fs from 'fs';
import * as path from 'path';

import Anthropic from '@anthropic-ai/sdk';
import { NextFunction, Request, Response, Router } from 'express';
import OpenAI from 'openai';
import { parse, stringify } from 'yaml';
import { z } from 'zod';

import { config } from '../../config';
import { createHttpError } from '../middleware/error-handler';

/**
 * Settings routes — read and write LLM model preferences.
 * Changes are persisted to config/local.yaml and take effect after restart.
 * Base: /api/v1/settings
 */
export const settingsRouter = Router();

const LOCAL_CONFIG_PATH = path.resolve(process.cwd(), 'config', 'local.yaml');

// Curated model lists — open-ended; users may supply any model ID not listed here.
const AVAILABLE_MODELS: Record<string, { id: string; description: string }[]> = {
  anthropic: [
    { id: 'claude-opus-4-5', description: 'Most capable — best for GM narration' },
    { id: 'claude-sonnet-4-5', description: 'Balanced capability and speed' },
    { id: 'claude-haiku-4-5-20251001', description: 'Fastest — good for rules lookups' },
    { id: 'claude-3-5-sonnet-20241022', description: 'Claude 3.5 Sonnet' },
    { id: 'claude-3-5-haiku-20241022', description: 'Claude 3.5 Haiku' },
    { id: 'claude-3-opus-20240229', description: 'Claude 3 Opus' },
  ],
  openai: [
    { id: 'gpt-4o', description: 'Most capable — best for GM narration' },
    { id: 'gpt-4o-mini', description: 'Fast and affordable — good for rules lookups' },
    { id: 'gpt-4-turbo', description: 'GPT-4 Turbo' },
    { id: 'gpt-4', description: 'GPT-4' },
    { id: 'gpt-3.5-turbo', description: 'Fast and affordable' },
  ],
};

// Infer suggested role from model ID naming conventions — providers are consistent about this.
function suggestedRole(modelId: string): 'gm' | 'rules' | 'either' {
  const id = modelId.toLowerCase();
  if (/opus|sonnet(?!.*haiku)|^gpt-4o(?!-mini)|^gpt-4(?!o|-turbo-instruct|-3)/.test(id)) return 'gm';
  if (/haiku|mini|turbo-instruct|gpt-3\.5/.test(id)) return 'rules';
  return 'either';
}

const PatchSettingsSchema = z.object({
  gmModel: z.string().min(1).optional(),
  rulesModel: z.string().min(1).optional(),
});

// GET /settings
settingsRouter.get('/', (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({
      provider: config.llm.provider,
      gmModel: config.llm.model,
      rulesModel: config.llm.agents.rules.model ?? config.llm.model,
      note: 'Changes via PATCH take effect immediately and are persisted to config/local.yaml.',
    });
  } catch (err) {
    next(err);
  }
});

// Standard env var names per provider — independent of which provider is currently configured.
const PROVIDER_API_KEY_ENV: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
};

type ModelEntry = { id: string; description: string; suggestedFor: 'gm' | 'rules' | 'either' };

async function fetchAnthropicModels(apiKey: string): Promise<ModelEntry[]> {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 10000 });
  const page = await client.models.list({ limit: 100 });
  return page.data.map((m) => ({ id: m.id, description: m.display_name, suggestedFor: suggestedRole(m.id) }));
}

async function fetchOpenAIModels(apiKey: string): Promise<ModelEntry[]> {
  const client = new OpenAI({ apiKey, maxRetries: 0, timeout: 10000 });
  const page = await client.models.list();
  return page.data
    .filter((m) => m.owned_by === 'openai' && /^(gpt-|o1|o3|o4|chatgpt)/.test(m.id))
    .sort((a, b) => b.created - a.created)
    .map((m) => ({ id: m.id, description: m.id, suggestedFor: suggestedRole(m.id) }));
}

// GET /settings/models
settingsRouter.get('/models', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const currentProvider = config.llm.provider;
    const results: Record<string, { models: ModelEntry[]; source: string }> = {};

    for (const [provider, envVar] of Object.entries(PROVIDER_API_KEY_ENV)) {
      const apiKey = process.env[envVar];
      const curated = (AVAILABLE_MODELS[provider] ?? []).map((m) => ({ ...m, suggestedFor: suggestedRole(m.id) }));
      if (!apiKey) {
        results[provider] = { models: curated, source: 'curated' };
        continue;
      }
      try {
        const models = provider === 'anthropic'
          ? await fetchAnthropicModels(apiKey)
          : await fetchOpenAIModels(apiKey);
        results[provider] = { models, source: 'api' };
      } catch {
        results[provider] = { models: curated, source: 'curated' };
      }
    }

    res.json({
      currentProvider,
      currentGmModel: config.llm.model,
      currentRulesModel: config.llm.agents.rules.model ?? config.llm.model,
      providers: results,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /settings
settingsRouter.patch('/', (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = PatchSettingsSchema.parse(req.body);
    if (!body.gmModel && !body.rulesModel) {
      throw createHttpError(400, 'Provide at least one of gmModel or rulesModel', 'VALIDATION_ERROR');
    }

    // Preserve any existing local.yaml overrides outside of llm.model fields
    let local: Record<string, unknown> = {};
    if (fs.existsSync(LOCAL_CONFIG_PATH)) {
      local = (parse(fs.readFileSync(LOCAL_CONFIG_PATH, 'utf8')) as Record<string, unknown>) ?? {};
    }

    const llm = { ...((local['llm'] as Record<string, unknown> | undefined) ?? {}) };

    if (body.gmModel) {
      llm['model'] = body.gmModel;
    }

    if (body.rulesModel) {
      const agents = { ...((llm['agents'] as Record<string, unknown> | undefined) ?? {}) };
      const rules = { ...((agents['rules'] as Record<string, unknown> | undefined) ?? {}) };
      rules['model'] = body.rulesModel;
      agents['rules'] = rules;
      llm['agents'] = agents;
    }

    local['llm'] = llm;
    fs.writeFileSync(LOCAL_CONFIG_PATH, stringify(local), 'utf8');

    // Mutate the live config so new sessions pick up the change without a restart
    if (body.gmModel) config.llm.model = body.gmModel;
    if (body.rulesModel) config.llm.agents.rules.model = body.rulesModel;

    res.json({
      updated: body,
      note: 'Applied immediately. Also saved to config/local.yaml so the setting survives a restart.',
    });
  } catch (err) {
    next(err);
  }
});
