import { LLMMessage, LLMProvider, LLMRequest, LLMResponse, LLMTool } from '../types';

/**
 * Abstract base class for all agents (GM, NPC, Rules).
 *
 * Each agent owns:
 * - A system prompt (assembled at instantiation)
 * - A conversation history (sliding window managed by subclass or coordinator)
 * - A reference to the LLM provider
 * - A tool set appropriate for its role
 *
 * The `think()` method sends the current history to the LLM and returns the response.
 * Tool call loop execution is handled by the Session Coordinator, not the agent.
 */
export abstract class BaseAgent {
  protected readonly provider: LLMProvider;
  protected readonly systemPrompt: string;
  protected history: LLMMessage[];
  protected readonly tools: LLMTool[];
  protected readonly maxTokens: number;
  /** Set by agents whose cached prompt should survive long gaps between calls. */
  protected readonly longCache: boolean = false;

  constructor(
    provider: LLMProvider,
    systemPrompt: string,
    tools: LLMTool[],
    options: { maxTokens?: number } = {}
  ) {
    this.provider = provider;
    this.systemPrompt = systemPrompt;
    this.tools = tools;
    this.history = [];
    this.maxTokens = options.maxTokens ?? 4096;
  }

  /**
   * Sends a message to the LLM with the current history and returns the response.
   * The caller (Session Coordinator) is responsible for appending the user message
   * to history before calling think(), and for appending the response afterward.
   *
   * @param overrideTools   Replace the default tool set (pass [] for no tools).
   * @param onTextDelta     Streaming callback for text tokens.
   */
  async think(overrideTools?: LLMTool[], onTextDelta?: (delta: string) => void): Promise<LLMResponse> {
    return this.thinkOver(this.history, overrideTools, onTextDelta);
  }

  /**
   * Like think(), but over the given messages instead of the agent's history, which it
   * leaves untouched. Safe to run while the history is changing, so a side task (such as
   * summarising the older half) can run in the background.
   */
  async thinkOver(
    messages: LLMMessage[],
    overrideTools?: LLMTool[],
    onTextDelta?: (delta: string) => void,
  ): Promise<LLMResponse> {
    const request: LLMRequest = {
      messages,
      tools: overrideTools ?? this.tools,
      maxTokens: this.maxTokens,
      systemPrompt: this.systemPrompt,
      ...(this.longCache ? { longCache: true } : {}),
      ...(onTextDelta ? { onTextDelta } : {}),
    };
    return this.provider.complete(request);
  }

  /**
   * Appends a message to the conversation history.
   */
  appendToHistory(message: LLMMessage): void {
    // A reply can be all thinking, or a refusal; the API rejects an empty assistant turn.
    if (message.role === 'assistant' && message.content.length === 0) return;
    this.history.push(message);
  }

  /**
   * Returns a snapshot of the current conversation history.
   */
  getHistory(): LLMMessage[] {
    return [...this.history];
  }

  /**
   * Replaces the conversation history (used on session resume).
   */
  restoreHistory(history: LLMMessage[]): void {
    this.history = [...history];
  }

  /**
   * Clears the conversation history.
   */
  clearHistory(): void {
    this.history = [];
  }
}
