import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';

import { coordinator, sessionRepo } from '../container';
import { createHttpError } from '../middleware/error-handler';
import { getDb } from '../../persistence/database';
import { DiceRollRecord, RollSummary, TurnRecord } from '../../types';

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
sessionsRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = StartSessionSchema.parse(req.body);
    const result = await coordinator.startSession(body.campaignId, body.sessionInstructions);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

// GET /sessions/:id
sessionsRouter.get('/:id', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const session = sessionRepo.getById(req.params.id);
    if (!session) return next(createHttpError(404, 'Session not found', 'SESSION_NOT_FOUND'));
    res.json(session);
  } catch (err) {
    next(err);
  }
});

// GET /sessions/:id/transcript
sessionsRouter.get('/:id/transcript', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const session = sessionRepo.getById(id);
    if (!session) return next(createHttpError(404, 'Session not found', 'SESSION_NOT_FOUND'));

    const db = getDb('__global__');
    const rows = db
      .prepare(
        `SELECT id, session_id, turn_number, player_input, gm_output, created_at
         FROM turns WHERE session_id = ? ORDER BY turn_number`,
      )
      .all(id) as Array<{
      id: string;
      session_id: string;
      turn_number: number;
      player_input: string | null;
      gm_output: string;
      created_at: string;
    }>;

    const rollRows = db
      .prepare(
        `SELECT turn_id, expression, rolls_json, modifier, total, reason
         FROM dice_rolls WHERE session_id = ? AND secret = 0 AND turn_id IS NOT NULL ORDER BY created_at`,
      )
      .all(id) as Array<{ turn_id: string; expression: string; rolls_json: string; modifier: number; total: number; reason: string | null }>;

    const rollsByTurn = new Map<string, RollSummary[]>();
    for (const r of rollRows) {
      const list = rollsByTurn.get(r.turn_id) ?? [];
      list.push({ expression: r.expression, rolls: JSON.parse(r.rolls_json) as number[], modifier: r.modifier, total: r.total, reason: r.reason ?? undefined });
      rollsByTurn.set(r.turn_id, list);
    }

    const transcript: TurnRecord[] = rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      turnNumber: r.turn_number,
      playerInput: r.player_input,
      gmOutput: r.gm_output,
      rolls: rollsByTurn.get(r.id) ?? [],
      createdAt: r.created_at,
    }));
    res.json(transcript);
  } catch (err) {
    next(err);
  }
});

// POST /sessions/:id/resume
sessionsRouter.post('/:id/resume', async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const result = await coordinator.resumeSession(id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /sessions/:id/turns
sessionsRouter.post('/:id/turns', async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const body = SubmitTurnSchema.parse(req.body);
    const result = await coordinator.submitTurn(id, body.input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /sessions/:id/end
sessionsRouter.post('/:id/end', async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const result = await coordinator.endSession(id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /sessions/:id/recap  — text/markdown
sessionsRouter.get('/:id/recap', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const session = sessionRepo.getById(req.params.id);
    if (!session) return next(createHttpError(404, 'Session not found', 'SESSION_NOT_FOUND'));
    if (!session.recapMarkdown) {
      return next(createHttpError(404, 'Recap not yet generated', 'RECAP_NOT_FOUND'));
    }
    res.type('text/markdown').send(session.recapMarkdown);
  } catch (err) {
    next(err);
  }
});

// GET /sessions/:id/writeup
sessionsRouter.get('/:id/writeup', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const session = sessionRepo.getById(req.params.id);
    if (!session) return next(createHttpError(404, 'Session not found', 'SESSION_NOT_FOUND'));
    if (!session.writeupJson) {
      return next(createHttpError(404, 'Writeup not yet generated', 'WRITEUP_NOT_FOUND'));
    }
    res.json(JSON.parse(session.writeupJson));
  } catch (err) {
    next(err);
  }
});

// GET /sessions/:id/rolls
sessionsRouter.get('/:id/rolls', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const session = sessionRepo.getById(id);
    if (!session) return next(createHttpError(404, 'Session not found', 'SESSION_NOT_FOUND'));

    const db = getDb('__global__');
    const rows = db
      .prepare(
        `SELECT id, session_id, turn_id, agent_id, expression, rolls_json, modifier, total, reason, secret, created_at
         FROM dice_rolls WHERE session_id = ? ORDER BY created_at`,
      )
      .all(id) as Array<{
      id: string;
      session_id: string;
      turn_id: string | null;
      agent_id: string;
      expression: string;
      rolls_json: string;
      modifier: number;
      total: number;
      reason: string | null;
      secret: number;
      created_at: string;
    }>;

    const rolls: DiceRollRecord[] = rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      turnId: r.turn_id,
      agentId: r.agent_id,
      expression: r.expression,
      rollsJson: r.rolls_json,
      modifier: r.modifier,
      total: r.total,
      reason: r.reason,
      secret: Boolean(r.secret),
      createdAt: r.created_at,
    }));
    res.json(rolls);
  } catch (err) {
    next(err);
  }
});
