/**
 * Party-state tracking, the per-turn tool limit, and ending a session twice.
 */
import { LLMRequest, LLMResponse, LLMTool, TurnSegment } from '../../src/types';
import type { RulesModule } from '../../src/rules/module';
import { registerRulesModule } from '../../src/rules/registry';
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

const partyUpdate = (entities: unknown[], content = ''): LLMResponse => ({
  ...toolUseResp('p1', 'update_party_state', { entities }),
  content,
});

const savedEntities = (env: ReturnType<typeof buildTestEnv>, sessionId: string) =>
  (env.sessionRepo.loadState(sessionId)!.partyState as { entities: unknown[] }).entities;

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
        partyUpdate([{ name: 'Thomas', set: { hp: '-1/4', conditions: 'unconscious' } }], 'Thomas falls.'),
        textResp(''),
      ],
      1,
    );

    expect(await play(env, sessionId, 'charge')).toContain('Thomas falls.');
    const [, second, third] = requestsSince(env, callsBefore);
    expect(toolNames(second!.tools)).toEqual(['update_party_state', 'update_scene_context']);
    expect(third!.tools).toEqual([]);
    expect(savedEntities(env, sessionId)).toEqual([
      expect.objectContaining({ name: 'Thomas', texts: { hp: '-1/4', conditions: 'unconscious' } }),
    ]);
  });
});

describe('update_party_state', () => {
  it('merges fields per character and shows the state at the top of the next turn', async () => {
    const { env, sessionId, callsBefore } = await startedSession([
      partyUpdate([
        { name: 'Aldric', set: { hp: '7/7', resources: 'Bless, Cure Light Wounds x2' } },
        { name: 'Goblin chief', set: { hp: '11/11' } },
      ]),
      textResp('Aldric prays.'),
      partyUpdate([
        { name: 'aldric', set: { resources: 'Bless, Cure Light Wounds' } },
        { name: 'Goblin chief', delete: true },
      ]),
      textResp('Hilde feels better.'),
      textResp('Onward.'),
    ]);

    await play(env, sessionId, 'prepare');
    await play(env, sessionId, 'Aldric heals Hilde');
    expect(savedEntities(env, sessionId)).toEqual([
      expect.objectContaining({ name: 'Aldric', texts: { hp: '7/7', resources: 'Bless, Cure Light Wounds' } }),
    ]);

    await play(env, sessionId, 'we press on');
    const last = requestsSince(env, callsBefore).pop()!;
    const userText = last.messages
      .filter((m) => m.role === 'user' && typeof m.content === 'string')
      .map((m) => m.content as string)
      .pop()!;
    expect(userText).toContain('[Tracked state');
    expect(userText).toContain('- Aldric: hp: 7/7 | resources: Bless, Cure Light Wounds');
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

describe('rules modules', () => {
  // The test campaign's rules system is 'D&D 5e', so its rules directory is data/rules/dd-5e.
  const testModule: RulesModule = {
    id: 'dd-5e',
    tracker: { kinds: ['pc'], counters: { stress: { max: 9 } }, texts: {}, lists: { conditions: {} }, stats: {} },
    references: [],
    tools: () => [
      {
        definition: { name: 'push_yourself', description: 'test', inputSchema: { type: 'object', properties: {} } },
        countsTowardLimit: false,
        parallelSafe: false,
        run(input, ctx) {
          const who = (input as { who: string }).who;
          const r = ctx.dice.roll('1d6', `${who} pushes`);
          ctx.state.apply({ name: who, adjust: { stress: r.total } });
          return { rolled: r.total };
        },
      },
    ],
    onChange(change, store) {
      const stress = change.entity.counters.stress;
      if (change.field === 'stress' && stress && stress.current >= 9) store.addItem(change.entity, 'conditions', 'trauma');
    },
    promptNotes: '## Pushing\nUse push_yourself.',
  };
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerRulesModule(testModule);
  });
  afterEach(() => unregister());

  it('offers the module tools, runs them with logged dice, and does not count them', async () => {
    const sixes = () => 6;
    const env = buildTestEnv(
      [
        ...START,
        partyUpdate([{ name: 'Cutter', kind: 'pc', set: { stress: 2 } }]),
        toolUseResp('a', 'push_yourself', { who: 'Cutter' }),
        toolUseResp('b', 'push_yourself', { who: 'Cutter' }),
        textResp('Cutter strains.'),
      ],
      { maxToolCallsPerTurn: 1 },
      { dieRoller: sixes },
    );
    env.campaignRepo.create(makeCampaign('c1'));
    const { sessionId } = await env.coordinator.startSession('c1');

    expect(await play(env, sessionId, 'push')).toBe('Cutter strains.');

    const calls = (env.provider.complete as jest.Mock).mock.calls as Array<[LLMRequest]>;
    const gmRequest = calls[calls.length - 1]![0];
    expect(toolNames(gmRequest.tools)).toEqual(expect.arrayContaining(['push_yourself', 'update_party_state']));
    const partyTool = gmRequest.tools!.find((t) => t.name === 'update_party_state')!;
    expect(JSON.stringify(partyTool.inputSchema)).toContain('stress');
    expect(gmRequest.systemPrompt).toContain('## Pushing');

    const [cutter] = savedEntities(env, sessionId) as Array<{ counters: unknown; lists: unknown }>;
    expect(cutter!.counters).toEqual({ stress: { current: 9 } });
    expect(cutter!.lists).toEqual({ conditions: ['trauma'] });

    const rolls = env.db.prepare('SELECT expression, total, reason FROM dice_rolls ORDER BY created_at').all();
    expect(rolls).toEqual([
      { expression: '1d6', total: 6, reason: 'Cutter pushes' },
      { expression: '1d6', total: 6, reason: 'Cutter pushes' },
    ]);
  });
});
