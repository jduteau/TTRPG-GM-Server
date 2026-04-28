import matter from 'gray-matter';
import * as fs from 'fs';
import * as path from 'path';
import { IndexedPage } from '../types';

/**
 * Parses a single Obsidian Markdown file into an IndexedPage.
 *
 * Spec §6.2 parsing rules:
 * - Title: filename without .md. Aliases registered as additional map keys.
 * - Namespace: derived from relative vault path (e.g. Wiki/NPCs/Burne.md → Wiki/NPCs)
 * - Frontmatter: YAML between ---. Extract type, entity-type, domain, gm_only, confidence, aliases.
 * - Status field resolution: npc_status / location_status / pc_status → normalised `status`
 * - Links: regex for [[target]] and [[target|display]]. Embedded images (![[...]]) ignored.
 * - Hub/schema pages: indexed, but outbound links never followed during expansion.
 */

// Matches [[Target]] and [[Target|Display Text]] but not ![[...]] (embedded images)
const WIKI_LINK_REGEX = /(?<!!)\[\[([^\]|#]+)(?:\|[^\]]+)?(?:#[^\]]+)?\]\]/g;

/**
 * Resolves entity sub-type status fields to a normalised `status` string.
 * Spec §6.2: entity sub-types use different status field names.
 */
function resolveStatus(frontmatter: Record<string, unknown>): string | null {
  const candidates = ['npc_status', 'location_status', 'pc_status', 'status'];
  for (const key of candidates) {
    const val = frontmatter[key];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return null;
}

/**
 * Extracts all outbound [[wiki links]] from body text.
 * Normalises targets to lowercase-trimmed strings.
 * Ignores embedded image links (![[...]]).
 */
export function extractLinks(body: string): string[] {
  const links: string[] = [];
  let match: RegExpExecArray | null;
  WIKI_LINK_REGEX.lastIndex = 0;
  while ((match = WIKI_LINK_REGEX.exec(body)) !== null) {
    const target = match[1]?.trim().toLowerCase();
    if (target) links.push(target);
  }
  return [...new Set(links)]; // deduplicate
}

/**
 * Derives the namespace from a relative vault path.
 * e.g. "Wiki/NPCs/Burne.md" → "Wiki/NPCs"
 */
export function deriveNamespace(relativePath: string): string {
  return path.posix.dirname(relativePath.replace(/\\/g, '/'));
}

/**
 * Parses a Markdown file at `absolutePath` into an IndexedPage.
 * `vaultRoot` is the absolute path to the vault root directory.
 */
export function parsePage(absolutePath: string, vaultRoot: string): IndexedPage {
  const raw = fs.readFileSync(absolutePath, 'utf-8');
  const { data: fm, content: body } = matter(raw);
  const frontmatter = fm as Record<string, unknown>;

  const filename = path.basename(absolutePath, '.md');
  const relativePath = path.relative(vaultRoot, absolutePath).replace(/\\/g, '/');
  const namespace = deriveNamespace(relativePath);

  // gm_only: true in frontmatter means the whole page is GM-facing
  const gmOnly = frontmatter['gm_only'] === true;

  // Aliases: array of strings from frontmatter
  const rawAliases = frontmatter['aliases'];
  const aliases: string[] = Array.isArray(rawAliases)
    ? rawAliases.filter((a): a is string => typeof a === 'string')
    : [];

  const mtime = fs.statSync(absolutePath).mtimeMs;

  return {
    title: filename,
    path: relativePath,
    namespacePath: relativePath,
    frontmatter,
    body,
    outboundLinks: extractLinks(body),
    pageType: typeof frontmatter['type'] === 'string' ? frontmatter['type'] : null,
    entityType:
      typeof frontmatter['entity-type'] === 'string' ? frontmatter['entity-type'] : null,
    domain: typeof frontmatter['domain'] === 'string' ? frontmatter['domain'] : null,
    namespace,
    status: resolveStatus(frontmatter),
    gmOnly,
    aliases,
    confidence:
      typeof frontmatter['confidence'] === 'string' ? frontmatter['confidence'] : null,
    lastModified: mtime,
  };
}
