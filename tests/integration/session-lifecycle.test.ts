/**
 * Full session lifecycle integration test.
 * Tests the complete start → turns → resume → end flow.
 * Spec §16 step 16.
 *
 * These tests require a running coordinator with mocked LLM provider and test vault.
 */
describe('Session Lifecycle', () => {
  it.todo('startSession creates a session record and returns opening GM output');
  it.todo('submitTurn appends turn to turns table and updates session_state');
  it.todo('session_state.turnCount increments after each turn');
  it.todo('resumeSession restores gm_history and active NPCs from session_state');
  it.todo('endSession retires NPC agents BEFORE compiling recap');
  it.todo('endSession recap includes NPC retirement memories');
  it.todo('endSession marks all npc_memories as incorporated=true');
  it.todo('endSession recap includes pendingOperatorItems from session_state');
  it.todo('session status is set to completed after endSession');
  it.todo('recap is retrievable via GET /sessions/:id/recap after endSession');
});
