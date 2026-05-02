import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { LLMProvider, QueryRulesInput, QueryRulesOutput } from '../types';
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

/**
 * Rules Agent — advisory-only rules arbiter.
 *
 * Spec §5.3:
 * - Instantiated once per campaign.
 * - Loads rules .md files from data/campaigns/{campaignId}/rules/
 * - If estimated tokens < rulesContextLimit (default 80,000): full text in system prompt.
 * - If over: TODO chunk + embed + in-memory vector index (vectra / chromadb).
 * - Returns ruling: "found" | "ambiguous" | "gap" — never overrides GM decisions.
 * - Session-start summary: cached on disk keyed by SHA-256 of rules content; regenerated
 *   only when rules files change or summaryWordLimit changes.
 */
export class RulesAgent extends BaseAgent {
  private readonly rulesDir: string;
  private readonly rulesText: string;
  private readonly summaryWordLimit: number;

  constructor(provider: LLMProvider, rulesDir: string, options: RulesAgentOptions) {
    const rulesText = RulesAgent.loadRulesText(rulesDir);
    const systemPrompt = RulesAgent.buildSystemPrompt(rulesText, options);

    super(provider, systemPrompt, [], {
      maxTokens: options.maxTokens ?? 2048,
      temperature: 0.2,
    });

    this.rulesDir = rulesDir;
    this.rulesText = rulesText;
    this.summaryWordLimit = options.summaryWordLimit ?? 1500;
  }

  /**
   * Answers a rules question during play.
   * Returns a structured QueryRulesOutput.
   * Spec §4.3.
   */
  async ask(input: QueryRulesInput): Promise<QueryRulesOutput> {
    // Rules agent is stateless per query — clear history before each call.
    this.clearHistory();

    this.appendToHistory({ role: 'user', content: input.question });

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
   * keyed by SHA-256 of the rules text and the configured word limit.
   * It is only regenerated when the rules files change or summaryWordLimit changes,
   * ensuring the GM system prompt is stable across sessions (prompt-cache friendly).
   */
  async generateSessionSummary(): Promise<string> {
    const hash = crypto.createHash('sha256').update(this.rulesText).digest('hex');
    const cacheFile = path.join(this.rulesDir, '_summary_cache.json');

    if (fs.existsSync(cacheFile)) {
      try {
        const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf-8')) as {
          hash: string;
          wordLimit: number;
          summary: string;
        };
        if (cache.hash === hash && cache.wordLimit === this.summaryWordLimit) {
          logger.info('[RulesAgent] Using cached session summary.');
          return cache.summary;
        }
      } catch {
        logger.warn('[RulesAgent] Summary cache unreadable — regenerating.');
      }
    }

    // Cache miss: generate a fresh summary
    this.clearHistory();

    const prompt =
      `Summarise the key mechanics present in the loaded rules documents in at most ` +
      `${this.summaryWordLimit} words. Cover: how resolution works (what dice are rolled ` +
      `and how outcomes are determined), the core resource tracks and what depletes or fills ` +
      `them, how harm or damage is dealt and suffered, and what happens when a character is ` +
      `brought to zero health or the equivalent. Flag any areas where the documents appear ` +
      `incomplete or ambiguous.`;

    this.appendToHistory({ role: 'user', content: prompt });
    const response = await this.think([]);
    const summary = typeof response.content === 'string' ? response.content : '';

    this.clearHistory();

    try {
      fs.writeFileSync(
        cacheFile,
        JSON.stringify({ hash, wordLimit: this.summaryWordLimit, summary }),
        'utf-8',
      );
      logger.info('[RulesAgent] Session summary cached.');
    } catch (err) {
      logger.warn('[RulesAgent] Failed to write summary cache:', err);
    }

    return summary;
  }

  // ── Private helpers ──────────────────────────────────────────────────────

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
