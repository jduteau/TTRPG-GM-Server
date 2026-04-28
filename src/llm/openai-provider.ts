import OpenAI from 'openai';
import { LLMMessage, LLMProvider, LLMProviderConfig, LLMRequest, LLMResponse, ToolCall } from '../types';
import { logger } from '../logger';

/** Maximum retry attempts on transient errors. */
const MAX_RETRIES = 3;
/** Base delay (ms) for exponential backoff. */
const BASE_DELAY_MS = 500;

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
    // maxRetries: 0 — our withRetry() wrapper owns all retry logic
    this.client = new OpenAI({ apiKey: config.apiKey, maxRetries: 0 });
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const messages = OpenAIProvider.convertMessages(request.messages, request.systemPrompt);

    const tools: OpenAI.ChatCompletionTool[] | undefined =
      request.tools && request.tools.length > 0
        ? request.tools.map((t) => ({
            type: 'function' as const,
            function: {
              name: t.name,
              description: t.description,
              parameters: t.inputSchema as Record<string, unknown>,
            },
          }))
        : undefined;

    const params: OpenAI.ChatCompletionCreateParamsNonStreaming = {
      model: this.config.model,
      max_tokens: request.maxTokens ?? this.config.maxTokens ?? 4096,
      temperature: request.temperature ?? this.config.temperature ?? 0.8,
      messages,
      ...(tools ? { tools } : {}),
    };

    logger.info(`[OpenAI] → model=${this.config.model} messages=${messages.length} tools=${tools?.length ?? 0}`);
    logger.debug('[OpenAI] messages:', params.messages);

    const response = await OpenAIProvider.withRetry(() =>
      this.client.chat.completions.create(params)
    );

    const choice = response.choices[0];
    const message = choice.message;

    const text = message.content ?? '';
    const toolCalls = OpenAIProvider.extractToolCalls(message.tool_calls);
    const result: LLMResponse = {
      content: text,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      stopReason: OpenAIProvider.normaliseStopReason(choice.finish_reason),
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      },
    };

    logger.info(`[OpenAI] ← stopReason=${result.stopReason} in=${result.usage?.inputTokens} out=${result.usage?.outputTokens} toolCalls=${toolCalls.length}`);
    logger.debug('[OpenAI] response content:', result.content);
    if (toolCalls.length > 0) logger.debug('[OpenAI] tool calls:', toolCalls);

    return result;
  }

  async embed(texts: string[]): Promise<number[][]> {
    // TODO: Implement using this.client.embeddings.create() when needed for rules vector retrieval.
    void texts;
    throw new Error('OpenAIProvider.embed not implemented');
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /**
   * Converts our internal LLMMessage[] to OpenAI ChatCompletionMessageParam[].
   *
   * System prompt is prepended as the first message. Additional system-role messages
   * in history (coordinator-injected notices) are also passed as role: "system".
   *
   * ContentBlock arrays (tool_result) are converted to the required tool/assistant
   * message shape. A ContentBlock array on an assistant message carries tool_use
   * blocks; a user ContentBlock array carries tool_result blocks.
   */
  private static convertMessages(
    messages: LLMMessage[],
    systemPrompt?: string
  ): OpenAI.ChatCompletionMessageParam[] {
    const result: OpenAI.ChatCompletionMessageParam[] = [];

    if (systemPrompt) {
      result.push({ role: 'system', content: systemPrompt });
    }

    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        result.push({
          role: msg.role as 'user' | 'assistant' | 'system',
          content: msg.content,
        });
      } else {
        // ContentBlock[] — assistant response containing tool_use or user response with tool_result
        const hasToolUse = msg.content.some((b) => b.type === 'tool_use');
        const hasToolResult = msg.content.some((b) => b.type === 'tool_result');

        if (hasToolUse && msg.role === 'assistant') {
          // Reconstruct the assistant message with tool_calls
          const textParts = msg.content
            .filter((b) => b.type === 'text')
            .map((b) => (b as { type: 'text'; content: string }).content)
            .join('');

          const toolCalls: OpenAI.ChatCompletionMessageToolCall[] = msg.content
            .filter((b) => b.type === 'tool_use')
            .map((b) => {
              const block = b as { type: 'tool_use'; id: string; name: string; input: unknown };
              return {
                id: block.id,
                type: 'function' as const,
                function: {
                  name: block.name,
                  arguments: JSON.stringify(block.input),
                },
              };
            });

          result.push({
            role: 'assistant',
            content: textParts || null,
            tool_calls: toolCalls,
          });
        } else if (hasToolResult) {
          // Each tool_result block becomes a separate tool message
          for (const block of msg.content) {
            if (block.type === 'tool_result') {
              result.push({
                role: 'tool',
                tool_call_id: block.toolUseId,
                content: block.content,
              });
            }
          }
        }
      }
    }

    return result;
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

  /**
   * Executes fn with exponential backoff retry on 429 / 5xx.
   * Respects Retry-After header when present.
   */
  private static async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const status = (err as { status?: number }).status;
        if (status === undefined || (status < 429 && status !== 408)) {
          throw err;
        }
        if (attempt === MAX_RETRIES - 1) break;

        let delayMs = BASE_DELAY_MS * Math.pow(2, attempt);
        const retryAfter = (err as { headers?: Record<string, string> }).headers?.['retry-after'];
        if (retryAfter) {
          const parsed = parseInt(retryAfter, 10);
          if (!isNaN(parsed)) delayMs = parsed * 1000;
        }
        // Jitter: ±20%
        delayMs = delayMs * (0.8 + Math.random() * 0.4);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw lastError;
  }
}
