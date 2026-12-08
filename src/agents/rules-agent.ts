import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ContentBlock, DocumentContentBlock, LLMProvider, QueryRulesInput, QueryRulesOutput } from '../types';
import { BaseAgent } from './base-agent';
import { logger } from '../logger';

export interface RulesAgentOptions {
  gameSystem: string;
  rulesInstructions?: string;
  rulesContextLimit?: number;
  maxTokens?: number;
  /** Maximum word count for the generated session summary. Default: 1500. */
  summaryWordLimit?: number;
}

/** One uploaded rules file: its display title and its Anthropic file ID. */
interface RulesFileDoc {
  title: string;
  fileId: string;
}

/**
 * Rules Agent — advisory-only rules arbiter.
 *
 * Spec §5.3:
 * - Instantiated once per campaign.
 * - Loads rules .md files from data/rules/{system}/
 * - File mode (preferred): uploads each .md to the Anthropic Files API and sends them
 *   as document blocks so the full text never occupies the context window.
 *   File IDs are cached in _file_id_cache.json keyed by SHA-256 of each file's content.
 * - Inline mode (fallback when provider.uploadFile is unavailable): embeds all rules
 *   text directly in the system prompt; truncated to rulesContextLimit tokens.
 * - Returns ruling: "found" | "ambiguous" | "gap" — never overrides GM decisions.
 * - Session-start summary: cached in _summary_cache.json keyed by content hash.
 */
export class RulesAgent extends BaseAgent {
  private readonly rulesDir: string;
  private readonly contentHash: string;
  private readonly summaryWordLimit: number;
  /**
   * Non-null in file mode: document blocks that get prepended to every LLM call
   * so the model can read the rules files via the Anthropic Files API.
   */
  private readonly fileDocs: RulesFileDoc[] | null;

  /**
   * Public constructor — used directly in tests and by `RulesAgent.create()`.
   *
   * @param fileDocuments  Pre-uploaded file metadata (file mode). When provided the
   *   rules text is NOT embedded in the system prompt. Omit for inline text mode.
   * @param contentHash    Pre-computed content hash. Required when fileDocuments is
   *   supplied (since the full text is not loaded in that case).
   */
  constructor(
    provider: LLMProvider,
    rulesDir: string,
    options: RulesAgentOptions,
    fileDocuments?: RulesFileDoc[],
    contentHash?: string,
  ) {
    let rulesText = '';
    if (!fileDocuments) {
      const raw = RulesAgent.loadRulesText(rulesDir);
      const charLimit = (options.rulesContextLimit ?? 80000) * 4;
      if (raw.length > charLimit) {
        logger.warn(
          `[RulesAgent] Rules text ~${Math.round(raw.length / 4)} tokens exceeds limit of ${options.rulesContextLimit ?? 80000} — truncating`,
        );
        const cut = raw.lastIndexOf('\n', charLimit);
        rulesText = raw.slice(0, cut > 0 ? cut : charLimit);
      } else {
        rulesText = raw;
      }
    }
    const systemPrompt = RulesAgent.buildSystemPrompt(
      fileDocuments ? '(Rules documents are provided as attached files.)' : rulesText,
      options,
    );

    super(provider, systemPrompt, [], {
      maxTokens: options.maxTokens ?? 8000,
    });

    this.rulesDir = rulesDir;
    this.fileDocs = fileDocuments ?? null;
    this.contentHash = contentHash ?? crypto.createHash('sha256').update(rulesText).digest('hex');
    this.summaryWordLimit = options.summaryWordLimit ?? 1500;
  }

  // ── Factory ──────────────────────────────────────────────────────────────

  /**
   * Preferred entry point for the coordinator.
   *
   * If the provider supports `uploadFile`, each rules .md is uploaded to the
   * Anthropic Files API (IDs cached on disk) and the instance uses file mode.
   * Otherwise falls back to the inline-text constructor.
   */
  static async create(
    provider: LLMProvider,
    rulesDir: string,
    options: RulesAgentOptions,
  ): Promise<RulesAgent> {
    if (!provider.uploadFile) {
      return new RulesAgent(provider, rulesDir, options);
    }

    try {
      const { fileDocs, contentHash } = await RulesAgent.resolveFileDocs(provider, rulesDir);
      return new RulesAgent(provider, rulesDir, options, fileDocs, contentHash);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : JSON.stringify(err);
      logger.warn(`[RulesAgent] File upload failed — falling back to inline text mode: ${errMsg}`);
      return new RulesAgent(provider, rulesDir, options);
    }
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Answers a rules question during play.
   * Returns a structured QueryRulesOutput.
   * Spec §4.3.
   */
  async ask(input: QueryRulesInput): Promise<QueryRulesOutput> {
    // Rules agent is stateless per query — clear history before each call.
    this.clearHistory();

    this.appendToHistory({ role: 'user', content: this.buildUserContent(input.question) });

    const response = await this.think([]); // no tools for rules agent
    const raw = typeof response.content === 'string' ? response.content : '';

    const parsed = RulesAgent.parseRulesResponse(raw);
    if (parsed) {
      this.clearHistory();
      return parsed;
    }

    // First attempt malformed — retry once with clarification.
    this.appendToHistory({ role: 'assistant', content: raw });
    this.appendToHistory({
      role: 'user',
      content:
        'Your response was not valid JSON. Please respond with a JSON object matching: ' +
        '{"ruling":"found"|"ambiguous"|"gap","answer":"...","ruleSection":"...","gapDescription":"..."}',
    });

    const retry = await this.think([]);
    const retryRaw = typeof retry.content === 'string' ? retry.content : '';
    const retryParsed = RulesAgent.parseRulesResponse(retryRaw);

    this.clearHistory();

    if (retryParsed) {
      return retryParsed;
    }

    logger.warn('[RulesAgent] ask(): malformed response after retry, returning gap');
    return {
      ruling: 'gap',
      answer: 'Rules agent response malformed.',
      gapDescription: `Raw response: ${retryRaw.slice(0, 200)}`,
    };
  }

  /**
   * Returns a rules summary for injection into the GM system prompt.
   * Spec §5.3 Session-start summary.
   *
   * The summary is cached in _summary_cache.json inside the rules directory,
   * keyed by SHA-256 of the rules content and the configured word limit.
   * It is only regenerated when the rules files change or summaryWordLimit changes,
   * ensuring the GM system prompt is stable across sessions (prompt-cache friendly).
   */
  async generateSessionSummary(): Promise<string> {
    const cacheFile = path.join(this.rulesDir, '_summary_cache.json');

    if (fs.existsSync(cacheFile)) {
      try {
        const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf-8')) as {
          hash: string;
          wordLimit: number;
          summary: string;
        };
        if (cache.hash === this.contentHash && cache.wordLimit === this.summaryWordLimit) {
          logger.info('[RulesAgent] Using cached session summary.');
          return cache.summary;
        }
      } catch {
        logger.warn('[RulesAgent] Summary cache unreadable — regenerating.');
      }
    }

    // Cache miss: generate a fresh summary.
    this.clearHistory();

    const prompt =
      `Summarise the key mechanics present in the loaded rules documents in at most ` +
      `${this.summaryWordLimit} words. Cover: how resolution works (what dice are rolled ` +
      `and how outcomes are determined), the core resource tracks and what depletes or fills ` +
      `them, how harm or damage is dealt and suffered, and what happens when a character is ` +
      `brought to zero health or the equivalent. Flag any areas where the documents appear ` +
      `incomplete or ambiguous.`;

    this.appendToHistory({ role: 'user', content: this.buildUserContent(prompt) });
    const response = await this.think([]);
    const summary = typeof response.content === 'string' ? response.content : '';

    this.clearHistory();

    try {
      fs.writeFileSync(
        cacheFile,
        JSON.stringify({ hash: this.contentHash, wordLimit: this.summaryWordLimit, summary }),
        'utf-8',
      );
      logger.info('[RulesAgent] Session summary cached.');
    } catch (err) {
      logger.warn('[RulesAgent] Failed to write summary cache:', err);
    }

    return summary;
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  /**
   * In file mode, wraps the text in a ContentBlock[] that prepends document
   * blocks so the model can read the rules files.
   * In inline mode, returns the text as-is (already embedded in the system prompt).
   */
  private buildUserContent(text: string): string | ContentBlock[] {
    if (!this.fileDocs || this.fileDocs.length === 0) {
      return text;
    }
    const blocks: ContentBlock[] = this.fileDocs.map(
      (d): DocumentContentBlock => ({ type: 'document', fileId: d.fileId, title: d.title }),
    );
    blocks.push({ type: 'text', content: text });
    return blocks;
  }

  /**
   * Uploads any new or changed rules .md files via the provider's Files API,
   * reads cached IDs for unchanged files, and returns the resolved list plus
   * a combined content hash for summary caching.
   *
   * Cache file: `<rulesDir>/_file_id_cache.json`
   * Format: `{ [contentHash: string]: { fileId: string; fileName: string } }`
   */
  private static async resolveFileDocs(
    provider: LLMProvider,
    rulesDir: string,
  ): Promise<{ fileDocs: RulesFileDoc[]; contentHash: string }> {
    if (!fs.existsSync(rulesDir)) {
      logger.warn(`[RulesAgent] Rules directory not found: ${rulesDir} — using empty docs`);
      return { fileDocs: [], contentHash: crypto.createHash('sha256').update('').digest('hex') };
    }

    const mdFiles = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.md'));
    if (mdFiles.length === 0) {
      logger.warn(`[RulesAgent] No .md files in: ${rulesDir}`);
      return { fileDocs: [], contentHash: crypto.createHash('sha256').update('').digest('hex') };
    }

    const cacheFile = path.join(rulesDir, '_file_id_cache.json');
    let idCache: Record<string, { fileId: string; fileName: string }> = {};
    try {
      if (fs.existsSync(cacheFile)) {
        idCache = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
      }
    } catch {
      logger.warn('[RulesAgent] File ID cache unreadable — re-uploading all files.');
    }

    const fileDocs: RulesFileDoc[] = [];
    const combinedHasher = crypto.createHash('sha256');
    let cacheUpdated = false;

    for (const fileName of mdFiles.sort()) {
      const filePath = path.join(rulesDir, fileName);
      const content = fs.readFileSync(filePath);
      const fileHash = crypto.createHash('sha256').update(content).digest('hex');
      combinedHasher.update(content);

      const cached = idCache[fileHash];
      if (cached) {
        logger.info(`[RulesAgent] Using cached file ID for "${fileName}" (hash=${fileHash.slice(0, 8)}…)`);
        fileDocs.push({ title: fileName, fileId: cached.fileId });
      } else {
        logger.info(`[RulesAgent] Uploading rules file "${fileName}" …`);
        const fileId = await provider.uploadFile!(filePath, fileName);
        idCache[fileHash] = { fileId, fileName };
        fileDocs.push({ title: fileName, fileId });
        cacheUpdated = true;
      }
    }

    if (cacheUpdated) {
      try {
        fs.writeFileSync(cacheFile, JSON.stringify(idCache, null, 2), 'utf-8');
      } catch (err) {
        logger.warn('[RulesAgent] Failed to write file ID cache:', err);
      }
    }

    return { fileDocs, contentHash: combinedHasher.digest('hex') };
  }

  private static parseRulesResponse(raw: string): QueryRulesOutput | null {
    // Extract JSON from the response (LLM sometimes wraps in markdown fences)
    const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/) ?? raw.match(/(\{[\s\S]*\})/);
    const jsonStr = match ? match[1].trim() : raw.trim();

    try {
      const parsed = JSON.parse(jsonStr) as Partial<QueryRulesOutput>;
      if (
        parsed.ruling === 'found' ||
        parsed.ruling === 'ambiguous' ||
        parsed.ruling === 'gap'
      ) {
        return {
          ruling: parsed.ruling,
          answer: parsed.answer ?? '',
          ruleSection: parsed.ruleSection,
          gapDescription: parsed.gapDescription,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private static loadRulesText(rulesDir: string): string {
    if (!fs.existsSync(rulesDir)) {
      logger.warn(`[RulesAgent] Rules directory not found: ${rulesDir}`);
      return '(No rules documents provided.)';
    }

    const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.md'));
    if (files.length === 0) {
      logger.warn(`[RulesAgent] No .md files found in: ${rulesDir}`);
      return '(No rules documents provided.)';
    }

    return files
      .sort()
      .map((f) => fs.readFileSync(path.join(rulesDir, f), 'utf-8'))
      .join('\n\n---\n\n');
  }

  private static buildSystemPrompt(rulesText: string, options: RulesAgentOptions): string {
    const templatePath = path.join(__dirname, '..', 'prompts', 'rules-base.txt');
    let template = fs.readFileSync(templatePath, 'utf-8');

    template = template
      .replace('{game_system}', options.gameSystem)
      .replace('{rules_instructions}', options.rulesInstructions ?? '')
      .replace('{rules_text}', rulesText);

    return template;
  }
}
