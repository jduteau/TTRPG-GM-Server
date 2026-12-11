import * as fs from 'fs';
import * as path from 'path';
import {
  IndexedPage,
  PageMap,
  SessionBriefing,
  SessionBriefingInput,
  WikiIndexStats,
  WikiPage,
  WikiQueryInput,
  WikiQueryOutput,
} from '../types';
import { parsePage } from './wiki-parser';
import { filterPages, resolveLinks } from './link-resolver';
import { syncFromGitHub } from './github-sync';

/**
 * In-memory wiki index for a single campaign vault.
 *
 * Spec §6.1: entire wiki held in a single in-memory PageMap.
 * Alias keys are registered as additional map entries pointing to the same IndexedPage.
 * All search operations iterate the map — no SQLite FTS.
 *
 * Spec §6.5: startup triggers full build. Reindex is atomic (build new map, swap).
 */
export interface WikiIndexGitHubOptions {
  githubRepo: string;
  githubBranch?: string;
}

export class WikiIndex {
  private pageMap: PageMap = new Map();
  private readonly vaultPath: string;
  private readonly excludePatterns: string[];
  private readonly github: WikiIndexGitHubOptions | null;
  private lastIndexed: Date | null = null;

  /** The repository and branch this index syncs from (null for a local vault). */
  get source(): WikiIndexGitHubOptions | null {
    return this.github;
  }

  constructor(
    vaultPath: string,
    excludePatterns: string[] = [],
    github: WikiIndexGitHubOptions | null = null,
  ) {
    this.vaultPath = vaultPath;
    this.excludePatterns = excludePatterns;
    this.github = github;
  }

  /**
   * Scans the vault and rebuilds the in-memory page map atomically.
   * Called at startup and on POST /campaigns/{id}/wiki/reindex.
   */
  rebuild(): WikiIndexStats {
    // TODO: Implement full rebuild:
    // 1. Walk vaultPath recursively, find all .md files
    // 2. Apply excludePatterns (glob matching)
    // 3. For each file: parsePage() → IndexedPage
    // 4. Register page by normalised title (lowercase, trimmed)
    // 5. Register each alias as additional map entry → same IndexedPage
    // 6. Atomic swap: newMap → this.pageMap
    // 7. Log parse errors per file, continue (spec §15 Wiki Index resilience)
    //
    // Sync from GitHub if configured
    if (this.github) {
      syncFromGitHub(this.github.githubRepo, this.vaultPath, this.github.githubBranch);
    }

    // Stub: scan for .md files and parse them if vault exists
    const newMap: PageMap = new Map();

    if (!fs.existsSync(this.vaultPath)) {
      console.warn(`[WikiIndex] Vault path not found: ${this.vaultPath}`);
      this.pageMap = newMap;
      this.lastIndexed = new Date();
      return this.getStats();
    }

    const files = this.walkVault(this.vaultPath);
    for (const filePath of files) {
      try {
        const page = parsePage(filePath, this.vaultPath);
        const key = page.title.toLowerCase().trim();
        newMap.set(key, page);
        for (const alias of page.aliases) {
          newMap.set(alias.toLowerCase().trim(), page);
        }
        // Vault-path key, so path-style links such as [[Wiki/PCs/Thomas]] resolve too.
        // Titles and aliases win if a path ever collides with one.
        const pathKey = page.path.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase().trim();
        if (!newMap.has(pathKey)) newMap.set(pathKey, page);
      } catch (err) {
        console.error(`[WikiIndex] Failed to parse ${filePath}:`, err);
      }
    }

    // Atomic swap
    this.pageMap = newMap;
    this.lastIndexed = new Date();
    return this.getStats();
  }

  /**
   * Executes a wiki query and returns matching pages with link expansion.
   * Implements all filter dimensions and AND logic from spec §6.4.
   */
  query(input: WikiQueryInput, npcAllowedPaths?: Set<string>): WikiQueryOutput {
    // TODO: Replace stub with full filter + link resolution pipeline:
    // 1. filterPages(input, this.pageMap) → matching IndexedPages
    // 2. resolveLinks(matches, this.pageMap, depth, maxPages, npcAllowedPaths)
    // 3. Apply truncation and return WikiQueryOutput

    const depth = Math.min(input.linkDepth ?? 1, 2);
    const maxPages = input.maxPages ?? 5;

    const matches = filterPages(input, this.pageMap, npcAllowedPaths);
    const pages = resolveLinks(matches, this.pageMap, depth, maxPages, npcAllowedPaths);

    return {
      pages,
      truncated: matches.length > maxPages,
      totalMatches: matches.length,
    };
  }

  /**
   * Assembles the session briefing deterministically — no LLM call.
   * Called by the Session Coordinator before the GM Agent is instantiated.
   * Spec §6.0.
   */
  sessionBriefing(input: SessionBriefingInput): SessionBriefing {
    const allRawPages: WikiPage[] = [];

    // ── 1. Load state page ──────────────────────────────────────────────────
    const stateKey = input.statePagePath.toLowerCase().trim();
    // Try by path too — pageMap keys are title-based, so also try path lookup
    let statePage: IndexedPage | null = null;
    for (const page of this.pageMap.values()) {
      if (
        page.path.toLowerCase() === stateKey ||
        page.path.toLowerCase() === `${stateKey}.md` ||
        page.title.toLowerCase() === stateKey
      ) {
        statePage = page;
        break;
      }
    }
    // Also try direct title key
    if (!statePage) {
      const titleKey = stateKey.split('/').pop() ?? stateKey;
      statePage = this.pageMap.get(titleKey) ?? null;
    }

    if (!statePage) {
      console.error(
        `[WikiIndex] sessionBriefing: state page not found at "${input.statePagePath}"`,
      );
      return {
        currentLocation: null,
        situation: `[Warning: state page not found at ${input.statePagePath} — operator must create it]`,
        activeThreads: [],
        lastSessionPage: null,
        partyMembers: [],
        suggestedPrewarms: [],
        rawPages: [],
      };
    }

    const stateWikiPage = this.toWikiPageResolved(statePage);
    allRawPages.push(stateWikiPage);

    // ── Collect links on state page ─────────────────────────────────────────
    // Links in outboundLinks are normalised lowercase titles
    const stateLinks = statePage.outboundLinks;

    // ── 2. PC pages ─────────────────────────────────────────────────────────
    const partyMembers: import('../types').PcSnapshot[] = [];
    for (const linkTitle of stateLinks) {
      const linked = this.pageMap.get(linkTitle);
      if (!linked || linked.entityType !== 'pc') continue;

      if (linked) {
        const fields: Record<string, unknown> = { ...linked.frontmatter };
        partyMembers.push({
          name: linked.title,
          wikiPath: linked.path,
          fields,
        });
        allRawPages.push(this.toWikiPageResolved(linked));
      } else {
        console.warn(
          `[WikiIndex] sessionBriefing: PC page not found for link "${linkTitle}"`,
        );
        partyMembers.push({
          name: linkTitle,
          wikiPath: linkTitle,
          fields: {},
        });
      }
    }

    // ── 3. Active thread pages ───────────────────────────────────────────────
    const activeThreads: WikiPage[] = [];
    for (const linkTitle of stateLinks) {
      const linked = this.pageMap.get(linkTitle);
      if (!linked) continue;
      // Threads are conspiracy or quest pages (domain: conspiracy or pageType: project/knowledge)
      if (
        linked.domain === 'conspiracy' ||
        linked.pageType === 'project' ||
        (linked.pageType === 'knowledge' && linked.domain !== 'state')
      ) {
        const wp = this.toWikiPageResolved(linked);
        activeThreads.push(wp);
        allRawPages.push(wp);
      }
    }

    // ── 4. Last session page ─────────────────────────────────────────────────
    let lastSessionPage: WikiPage | null = null;
    for (const linkTitle of stateLinks) {
      const linked = this.pageMap.get(linkTitle);
      if (!linked) continue;
      if (linked.namespace?.toLowerCase().includes('session')) {
        lastSessionPage = this.toWikiPageResolved(linked);
        allRawPages.push(lastSessionPage);
        break;
      }
    }

    // ── 5. Current location + suggestedPrewarms ──────────────────────────────
    let currentLocation: WikiPage | null = null;
    const suggestedPrewarms: string[] = [];

    // Location field from state page frontmatter
    const locationLink =
      typeof statePage.frontmatter['location'] === 'string'
        ? statePage.frontmatter['location']
        : null;

    const locationKey = locationLink?.toLowerCase().trim() ?? null;
    const locationPage = locationKey ? (this.pageMap.get(locationKey) ?? null) : null;

    if (locationPage) {
      currentLocation = this.toWikiPageResolved(locationPage);
      allRawPages.push(currentLocation);
      // Collect NPC names from location's outbound links
      for (const ll of locationPage.outboundLinks) {
        const linked = this.pageMap.get(ll);
        if (linked?.entityType === 'npc') {
          suggestedPrewarms.push(linked.title);
        }
      }
    } else {
      // Try to find location from state page outbound links
      for (const linkTitle of stateLinks) {
        const linked = this.pageMap.get(linkTitle);
        if (linked?.entityType === 'location') {
          currentLocation = this.toWikiPageResolved(linked);
          allRawPages.push(currentLocation);
          for (const ll of linked.outboundLinks) {
            const npc = this.pageMap.get(ll);
            if (npc?.entityType === 'npc') {
              suggestedPrewarms.push(npc.title);
            }
          }
          break;
        }
      }
      if (!currentLocation && locationLink) {
        console.warn(
          `[WikiIndex] sessionBriefing: location page not found for "${locationLink}"`,
        );
        // Return stub WikiPage with just the title
        currentLocation = {
          title: locationLink,
          path: locationLink,
          frontmatter: {},
          content: '',
          gmOnly: false,
          lastModified: new Date().toISOString(),
        };
      }
    }

    // Extract situation from state page frontmatter or first non-empty body line
    const situation =
      typeof statePage.frontmatter['situation'] === 'string'
        ? statePage.frontmatter['situation']
        : (statePage.body.split('\n').find((l) => l.trim().length > 0) ?? '');

    return {
      currentLocation,
      situation,
      activeThreads,
      lastSessionPage,
      partyMembers,
      stateFields: { ...statePage.frontmatter },
      suggestedPrewarms,
      rawPages: allRawPages,
    };
  }

  /** Converts an IndexedPage to WikiPage, resolving linked pages as empty arrays. */
  private toWikiPageResolved(page: IndexedPage): WikiPage {
    return {
      title: page.title,
      path: page.path,
      frontmatter: page.frontmatter,
      content: page.body,
      gmOnly: page.gmOnly,
      lastModified: new Date(page.lastModified).toISOString(),
    };
  }

  /**
   * Returns current index statistics.
   */
  getStats(): WikiIndexStats {
    // Count unique pages (deduplicate aliases)
    const uniquePaths = new Set<string>();
    for (const page of this.pageMap.values()) {
      uniquePaths.add(page.path);
    }

    return {
      pageCount: uniquePaths.size,
      lastIndexed: this.lastIndexed?.toISOString() ?? 'never',
      vaultPath: this.vaultPath,
      ...(this.github ? { branch: this.github.githubBranch ?? 'master' } : {}),
    };
  }

  /**
   * Returns a page by its normalised title, or null if not found.
   */
  getPage(title: string): IndexedPage | null {
    return this.pageMap.get(title.toLowerCase().trim()) ?? null;
  }

  /**
   * Returns a page by vault-relative path (with or without ".md"), or null.
   */
  getPageByPath(pagePath: string): IndexedPage | null {
    const wanted = pagePath.toLowerCase().replace(/\.md$/, '');
    for (const page of this.pageMap.values()) {
      if (page.path.toLowerCase().replace(/\.md$/, '') === wanted) return page;
    }
    return null;
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private walkVault(dir: string): string[] {
    const results: string[] = [];

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(this.vaultPath, fullPath).replace(/\\/g, '/');

      if (this.isExcluded(relativePath)) continue;

      if (entry.isDirectory()) {
        results.push(...this.walkVault(fullPath));
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(fullPath);
      }
    }

    return results;
  }

  private isExcluded(relativePath: string): boolean {
    // Simple prefix and suffix matching for common patterns.
    // TODO: Replace with proper glob matching (e.g. micromatch) for full pattern support.
    for (const pattern of this.excludePatterns) {
      if (pattern.endsWith('/**')) {
        const prefix = pattern.slice(0, -3);
        if (relativePath.startsWith(prefix)) return true;
      } else if (pattern.startsWith('*.')) {
        const ext = pattern.slice(1);
        if (relativePath.endsWith(ext)) return true;
      } else if (relativePath === pattern) {
        return true;
      }
    }
    return false;
  }
}
