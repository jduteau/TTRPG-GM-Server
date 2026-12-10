import * as fs from 'fs';
import * as path from 'path';
import { LLMMessage, LLMProvider } from '../types';
import { BaseAgent } from './base-agent';
import { getGmTools } from '../tools/tool-registry';
import { LLMTool } from '../types';

const GM_ONLY_LEAK_REGEX = /\[GM ONLY:[^\]]*\]/g;

export interface GmAgentOptions {
  gameSystem: string;
  rulesSummary: string;
  /** Check procedures for the game system (data/rules/{system}/_procedures.txt). */
  procedures?: string;
  /** Full adventure module text (data/modules/{campaignId}/). */
  moduleText?: string;
  worldContext: string;
  campaignInstructions?: string;
  /** 'strict' for module play (wiki is canon), 'open' for improvised play. Defaults to 'open'. */
  worldCanon?: 'strict' | 'open';
  sessionInstructions?: string;
  maxToolCallsPerTurn?: number;
  maxTokens?: number;
  /** Tools from the campaign's rules module: update_party_state, lookups, system tools. */
  rulesTools?: LLMTool[];
  /** The rules module's notes on using its tools, appended to the prompt. */
  rulesToolNotes?: string;
}

/**
 * GM Agent — primary player-facing agent.
 *
 * Responsible for:
 * - Narrative prose and scene management
 * - Orchestrating tool calls (roll_dice, query_wiki, query_rules, spawn_npc, query_npc, update_scene_context)
 * - Maintaining the conversation history (sliding window managed by coordinator)
 *
 * The tool call loop is executed by the Session Coordinator, not this class.
 * This class holds the history and system prompt; think() fires a single LLM call.
 *
 * Spec §5.1.
 */
export class GmAgent extends BaseAgent {
  protected override readonly longCache = true;

  readonly maxToolCallsPerTurn: number;

  constructor(provider: LLMProvider, options: GmAgentOptions) {
    const systemPrompt = GmAgent.buildSystemPrompt(options);
    super(provider, systemPrompt, [...getGmTools(), ...(options.rulesTools ?? [])], {
      maxTokens: options.maxTokens ?? 16000,
    });
    this.maxToolCallsPerTurn = options.maxToolCallsPerTurn ?? 10;
  }

  /** The GM's full tool set. */
  get toolList(): LLMTool[] {
    return this.tools;
  }

  /**
   * Strips [GM ONLY: ...] tags from player-facing output before returning it.
   * Spec §5.1 gm_only output guard.
   * Regex: /\[GM ONLY:[^\]]*\]/g — conservative, only strips complete tags.
   */
  static sanitiseOutput(text: string): { sanitised: string; leaks: string[] } {
    const leaks: string[] = [];
    const sanitised = text.replace(GM_ONLY_LEAK_REGEX, (match) => {
      leaks.push(match);
      return '';
    });
    return { sanitised, leaks };
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private static moduleSection(moduleText?: string): string {
    if (!moduleText) return '';
    return [
      '## Adventure Modules',
      'The published text of the modules in this campaign. It is GM-only: never reveal',
      'what the party has not discovered. Run areas, inhabitants and treasure from it,',
      'including details the wiki leaves out. Where the wiki differs from it (what has',
      'happened in play, placement in this world, or game statistics), the wiki wins.',
      'The text may contain scanning errors; check an odd-looking number against the wiki.',
      '',
      moduleText,
    ].join('\n');
  }

  private static buildSystemPrompt(options: GmAgentOptions): string {
    const templatePath = path.join(__dirname, '..', 'prompts', 'gm-base.txt');
    let template = fs.readFileSync(templatePath, 'utf-8');

    const canonFile = options.worldCanon === 'strict' ? 'world-canon-strict.txt' : 'world-canon-open.txt';
    const worldCanon = fs.readFileSync(path.join(__dirname, '..', 'prompts', canonFile), 'utf-8').trim();

    template = template
      .replace('{world_canon}', () => worldCanon)
      .replace('{game_system}', options.gameSystem)
      .replace('{rules_summary}', () => options.rulesSummary)
      .replace('{procedures}', () => options.procedures ?? '')
      .replace('{module_text}', () => GmAgent.moduleSection(options.moduleText))
      .replace('{world_context}', () => options.worldContext)
      .replace('{campaign_instructions}', options.campaignInstructions ?? '')
      .replace('{session_instructions}', options.sessionInstructions ?? '');

    if (options.rulesToolNotes?.trim()) template = `${template.trimEnd()}\n\n${options.rulesToolNotes.trim()}\n`;
    return template;
  }

  /**
   * Restores history from a saved NpcAgentState (session resume).
   */
  restoreFromHistory(history: LLMMessage[]): void {
    this.restoreHistory(history);
  }
}
