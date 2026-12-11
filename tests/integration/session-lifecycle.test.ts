/**
 * Full session lifecycle integration test.
 * Tests the complete start → turns → resume → end flow.
 * Spec §16 steps 16 and 17.
 *
 * Uses an in-memory SQLite DB and a queued mock LLM provider — no real HTTP calls.
 */
import Database from 'better-sqlite3';
import {
  buildTestEnv,
  makeCampaign,
  textResp,
  toolUseResp,
  writeupJson,
  TestEnv,
} from './helpers';

// ─── Common LLM response helpers ─────────────────────────────────────────────

/** Minimal responses for a startSession call (no NPCs pre-warmed from fixture). */
const START_RESPONSES = [
  textResp('Roll d20 for attacks.'), // rulesAgent.generateSessionSummary()
  textResp('You stand in the busy Waterdeep market.'), // opening GM narrative
];

/** Responses for one plain submitTurn. */
const TURN_RESPONSE = textResp('The merchant eyes you suspiciously.');

/** Responses for resumeSession (new rules summary + re-orientation narrative). */
const RESUME_RESPONSES = [
  textResp('Roll d20 for attacks.'), // rulesAgent.generateSessionSummary()
  textResp('The market buzz is still intense from earlier.'), // re-orientation narrative
];

/** Responses for endSession with no active NPCs. */
function endSessionResponses(sid: string) {
  return [textResp(writeupJson(sid))]; // writeup JSON
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Session Lifecycle', () => {
  // ── startSession ────────────────────────────────────────────────────────────

  it('startSession creates a session record and returns opening GM output', async () => {
    const env = buildTestEnv([...START_RESPONSES]);
    env.campaignRepo.create(makeCampaign('c1'));

    const result = await env.coordinator.startSession('c1');

    expect(result.sessionId).toBeTruthy();
    expect(result.sessionNumber).toBe(1);
    expect(result.output).toEqual(expect.arrayContaining([{ type: 'text', content: 'You stand in the busy Waterdeep market.' }]));

    const saved = env.sessionRepo.getById(result.sessionId);
    expect(saved).not.toBeNull();
    expect(saved!.status).toBe('active');
    expect(saved!.campaignId).toBe('c1');
    expect(saved!.sessionNumber).toBe(1);
  });

  // ── submitTurn ──────────────────────────────────────────────────────────────

  it('submitTurn appends turn to turns table and updates session_state', async () => {
    const env = buildTestEnv([...START_RESPONSES, TURN_RESPONSE]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    const turnSegments: import('../../src/types').TurnSegment[] = [];
    const turn = await env.coordinator.submitTurn(sessionId, 'I approach the merchant.', (s) => turnSegments.push(s));

    expect(turn.sessionId).toBe(sessionId);
    expect(turnSegments).toEqual(expect.arrayContaining([{ type: 'text', content: 'The merchant eyes you suspiciously.' }]));
    expect(turn.turnNumber).toBe(1);

    // Turn row was persisted (startSession also writes turn 0 with player_input=null)
    const rows = env.db
      .prepare("SELECT * FROM turns WHERE session_id = ? AND player_input IS NOT NULL")
      .all(sessionId) as Array<{ player_input: string; gm_output: string; turn_number: number }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.player_input).toBe('I approach the merchant.');
    expect(rows[0]!.turn_number).toBe(1);

    // session_state updated
    const state = env.sessionRepo.loadState(sessionId);
    expect(state).not.toBeNull();
    expect(state!.turnCount).toBe(1);
  });

  it('session_state.turnCount increments after each turn', async () => {
    const env = buildTestEnv([
      ...START_RESPONSES,
      TURN_RESPONSE,
      textResp('You find a clue.'),
    ]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    await env.coordinator.submitTurn(sessionId, 'Turn 1');
    const t2 = await env.coordinator.submitTurn(sessionId, 'Turn 2');

    expect(t2.turnNumber).toBe(2);
    const state = env.sessionRepo.loadState(sessionId);
    expect(state!.turnCount).toBe(2);
  });

  // ── resumeSession ───────────────────────────────────────────────────────────

  it('resumeSession restores gm_history and active NPCs from session_state', async () => {
    const env = buildTestEnv([...START_RESPONSES, TURN_RESPONSE, ...RESUME_RESPONSES]);
    env.campaignRepo.create(makeCampaign('c1'));

    // Start and advance session
    const { sessionId } = await env.coordinator.startSession('c1');
    await env.coordinator.submitTurn(sessionId, 'I look around.');

    // Verify state was saved with turn count
    const stateBefore = env.sessionRepo.loadState(sessionId);
    expect(stateBefore!.turnCount).toBe(1);
    expect(stateBefore!.gmHistory.length).toBeGreaterThan(0);

    // Resume — overwrites the in-memory runtime from saved state
    const resumed = await env.coordinator.resumeSession(sessionId);
    expect(resumed.sessionId).toBe(sessionId);
    expect(resumed.output).toEqual(expect.arrayContaining([{ type: 'text', content: 'The market buzz is still intense from earlier.' }]));
  });

  it('resumeSession keeps the session instructions in the GM system prompt', async () => {
    const env = buildTestEnv([...START_RESPONSES, ...RESUME_RESPONSES]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1', 'Speak like a pirate.');
    const complete = env.provider.complete as jest.Mock;
    complete.mockClear();
    await env.coordinator.resumeSession(sessionId);

    const requests = JSON.stringify(complete.mock.calls);
    expect(requests).toContain('Speak like a pirate.');
  });

  // ── endSession ──────────────────────────────────────────────────────────────

  it('session status is set to completed after endSession', async () => {
    const env = buildTestEnv([...START_RESPONSES, ...endSessionResponses('dynamic')]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    await env.coordinator.endSession(sessionId);

    const session = env.sessionRepo.getById(sessionId);
    expect(session!.status).toBe('completed');
    expect(session!.endedAt).not.toBeNull();
  });

  it('endSession recap includes pendingOperatorItems from session_state', async () => {
    // The coordinator merges runtime.pendingOperatorItems with those in the writeup JSON.
    // We exercise this by having the mock writeup JSON include a rules_gap item.
    const writeupWithGap = JSON.stringify({
      sessionId: 'dynamic',
      summary: 'A tense investigation through Waterdeep.',
      narrative: 'The party explored the market.',
      keyEvents: ['Discovered a clue in the market.'],
      npcChanges: [],
      worldStateChanges: ['The market is now on high alert.'],
      partyStateChanges: { characterStates: [], location: 'Wiki/Locations/Market', situation: 'Investigating.' },
      questProgress: [],
      openThreads: ['Find the missing merchant.'],
      pendingOperatorItems: [
        { type: 'rules_gap', question: 'How does grappling work?', rulesAgentResponse: 'No rules found.', turn: 1 },
      ],
    });

    const env = buildTestEnv([
      ...START_RESPONSES,
      textResp(writeupWithGap),
    ]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    const result = await env.coordinator.endSession(sessionId);
    expect(result.recapMarkdown).toContain('grappling');
  });

  it('recap is retrievable via session.recapMarkdown after endSession', async () => {
    const env = buildTestEnv([...START_RESPONSES, ...endSessionResponses('dynamic')]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    const result = await env.coordinator.endSession(sessionId);

    expect(result.recapMarkdown).toBeTruthy();
    expect(result.recapMarkdown).toContain('Waterdeep'); // from writeupJson summary

    const session = env.sessionRepo.getById(sessionId);
    expect(session!.recapMarkdown).toBe(result.recapMarkdown);
    expect(session!.writeupJson).not.toBeNull();
  });

  it('endSession marks all npc_memories as incorporated=true', async () => {
    const env = buildTestEnv([...START_RESPONSES, ...endSessionResponses('dynamic')]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');

    // Inject unincorporated NPC memory records directly
    env.npcMemoryRepo.append({
      id: 'mem-1',
      campaignId: 'c1',
      sessionId,
      npcId: 'npc-a',
      npcName: 'Burne',
      memory: 'Met the party at the tavern.',
      importance: 'minor',
      incorporated: false,
      createdAt: new Date().toISOString(),
    });

    const before = env.npcMemoryRepo.getUnincorporatedForSession(sessionId);
    expect(before).toHaveLength(1);

    await env.coordinator.endSession(sessionId);

    const after = env.npcMemoryRepo.getUnincorporatedForSession(sessionId);
    expect(after).toHaveLength(0);
  });

  it('endSession recap includes NPC retirement memories', async () => {
    // Set up an endSession where an NPC is active and produces a memory on retirement.
    // The NPC is spawned via a spawn_npc tool_use in a submitTurn.
    const spawnToolId = 'tool-spawn-1';
    const consolidationSkipResp = textResp('{"skip":true}');

    const env = buildTestEnv([
      ...START_RESPONSES,
      // Turn: GM spawns Burne via tool_use
      toolUseResp(spawnToolId, 'spawn_npc', { name: 'Burne' }),
      // After spawn_npc tool result, GM returns narrative
      textResp('Burne the innkeeper steps forward.'),
      // endSession: writeup JSON
      textResp(writeupJson('dynamic')),
      // Burne consolidateMemory at retirement
      textResp('{"skip":false,"memory":"Met the party tonight.","importance":"minor"}'),
    ]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    await env.coordinator.submitTurn(sessionId, 'I look for the innkeeper.');
    const result = await env.coordinator.endSession(sessionId);

    // Burne's retirement memory should be in the recap
    expect(result.recapMarkdown).toContain('Burne');
  });

  it('endSession recap includes NPC memories written during the session', async () => {
    // Memories are written per query_npc turn (not at retirement).
    // Inject one directly — verify it appears in the recap produced by endSession.
    const consolidationMemory = 'Burne shared a secret about the Shadow Council.';

    const env = buildTestEnv([
      ...START_RESPONSES,
      textResp(writeupJson('dynamic')),
    ]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');

    // Inject a memory as if written during a query_npc turn
    env.npcMemoryRepo.append({
      id: 'mem-order',
      campaignId: 'c1',
      sessionId,
      npcId: 'npc-burne',
      npcName: 'Burne',
      memory: consolidationMemory,
      importance: 'major',
      incorporated: false,
      createdAt: new Date().toISOString(),
    });

    const result = await env.coordinator.endSession(sessionId);

    // Memory written before endSession must appear in recap (proves it was compiled)
    expect(result.recapMarkdown).toContain(consolidationMemory);
  });

  // ── History summarisation (Spec §16 step 17) ─────────────────────────────

  it('history is summarised in the background once gmHistoryWindowSize is exceeded', async () => {
    // Window of 4 messages. After startSession: 2 messages; after turn 1: 4; after turn 2: 6.
    // Turn 2 leaves 6 > 4, so a summary starts in the background right after it.
    // The next turn waits for it, applies it, then plays on the shortened history.
    const summaryText = 'The party investigated the market.';

    const env = buildTestEnv(
      [
        textResp('Rules: roll d20.'), // rules summary
        textResp('You are in the market.'), // opening (history: 2 msgs)
        textResp('You see a shadow.'), // turn 1 (history: 4 msgs after)
        textResp('The shadow moves.'), // turn 2 (history: 6 msgs after)
        textResp(summaryText), // background summary, started after turn 2
        textResp('The shadow disappears.'), // turn 3 narrative, after the summary is applied
        textResp('A second summary.'), // background summary after turn 3 (history is long again)
      ],
      { gmHistoryWindowSize: 4 },
    );
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    await env.coordinator.submitTurn(sessionId, 'Turn 1');
    await env.coordinator.submitTurn(sessionId, 'Turn 2');
    await env.coordinator.submitTurn(sessionId, 'Turn 3');

    const calls = (env.provider.complete as jest.Mock).mock.calls;
    expect(calls).toHaveLength(7);

    // The summary call saw the older messages plus the archivist prompt, and no tools.
    const summaryRequest = calls[4][0];
    expect(summaryRequest.tools).toEqual([]);
    expect(JSON.stringify(summaryRequest.messages.at(-1))).toContain('continuity archivist');

    // Turn 3 started from the summary, not from the raw opening.
    const turn3Request = calls[5][0];
    expect(String(turn3Request.messages[0].content)).toContain('[Session Summary — earlier events]');
    expect(String(turn3Request.messages[0].content)).toContain(summaryText);

    expect(env.sessionRepo.loadState(sessionId)!.turnCount).toBe(3);
  });

  // ── Full flow integration ────────────────────────────────────────────────

  it('full start→turn→resume→end flow completes successfully', async () => {
    const env = buildTestEnv([
      ...START_RESPONSES, // startSession: 2 calls
      TURN_RESPONSE, // turn 1: 1 call
      ...RESUME_RESPONSES, // resumeSession: 2 calls
      textResp('Another turn.'), // turn 2 after resume: 1 call
      textResp(writeupJson('dynamic')), // endSession writeup: 1 call
    ]);
    env.campaignRepo.create(makeCampaign('c1'));

    const { sessionId } = await env.coordinator.startSession('c1');
    await env.coordinator.submitTurn(sessionId, 'Turn 1');
    await env.coordinator.resumeSession(sessionId);
    await env.coordinator.submitTurn(sessionId, 'Turn 2');
    const end = await env.coordinator.endSession(sessionId);

    expect(end.sessionId).toBe(sessionId);
    expect(end.recapMarkdown).toBeTruthy();

    const session = env.sessionRepo.getById(sessionId);
    expect(session!.status).toBe('completed');
    expect(session!.recapMarkdown).toBeTruthy();
    expect(session!.writeupJson).toBeTruthy();
  });
});

