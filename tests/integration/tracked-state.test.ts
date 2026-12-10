/**
 * Party-state tracking, the per-turn tool limit, and ending a session twice.
 */
import { LLMRequest, LLMResponse, LLMTool, TurnSegment } from '../../src/types';
import { buildTestEnv, makeCampaign, textResp, toolUseResp, writeupJson } from './helpers';

const START = [textResp('Rules summary.'), textResp('Opening.')];

async function startedSession(responses: LLMResponse[], maxToolCallsPerTurn = 10) {
  const env = buildTestEnv([...START, ...responses], { maxToolCallsPerTurn });
  env.campaignRepo.create(makeCampaign('c1'));
  const { sessionId } = await env.coordinator.startSession('c1');
  const callsBefore = (env.provider.complete as jest.Mock).mock.calls.length;
  return { env, sessionId, callsBefore };
}

async function play(env: ReturnType<typeof buildTestEnv>, sessionId: string, input: string) {
  const segments: TurnSegment[] = [];
  await env.coordinator.submitTurn(sessionId, input, (s) => segments.push(s));
  const final = segments.find((s) => s.type === 'text') as { content: string } | undefined;
  return final?.content ?? '';
}

function requestsSince(env: ReturnType<typeof buildTestEnv>, from: number): LLMRequest[] {
  const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
  return calls.slice(from).map((c) => c[0]);
}

const toolNames = (tools?: LLMTool[]) => (tools ?? []).map((t) => t.name).sort();

const partyUpdate = (characters: unknown[], content = ''): LLMResponse => ({
  ...toolUseResp('p1', 'update_party_state', { characters }),
  content,
});

describe('per-turn tool limit', () => {
  it('does not count dice rolls toward the limit', async () => {
    const roll = toolUseResp('r', 'roll_dice', { expression: '1d20', reason: 'attack' });
    const { env, sessionId, callsBefore } = await startedSession(
      [roll, roll, roll, roll, textResp('Five attacks resolved.')],
      2,
    );

    expect(await play(env, sessionId, 'everyone attacks')).toBe('Five attacks resolved.');
    for (const req of requestsSince(env, callsBefore)) {
      expect(toolNames(req.tools)).toContain('roll_dice');
    }
  });

  it('still allows bookkeeping once after the limit, then no tools', async () => {
    const { env, sessionId, callsBefore } = await startedSession(
      [
        toolUseResp('w', 'query_wiki', { searchText: 'goblin' }),
        partyUpdate([{ name: 'Thomas', hp: '-1/4', conditions: 'unconscious' }], 'Thomas falls.'),
        textResp(''),
      ],
      1,
    );

    expect(await play(env, sessionId, 'charge')).toContain('Thomas falls.');
    const [, second, third] = requestsSince(env, callsBefore);
    expect(toolNames(second!.tools)).toEqual(['update_party_state', 'update_scene_context']);
    expect(third!.tools).toEqual([]);
    expect(env.sessionRepo.loadState(sessionId)!.partyState).toEqual({
      thomas: { name: 'Thomas', hp: '-1/4', conditions: 'unconscious' },
    });
  });
});

describe('update_party_state', () => {
  it('merges fields per character and shows the state at the top of the next turn', async () => {
    const { env, sessionId, callsBefore } = await startedSession([
      partyUpdate([
        { name: 'Aldric', hp: '7/7', resources: 'Bless, Cure Light Wounds x2' },
        { name: 'Goblin chief', hp: '11/11' },
      ]),
      textResp('Aldric prays.'),
      partyUpdate([
        { name: 'aldric', resources: 'Bless, Cure Light Wounds' },
        { name: 'Goblin chief', remove: true },
      ]),
      textResp('Hilde feels better.'),
      textResp('Onward.'),
    ]);

    await play(env, sessionId, 'prepare');
    await play(env, sessionId, 'Aldric heals Hilde');
    expect(env.sessionRepo.loadState(sessionId)!.partyState).toEqual({
      aldric: { name: 'aldric', hp: '7/7', resources: 'Bless, Cure Light Wounds' },
    });

    await play(env, sessionId, 'we press on');
    const last = requestsSince(env, callsBefore).pop()!;
    const userText = last.messages
      .filter((m) => m.role === 'user' && typeof m.content === 'string')
      .map((m) => m.content as string)
      .pop()!;
    expect(userText).toContain('[Tracked state');
    expect(userText).toContain('- aldric: HP 7/7 | left: Bless, Cure Light Wounds');
    expect(userText).toContain('[Player]\nwe press on');
  });
});

describe('endSession', () => {
  it('returns the saved recap when called again after the session ended', async () => {
    const { env, sessionId } = await startedSession([textResp(writeupJson('x'))]);

    const first = await env.coordinator.endSession(sessionId);
    const second = await env.coordinator.endSession(sessionId);
    expect(second.recapMarkdown).toBe(first.recapMarkdown);
  });

  it('shares one run when a second call arrives while the first is still running', async () => {
    const { env, sessionId } = await startedSession([textResp(writeupJson('x'))]);
    const callsBefore = (env.provider.complete as jest.Mock).mock.calls.length;

    const [a, b] = await Promise.all([
      env.coordinator.endSession(sessionId),
      env.coordinator.endSession(sessionId),
    ]);
    expect(b.recapMarkdown).toBe(a.recapMarkdown);
    expect((env.provider.complete as jest.Mock).mock.calls.length - callsBefore).toBe(1);
  });
});
