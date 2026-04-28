import { Router } from 'express';
import { z } from 'zod';

/**
 * Campaign routes.
 * Base: /api/v1/campaigns
 * Spec §11 Endpoints — Campaigns.
 */
export const campaignsRouter = Router();

const CreateCampaignSchema = z.object({
  name: z.string().min(1),
  setting: z.string().optional(),
  rulesSystem: z.string().min(1),
  vaultPath: z.string().min(1),
  statePagePath: z.string().min(1),
  statePageTemplate: z.string().min(1),
  pcStatFields: z.object({
    currentHp: z.string(),
    maxHp: z.string(),
    armourClass: z.string(),
    combatStat: z.string(),
    level: z.string(),
    xpCurrent: z.string().optional(),
    xpNextLevel: z.string().optional(),
  }),
  sessionInstructions: z.string().optional(),
  rulesInstructions: z.string().optional(),
});

// POST /campaigns
campaignsRouter.post('/', (_req, res) => {
  // TODO: Validate body with CreateCampaignSchema, create campaign record, return 201
  void CreateCampaignSchema;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /campaigns
campaignsRouter.get('/', (_req, res) => {
  // TODO: Return list of all campaigns
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /campaigns/:id
campaignsRouter.get('/:id', (req, res) => {
  // TODO: Return campaign by id or 404
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// PATCH /campaigns/:id
campaignsRouter.patch('/:id', (req, res) => {
  // TODO: Partial update of campaign fields
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// DELETE /campaigns/:id
campaignsRouter.delete('/:id', (req, res) => {
  // TODO: Delete campaign and its database file; 204 on success
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// POST /campaigns/:id/rules/reload
// Rescans data/campaigns/{campaignId}/rules/ and reloads Rules Agent.
// Returns { activeSessionWarning: true } if a session is currently active.
campaignsRouter.post('/:id/rules/reload', (req, res) => {
  // TODO: Reload rules files; warn if active session
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /campaigns/:id/rules
// Lists .md files in data/campaigns/{campaignId}/rules/
campaignsRouter.get('/:id/rules', (req, res) => {
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});
