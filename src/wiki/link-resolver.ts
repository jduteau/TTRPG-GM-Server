import { IndexedPage, PageMap, WikiPage, WikiQueryInput } from '../types';

/**
 * Relevance filter table from spec §6.3.
 * Defines which target entity/page types are allowed as link-follow targets
 * for each source page type.
 *
 * Format: sourceType → Set of allowed target types (pageType:entityType or pageType alone)
 */
const RELEVANCE_FILTER: Record<string, Set<string>> = {
  'entity:npc':      new Set(['entity:faction', 'entity:location', 'entity:pc']),
  'entity:pc':       new Set(['entity:faction', 'entity:location', 'knowledge:conspiracy']),
  'entity:location': new Set(['entity:faction', 'entity:npc', 'entity:pc']),
  'entity:faction':  new Set(['entity:location', 'entity:npc', 'knowledge:conspiracy']),
  'knowledge:conspiracy': new Set(['entity:npc', 'entity:faction', 'entity:location']),
  'knowledge:module':     new Set(['entity:location', 'entity:npc', 'entity:faction']),
  'project':         new Set(['entity:npc', 'entity:location', 'entity:faction', 'entity:pc']),
};

/** Types that are never followed as link targets regardless of source */
const NEVER_FOLLOW_TYPES = new Set(['hub', 'schema']);
/** Domains that are never followed as link targets */
const NEVER_FOLLOW_DOMAINS = new Set(['state']);

/**
 * Returns a type key for a page used to look up allowed follow targets.
 */
function pageTypeKey(page: IndexedPage): string {
  if (page.entityType) return `${page.pageType}:${page.entityType}`;
  if (page.pageType) return page.pageType;
  return '';
}

/**
 * Whether a target page is an allowed link-follow target from a given source page.
 */
function isAllowedTarget(source: IndexedPage, target: IndexedPage): boolean {
  // Never follow hub or schema pages
  if (target.pageType && NEVER_FOLLOW_TYPES.has(target.pageType)) return false;
  // Never follow state domain pages
  if (target.domain && NEVER_FOLLOW_DOMAINS.has(target.domain)) return false;

  const sourceKey = pageTypeKey(source);
  const allowedTargets = RELEVANCE_FILTER[sourceKey];
  if (!allowedTargets) return false;

  const targetKey = pageTypeKey(target);
  return allowedTargets.has(targetKey);
}

/**
 * Converts an IndexedPage to a WikiPage (without linkedPages — caller populates).
 */
function toWikiPage(page: IndexedPage): WikiPage {
  return {
    title: page.title,
    path: page.path,
    frontmatter: page.frontmatter,
    content: page.body,
    gmOnly: page.gmOnly,
    linkedPages: [],
    lastModified: new Date(page.lastModified).toISOString(),
  };
}

/**
 * Resolves linked pages for a set of seed pages up to `linkDepth` hops,
 * applying the relevance filter, page budget, and deduplication.
 *
 * Spec §6.3: depth cap max 2, default 1. linkDepth 0 = no expansion.
 * gm_only pages ARE included — agents need them; gmOnly flag signals the GM.
 *
 * @param seeds       Starting pages (already matched by query)
 * @param pageMap     Full in-memory page map
 * @param depth       Link depth (0 = no expansion)
 * @param maxPages    Total page budget including seeds
 * @param npcAllowedPaths  If set, restricts resolution to these paths (NPC scope)
 */
export function resolveLinks(
  seeds: IndexedPage[],
  pageMap: PageMap,
  depth: number,
  maxPages: number,
  npcAllowedPaths?: Set<string>
): WikiPage[] {
  // TODO: Implement full BFS link resolution with:
  // - Relevance filter table (above)
  // - Depth cap (max 2, from query input)
  // - Page budget (maxPages)
  // - Deduplication (seen set keyed by path)
  // - NPC scope enforcement: if npcAllowedPaths provided, skip pages not in the set
  // - gm_only propagation: include gm_only pages, set gmOnly flag on WikiPage
  //
  // Stub: returns seeds only, no link expansion
  const result: WikiPage[] = [];
  const seen = new Set<string>();

  for (const seed of seeds) {
    if (npcAllowedPaths && !npcAllowedPaths.has(seed.path)) continue;
    if (seen.has(seed.path)) continue;
    if (result.length >= maxPages) break;

    seen.add(seed.path);
    result.push(toWikiPage(seed));
  }

  return result;
}

/**
 * Applies query filters to the page map and returns matching IndexedPages.
 * Implements AND logic across all provided filter dimensions (spec §6.4).
 */
export function filterPages(query: WikiQueryInput, pageMap: PageMap): IndexedPage[] {
  // TODO: Implement full filter logic:
  // - pageTitle: direct map lookup with scoring (exact=100, alias=90, prefix=70, fuzzy=50)
  // - searchText: full-text scan across title and body (all terms must match)
  // - entityType, domain, pageType, namespace, tags, status: field filters
  // - AND logic across all active filters
  // - Title lookup short-circuits when found
  //
  // Stub: returns all pages
  void query;
  return [...pageMap.values()];
}
