import express from 'express';
import { authMiddleware } from './middleware/auth';
import { errorHandler } from './middleware/error-handler';
import { campaignsRouter } from './routes/campaigns';
import { sessionsRouter } from './routes/sessions';
import { wikiRouter } from './routes/wiki';
import { HealthResponse } from '../types';

const app = express();

// ── Body parsing ─────────────────────────────────────────────────────────────
app.use(express.json());

// ── Health check (no auth) ────────────────────────────────────────────────────
app.get('/api/v1/health', (_req, res) => {
  // TODO: Report active campaign count and wiki stats from coordinator/wikiIndex
  const response: HealthResponse = {
    status: 'ok',
    campaigns: 0,
    wikiStats: {},
  };
  res.json(response);
});

// ── Auth middleware — applied to all routes below ─────────────────────────────
app.use('/api/v1', authMiddleware);

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/v1/campaigns', campaignsRouter);
app.use('/api/v1/sessions', sessionsRouter);

// Wiki and NPC routes are nested under campaigns
app.use('/api/v1/campaigns/:id/wiki', wikiRouter);
app.use('/api/v1/campaigns/:id', wikiRouter);

// ── Error handler (must be last) ──────────────────────────────────────────────
app.use(errorHandler);

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = parseInt(process.env['PORT'] ?? '3000', 10);

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[TTRPG GM Server] Listening on http://localhost:${PORT}`);
    console.log(`[TTRPG GM Server] Health: http://localhost:${PORT}/api/v1/health`);
  });
}

export { app };
