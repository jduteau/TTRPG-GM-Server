/**
 * Request settings for models that think, and handling of the thinking they return.
 */
import nock from 'nock';
import { AnthropicProvider } from '../../src/llm/anthropic-provider';
import { LLMMessage, LLMTool } from '../../src/types';

afterEach(() => nock.cleanAll());
afterAll(() => nock.restore());

const tool: LLMTool = { name: 'roll_dice', description: 'd', inputSchema: { type: 'object' } };
const thinking = { type: 'thinking' as const, thinking: 'hmm', signature: 'sig' };
const use = { type: 'tool_use' as const, id: 't1', name: 'roll_dice', input: {} };

function reply(content: unknown[], stopReason: string) {
  return {
    id: 'm', type: 'message', role: 'assistant', model: 'x', content,
    stop_reason: stopReason, stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function send(model: string, messages: LLMMessage[], tools: LLMTool[], longCache = false): Promise<any> {
  let body: unknown;
  nock('https://api.anthropic.com')
    .post('/v1/messages', (b) => { body = b; return true; })
    .reply(200, reply([{ type: 'text', text: 'ok' }], 'end_turn'));
  await new AnthropicProvider({ apiKey: 'k', model, effort: 'low' })
    .complete({ messages, tools, systemPrompt: 's', maxTokens: 1000, longCache });
  return body;
}

const loop: LLMMessage[] = [
  { role: 'user', content: 'old' },
  { role: 'assistant', content: [thinking, use] },
  { role: 'user', content: [{ type: 'tool_result', toolUseId: 't1', content: '4' }] },
  { role: 'assistant', content: 'done' },
  { role: 'user', content: 'new' },
  { role: 'assistant', content: [thinking, use] },
  { role: 'user', content: [{ type: 'tool_result', toolUseId: 't1', content: '9' }] },
];

const types = (m: { content: unknown }): string[] =>
  (m.content as Array<{ type: string }>).map((b) => b.type);

describe('AnthropicProvider with thinking models', () => {
  it('sends effort and thinking only to models that accept them', async () => {
    const user: LLMMessage[] = [{ role: 'user', content: 'hi' }];
    const newer = await send('claude-haiku-5-5', user, []);
    expect(newer.output_config).toEqual({ effort: 'low' });
    expect(newer.thinking.type).toBe('adaptive');

    const older = await send('claude-haiku-4-5-20251001', user, []);
    expect(older.output_config).toBeUndefined();
    expect(older.thinking).toBeUndefined();
  });

  it('replays thinking for the current tool loop only', async () => {
    const body = await send('claude-opus-5-5', loop, [tool]);
    expect(types(body.messages[1])).toEqual(['tool_use']);
    expect(types(body.messages[5])).toEqual(['thinking', 'tool_use']);
  });

  it('drops all thinking when the tools are removed', async () => {
    const body = await send('claude-opus-5-5', loop, []);
    expect(types(body.messages[5])).toEqual(['tool_use']);
  });

  it('caches for an hour only when asked', async () => {
    const user: LLMMessage[] = [{ role: 'user', content: 'hi' }];
    expect((await send('claude-opus-5-5', user, [tool], true)).system[0].cache_control.ttl).toBe('1h');
    expect((await send('claude-opus-5-5', user, [tool])).system[0].cache_control.ttl).toBeUndefined();
  });

  it('returns the whole turn for replay, and reports refusals', async () => {
    nock('https://api.anthropic.com')
      .post('/v1/messages').reply(200, reply([thinking, use], 'tool_use'))
      .post('/v1/messages').reply(200, reply([], 'refusal'));
    const provider = new AnthropicProvider({ apiKey: 'k', model: 'claude-opus-5-5' });
    const request = { messages: [{ role: 'user' as const, content: 'hi' }], maxTokens: 1000 };

    expect((await provider.complete(request)).contentBlocks).toEqual([thinking, use]);
    expect((await provider.complete(request)).stopReason).toBe('refusal');
  });
});
