import Anthropic from '@anthropic-ai/sdk';
import { LLMProvider, LLMProviderConfig, LLMRequest, LLMResponse, ToolCall } from '../types';

/**
 * Anthropic Messages API provider.
 *
 * Normalisation differences vs OpenAI (§8.3):
 * - System prompt: top-level `system` field on request (not a message role)
 * - Tool definition field: `input_schema` (not `parameters`)
 * - Tool call in response: `content` array contains { type: "tool_use", id, name, input } blocks
 * - Tool call input: `input` is already a parsed object (no JSON.parse needed)
 * - Tool result injection: user message with content: [{ type: "tool_result", tool_use_id, content }]
 * - Stop reason: `stop_reason: "tool_use"` or `"end_turn"` (not "tool_calls" / "stop")
 * - Multiple tool calls: multiple `tool_use` blocks in a single `content` array
 *
 * CRITICAL: every tool_use block must have a corresponding tool_result injected,
 * even on error — missing results cause API errors on the next call.
 */
export class AnthropicProvider implements LLMProvider {
  private readonly client: Anthropic;
  private readonly config: LLMProviderConfig;

  constructor(config: LLMProviderConfig) {
    this.config = config;
    this.client = new Anthropic({ apiKey: config.apiKey });
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    // TODO: Implement full Anthropic Messages API call with tool normalisation.
    // Steps:
    // 1. Convert request.messages to Anthropic MessageParam format
    // 2. Convert request.tools to Anthropic Tool format (inputSchema → input_schema)
    // 3. Call this.client.messages.create()
    // 4. Normalise response:
    //    - Extract text from content blocks where type === "text"
    //    - Extract tool calls from content blocks where type === "tool_use"
    //    - Map stop_reason "tool_use" → "tool_use", "end_turn" → "end_turn", "max_tokens" → "max_tokens"
    // 5. Return LLMResponse
    void request;
    throw new Error('AnthropicProvider.complete not implemented');
  }

  async embed(texts: string[]): Promise<number[][]> {
    // TODO: Implement embedding if/when Anthropic exposes an embedding endpoint.
    void texts;
    throw new Error('AnthropicProvider.embed not implemented');
  }

  /**
   * Normalises an Anthropic stop_reason string to the shared LLMResponse stopReason.
   */
  private static normaliseStopReason(
    reason: string | null
  ): LLMResponse['stopReason'] {
    switch (reason) {
      case 'tool_use':
        return 'tool_use';
      case 'max_tokens':
        return 'max_tokens';
      default:
        return 'end_turn';
    }
  }

  /**
   * Extracts ToolCall objects from Anthropic content blocks.
   */
  private static extractToolCalls(
    content: Anthropic.ContentBlock[]
  ): ToolCall[] {
    return content
      .filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
      .map((block) => ({
        id: block.id,
        name: block.name,
        input: block.input,
      }));
  }
}
