import { Router } from 'express';
import { z } from 'zod';

/**
 * Session routes.
 * Base: /api/v1/sessions
 * Spec §11 Endpoints — Sessions.
 */
export const sessionsRouter = Router();

const StartSessionSchema = z.object({
  campaignId: z.string().min(1),
  sessionInstructions: z.string().optional(),
});

const SubmitTurnSchema = z.object({
  input: z.string().min(1),
});

// POST /sessions
// Starts a new session for a campaign.
sessionsRouter.post('/', (_req, res) => {
  // TODO: Validate StartSessionSchema, call coordinator.startSession(), return 201 + SessionStartResult
  void StartSessionSchema;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /sessions/:id
sessionsRouter.get('/:id', (req, res) => {
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /sessions/:id/transcript
// Returns all turns for the session.
sessionsRouter.get('/:id/transcript', (req, res) => {
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// POST /sessions/:id/resume
sessionsRouter.post('/:id/resume', (req, res) => {
  // TODO: Call coordinator.resumeSession(id)
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// POST /sessions/:id/turns
// Submits a player turn and returns the GM's narrative response.
sessionsRouter.post('/:id/turns', (req, res) => {
  // TODO: Validate SubmitTurnSchema, call coordinator.submitTurn(id, input)
  void req.params['id'];
  void SubmitTurnSchema;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// POST /sessions/:id/end
sessionsRouter.post('/:id/end', (req, res) => {
  // TODO: Call coordinator.endSession(id), return SessionEndResult
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /sessions/:id/recap
// Returns the session recap Markdown document.
sessionsRouter.get('/:id/recap', (req, res) => {
  void req.params['id'];
  // TODO: Return recap_markdown as text/markdown
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /sessions/:id/writeup
// Returns the raw SessionWriteup JSON.
sessionsRouter.get('/:id/writeup', (req, res) => {
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /sessions/:id/rolls
// Returns dice rolls for the session.
sessionsRouter.get('/:id/rolls', (req, res) => {
  void req.params['id'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});
