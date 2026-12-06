import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { NextFunction, Request, Response, Router } from 'express';
import { parse } from 'yaml';
import { z } from 'zod';

import { Campaign, CampaignConfig } from '../../types';
import { campaignRepo, sessionRepo } from '../container';
import { createHttpError } from '../middleware/error-handler';

/**
 * Campaign routes.
 * Base: /api/v1/campaigns
 * Spec §11 Endpoints — Campaigns.
 */
export const campaignsRouter = Router();

/**
 * Slugifies a rules system name to its directory name.
 * e.g. "OSRIC v3" → "osric-v3"
 */
export function slugifyRulesSystem(rulesSystem: string): string {
  return rulesSystem.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
}

/**
 * Resolves the rules directory for a campaign.
 * Rules always live at data/rules/{slugified-rulesSystem}/
 */
function resolveRulesDir(campaign: Campaign): string {
  return path.join(process.cwd(), 'data', 'rules', slugifyRulesSystem(campaign.rulesSystem));
}

export interface RulesDefaults {
  statePageTemplate?: string;
  partyLineTemplate?: string;
  campaignInstructions?: string;
  rulesInstructions?: string;
}

/**
 * Loads default templates from _defaults.yaml in a rules directory.
 * Returns an empty object if the file does not exist or cannot be parsed.
 */
export function loadRulesDefaults(rulesDir: string): RulesDefaults {
  const defaultsPath = path.join(rulesDir, '_defaults.yaml');
  if (!fs.existsSync(defaultsPath)) return {};
  try {
    const raw = fs.readFileSync(defaultsPath, 'utf-8');
    const parsed = parse(raw) as Record<string, unknown>;
    return {
      statePageTemplate: typeof parsed['statePageTemplate'] === 'string' ? parsed['statePageTemplate'] : undefined,
      partyLineTemplate: typeof parsed['partyLineTemplate'] === 'string' ? parsed['partyLineTemplate'] : undefined,
      campaignInstructions: typeof parsed['campaignInstructions'] === 'string' ? parsed['campaignInstructions'] : undefined,
      rulesInstructions: typeof parsed['rulesInstructions'] === 'string' ? parsed['rulesInstructions'] : undefined,
    };
  } catch {
    return {};
  }
}

const CreateCampaignSchema = z.object({
  name: z.string().min(1),
  rulesSystem: z.string().min(1),
  githubRepo: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/, 'Must be in "owner/repo" format')
    .optional(),
  githubBranch: z
    .string()
    .regex(/^[a-zA-Z0-9\/_.-]+$/, 'Invalid branch name')
    .optional(),
  statePageTemplate: z.string().min(1).optional(),
  partyLineTemplate: z.string().min(1).optional(),
  campaignInstructions: z.string().optional(),
  rulesInstructions: z.string().optional(),
  worldCanon: z.enum(['strict', 'open']).optional(),
});

const PatchCampaignSchema = CreateCampaignSchema.partial();

// POST /campaigns
campaignsRouter.post('/', (req: Request<Record<string, never>>, res: Response, next: NextFunction) => {
  try {
    const body = CreateCampaignSchema.parse(req.body);

    // Resolve template defaults from the rules system directory
    const rulesDir = path.join(process.cwd(), 'data', 'rules', slugifyRulesSystem(body.rulesSystem));
    const defaults = loadRulesDefaults(rulesDir);
    const statePageTemplate = body.statePageTemplate ?? defaults.statePageTemplate;
    const partyLineTemplate = body.partyLineTemplate ?? defaults.partyLineTemplate;

    if (!statePageTemplate) {
      return next(createHttpError(422,
        `No statePageTemplate provided and no default found for rules system "${body.rulesSystem}". ` +
        `Add a _defaults.yaml to data/rules/${slugifyRulesSystem(body.rulesSystem)}/ or supply the template in the request.`,
        'MISSING_TEMPLATE'));
    }
    if (!partyLineTemplate) {
      return next(createHttpError(422,
        `No partyLineTemplate provided and no default found for rules system "${body.rulesSystem}". ` +
        `Add a _defaults.yaml to data/rules/${slugifyRulesSystem(body.rulesSystem)}/ or supply the template in the request.`,
        'MISSING_TEMPLATE'));
    }

    const id = crypto.randomUUID();
    const configJson: CampaignConfig = {
      githubRepo: body.githubRepo,
      githubBranch: body.githubBranch,
      statePageTemplate,
      partyLineTemplate,
      campaignInstructions: body.campaignInstructions ?? defaults.campaignInstructions,
      rulesInstructions: body.rulesInstructions ?? defaults.rulesInstructions,
      worldCanon: body.worldCanon,
    };
    const campaign: Campaign = {
      id,
      name: body.name,
      rulesSystem: body.rulesSystem,
      createdAt: new Date().toISOString(),
      configJson,
    };
    campaignRepo.create(campaign);
    res.status(201).json(campaign);
  } catch (err) {
    next(err);
  }
});

// GET /campaigns
campaignsRouter.get('/', (_req: Request<Record<string, never>>, res: Response, next: NextFunction) => {
  try {
    res.json(campaignRepo.list());
  } catch (err) {
    next(err);
  }
});

// GET /campaigns/:id
campaignsRouter.get('/:id', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const campaign = campaignRepo.getById(req.params.id);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));
    res.json(campaign);
  } catch (err) {
    next(err);
  }
});

// PATCH /campaigns/:id
campaignsRouter.patch('/:id', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const campaign = campaignRepo.getById(id);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

    const body = PatchCampaignSchema.parse(req.body);

    // Build partial update for the repo
    const fields: Parameters<typeof campaignRepo.update>[1] = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.rulesSystem !== undefined) fields.rulesSystem = body.rulesSystem;

    // Rebuild configJson from merged state when config fields are patched
    const anyConfigChanged =
      body.githubRepo !== undefined ||
      body.githubBranch !== undefined ||
      body.statePageTemplate !== undefined ||
      body.partyLineTemplate !== undefined ||
      body.campaignInstructions !== undefined ||
      body.rulesInstructions !== undefined ||
      body.worldCanon !== undefined;

    if (anyConfigChanged) {
      fields.configJson = {
        ...campaign.configJson,
        ...(body.githubRepo !== undefined ? { githubRepo: body.githubRepo } : {}),
        ...(body.githubBranch !== undefined ? { githubBranch: body.githubBranch } : {}),
        ...(body.statePageTemplate !== undefined
          ? { statePageTemplate: body.statePageTemplate }
          : {}),
        ...(body.partyLineTemplate !== undefined ? { partyLineTemplate: body.partyLineTemplate } : {}),
        ...(body.campaignInstructions !== undefined
          ? { campaignInstructions: body.campaignInstructions }
          : {}),
        ...(body.rulesInstructions !== undefined
          ? { rulesInstructions: body.rulesInstructions }
          : {}),
        ...(body.worldCanon !== undefined ? { worldCanon: body.worldCanon } : {}),
      };
    }

    campaignRepo.update(id, fields);
    res.json(campaignRepo.getById(id));
  } catch (err) {
    next(err);
  }
});

// DELETE /campaigns/:id
campaignsRouter.delete('/:id', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const campaign = campaignRepo.getById(id);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));
    campaignRepo.delete(id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// POST /campaigns/:id/rules/reload
// Rescans the resolved rules directory for this campaign.
// Returns { activeSessionWarning: true } if a session is currently active.
campaignsRouter.post(
  '/:id/rules/reload',
  (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id;
      const campaign = campaignRepo.getById(id);
      if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

      // Check if there is an active session in the DB for this campaign
      const latest = sessionRepo.getLatestForCampaign(id);
      const activeSessionWarning = latest?.status === 'active' ? true : undefined;

      if (activeSessionWarning) {
        console.warn(
          `[rules/reload] Campaign ${id} has an active session — rule changes take effect on next session start.`,
        );
      }

      const result: { ok: boolean; activeSessionWarning?: true } = { ok: true };
      if (activeSessionWarning) result.activeSessionWarning = true;
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

// GET /campaigns/:id/rules
// Lists .md files in the resolved rules directory for this campaign.
campaignsRouter.get('/:id/rules', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const campaign = campaignRepo.getById(id);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

    const rulesDir = resolveRulesDir(campaign);
    let files: string[] = [];
    if (fs.existsSync(rulesDir)) {
      files = fs
        .readdirSync(rulesDir)
        .filter((f) => f.endsWith('.md'))
        .sort();
    }
    res.json({ files });
  } catch (err) {
    next(err);
  }
});

// GET /campaigns/:id/sessions
campaignsRouter.get('/:id/sessions', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const campaign = campaignRepo.getById(id);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));
    res.json(sessionRepo.listForCampaign(id));
  } catch (err) {
    next(err);
  }
});
