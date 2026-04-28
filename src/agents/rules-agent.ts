import * as fs from 'fs';
import * as path from 'path';
import { LLMProvider, QueryRulesInput, QueryRulesOutput } from '../types';
import { BaseAgent } from './base-agent';

export interface RulesAgentOptions {
  gameSystem: string;
  rulesInstructions?: string;
  rulesContextLimit?: number;
  maxTokens?: number;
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
 * - Session-start summary: max 800 words, most common mechanics + completeness flag.
 */
export class RulesAgent extends BaseAgent {
  private readonly gameSystem: string;
  private readonly rulesText: string;

  constructor(provider: LLMProvider, rulesDir: string, options: RulesAgentOptions) {
    const rulesText = RulesAgent.loadRulesText(rulesDir);
    const systemPrompt = RulesAgent.buildSystemPrompt(rulesText, options);

    super(provider, systemPrompt, [], {
      maxTokens: options.maxTokens ?? 2048,
      temperature: 0.2,
    });

    this.gameSystem = options.gameSystem;
    this.rulesText = rulesText;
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

    console.warn('[RulesAgent] ask(): malformed response after retry, returning gap');
    return {
      ruling: 'gap',
      answer: 'Rules agent response malformed.',
      gapDescription: `Raw response: ${retryRaw.slice(0, 200)}`,
    };
  }

  /**
   * Generates the session-start rules summary (max 800 words).
   * Spec §5.3 Session-start summary.
   */
  async generateSessionSummary(): Promise<string> {
    this.clearHistory();

    const prompt =
      'Provide a compact rules summary (max 800 words) covering the most commonly needed ' +
      'mechanics: initiative, attack resolution, damage, saving throws or equivalent, and what ' +
      'happens when a character reaches 0 HP. Flag any areas where the loaded rules documents ' +
      'appear incomplete.';

    this.appendToHistory({ role: 'user', content: prompt });
    const response = await this.think([]);
    const summary = typeof response.content === 'string' ? response.content : '';

    this.clearHistory();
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
      console.warn(`[RulesAgent] Rules directory not found: ${rulesDir}`);
      return '(No rules documents provided.)';
    }

    const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.md'));
    if (files.length === 0) {
      console.warn(`[RulesAgent] No .md files found in: ${rulesDir}`);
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
