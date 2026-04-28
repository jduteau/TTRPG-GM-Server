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

/**
 * In-memory wiki index for a single campaign vault.
 *
 * Spec §6.1: entire wiki held in a single in-memory PageMap.
 * Alias keys are registered as additional map entries pointing to the same IndexedPage.
 * All search operations iterate the map — no SQLite FTS.
 *
 * Spec §6.5: startup triggers full build. Reindex is atomic (build new map, swap).
 */
export class WikiIndex {
  private pageMap: PageMap = new Map();
  private readonly vaultPath: string;
  private readonly excludePatterns: string[];
  private lastIndexed: Date | null = null;

  constructor(vaultPath: string, excludePatterns: string[] = []) {
    this.vaultPath = vaultPath;
    this.excludePatterns = excludePatterns;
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

    const matches = filterPages(input, this.pageMap);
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
    // TODO: Implement full retrieval sequence:
    // 1. Load state page (input.statePagePath)
    // 2. For each PC linked from state page: load PC page, extract pcStatFields
    // 3. For each active thread linked from state page: load conspiracy/quest page
    // 4. Load last session page linked from state page
    // 5. Load current location page; collect linked NPCs as suggestedPrewarms
    // 6. Handle all failure modes from spec §6.0 table (never throw)
    void input;
    return {
      currentLocation: null,
      situation: '',
      activeThreads: [],
      lastSessionPage: null,
      partyMembers: [],
      suggestedPrewarms: [],
      rawPages: [],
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
    };
  }

  /**
   * Returns a page by its normalised title, or null if not found.
   */
  getPage(title: string): IndexedPage | null {
    return this.pageMap.get(title.toLowerCase().trim()) ?? null;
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
