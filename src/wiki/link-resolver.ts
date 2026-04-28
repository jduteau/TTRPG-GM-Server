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
  const result: WikiPage[] = [];
  const seen = new Set<string>(); // keyed by path

  // Build a path → IndexedPage lookup for fast resolution
  const pathMap = new Map<string, IndexedPage>();
  for (const page of pageMap.values()) {
    pathMap.set(page.path, page);
  }

  // Seed layer — always included (subject to npcAllowedPaths)
  const frontier: IndexedPage[] = [];
  for (const seed of seeds) {
    if (npcAllowedPaths && !npcAllowedPaths.has(seed.path)) continue;
    if (seen.has(seed.path)) continue;
    if (result.length >= maxPages) break;
    seen.add(seed.path);
    result.push(toWikiPage(seed));
    frontier.push(seed);
  }

  // BFS expansion up to `depth` hops
  const effectiveDepth = Math.min(depth, 2);
  let currentFrontier = frontier;

  for (let hop = 0; hop < effectiveDepth; hop++) {
    const nextFrontier: IndexedPage[] = [];

    for (const source of currentFrontier) {
      if (result.length >= maxPages) break;

      // Never expand hub or schema pages
      if (source.pageType && NEVER_FOLLOW_TYPES.has(source.pageType)) continue;

      for (const linkTitle of source.outboundLinks) {
        if (result.length >= maxPages) break;

        // outboundLinks are already lowercase
        const target = pageMap.get(linkTitle);
        if (!target) continue;
        if (seen.has(target.path)) continue;
        if (npcAllowedPaths && !npcAllowedPaths.has(target.path)) continue;

        // Relevance filter
        if (!isAllowedTarget(source, target)) continue;

        seen.add(target.path);
        result.push(toWikiPage(target));
        nextFrontier.push(target);
      }
    }

    currentFrontier = nextFrontier;
    if (currentFrontier.length === 0) break;
  }

  return result;
}

// ─── Levenshtein distance helper ────────────────────────────────────────────

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  // Single-row DP — O(m*n) time, O(n) space
  let row = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = i;
    for (let j = 1; j <= n; j++) {
      const next =
        a[i - 1] === b[j - 1]
          ? row[j - 1]
          : 1 + Math.min(row[j - 1], row[j], prev);
      row[j - 1] = prev;
      prev = next;
    }
    row[n] = prev;
  }
  return row[n];
}

// ─── Title lookup ────────────────────────────────────────────────────────────

interface ScoredPage {
  page: IndexedPage;
  score: number;
}

/**
 * Title-based lookup with scoring (spec §6.4):
 *   exact=100, alias=90, prefix=70, fuzzy=50+(2-dist)×10
 * Returns the best match(es) — if top-2 are within 10 points, returns both.
 */
function lookupByTitle(normalised: string, pageMap: PageMap): IndexedPage[] {
  const candidates: ScoredPage[] = [];
  const seen = new Set<string>();

  function addCandidate(page: IndexedPage, score: number) {
    if (!seen.has(page.path)) {
      seen.add(page.path);
      candidates.push({ page, score });
    }
  }

  // 1. Exact map key
  const exact = pageMap.get(normalised);
  if (exact) {
    addCandidate(exact, 100);
    // Short-circuit — exact match wins
    return [exact];
  }

  // 2. Alias key (already in pageMap with alias as key — score=90)
  // Any non-title entry pointing to a page is an alias
  for (const [key, page] of pageMap) {
    if (key === page.title.toLowerCase().trim()) continue; // title key, not alias
    if (key === normalised) {
      addCandidate(page, 90);
    }
  }
  if (candidates.length > 0) {
    return candidates.map((c) => c.page);
  }

  // 3. Prefix match — score 70
  for (const [, page] of pageMap) {
    const titleNorm = page.title.toLowerCase().trim();
    if (titleNorm.startsWith(normalised) && !seen.has(page.path)) {
      addCandidate(page, 70);
    }
  }

  // 4. Levenshtein ≤ 2 — score 50+(2-dist)×10
  for (const [, page] of pageMap) {
    if (seen.has(page.path)) continue;
    const titleNorm = page.title.toLowerCase().trim();
    const dist = levenshtein(normalised, titleNorm);
    if (dist <= 2) {
      addCandidate(page, 50 + (2 - dist) * 10);
    }
  }

  if (candidates.length === 0) return [];

  // Sort descending by score
  candidates.sort((a, b) => b.score - a.score);

  // Return both if top-2 within 10 points of each other
  if (candidates.length >= 2 && candidates[0].score - candidates[1].score <= 10) {
    return [candidates[0].page, candidates[1].page];
  }
  return [candidates[0].page];
}

// ─── Field filter helpers ─────────────────────────────────────────────────────

function matchesTags(page: IndexedPage, tags: string[]): boolean {
  const pageTags = page.frontmatter['tags'];
  if (!Array.isArray(pageTags)) return false;
  const pageTagSet = new Set((pageTags as unknown[]).map((t) => String(t).toLowerCase()));
  return tags.every((t) => pageTagSet.has(t.toLowerCase()));
}

/**
 * Applies query filters to the page map and returns matching IndexedPages.
 * Implements AND logic across all provided filter dimensions (spec §6.4).
 */
export function filterPages(
  query: WikiQueryInput,
  pageMap: PageMap,
  npcAllowedPaths?: Set<string>,
): IndexedPage[] {
  // Deduplicate page map values first (alias keys create duplicates)
  const uniquePages = new Map<string, IndexedPage>();
  for (const page of pageMap.values()) {
    uniquePages.set(page.path, page);
  }
  let candidates = [...uniquePages.values()];

  // --- Title lookup (short-circuits then applies remaining filters) -----------
  if (query.pageTitle) {
    const normalised = query.pageTitle.toLowerCase().trim();
    const titleMatches = lookupByTitle(normalised, pageMap);
    if (titleMatches.length > 0) {
      candidates = titleMatches;
    } else {
      return []; // No title match — nothing to return
    }
  }

  // --- Full-text search -------------------------------------------------------
  if (query.searchText) {
    const terms = query.searchText.toLowerCase().split(/\s+/).filter(Boolean);
    candidates = candidates.filter((p) => {
      const haystack = `${p.title.toLowerCase()} ${p.body.toLowerCase()}`;
      return terms.every((t) => haystack.includes(t));
    });
  }

  // --- Scalar field filters ---------------------------------------------------
  if (query.entityType !== undefined) {
    candidates = candidates.filter((p) => p.entityType === query.entityType);
  }
  if (query.domain !== undefined) {
    candidates = candidates.filter((p) => p.domain === query.domain);
  }
  if (query.pageType !== undefined) {
    candidates = candidates.filter((p) => p.pageType === query.pageType);
  }
  if (query.namespace !== undefined) {
    const ns = query.namespace;
    candidates = candidates.filter(
      (p) => p.namespace === ns || p.namespace.startsWith(`${ns}/`),
    );
  }
  if (query.tags && query.tags.length > 0) {
    candidates = candidates.filter((p) => matchesTags(p, query.tags!));
  }
  if (query.status !== undefined) {
    candidates = candidates.filter((p) => p.status === query.status);
  }

  // --- NPC path restriction ---------------------------------------------------
  if (npcAllowedPaths) {
    candidates = candidates.filter((p) => npcAllowedPaths.has(p.path));
  }

  return candidates;
}
