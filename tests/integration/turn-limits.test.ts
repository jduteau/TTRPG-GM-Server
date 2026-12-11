/**
 * Replies that are cut off, refused or split around tool calls must not lose story.
 */
import { LLMMessage, LLMRequest, LLMResponse, TurnSegment } from '../../src/types';
import { buildTestEnv, makeCampaign, textResp, toolUseResp } from './helpers';

const START = [textResp('Rules summary.'), textResp('Opening.')];

function stopped(content: string, stopReason: LLMResponse['stopReason']): LLMResponse {
  return { content, stopReason, usage: { inputTokens: 1, outputTokens: 1 } };
}

async function startedSession(responses: LLMResponse[], window?: number) {
  const env = buildTestEnv(
    [...START, ...responses],
    window ? { gmHistoryWindowSize: window } : undefined,
  );
  env.campaignRepo.create(makeCampaign('c1'));
  const { sessionId } = await env.coordinator.startSession('c1');
  return { env, sessionId };
}

async function play(env: ReturnType<typeof buildTestEnv>, sessionId: string, input: string) {
  const segments: TurnSegment[] = [];
  await env.coordinator.submitTurn(sessionId, input, (s) => segments.push(s));
  const final = segments.find((s) => s.type === 'text') as { content: string } | undefined;
  return final?.content ?? '';
}

const roll = (): LLMResponse => toolUseResp('t1', 'roll_dice', { expression: '1d20', reason: 'x' });

describe('narration is not lost', () => {
  it('keeps earlier passages when the limit is hit twice, separated by a blank line', async () => {
    const { env, sessionId } = await startedSession([
      { ...roll(), content: 'You creep forward.' },
      stopped('The goblin ', 'max_tokens'),
      stopped('turns and', 'max_tokens'),
    ]);

    expect(await play(env, sessionId, 'sneak')).toBe('You creep forward.\n\nThe goblin turns and');
  });

  it('never stores an empty assistant message', async () => {
    const { env, sessionId } = await startedSession([
      stopped('', 'max_tokens'),
      textResp('The door opens.'),
    ]);

    expect(await play(env, sessionId, 'open the door')).toBe('The door opens.');
    const history = env.sessionRepo.loadState(sessionId)!.gmHistory;
    expect(history.filter((m) => m.role === 'assistant' && m.content.length === 0)).toEqual([]);
  });

  it('tells the player when the model refuses', async () => {
    const { env, sessionId } = await startedSession([stopped('', 'refusal')]);

    expect(await play(env, sessionId, 'x')).toContain('could not respond');
  });
});

describe('history summary', () => {
  async function secondTurn(summary: LLMResponse): Promise<LLMMessage[]> {
    const { env, sessionId } = await startedSession(
      [textResp('One.'), summary, textResp('Two.')],
      2,
    );
    await play(env, sessionId, 'first action');
    await play(env, sessionId, 'second action');
    const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
    // The history array is live, so read what was saved rather than what was sent.
    expect(calls.length).toBeGreaterThan(0);
    return env.sessionRepo.loadState(sessionId)!.gmHistory;
  }

  it('replaces older messages when the summary finished', async () => {
    const history = await secondTurn(textResp('## ESTABLISHED FACTS'));
    expect(JSON.stringify(history)).toContain('[Session Summary');
  });

  it.each(['max_tokens', 'refusal'] as const)('keeps the full history on %s', async (reason) => {
    const history = JSON.stringify(await secondTurn(stopped('## ESTABL', reason)));
    expect(history).not.toContain('[Session Summary');
    expect(history).not.toContain('continuity archivist');
    expect(history).toContain('first action');
  });
});

describe('roll_dice with an expression the roller cannot parse', () => {
  it('returns the error to the GM and records no roll', async () => {
    const { env, sessionId } = await startedSession([
      toolUseResp('t1', 'roll_dice', { expression: '1d3/2', reason: 'bad' }),
      textResp('Retrying.'),
    ]);
    const segments: TurnSegment[] = [];
    await env.coordinator.submitTurn(sessionId, 'go', (s) => segments.push(s));

    // The tool result the GM saw on its next call holds the error, not a number.
    const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
    const resultText = JSON.stringify(
      calls[calls.length - 1][0].messages.filter(
        (m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'),
      ),
    );
    expect(resultText).toContain('Invalid dice expression');
    expect(resultText).not.toContain('"total"');

    // No substitute roll reached the player or the roll log.
    expect(segments.some((s) => s.type === 'roll')).toBe(false);
  });
});
