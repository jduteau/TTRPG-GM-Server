import * as fs from 'fs';
import * as path from 'path';
import { RulesAgent } from '../../src/agents/rules-agent';
import { NpcAgent } from '../../src/agents/npc-agent';
import { LLMProvider, LLMRequest, LLMResponse, NpcContext } from '../../src/types';

// ─── Mock LLM Provider ────────────────────────────────────────────────────────

function makeMockProvider(responses: LLMResponse[]): LLMProvider {
  let callIndex = 0;
  return {
    complete: jest.fn(async (_req: LLMRequest): Promise<LLMResponse> => {
      const r = responses[callIndex] ?? responses[responses.length - 1];
      callIndex++;
      return r;
    }),
    embed: jest.fn(async () => []),
  };
}

function textResponse(content: string): LLMResponse {
  return {
    content,
    stopReason: 'end_turn',
    toolCalls: [],
    usage: { inputTokens: 10, outputTokens: 10 },
  };
}

// ─── Fixture paths ────────────────────────────────────────────────────────────

const EMPTY_RULES_DIR = path.join(__dirname, '../fixtures/empty-rules');
const RULES_DIR = path.join(__dirname, '../fixtures/rules');

// ─── RulesAgent ───────────────────────────────────────────────────────────────

describe('RulesAgent', () => {
  describe('ask()', () => {
    it('parses a valid "found" JSON response', async () => {
      const json = JSON.stringify({
        ruling: 'found',
        answer: 'Roll 1d20 + modifier vs AC.',
        ruleSection: 'Chapter 2',
      });
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.ask({ question: 'How do attacks work?' });

      expect(result.ruling).toBe('found');
      expect(result.answer).toBe('Roll 1d20 + modifier vs AC.');
      expect(result.ruleSection).toBe('Chapter 2');
    });

    it('parses a valid "gap" JSON response', async () => {
      const json = JSON.stringify({
        ruling: 'gap',
        answer: 'The rules do not cover this.',
        gapDescription: 'No rules for underwater combat.',
      });
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.ask({ question: 'Underwater grappling?' });

      expect(result.ruling).toBe('gap');
      expect(result.gapDescription).toBe('No rules for underwater combat.');
    });

    it('parses a valid "ambiguous" response', async () => {
      const json = JSON.stringify({
        ruling: 'ambiguous',
        answer: 'Two competing interpretations exist.',
      });
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.ask({ question: 'Ambiguous rule?' });

      expect(result.ruling).toBe('ambiguous');
    });

    it('parses JSON wrapped in markdown code fence', async () => {
      const json = '```json\n{"ruling":"found","answer":"Works fine."}\n```';
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.ask({ question: 'Anything?' });

      expect(result.ruling).toBe('found');
      expect(result.answer).toBe('Works fine.');
    });

    it('retries once on malformed first response and returns on valid second', async () => {
      const validJson = JSON.stringify({ ruling: 'found', answer: 'After retry.' });
      const provider = makeMockProvider([textResponse('not json at all'), textResponse(validJson)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.ask({ question: 'Anything?' });

      expect(result.ruling).toBe('found');
      expect(result.answer).toBe('After retry.');
      expect((provider.complete as jest.Mock).mock.calls).toHaveLength(2);
    });

    it('returns ruling:gap after two malformed responses', async () => {
      const provider = makeMockProvider([textResponse('bad'), textResponse('also bad')]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.ask({ question: 'Anything?' });

      expect(result.ruling).toBe('gap');
      expect(result.answer).toContain('malformed');
    });

    it('is stateless — clears history between ask() calls', async () => {
      const json = JSON.stringify({ ruling: 'found', answer: 'Ok.' });
      const provider = makeMockProvider([textResponse(json), textResponse(json)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      await agent.ask({ question: 'First question?' });
      await agent.ask({ question: 'Second question?' });

      // Each call sends only 1 user message (history cleared between calls)
      const calls = (provider.complete as jest.Mock).mock.calls as [LLMRequest][];
      expect(calls[0][0].messages).toHaveLength(1);
      expect(calls[1][0].messages).toHaveLength(1);
    });

    it('sends no tools to the provider', async () => {
      const json = JSON.stringify({ ruling: 'found', answer: 'Ok.' });
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      await agent.ask({ question: 'Anything?' });

      const req = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      expect(req.tools).toEqual([]);
    });
  });

  describe('generateSessionSummary()', () => {
    const cacheFile = path.join(EMPTY_RULES_DIR, '_summary_cache.json');

    beforeEach(() => {
      // Remove any on-disk cache so tests always exercise the LLM path.
      try { fs.unlinkSync(cacheFile); } catch { /* not present — fine */ }
    });

    afterEach(() => {
      // Clean up cache written by the test itself.
      try { fs.unlinkSync(cacheFile); } catch { /* not present — fine */ }
    });

    it('returns the LLM response text verbatim', async () => {
      const summary = 'Here is the rules summary: Initiative...';
      const provider = makeMockProvider([textResponse(summary)]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      const result = await agent.generateSessionSummary();

      expect(result).toBe(summary);
    });

    it('sends no tools to the provider', async () => {
      const provider = makeMockProvider([textResponse('Summary text.')]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      await agent.generateSessionSummary();

      const req = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      expect(req.tools).toEqual([]);
    });

    it('prompt includes core mechanics keywords', async () => {
      const provider = makeMockProvider([textResponse('ok')]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      await agent.generateSessionSummary();

      const req = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      const userMsg = req.messages.find((m) => m.role === 'user');
      expect(userMsg?.content).toContain('1500');
      expect(userMsg?.content).toContain('how resolution works');
    });

    it('clears history after generating summary', async () => {
      const provider = makeMockProvider([textResponse('ok'), textResponse(
        JSON.stringify({ ruling: 'found', answer: 'X.' }),
      )]);
      const agent = new RulesAgent(provider, EMPTY_RULES_DIR, { gameSystem: 'D&D 5e' });

      await agent.generateSessionSummary();
      await agent.ask({ question: 'Q?' });

      // ask() should send only 1 message — if history leaked it would be more
      const calls = (provider.complete as jest.Mock).mock.calls as [LLMRequest][];
      expect(calls[1][0].messages).toHaveLength(1);
    });
  });
});

// ─── NpcAgent ─────────────────────────────────────────────────────────────────

function makeNpcContext(overrides: Partial<NpcContext> = {}): NpcContext {
  return {
    npcId: 'npc-1',
    name: 'Burne',
    description: 'A gruff innkeeper.',
    personality: 'Friendly but suspicious.',
    role: 'Innkeeper',
    trueAllegiance: 'Neutral',
    partyRelationship: 'Acquaintance',
    gmTruth: 'He knows about the smugglers.',
    combatStats: undefined,
    knowledge: 'Local gossip.',
    memories: [],
    wikiPath: 'Wiki/NPCs/Burne.md',
    allowedWikiPaths: ['Wiki/NPCs/Burne.md'],
    isGroup: false,
    ...overrides,
  };
}

describe('NpcAgent', () => {
  describe('consolidateMemory()', () => {
    it('returns {skip:true} for a skip response', async () => {
      const provider = makeMockProvider([textResponse('{"skip":true}')]);
      const agent = new NpcAgent(provider, makeNpcContext());

      const result = await agent.consolidateMemory();

      expect(result.skip).toBe(true);
    });

    it('parses a valid non-skip memory response', async () => {
      const json = JSON.stringify({
        skip: false,
        memory: 'The party asked me about the missing merchant.',
        importance: 'minor',
      });
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new NpcAgent(provider, makeNpcContext());
      agent.appendToHistory({ role: 'user', content: 'Have you seen the merchant?' });

      const result = await agent.consolidateMemory();

      expect(result.skip).toBe(false);
      expect(result.memory).toBe('The party asked me about the missing merchant.');
      expect(result.importance).toBe('minor');
    });

    it('parses a major importance memory', async () => {
      const json = JSON.stringify({
        skip: false,
        memory: 'I revealed the smugglers to the party.',
        importance: 'major',
      });
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new NpcAgent(provider, makeNpcContext());
      agent.appendToHistory({ role: 'user', content: 'Tell me about the smugglers.' });

      const result = await agent.consolidateMemory();

      expect(result.importance).toBe('major');
    });

    it('parses JSON wrapped in markdown code fence', async () => {
      const json = '```json\n{"skip":true}\n```';
      const provider = makeMockProvider([textResponse(json)]);
      const agent = new NpcAgent(provider, makeNpcContext());
      agent.appendToHistory({ role: 'user', content: 'Hello.' });

      const result = await agent.consolidateMemory();

      expect(result.skip).toBe(true);
    });

    it('returns {skip:true} and does not throw on malformed response', async () => {
      const provider = makeMockProvider([textResponse('not valid json { ]]')]);
      const agent = new NpcAgent(provider, makeNpcContext());
      agent.appendToHistory({ role: 'user', content: 'Hello.' });

      const result = await agent.consolidateMemory();

      expect(result.skip).toBe(true);
    });

    it('does not mutate the agent conversation history', async () => {
      const provider = makeMockProvider([
        textResponse('{"skip":true}'),
        textResponse('{"skip":true}'),
      ]);
      const agent = new NpcAgent(provider, makeNpcContext());

      // Simulate a prior exchange
      agent.appendToHistory({ role: 'user', content: 'Hello Burne.' });
      agent.appendToHistory({ role: 'assistant', content: 'Hello traveller.' });
      const historyBefore = agent.getHistory();

      await agent.consolidateMemory();

      expect(agent.getHistory()).toEqual(historyBefore);
    });

    it('sends no tools to the provider during consolidation', async () => {
      const provider = makeMockProvider([textResponse('{"skip":true}')]);
      const agent = new NpcAgent(provider, makeNpcContext());
      agent.appendToHistory({ role: 'user', content: 'Hello.' });

      await agent.consolidateMemory();

      const req = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      expect(req.tools).toEqual([]);
    });

    it('consolidation prompt includes key guidance text', async () => {
      const provider = makeMockProvider([textResponse('{"skip":true}')]);
      const agent = new NpcAgent(provider, makeNpcContext());

      // Add a message so the delta is non-empty
      agent.appendToHistory({ role: 'user', content: 'Do you know anything?' });

      await agent.consolidateMemory();

      const req = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      const lastMsg = req.messages[req.messages.length - 1];
      expect(lastMsg.role).toBe('user');
      expect(lastMsg.content).toContain('meaningful');
      expect(lastMsg.content).toContain('minor');
      expect(lastMsg.content).toContain('major');
    });

    it('returns {skip:true} without calling provider when delta is empty', async () => {
      const provider = makeMockProvider([]);
      const agent = new NpcAgent(provider, makeNpcContext());
      // No history appended — watermark === history.length === 0

      const result = await agent.consolidateMemory();

      expect(result.skip).toBe(true);
      expect((provider.complete as jest.Mock).mock.calls).toHaveLength(0);
    });

    it('only sends delta messages (since last consolidation) to provider', async () => {
      const memJson = JSON.stringify({ skip: false, memory: 'First exchange.', importance: 'minor' });
      const skipJson = JSON.stringify({ skip: true });
      const provider = makeMockProvider([textResponse(memJson), textResponse(skipJson)]);
      const agent = new NpcAgent(provider, makeNpcContext());

      // First exchange
      agent.appendToHistory({ role: 'user', content: 'Hello Burne.' });
      agent.appendToHistory({ role: 'assistant', content: 'Hello traveller.' });
      await agent.consolidateMemory(); // watermark advances to 2

      // Second exchange
      agent.appendToHistory({ role: 'user', content: 'Goodbye.' });
      agent.appendToHistory({ role: 'assistant', content: 'Safe travels.' });
      await agent.consolidateMemory();

      // Second consolidation should only see the 2 new messages + prompt (not 4 + prompt)
      const secondReq = (provider.complete as jest.Mock).mock.calls[1][0] as LLMRequest;
      // messages = [user: 'Goodbye.', assistant: 'Safe travels.', user: consolidationPrompt]
      expect(secondReq.messages).toHaveLength(3);
      expect(secondReq.messages[0]!.content).toBe('Goodbye.');
    });

    it('watermark does not advance on skip', async () => {
      const skipJson = JSON.stringify({ skip: true });
      const memJson = JSON.stringify({ skip: false, memory: 'Something happened.', importance: 'minor' });
      const provider = makeMockProvider([textResponse(skipJson), textResponse(memJson)]);
      const agent = new NpcAgent(provider, makeNpcContext());

      agent.appendToHistory({ role: 'user', content: 'A.' });
      agent.appendToHistory({ role: 'assistant', content: 'B.' });
      await agent.consolidateMemory(); // skip — watermark stays at 0

      agent.appendToHistory({ role: 'user', content: 'C.' });
      await agent.consolidateMemory(); // should see all 3 messages (from watermark 0)

      const secondReq = (provider.complete as jest.Mock).mock.calls[1][0] as LLMRequest;
      // messages = [A, B, C, consolidationPrompt]
      expect(secondReq.messages).toHaveLength(4);
    });
  });
});
