import { NextFunction, Request, Response, Router } from 'express';

import { WikiQueryInput } from '../../types';
import { campaignRepo, coordinator, npcRepo, wikiIndexes } from '../container';
import { createHttpError } from '../middleware/error-handler';

/**
 * Wiki + NPC routes.
 * Mounted at /api/v1/campaigns/:id (with mergeParams).
 *
 * Routes:
 *   GET  /wiki/search
 *   GET  /wiki/page
 *   POST /wiki/reindex
 *   GET  /npcs
 *   GET  /npcs/:nid
 */
export const wikiRouter = Router({ mergeParams: true });

type CampaignParams = { id: string };
type NpcParams = { id: string; nid: string };

// GET /campaigns/:id/wiki/search
// Query params: q, entityType, domain, namespace, status, pageType, tags
wikiRouter.get('/wiki/search', (req: Request<CampaignParams>, res: Response, next: NextFunction) => {
  try {
    const campaignId = req.params.id;
    const campaign = campaignRepo.getById(campaignId);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

    const wikiIndex = wikiIndexes.get(campaignId);
    if (!wikiIndex) {
      return next(createHttpError(404, 'Wiki not indexed — start a session or POST /wiki/reindex first', 'WIKI_NOT_INDEXED'));
    }

    const q = req.query as Record<string, string | undefined>;
    const queryInput: WikiQueryInput = {
      ...(q['q'] ? { searchText: q['q'] } : {}),
      ...(q['entityType'] ? { entityType: q['entityType'] as WikiQueryInput['entityType'] } : {}),
      ...(q['domain'] ? { domain: q['domain'] as WikiQueryInput['domain'] } : {}),
      ...(q['namespace'] ? { namespace: q['namespace'] } : {}),
      ...(q['status'] ? { status: q['status'] } : {}),
      ...(q['pageType'] ? { pageType: q['pageType'] as WikiQueryInput['pageType'] } : {}),
      ...(q['tags'] ? { tags: q['tags'].split(',').map((t) => t.trim()) } : {}),
    };

    res.json(wikiIndex.query(queryInput));
  } catch (err) {
    next(err);
  }
});

// GET /campaigns/:id/wiki/page?title=PageTitle
wikiRouter.get('/wiki/page', (req: Request<CampaignParams>, res: Response, next: NextFunction) => {
  try {
    const campaignId = req.params.id;
    const campaign = campaignRepo.getById(campaignId);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

    const wikiIndex = wikiIndexes.get(campaignId);
    if (!wikiIndex) {
      return next(createHttpError(404, 'Wiki not indexed — start a session or POST /wiki/reindex first', 'WIKI_NOT_INDEXED'));
    }

    const title = req.query['title'] as string | undefined;
    if (!title) return next(createHttpError(400, 'Query param "title" is required', 'MISSING_PARAM'));

    const result = wikiIndex.query({ pageTitle: title });
    if (result.pages.length === 0) {
      return next(createHttpError(404, 'Page not found', 'PAGE_NOT_FOUND'));
    }
    res.json(result.pages[0]);
  } catch (err) {
    next(err);
  }
});

// POST /campaigns/:id/wiki/reindex
wikiRouter.post('/wiki/reindex', async (req: Request<CampaignParams>, res: Response, next: NextFunction) => {
  try {
    const campaignId = req.params.id;
    const campaign = campaignRepo.getById(campaignId);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

    const stats = await coordinator.reindexWiki(campaignId);
    res.json(stats);
  } catch (err) {
    next(err);
  }
});

// GET /campaigns/:id/npcs
wikiRouter.get('/npcs', (req: Request<CampaignParams>, res: Response, next: NextFunction) => {
  try {
    const campaignId = req.params.id;
    const campaign = campaignRepo.getById(campaignId);
    if (!campaign) return next(createHttpError(404, 'Campaign not found', 'CAMPAIGN_NOT_FOUND'));

    res.json(npcRepo.getByCampaign(campaignId));
  } catch (err) {
    next(err);
  }
});

// GET /campaigns/:id/npcs/:nid
wikiRouter.get('/npcs/:nid', (req: Request<NpcParams>, res: Response, next: NextFunction) => {
  try {
    const npc = npcRepo.getById(req.params.nid);
    if (!npc) return next(createHttpError(404, 'NPC not found', 'NPC_NOT_FOUND'));
    res.json(npc);
  } catch (err) {
    next(err);
  }
});
