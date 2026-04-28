import { Router, Request } from 'express';

/**
 * Wiki routes.
 * Base: /api/v1/campaigns/:id/wiki  and  /api/v1/campaigns/:id/npcs
 * Spec §11 Endpoints — Wiki.
 *
 * Note: These routes are nested under the campaigns router via mergeParams.
 */
export const wikiRouter = Router({ mergeParams: true });

type CampaignParams = { id: string };
type NpcParams = { id: string; nid: string };

// GET /campaigns/:id/wiki/search
// Query params: q, entityType, domain, namespace, status, pageType, tags
wikiRouter.get('/search', (req: Request<CampaignParams>, res) => {
  // TODO: Build WikiQueryInput from query params, call wikiIndex.query(), return WikiQueryOutput
  void req.params.id;
  void req.query;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /campaigns/:id/wiki/page
// Query param: title
wikiRouter.get('/page', (req: Request<CampaignParams>, res) => {
  void req.params.id;
  void req.query['title'];
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// POST /campaigns/:id/wiki/reindex
wikiRouter.post('/reindex', (req: Request<CampaignParams>, res) => {
  // TODO: Call coordinator.reindexWiki(id), return WikiIndexStats
  void req.params.id;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /campaigns/:id/npcs
wikiRouter.get('/npcs', (req: Request<CampaignParams>, res) => {
  void req.params.id;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});

// GET /campaigns/:id/npcs/:nid
wikiRouter.get('/npcs/:nid', (req: Request<NpcParams>, res) => {
  void req.params.id;
  void req.params.nid;
  res.status(501).json({ error: 'Not implemented', code: 'NOT_IMPLEMENTED' });
});
