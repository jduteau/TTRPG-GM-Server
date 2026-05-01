import Anthropic, { APIConnectionTimeoutError } from '@anthropic-ai/sdk';
import { LLMMessage, LLMProvider, LLMProviderConfig, LLMRequest, LLMResponse, ToolCall } from '../types';
import { logger } from '../logger';

/** Maximum retry attempts on transient errors. */
const MAX_RETRIES = 3;
/** Base delay (ms) for exponential backoff. */
const BASE_DELAY_MS = 500;
/** Default request timeout (ms). Anthropic SDK default is 10 min — too long for hung streams. */
const DEFAULT_TIMEOUT_MS = 120000;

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
    // maxRetries: 0 — our withRetry() wrapper owns all retry logic
    // timeout: explicit ceiling so hung streams don't block indefinitely
    this.client = new Anthropic({
      apiKey: config.apiKey,
      maxRetries: 0,
      timeout: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    // Cache breakpoint in message history: mark the 3rd-from-last message so
    // all history except the current exchange is served from cache.
    const cacheBreakpointIndex =
      request.messages.length >= 4 ? request.messages.length - 3 : undefined;

    const messages = AnthropicProvider.convertMessages(request.messages, cacheBreakpointIndex);

    const tools: Anthropic.Tool[] | undefined =
      request.tools && request.tools.length > 0
        ? request.tools.map((t, i) => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
            // Cache breakpoint after the last tool — caches the full tool list.
            ...(i === request.tools!.length - 1
              ? { cache_control: { type: 'ephemeral' as const } }
              : {}),
          }))
        : undefined;

    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: this.config.model,
      max_tokens: request.maxTokens ?? this.config.maxTokens ?? 4096,
      temperature: request.temperature ?? this.config.temperature ?? 0.8,
      messages,
      // Cache the system prompt — largest, most stable context (rules + world).
      ...(request.systemPrompt
        ? {
            system: [
              {
                type: 'text' as const,
                text: request.systemPrompt,
                cache_control: { type: 'ephemeral' as const },
              },
            ],
          }
        : {}),
      ...(tools ? { tools } : {}),
    };

    logger.info(`[Anthropic] → model=${this.config.model} messages=${messages.length} tools=${tools?.length ?? 0}`);
    logger.debug('[Anthropic] system prompt:', params.system);
    logger.debug('[Anthropic] messages:', params.messages);

    let response: Anthropic.Message;

    if (request.onTextDelta) {
      const onTextDelta = request.onTextDelta;
      // Use streaming API so text tokens are forwarded to the caller as they arrive.
      // finalMessage() collects the full response (including tool calls and stop_reason).
      // Errors thrown by the stream are caught by the existing withRetry wrapper.
      response = await AnthropicProvider.withRetry(async () => {
        const stream = this.client.messages.stream({
          ...params,
          stream: true,
        } as Anthropic.MessageStreamParams);
        for await (const chunk of stream) {
          if (
            chunk.type === 'content_block_delta' &&
            chunk.delta.type === 'text_delta'
          ) {
            onTextDelta(chunk.delta.text);
          }
        }
        return stream.finalMessage();
      });
    } else {
      response = await AnthropicProvider.withRetry(() =>
        this.client.messages.create(params)
      );
    }

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');

    const toolCalls = AnthropicProvider.extractToolCalls(response.content);
    const result: LLMResponse = {
      content: text,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      stopReason: AnthropicProvider.normaliseStopReason(response.stop_reason),
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
    };

    const cacheWrite = (response.usage as { cache_creation_input_tokens?: number }).cache_creation_input_tokens ?? 0;
    const cacheRead = (response.usage as { cache_read_input_tokens?: number }).cache_read_input_tokens ?? 0;
    logger.info(
      `[Anthropic] ← stopReason=${result.stopReason} in=${result.usage?.inputTokens} out=${result.usage?.outputTokens}` +
        (cacheWrite > 0 ? ` cacheWrite=${cacheWrite}` : '') +
        (cacheRead > 0 ? ` cacheRead=${cacheRead}` : '') +
        ` toolCalls=${toolCalls.length}`
    );
    logger.debug('[Anthropic] response content:', result.content);
    if (toolCalls.length > 0) logger.debug('[Anthropic] tool calls:', toolCalls);

    return result;
  }

  async embed(texts: string[]): Promise<number[][]> {
    // Anthropic does not expose a public embedding endpoint — stub remains.
    void texts;
    throw new Error('AnthropicProvider.embed not implemented');
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /**
   * Converts our internal LLMMessage[] to Anthropic MessageParam[].
   *
   * 'system' role messages are handled by the top-level `system` field on the
   * request, so any system-role messages in history are converted to user messages
   * wrapped in a clear label (this handles coordinator-injected system notices).
   *
   * ContentBlock arrays (tool_result) are converted to Anthropic ToolResultBlockParam
   * inside a user message, matching the required injection shape.
   */
  private static convertMessages(
    messages: LLMMessage[],
    cacheBreakpointIndex?: number
  ): Anthropic.MessageParam[] {
    const result: Anthropic.MessageParam[] = [];

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const isBreakpoint = i === cacheBreakpointIndex;

      if (typeof msg.content === 'string') {
        if (msg.role === 'system') {
          // Inline system notices injected by the coordinator (e.g. tool limit reached)
          if (isBreakpoint && msg.content.length > 0) {
            result.push({
              role: 'user',
              content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
            });
          } else {
            result.push({ role: 'user', content: msg.content });
          }
        } else if (isBreakpoint && msg.content.length > 0) {
          result.push({
            role: msg.role as 'user' | 'assistant',
            content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
          });
        } else {
          result.push({
            role: msg.role as 'user' | 'assistant',
            content: msg.content,
          });
        }
      } else {
        // ContentBlock[] — used for tool_result injection
        const anthropicContent: Anthropic.ContentBlockParam[] = [];

        for (let j = 0; j < msg.content.length; j++) {
          const block = msg.content[j];
          const addCache = isBreakpoint && j === msg.content.length - 1;

          if (block.type === 'text') {
            anthropicContent.push({
              type: 'text',
              text: block.content,
              ...(addCache && block.content.length > 0 ? { cache_control: { type: 'ephemeral' as const } } : {}),
            });
          } else if (block.type === 'tool_use') {
            anthropicContent.push({
              type: 'tool_use',
              id: block.id,
              name: block.name,
              input: block.input as Record<string, unknown>,
            });
          } else if (block.type === 'tool_result') {
            anthropicContent.push({
              type: 'tool_result',
              tool_use_id: block.toolUseId,
              content: block.content,
              ...(addCache ? { cache_control: { type: 'ephemeral' as const } } : {}),
            });
          }
        }

        result.push({
          role: msg.role === 'assistant' ? 'assistant' : 'user',
          content: anthropicContent,
        });
      }
    }

    return result;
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
        // APIConnectionTimeoutError has no HTTP status but is always retryable.
        if (err instanceof APIConnectionTimeoutError) {
          logger.warn(`[Anthropic] request timed out (attempt ${attempt + 1}/${MAX_RETRIES}), retrying…`);
        } else {
          const status = (err as { status?: number }).status;
          if (status === undefined || (status < 429 && status !== 408)) {
            // Non-retryable (e.g. 400 bad request)
            throw err;
          }
        }
        if (attempt === MAX_RETRIES - 1) break;

        let delayMs = BASE_DELAY_MS * Math.pow(2, attempt);
        // Respect Retry-After header (seconds → ms)
        const retryAfter = (err as { headers?: Record<string, string> }).headers?.['retry-after'];
        if (retryAfter) {
          const parsed = parseInt(retryAfter, 10);
          if (!isNaN(parsed)) delayMs = parsed * 1000;
        }
        // Jitter: ±20%
        delayMs = delayMs * (0.8 + Math.random() * 0.4);
        logger.warn(`[Anthropic] retrying in ${Math.round(delayMs)}ms…`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw lastError;
  }
}
