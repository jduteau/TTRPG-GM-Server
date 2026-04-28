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
    // TODO: Implement rules query:
    // 1. Append the question as a user message to history
    // 2. Call think() with no tools
    // 3. Parse the LLM response into QueryRulesOutput
    // 4. Handle malformed response (default to ruling: "gap")
    // 5. Clear history after each query (rules agent is stateless per query)
    void input;
    throw new Error('RulesAgent.ask not implemented');
  }

  /**
   * Generates the session-start rules summary (max 800 words).
   * Spec §5.3 Session-start summary.
   */
  async generateSessionSummary(): Promise<string> {
    // TODO: Send the session-start summary prompt to the LLM and return the response text.
    // Prompt: "Provide a compact rules summary (max 800 words) covering the most commonly
    // needed mechanics: initiative, attack resolution, damage, saving throws or equivalent,
    // and what happens when a character reaches 0 HP. Flag any areas where the loaded rules
    // documents appear incomplete."
    throw new Error('RulesAgent.generateSessionSummary not implemented');
  }

  // ── Private helpers ──────────────────────────────────────────────────────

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
