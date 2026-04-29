import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { NextFunction, Request, Response, Router } from 'express';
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
 * Resolves the rules directory for a campaign.
 * Rules always live at data/rules/{slugified-rulesSystem}/
 * e.g. rulesSystem "OSRIC v3" → data/rules/osric-v3/
 */
function resolveRulesDir(campaign: Campaign): string {
  const slug = campaign.rulesSystem.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  return path.join(process.cwd(), 'data', 'rules', slug);
}

const CreateCampaignSchema = z.object({
  name: z.string().min(1),
  setting: z.string().optional(),
  rulesSystem: z.string().min(1),
  vaultPath: z.string().min(1),
  githubRepo: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/, 'Must be in "owner/repo" format')
    .optional(),
  githubBranch: z
    .string()
    .regex(/^[a-zA-Z0-9\/_.-]+$/, 'Invalid branch name')
    .optional(),
  statePagePath: z.string().min(1),
  statePageTemplate: z.string().min(1),
  partyLineTemplate: z.string().min(1),
  campaignInstructions: z.string().optional(),
  rulesInstructions: z.string().optional(),
});

const PatchCampaignSchema = CreateCampaignSchema.partial();

// POST /campaigns
campaignsRouter.post('/', (req: Request<Record<string, never>>, res: Response, next: NextFunction) => {
  try {
    const body = CreateCampaignSchema.parse(req.body);
    const configJson: CampaignConfig = {
      vaultPath: body.vaultPath,
      githubRepo: body.githubRepo,
      githubBranch: body.githubBranch,
      statePagePath: body.statePagePath,
      statePageTemplate: body.statePageTemplate,
      partyLineTemplate: body.partyLineTemplate,
      campaignInstructions: body.campaignInstructions,
      rulesInstructions: body.rulesInstructions,
    };
    const campaign: Campaign = {
      id: crypto.randomUUID(),
      name: body.name,
      setting: body.setting ?? null,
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
    if (body.setting !== undefined) fields.setting = body.setting ?? null;
    if (body.rulesSystem !== undefined) fields.rulesSystem = body.rulesSystem;

    // Rebuild configJson from merged state when config fields are patched
    const anyConfigChanged =
      body.vaultPath !== undefined ||
      body.githubRepo !== undefined ||
      body.githubBranch !== undefined ||
      body.statePagePath !== undefined ||
      body.statePageTemplate !== undefined ||
      body.partyLineTemplate !== undefined ||
      body.campaignInstructions !== undefined ||
      body.rulesInstructions !== undefined;

    if (anyConfigChanged) {
      fields.configJson = {
        ...campaign.configJson,
        ...(body.vaultPath !== undefined ? { vaultPath: body.vaultPath } : {}),
        ...(body.githubRepo !== undefined ? { githubRepo: body.githubRepo } : {}),
        ...(body.githubBranch !== undefined ? { githubBranch: body.githubBranch } : {}),
        ...(body.statePagePath !== undefined ? { statePagePath: body.statePagePath } : {}),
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
