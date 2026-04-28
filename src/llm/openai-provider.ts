import OpenAI from 'openai';
import { LLMProvider, LLMProviderConfig, LLMRequest, LLMResponse, ToolCall } from '../types';

/**
 * OpenAI Chat Completions API provider.
 *
 * Normalisation differences vs Anthropic (§8.3):
 * - System prompt: { role: "system", content: "..." } as first message (not a top-level field)
 * - Tool definition field: `parameters` (not `input_schema`)
 * - Tool call in response: `tool_calls` array on message: [{ id, type: "function", function: { name, arguments } }]
 * - Tool call input: `arguments` is a JSON STRING — must JSON.parse() before use
 * - Tool result injection: message with role: "tool", tool_call_id: id, content: result
 * - ID field name: `tool_call_id` (not `tool_use_id` as in Anthropic)
 * - Stop reason: `finish_reason: "tool_calls"` or `"stop"` (not "tool_use" / "end_turn")
 * - Multiple tool calls: multiple entries in the `tool_calls` array
 *
 * CRITICAL: every tool call ID from the LLM's response must have a corresponding
 * result injected, even if the tool errored — missing results cause API errors.
 */
export class OpenAIProvider implements LLMProvider {
  private readonly client: OpenAI;
  private readonly config: LLMProviderConfig;

  constructor(config: LLMProviderConfig) {
    this.config = config;
    this.client = new OpenAI({ apiKey: config.apiKey });
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    // TODO: Implement full OpenAI Chat Completions API call with tool normalisation.
    // Steps:
    // 1. If request.systemPrompt exists, prepend { role: "system", content: systemPrompt } to messages
    // 2. Convert request.messages to OpenAI ChatCompletionMessageParam format
    // 3. Convert request.tools to OpenAI tools format (inputSchema → parameters, wrap in function object)
    // 4. Call this.client.chat.completions.create()
    // 5. Normalise response:
    //    - Extract text from message.content
    //    - Extract tool calls from message.tool_calls:
    //        id = tool_call.id
    //        name = tool_call.function.name
    //        input = JSON.parse(tool_call.function.arguments)   ← MUST parse
    //    - Map finish_reason "tool_calls" → "tool_use", "stop" → "end_turn", "length" → "max_tokens"
    // 6. Return LLMResponse
    void request;
    throw new Error('OpenAIProvider.complete not implemented');
  }

  async embed(texts: string[]): Promise<number[][]> {
    // TODO: Implement using this.client.embeddings.create()
    void texts;
    throw new Error('OpenAIProvider.embed not implemented');
  }

  /**
   * Normalises an OpenAI finish_reason string to the shared LLMResponse stopReason.
   */
  private static normaliseStopReason(
    reason: string | null | undefined
  ): LLMResponse['stopReason'] {
    switch (reason) {
      case 'tool_calls':
        return 'tool_use';
      case 'length':
        return 'max_tokens';
      default:
        return 'end_turn';
    }
  }

  /**
   * Extracts ToolCall objects from OpenAI tool_calls, parsing JSON arguments.
   */
  private static extractToolCalls(
    toolCalls: OpenAI.ChatCompletionMessageToolCall[] | null | undefined
  ): ToolCall[] {
    if (!toolCalls) return [];
    return toolCalls.map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      // arguments is a JSON string — must parse before use
      input: JSON.parse(tc.function.arguments) as unknown,
    }));
  }
}
