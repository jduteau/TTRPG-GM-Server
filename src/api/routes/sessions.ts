import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';

import { coordinator, sessionRepo } from '../container';
import { createHttpError } from '../middleware/error-handler';
import { getDb } from '../../persistence/database';
import { DiceRollRecord, RollSummary, TurnRecord } from '../../types';
import { logger } from '../../logger';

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

// POST /sessions  →  text/event-stream (SSE)
//
// Events emitted during session start:
//   event: segment   data: TurnSegment (roll or text from the opening GM narrative)
//   event: done      data: { sessionId, sessionNumber, wikiStats }
//   event: error     data: { error: string }  (only if an error occurs after headers are sent)
//
// Using SSE prevents nginx proxy_read_timeout from firing during the rules summary
// generation, NPC pre-warming, and opening LLM call.
sessionsRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  // Validate input before opening the SSE stream so we can still return a normal 4xx.
  let body: { campaignId: string; sessionInstructions?: string };
  try {
    body = StartSessionSchema.parse(req.body);
  } catch (err) {
    return next(err);
  }

  // Open the SSE stream.
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Prevent nginx from buffering SSE
  res.flushHeaders();

  // Escape all non-ASCII characters as \uXXXX so the SSE stream is pure ASCII.
  const safeJson = (data: unknown): string =>
    JSON.stringify(data).replace(/[\u0080-\uFFFF]/g, (ch) =>
      '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
    );

  const writeEvent = (event: string, data: unknown): void => {
    res.write(`event: ${event}\ndata: ${safeJson(data)}\n\n`);
  };

  let deltaCount = 0;
  let segmentCount = 0;

  const writeSegment = (segment: import('../../types').TurnSegment): void => {
    if (segment.type === 'text_delta') {
      deltaCount++;
      if (deltaCount % 20 === 1) {
        logger.debug(`[SSE] start text_delta #${deltaCount} campaignId=${body.campaignId} sample="${segment.content.slice(0, 30).replace(/\n/g, '\\n')}"`);
      }
    } else {
      segmentCount++;
      if (segment.type === 'text') {
        logger.info(`[SSE] start text campaignId=${body.campaignId} length=${segment.content.length} after=${deltaCount} deltas`);
        deltaCount = 0;
      } else if (segment.type === 'roll') {
        logger.info(`[SSE] start roll campaignId=${body.campaignId} expression=${segment.expression} total=${segment.total}`);
      }
    }
    writeEvent('segment', segment);
  };

  // Heartbeat to prevent nginx proxy_read_timeout during long LLM/NPC pre-warm calls.
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 20_000);

  try {
    const result = await coordinator.startSession(body.campaignId, body.sessionInstructions, writeSegment);
    logger.info(`[SSE] start done campaignId=${body.campaignId} sessionId=${result.sessionId} totalSegments=${segmentCount}`);
    writeEvent('done', { sessionId: result.sessionId, sessionNumber: result.sessionNumber, wikiStats: result.wikiStats });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    logger.error(`[SSE] start error campaignId=${body.campaignId}: ${message}`, err);
    writeEvent('error', { error: message });
  } finally {
    clearInterval(heartbeat);
    res.end();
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

// POST /sessions/:id/turns  →  text/event-stream (SSE)
//
// Events emitted during the turn:
//   event: segment   data: TurnSegment (roll or text)
//   event: done      data: { turnId, sessionId, turnNumber }
//   event: error     data: { error: string }  (only if an error occurs after headers are sent)
//
// Using SSE keeps the nginx proxy_read_timeout from firing on long turns (NPC sub-agents etc.)
// because each segment write resets the read-timeout window.
sessionsRouter.post('/:id/turns', async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  // Validate input before opening the SSE stream so we can still return a normal 4xx.
  let body: { input: string };
  try {
    body = SubmitTurnSchema.parse(req.body);
  } catch (err) {
    return next(err);
  }

  const id = req.params.id;

  // Open the SSE stream.
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Prevent nginx from buffering SSE
  res.flushHeaders();

  // Escape all non-ASCII characters as \uXXXX so the SSE stream is pure ASCII.
  // This prevents UTF-8 multi-byte sequences (CJK etc.) from being split across
  // chunk boundaries and decoded incorrectly by the client.
  const safeJson = (data: unknown): string =>
    JSON.stringify(data).replace(/[\u0080-\uFFFF]/g, (ch) =>
      '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
    );

  const writeEvent = (event: string, data: unknown): void => {
    res.write(`event: ${event}\ndata: ${safeJson(data)}\n\n`);
  };

  let deltaCount = 0;
  let segmentCount = 0;

  const writeSegment = (segment: import('../../types').TurnSegment): void => {
    if (segment.type === 'text_delta') {
      deltaCount++;
      // Log every 20th delta to avoid flooding logs
      if (deltaCount % 20 === 1) {
        logger.debug(`[SSE] text_delta #${deltaCount} sessionId=${id} sample="${segment.content.slice(0, 30).replace(/\n/g, '\\n')}"`);
      }
    } else {
      segmentCount++;
      if (segment.type === 'text') {
        logger.info(`[SSE] text sessionId=${id} length=${segment.content.length} after=${deltaCount} deltas`);
        deltaCount = 0;
      } else if (segment.type === 'roll') {
        logger.info(`[SSE] roll sessionId=${id} expression=${segment.expression} total=${segment.total}`);
      }
    }
    writeEvent('segment', segment);
  };

  // Send an SSE comment (": heartbeat") every 20 seconds to keep the nginx
  // proxy_read_timeout from firing during long LLM calls with no intermediate segments.
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 20_000);

  try {
    const meta = await coordinator.submitTurn(id, body.input, writeSegment);
    logger.info(`[SSE] done sessionId=${id} turnNumber=${meta.turnNumber} totalSegments=${segmentCount}`);
    writeEvent('done', meta);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    writeEvent('error', { error: message });
  } finally {
    clearInterval(heartbeat);
    res.end();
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
