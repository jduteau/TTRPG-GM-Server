import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import express, { NextFunction, Request, Response } from 'express';
import { authMiddleware } from './middleware/auth';
import { errorHandler } from './middleware/error-handler';
import { campaignsRouter, loadRulesDefaults } from './routes/campaigns';
import { sessionsRouter } from './routes/sessions';
import { settingsRouter } from './routes/settings';
import { wikiRouter } from './routes/wiki';
import { HealthResponse } from '../types';
import { campaignRepo, wikiIndexes } from './container';
import { logger } from '../logger';
import { closeAll } from '../persistence/database';

const app = express();

// ── Body parsing ─────────────────────────────────────────────────────────────
app.use(express.json());

// ── HTTP request/response logging ─────────────────────────────────────────────
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  logger.info(`[HTTP] → ${req.method} ${req.path}`);
  res.on('finish', () => {
    const ms = Date.now() - start;
    logger.info(`[HTTP] ← ${res.statusCode} ${req.method} ${req.path} (${ms}ms)`);
  });
  next();
});

// ── Health check (no auth) ────────────────────────────────────────────────────
app.get('/api/v1/health', (_req, res) => {
  const allCampaigns = campaignRepo.list();
  const stats: Record<string, import('../types').WikiIndexStats> = {};
  for (const [campaignId, index] of wikiIndexes.entries()) {
    stats[campaignId] = index.getStats();
  }
  const response: HealthResponse = {
    status: 'ok',
    campaigns: allCampaigns.length,
    wikiStats: stats,
  };
  res.json(response);
});

// ── Auth middleware — applied to all routes below ─────────────────────────────
app.use('/api/v1', authMiddleware);

// ── Rules systems ─────────────────────────────────────────────────────────────
// GET /api/v1/rules-systems
// Lists rule system slugs available on disk under data/rules/, including any
// default templates defined in _defaults.yaml for each system.
app.get('/api/v1/rules-systems', (_req, res) => {
  const rulesDir = path.join(process.cwd(), 'data', 'rules');
  const systems: { slug: string; fileCount: number; defaults: import('./routes/campaigns').RulesDefaults }[] = [];
  if (fs.existsSync(rulesDir)) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const dirPath = path.join(rulesDir, entry.name);
        const files = fs.readdirSync(dirPath).filter((f) => f.endsWith('.md'));
        systems.push({ slug: entry.name, fileCount: files.length, defaults: loadRulesDefaults(dirPath) });
      }
    }
  }
  res.json({ systems });
});

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/v1/campaigns', campaignsRouter);
app.use('/api/v1/sessions', sessionsRouter);
app.use('/api/v1/settings', settingsRouter);

// Wiki and NPC routes are nested under campaigns (mergeParams handles :id)
app.use('/api/v1/campaigns/:id', wikiRouter);

// ── Error handler (must be last) ──────────────────────────────────────────────
app.use(errorHandler);

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = parseInt(process.env['PORT'] ?? '3000', 10);

if (require.main === module) {
  const server = app.listen(PORT, () => {
    logger.info(`[TTRPG GM Server] Listening on http://localhost:${PORT}`);
    logger.info(`[TTRPG GM Server] Health: http://localhost:${PORT}/api/v1/health`);
  });

  const shutdown = (signal: string) => {
    logger.info(`[TTRPG GM Server] ${signal} received — shutting down`);
    server.close(() => {
      closeAll();
      logger.info('[TTRPG GM Server] Database closed, exiting');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

export { app };
