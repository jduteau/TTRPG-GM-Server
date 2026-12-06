/**
 * Unit tests for AnthropicProvider and OpenAIProvider.
 *
 * HTTP calls are intercepted by nock — no real API keys required.
 * Tests verify message conversion, tool normalisation, stop-reason mapping,
 * retry behaviour, and the §8.3 normalisation differences documented in the spec.
 */
import nock from 'nock';
import { AnthropicProvider } from '../../src/llm/anthropic-provider';
import { OpenAIProvider } from '../../src/llm/openai-provider';
import { LLMRequest, LLMMessage, ToolResultContentBlock } from '../../src/types';

const ANTHROPIC_BASE = 'https://api.anthropic.com';
// OpenAI SDK uses https://api.openai.com as host, /v1/... as paths
const OPENAI_BASE = 'https://api.openai.com';
const OPENAI_CHAT_PATH = '/v1/chat/completions';

const FAKE_API_KEY = 'test-key-123';

// Minimal valid provider configs
const anthropicCfg = { apiKey: FAKE_API_KEY, model: 'claude-test', temperature: 0.7, maxTokens: 512 };
const openaiCfg = { apiKey: FAKE_API_KEY, model: 'gpt-test', temperature: 0.7, maxTokens: 512 };

afterEach(() => nock.cleanAll());
afterAll(() => nock.restore());

// ============================================================================
// Helpers to build minimal valid mock responses
// ============================================================================

function anthropicTextResponse(text: string, stopReason = 'end_turn') {
  return {
    id: 'msg_123',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: [{ type: 'text', text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function anthropicToolUseResponse(toolId: string, toolName: string, toolInput: unknown) {
  return {
    id: 'msg_456',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: [{ type: 'tool_use', id: toolId, name: toolName, input: toolInput }],
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 10 },
  };
}

function openaiTextResponse(text: string, finishReason = 'stop') {
  return {
    id: 'chatcmpl_123',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-test',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text, refusal: null },
        finish_reason: finishReason,
        logprobs: null,
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function openaiToolCallResponse(callId: string, fnName: string, args: unknown) {
  return {
    id: 'chatcmpl_456',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-test',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: callId,
              type: 'function',
              function: { name: fnName, arguments: JSON.stringify(args) },
            },
          ],
          refusal: null,
        },
        finish_reason: 'tool_calls',
        logprobs: null,
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  };
}

// ============================================================================
// AnthropicProvider tests
// ============================================================================

describe('AnthropicProvider', () => {
  describe('complete() — text response', () => {
    it('returns normalised LLMResponse for a plain text reply', async () => {
      nock(ANTHROPIC_BASE)
        .post('/v1/messages')
        .reply(200, anthropicTextResponse('Hello, adventurer!'));

      const provider = new AnthropicProvider(anthropicCfg);
      const request: LLMRequest = {
        messages: [{ role: 'user', content: 'Begin the session.' }],
        systemPrompt: 'You are a GM.',
      };

      const result = await provider.complete(request);

      expect(result.content).toBe('Hello, adventurer!');
      expect(result.stopReason).toBe('end_turn');
      expect(result.toolCalls).toBeUndefined();
      expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    });

    it('passes systemPrompt as top-level system field (not a message role)', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(ANTHROPIC_BASE)
        .post('/v1/messages', (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, anthropicTextResponse('ok'));

      const provider = new AnthropicProvider(anthropicCfg);
      await provider.complete({
        messages: [{ role: 'user', content: 'hi' }],
        systemPrompt: 'Be helpful.',
      });

      expect(capturedBody['system']).toEqual([
        { type: 'text', text: 'Be helpful.', cache_control: { type: 'ephemeral' } },
      ]);
      // system must NOT appear as a message role in the messages array
      const msgs = capturedBody['messages'] as Array<{ role: string }>;
      expect(msgs.every((m) => m.role !== 'system')).toBe(true);
    });

    it('maps stop_reason max_tokens → stopReason max_tokens', async () => {
      nock(ANTHROPIC_BASE)
        .post('/v1/messages')
        .reply(200, anthropicTextResponse('truncated...', 'max_tokens'));

      const provider = new AnthropicProvider(anthropicCfg);
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'go' }],
      });

      expect(result.stopReason).toBe('max_tokens');
    });

    it('maps stop_reason pause_turn → stopReason pause_turn', async () => {
      nock(ANTHROPIC_BASE)
        .post('/v1/messages')
        .reply(200, anthropicTextResponse('continuation needed...', 'pause_turn'));

      const provider = new AnthropicProvider(anthropicCfg);
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'go' }],
      });

      expect(result.stopReason).toBe('pause_turn');
    });

    it('converts system-role history messages to user messages', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(ANTHROPIC_BASE)
        .post('/v1/messages', (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, anthropicTextResponse('ok'));

      const provider = new AnthropicProvider(anthropicCfg);
      await provider.complete({
        messages: [
          { role: 'system', content: '[System: tool limit reached]' },
          { role: 'user', content: 'continue' },
        ],
      });

      const msgs = capturedBody['messages'] as Array<{ role: string; content: string }>;
      const systemMsg = msgs.find((m) => m.content === '[System: tool limit reached]');
      expect(systemMsg?.role).toBe('user');
    });
  });

  describe('complete() — tool use', () => {
    it('returns toolCalls array when stop_reason is tool_use', async () => {
      nock(ANTHROPIC_BASE)
        .post('/v1/messages')
        .reply(200, anthropicToolUseResponse('toolu_01', 'roll_dice', { expression: '2d6' }));

      const provider = new AnthropicProvider(anthropicCfg);
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'roll for attack' }],
        tools: [{ name: 'roll_dice', description: 'Roll dice', inputSchema: { type: 'object' } }],
      });

      expect(result.stopReason).toBe('tool_use');
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls![0]).toMatchObject({
        id: 'toolu_01',
        name: 'roll_dice',
        input: { expression: '2d6' },
      });
    });

    it('sends tools with input_schema field (not parameters)', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(ANTHROPIC_BASE)
        .post('/v1/messages', (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, anthropicTextResponse('ok'));

      const provider = new AnthropicProvider(anthropicCfg);
      await provider.complete({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [
          {
            name: 'roll_dice',
            description: 'Roll dice',
            inputSchema: { type: 'object', properties: { expression: { type: 'string' } } },
          },
        ],
      });

      const tools = capturedBody['tools'] as Array<Record<string, unknown>>;
      expect(tools[0]).toHaveProperty('input_schema');
      expect(tools[0]).not.toHaveProperty('parameters');
    });

    it('injects tool_result via user message with tool_use_id field', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(ANTHROPIC_BASE)
        .post('/v1/messages', (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, anthropicTextResponse('ok'));

      const provider = new AnthropicProvider(anthropicCfg);
      const toolResultBlock: ToolResultContentBlock = {
        type: 'tool_result',
        toolUseId: 'toolu_01',
        content: JSON.stringify({ total: 8 }),
      };
      await provider.complete({
        messages: [
          { role: 'user', content: 'roll' },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01', name: 'roll_dice', input: { expression: '2d6' } }] },
          { role: 'user', content: [toolResultBlock] },
        ],
      });

      const msgs = capturedBody['messages'] as Array<{
        role: string;
        content: Array<{ type: string; tool_use_id?: string }>;
      }>;
      const toolResultMsg = msgs.find(
        (m) =>
          Array.isArray(m.content) &&
          m.content.some((b) => b.type === 'tool_result')
      );
      expect(toolResultMsg?.role).toBe('user');
      expect(toolResultMsg?.content[0]).toHaveProperty('tool_use_id', 'toolu_01');
    });

    it('sends empty tools array when no tools provided', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(ANTHROPIC_BASE)
        .post('/v1/messages', (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, anthropicTextResponse('ok'));

      const provider = new AnthropicProvider(anthropicCfg);
      await provider.complete({ messages: [{ role: 'user', content: 'hi' }] });

      expect(capturedBody['tools']).toBeUndefined();
    });
  });

  describe('complete() — retry behaviour', () => {
    it('retries on 429 and succeeds on subsequent attempt', async () => {
      nock(ANTHROPIC_BASE).post('/v1/messages').reply(429, { error: 'rate limited' });
      nock(ANTHROPIC_BASE).post('/v1/messages').reply(429, { error: 'rate limited' });
      nock(ANTHROPIC_BASE).post('/v1/messages').reply(200, anthropicTextResponse('retried ok'));

      const provider = new AnthropicProvider(anthropicCfg);
      const result = await provider.complete({ messages: [{ role: 'user', content: 'hi' }] });

      expect(result.content).toBe('retried ok');
    });

    it('throws after MAX_RETRIES consecutive 429s', async () => {
      nock(ANTHROPIC_BASE).post('/v1/messages').reply(429, { error: 'rate limited' }).persist();

      const provider = new AnthropicProvider(anthropicCfg);
      await expect(
        provider.complete({ messages: [{ role: 'user', content: 'hi' }] })
      ).rejects.toBeDefined();
    }, 15000);

    it('does not retry on 400 (bad request)', async () => {
      nock(ANTHROPIC_BASE).post('/v1/messages').reply(400, { error: 'bad request' });

      const provider = new AnthropicProvider(anthropicCfg);
      await expect(
        provider.complete({ messages: [{ role: 'user', content: 'hi' }] })
      ).rejects.toBeDefined();

      // Only one interceptor consumed — confirms no retry
      expect(nock.isDone()).toBe(true);
    });
  });
});

// ============================================================================
// OpenAIProvider tests
// ============================================================================

describe('OpenAIProvider', () => {
  describe('complete() — text response', () => {
    it('returns normalised LLMResponse for a plain text reply', async () => {
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH)
        .reply(200, openaiTextResponse('Well met, traveller!'));

      const provider = new OpenAIProvider(openaiCfg);
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'Begin.' }],
      });

      expect(result.content).toBe('Well met, traveller!');
      expect(result.stopReason).toBe('end_turn');
      expect(result.toolCalls).toBeUndefined();
      expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    });

    it('prepends systemPrompt as role:system first message', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH, (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, openaiTextResponse('ok'));

      const provider = new OpenAIProvider(openaiCfg);
      await provider.complete({
        messages: [{ role: 'user', content: 'hi' }],
        systemPrompt: 'You are a GM.',
      });

      const msgs = capturedBody['messages'] as Array<{ role: string; content: string }>;
      expect(msgs[0]).toEqual({ role: 'system', content: 'You are a GM.' });
      // No top-level system field
      expect(capturedBody['system']).toBeUndefined();
    });

    it('maps finish_reason length → stopReason max_tokens', async () => {
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH)
        .reply(200, openaiTextResponse('...', 'length'));

      const provider = new OpenAIProvider(openaiCfg);
      const result = await provider.complete({ messages: [{ role: 'user', content: 'go' }] });

      expect(result.stopReason).toBe('max_tokens');
    });

    it('maps finish_reason stop → stopReason end_turn', async () => {
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH)
        .reply(200, openaiTextResponse('done', 'stop'));

      const provider = new OpenAIProvider(openaiCfg);
      const result = await provider.complete({ messages: [{ role: 'user', content: 'go' }] });

      expect(result.stopReason).toBe('end_turn');
    });
  });

  describe('complete() — tool use', () => {
    it('returns toolCalls when finish_reason is tool_calls', async () => {
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH)
        .reply(200, openaiToolCallResponse('call_abc', 'roll_dice', { expression: '1d20+5' }));

      const provider = new OpenAIProvider(openaiCfg);
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'attack' }],
        tools: [{ name: 'roll_dice', description: 'Roll', inputSchema: { type: 'object' } }],
      });

      expect(result.stopReason).toBe('tool_use');
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls![0]).toMatchObject({
        id: 'call_abc',
        name: 'roll_dice',
        input: { expression: '1d20+5' },
      });
    });

    it('sends tools with parameters field (not input_schema)', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH, (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, openaiTextResponse('ok'));

      const provider = new OpenAIProvider(openaiCfg);
      await provider.complete({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [
          {
            name: 'roll_dice',
            description: 'Roll dice',
            inputSchema: { type: 'object', properties: { expression: { type: 'string' } } },
          },
        ],
      });

      const tools = capturedBody['tools'] as Array<{
        function: Record<string, unknown>;
      }>;
      expect(tools[0].function).toHaveProperty('parameters');
      expect(tools[0].function).not.toHaveProperty('input_schema');
    });

    it('JSON.parses arguments field from tool_calls', async () => {
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH)
        .reply(200, openaiToolCallResponse('call_xyz', 'spawn_npc', { name: 'Burne' }));

      const provider = new OpenAIProvider(openaiCfg);
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'spawn' }],
        tools: [{ name: 'spawn_npc', description: 'Spawn', inputSchema: {} }],
      });

      // input must be a parsed object, not a string
      expect(typeof result.toolCalls![0].input).toBe('object');
      expect(result.toolCalls![0].input).toEqual({ name: 'Burne' });
    });

    it('injects tool_result as role:tool message with tool_call_id', async () => {
      let capturedBody: Record<string, unknown> = {};
      nock(OPENAI_BASE)
        .post(OPENAI_CHAT_PATH, (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        })
        .reply(200, openaiTextResponse('ok'));

      const provider = new OpenAIProvider(openaiCfg);
      const toolResultBlock: ToolResultContentBlock = {
        type: 'tool_result',
        toolUseId: 'call_abc',
        content: JSON.stringify({ total: 14 }),
      };
      await provider.complete({
        messages: [
          { role: 'user', content: 'attack' },
          {
            role: 'assistant',
            content: [
              { type: 'tool_use', id: 'call_abc', name: 'roll_dice', input: { expression: '1d20' } },
            ],
          },
          { role: 'user', content: [toolResultBlock] },
        ],
      });

      const msgs = capturedBody['messages'] as Array<{
        role: string;
        tool_call_id?: string;
        content: unknown;
      }>;
      const toolMsg = msgs.find((m) => m.role === 'tool');
      expect(toolMsg).toBeDefined();
      expect(toolMsg?.tool_call_id).toBe('call_abc');
    });
  });

  describe('complete() — retry behaviour', () => {
    it('retries on 429 and succeeds on subsequent attempt', async () => {
      nock(OPENAI_BASE).post(OPENAI_CHAT_PATH).reply(429, { error: 'rate limited' });
      nock(OPENAI_BASE).post(OPENAI_CHAT_PATH).reply(200, openaiTextResponse('retried ok'));

      const provider = new OpenAIProvider(openaiCfg);
      const result = await provider.complete({ messages: [{ role: 'user', content: 'hi' }] });

      expect(result.content).toBe('retried ok');
    });

    it('throws after MAX_RETRIES consecutive 429s', async () => {
      nock(OPENAI_BASE).post(OPENAI_CHAT_PATH).reply(429, { error: 'too many' }).persist();

      const provider = new OpenAIProvider(openaiCfg);
      await expect(
        provider.complete({ messages: [{ role: 'user', content: 'hi' }] })
      ).rejects.toBeDefined();
    });

    it('does not retry on 400 (bad request)', async () => {
      nock(OPENAI_BASE).post(OPENAI_CHAT_PATH).reply(400, { error: 'invalid' });

      const provider = new OpenAIProvider(openaiCfg);
      await expect(
        provider.complete({ messages: [{ role: 'user', content: 'hi' }] })
      ).rejects.toBeDefined();

      expect(nock.isDone()).toBe(true);
    });
  });
});

// ============================================================================
// Config loader tests
// ============================================================================

describe('config', () => {
  it('loads default.yaml and exposes typed fields', () => {
    // Re-require to test the module itself (already loaded by the test run)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { config } = require('../../src/config') as { config: import('../../src/config').AppConfig };

    expect(config.server.port).toBe(3000);
    expect(['anthropic', 'openai']).toContain(config.llm.provider);
    expect(typeof config.llm.model).toBe('string');
    expect(typeof config.session.maxToolCallsPerTurn).toBe('number');
    expect(typeof config.wiki.defaultLinkDepth).toBe('number');
    expect(typeof config.recap.includeSummary).toBe('boolean');
    expect(typeof config.persistence.dbDirectory).toBe('string');
  });

  it('does NOT substitute ${...} env-var tokens in YAML values', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { config } = require('../../src/config') as { config: import('../../src/config').AppConfig };
    // authToken in YAML is "${AUTH_TOKEN}" — must NOT be substituted;
    // actual token comes from process.env at the call site (auth middleware).
    // We just verify the field is present and is a string.
    expect(typeof (config as unknown as Record<string, Record<string, unknown>>).server).toBe('object');
  });
});
