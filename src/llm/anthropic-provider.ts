import Anthropic, { APIConnectionTimeoutError, toFile } from '@anthropic-ai/sdk';
import * as fs from 'fs';
import { ContentBlock, DocumentContentBlock, LLMMessage, LLMProvider, LLMProviderConfig, LLMRequest, LLMResponse, ToolCall } from '../types';
import { logger } from '../logger';

/** Maximum retry attempts on transient errors. */
const MAX_RETRIES = 3;
/** Base delay (ms) for exponential backoff. */
const BASE_DELAY_MS = 500;
/** Default request timeout (ms). Anthropic SDK default is 10 min — too long for hung streams. */
const DEFAULT_TIMEOUT_MS = 120000;
/** Replies allowed to be longer than this are streamed so they don't hit the request timeout. */
const STREAM_ABOVE_TOKENS = 4096;
/** Models that think adaptively and accept an effort level. */
const ADAPTIVE_MODELS = /claude-(opus|sonnet|haiku)-5/;

/**
 * Anthropic Messages API provider.
 *
 * Normalisation differences vs OpenAI (§8.3):
 * - System prompt: top-level `system` field on request (not a message role)
 * - Tool definition field: `input_schema` (not `parameters`)
 * - Tool call in response: `content` array contains { type: "tool_use", id, name, input } blocks
 * - Tool call input: `input` is already a parsed object (no JSON.parse needed)
 * - Tool result injection: user message with content: [{ type: "tool_result", tool_use_id, content }]
 * - Stop reason: `stop_reason: "tool_use"`, `"end_turn"`, `"max_tokens"`, or `"pause_turn"`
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
    const history = AnthropicProvider.pruneThinking(
      request.messages,
      (request.tools?.length ?? 0) > 0,
    );

    // Cache breakpoint in message history: mark the 3rd-from-last message so
    // all history except the current exchange is served from cache.
    const cacheBreakpointIndex = history.length >= 4 ? history.length - 3 : undefined;

    const hasDocs = AnthropicProvider.messagesHaveDocuments(history);
    const hasTools = (request.tools?.length ?? 0) > 0;
    // Longer-lived cache for the GM (players pause between turns) and for the rules documents.
    const prefixCache =
      (request.longCache && hasTools) || hasDocs
        ? { type: 'ephemeral' as const, ttl: '1h' as const }
        : { type: 'ephemeral' as const };

    const maxTokens = request.maxTokens ?? this.config.maxTokens ?? 4096;
    const adaptive = ADAPTIVE_MODELS.test(this.config.model);
    // 'summarized' lets the log show what the model wrote between tool calls.
    const thinkingParams = adaptive
      ? {
          thinking: { type: 'adaptive' as const, display: 'summarized' as const },
          ...(this.config.effort ? { output_config: { effort: this.config.effort } } : {}),
        }
      : {};
    const onTextDelta =
      request.onTextDelta ?? (maxTokens > STREAM_ABOVE_TOKENS ? () => {} : undefined);

    const tools: Anthropic.Tool[] | undefined =
      request.tools && request.tools.length > 0
        ? request.tools.map((t, i) => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
            // Cache breakpoint after the last tool — caches the full tool list.
            ...(i === request.tools!.length - 1
              ? { cache_control: prefixCache }
              : {}),
          }))
        : undefined;

    const systemBlock = request.systemPrompt
      ? [{ type: 'text' as const, text: request.systemPrompt, cache_control: prefixCache }]
      : undefined;

    logger.info(`[Anthropic] → model=${this.config.model} messages=${history.length} tools=${tools?.length ?? 0}${hasDocs ? ' [files]' : ''}`);

    let response: Anthropic.Message;

    if (hasDocs) {
      // Route to beta messages endpoint with Files API support.
      const betaMessages = AnthropicProvider.convertMessagesBeta(history, cacheBreakpointIndex);
      const betaParams = {
        model: this.config.model,
        max_tokens: maxTokens,
        messages: betaMessages,
        ...thinkingParams,
        ...(systemBlock ? { system: systemBlock } : {}),
        ...(tools ? { tools } : {}),
        betas: ['files-api-2025-04-14' as const],
      };

      if (onTextDelta) {
        response = await AnthropicProvider.withRetry(async () => {
          const stream = this.client.beta.messages.stream(betaParams as Parameters<typeof this.client.beta.messages.stream>[0]);
          for await (const chunk of stream) {
            if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
              onTextDelta(chunk.delta.text);
            }
          }
          return stream.finalMessage() as unknown as Anthropic.Message;
        });
      } else {
        response = await AnthropicProvider.withRetry(
          () => this.client.beta.messages.create(betaParams as Parameters<typeof this.client.beta.messages.create>[0]) as unknown as Promise<Anthropic.Message>,
        );
      }
    } else {
      const messages = AnthropicProvider.convertMessages(history, cacheBreakpointIndex);
      const params: Anthropic.MessageCreateParamsNonStreaming = {
        model: this.config.model,
        max_tokens: maxTokens,
        messages,
        ...thinkingParams,
        ...(systemBlock ? { system: systemBlock } : {}),
        ...(tools ? { tools } : {}),
      };

      logger.debug('[Anthropic] system prompt:', params.system);
      logger.debug('[Anthropic] messages:', params.messages);

      if (onTextDelta) {
        response = await AnthropicProvider.withRetry(async () => {
          const stream = this.client.messages.stream({
            ...params,
            stream: true,
          } as Anthropic.MessageStreamParams);
          for await (const chunk of stream) {
            if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
              onTextDelta(chunk.delta.text);
            }
          }
          return stream.finalMessage();
        });
      } else {
        response = await AnthropicProvider.withRetry(() => this.client.messages.create(params));
      }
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
      ...AnthropicProvider.replayBlocks(response.content),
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
    if (toolCalls.length > 0) {
      logger.debug('[Anthropic] tool calls:', toolCalls);
      // What the model wrote on the way to a tool call, to spot narration that went missing.
      for (const block of response.content) {
        const written =
          block.type === 'text' ? block.text : block.type === 'thinking' ? block.thinking : '';
        if (written.trim()) {
          logger.info(`[Anthropic] mid-loop ${block.type}: ${written.trim().slice(0, 300).replace(/\n/g, ' ')}`);
        }
      }
    }

    return result;
  }

  async embed(texts: string[]): Promise<number[][]> {
    // Anthropic does not expose a public embedding endpoint — stub remains.
    void texts;
    throw new Error('AnthropicProvider.embed not implemented');
  }

  /**
   * Uploads a plain-text file to the Anthropic Files API and returns the file ID.
   * The caller is responsible for caching the returned ID to avoid re-uploads.
   */
  async uploadFile(filePath: string, fileName: string): Promise<string> {
    const file = await toFile(fs.createReadStream(filePath), fileName, { type: 'text/plain' });
    const metadata = await this.client.beta.files.upload(
      { file },
      { headers: { 'anthropic-beta': 'files-api-2025-04-14' } },
    );
    logger.info(`[Anthropic] Uploaded rules file "${fileName}" → id=${metadata.id} (${metadata.size_bytes} bytes)`);
    return metadata.id;
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /** Returns true if any message in the array contains a DocumentContentBlock. */
  private static messagesHaveDocuments(messages: LLMMessage[]): boolean {
    return messages.some(
      (m) =>
        Array.isArray(m.content) &&
        m.content.some((b) => b.type === 'document'),
    );
  }

  /**
   * Converts our internal LLMMessage[] to Anthropic Beta MessageParam[].
   * Extends the regular conversion to handle DocumentContentBlock → BetaRequestDocumentBlock.
   */
  private static convertMessagesBeta(
    messages: LLMMessage[],
    cacheBreakpointIndex?: number,
  ): Anthropic.Beta.Messages.BetaMessageParam[] {
    const result: Anthropic.Beta.Messages.BetaMessageParam[] = [];

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const isBreakpoint = i === cacheBreakpointIndex;

      if (typeof msg.content === 'string') {
        if (msg.role === 'system') {
          result.push({ role: 'user', content: msg.content });
        } else if (isBreakpoint && msg.content.length > 0) {
          result.push({
            role: msg.role as 'user' | 'assistant',
            content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
          });
        } else {
          result.push({ role: msg.role as 'user' | 'assistant', content: msg.content });
        }
      } else {
        const betaContent: Anthropic.Beta.Messages.BetaContentBlockParam[] = [];

        for (let j = 0; j < msg.content.length; j++) {
          const block = msg.content[j];
          const addCache = isBreakpoint && j === msg.content.length - 1;
          const isLastDocument =
            block.type === 'document' && msg.content[j + 1]?.type !== 'document';

          if (block.type === 'thinking' || block.type === 'redacted_thinking') {
            betaContent.push(block);
          } else if (block.type === 'text') {
            betaContent.push({
              type: 'text',
              text: block.content,
              ...(addCache && block.content.length > 0 ? { cache_control: { type: 'ephemeral' as const } } : {}),
            });
          } else if (block.type === 'document') {
            betaContent.push({
              type: 'document',
              source: { type: 'file', file_id: (block as DocumentContentBlock).fileId },
              title: (block as DocumentContentBlock).title ?? null,
              ...(isLastDocument ? { cache_control: { type: 'ephemeral' as const, ttl: '1h' as const } } : {}),
            });
          } else if (block.type === 'tool_use') {
            betaContent.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input as Record<string, unknown> });
          } else if (block.type === 'tool_result') {
            betaContent.push({
              type: 'tool_result',
              tool_use_id: block.toolUseId,
              content: block.content,
              ...(addCache ? { cache_control: { type: 'ephemeral' as const } } : {}),
            });
          }
        }

        result.push({ role: msg.role === 'assistant' ? 'assistant' : 'user', content: betaContent });
      }
    }

    return result;
  }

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

          if (block.type === 'thinking' || block.type === 'redacted_thinking') {
            anthropicContent.push(block);
          } else if (block.type === 'text') {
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
      case 'pause_turn':
        return 'pause_turn';
      case 'refusal':
        return 'refusal';
      default:
        return 'end_turn';
    }
  }

  /**
   * Keeps thinking only for the tool loop in progress, and only while the tools are
   * unchanged. A thinking block sent back after its tools or history changed can be
   * rejected; leaving it out is always accepted.
   */
  private static pruneThinking(messages: LLMMessage[], hasTools: boolean): LLMMessage[] {
    let loopStart = -1;
    messages.forEach((m, i) => {
      const isToolResult =
        Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result');
      if (m.role !== 'assistant' && !isToolResult) loopStart = i;
    });

    return messages
      .map((m, i) => {
        if (!Array.isArray(m.content) || (hasTools && i > loopStart)) return m;
        const content = m.content.filter(
          (b) => b.type !== 'thinking' && b.type !== 'redacted_thinking',
        );
        return content.length === m.content.length ? m : { ...m, content };
      })
      .filter((m) => m.content.length > 0);
  }

  /** The assistant turn to store in history, when it has thinking to send back with tool results. */
  private static replayBlocks(
    content: Anthropic.ContentBlock[],
  ): { contentBlocks?: ContentBlock[] } {
    const hasThinking = content.some((b) => b.type === 'thinking' || b.type === 'redacted_thinking');
    if (!hasThinking || !content.some((b) => b.type === 'tool_use')) return {};

    const contentBlocks: ContentBlock[] = [];
    for (const b of content) {
      if (b.type === 'thinking') {
        contentBlocks.push({ type: 'thinking', thinking: b.thinking, signature: b.signature });
      } else if (b.type === 'redacted_thinking') {
        contentBlocks.push({ type: 'redacted_thinking', data: b.data });
      } else if (b.type === 'text' && b.text) {
        contentBlocks.push({ type: 'text', content: b.text });
      } else if (b.type === 'tool_use') {
        contentBlocks.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input });
      }
    }
    return { contentBlocks };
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
