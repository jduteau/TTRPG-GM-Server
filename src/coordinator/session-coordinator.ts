import {
  SessionEndResult,
  SessionResumeResult,
  SessionStartResult,
  TurnResponse,
  WikiIndexStats,
} from '../types';

/**
 * Session Coordinator — the central orchestrator for all session activity.
 *
 * Not an LLM agent. Its methods are called directly by the REST API route handlers.
 * Owns session lifecycle, inter-agent orchestration, and tool dispatch.
 *
 * Spec §3.
 *
 * Tool dispatch routing:
 *   roll_dice      → DiceRoller (concurrent-safe)
 *   query_wiki     → WikiIndex.query() (concurrent-safe; NPC scope enforced here)
 *   query_rules    → RulesAgent.ask() (concurrent-safe)
 *   spawn_npc      → wiki lookup + NpcContext assembly + NpcAgent instantiation (serial)
 *   query_npc      → NpcAgent.think() + memory consolidation (serial)
 *   update_combat  → combatState mutation (serial)
 *
 * Parallel vs serial batch rule (spec §3.1):
 *   Pure concurrent batch (only roll_dice, query_wiki, query_rules): execute in parallel.
 *   Any serial tool in batch (spawn_npc, query_npc, update_combat): execute entire batch in order.
 *
 * maxToolCallsPerTurn (default 10): on limit, inject system message and disable tools.
 * maxNpcAgentsPerTurn (default 3): excess query_npc calls receive busy message.
 */
export class SessionCoordinator {
  // TODO: Inject dependencies via constructor:
  // - LLMProvider (primary, for GM and NPC agents)
  // - LLMProvider (rules, lower temperature)
  // - WikiIndex (per campaign, or map of campaignId → WikiIndex)
  // - SessionRepository
  // - NpcMemoryRepository
  // - CampaignRepository
  // - Config (maxToolCallsPerTurn, maxNpcAgentsPerTurn, gmHistoryWindowSize)

  /**
   * Starts a new session for a campaign.
   * Spec §10.1.
   *
   * Sequence:
   * 1. Create Session record (status='active')
   * 2. Trigger wiki reindex
   * 3. wikiIndex.sessionBriefing() → world_context
   * 4. RulesAgent generates rules summary
   * 5. GmAgent instantiated with assembled system prompt
   * 6. NPC agents pre-warmed from suggestedPrewarms
   * 7. GM sent opening prompt
   * 8. session_state saved (turn 0)
   */
  async startSession(
    campaignId: string,
    instructions?: string
  ): Promise<SessionStartResult> {
    // TODO: Implement
    void campaignId;
    void instructions;
    throw new Error('SessionCoordinator.startSession not implemented');
  }

  /**
   * Resumes a mid-session interruption.
   * Spec §10.2.
   */
  async resumeSession(sessionId: string): Promise<SessionResumeResult> {
    // TODO: Implement
    // 1. Load session_state from SQLite
    // 2. Trigger wiki reindex
    // 3. GmAgent reinstantiated with restored gm_history_json
    // 4. Active NPC agents reinstantiated from active_npcs_json
    // 5. GM sent re-orientation prompt
    void sessionId;
    throw new Error('SessionCoordinator.resumeSession not implemented');
  }

  /**
   * Processes a player turn — the core game loop.
   * Spec §3.1 (tool call loop) + §10.3.
   *
   * Tool call loop:
   * 1. Append player input to GM history
   * 2. Run GM tool call loop:
   *    a. Call LLM
   *    b. If end_turn: return narrative
   *    c. If max_tokens: handle truncation (ask to continue, or return partial on second truncation)
   *    d. If tool_use: dispatch tools (parallel or serial per batch policy), inject results, loop
   *    e. If toolCallCount > maxToolCallsPerTurn: inject limit message, set tools=[] for next call
   * 3. Save turn to turns table
   * 4. Overwrite session_state
   * 5. Return TurnResponse (with gm_only output guard applied)
   */
  async submitTurn(sessionId: string, input: string): Promise<TurnResponse> {
    // TODO: Implement
    void sessionId;
    void input;
    throw new Error('SessionCoordinator.submitTurn not implemented');
  }

  /**
   * Ends a session.
   * Spec §10.4.
   *
   * Sequence (ORDER MATTERS):
   * 1. Prompt GM for SessionWriteup JSON (retry max 2× on malformed response)
   * 2. Retire all active NPC agents (final memory consolidation → npc_memories first)
   * 3. Compile Session Recap Document
   * 4. Mark all npc_memories for session as incorporated=true
   * 5. Mark session as completed
   * 6. Return recap
   */
  async endSession(sessionId: string): Promise<SessionEndResult> {
    // TODO: Implement
    void sessionId;
    throw new Error('SessionCoordinator.endSession not implemented');
  }

  /**
   * Triggers a wiki reindex for a campaign.
   * Spec §3.2 bullet 7 + §6.5.
   */
  async reindexWiki(campaignId: string): Promise<WikiIndexStats> {
    // TODO: Implement — call wikiIndex.rebuild() for the campaign and return stats
    void campaignId;
    throw new Error('SessionCoordinator.reindexWiki not implemented');
  }

  // ── Private: tool dispatch ────────────────────────────────────────────────

  /**
   * Determines whether a batch of tool calls contains any serial tools.
   * Serial tools: spawn_npc, query_npc, update_combat.
   * If any serial tool is present, entire batch executes in emitted order.
   */
  private static batchIsSerial(toolNames: string[]): boolean {
    const serialTools = new Set(['spawn_npc', 'query_npc', 'update_combat']);
    return toolNames.some((name) => serialTools.has(name));
  }

  // TODO: Add private methods:
  // - runGmToolLoop(sessionId): runs the full tool call loop for one player turn
  // - dispatchTool(toolCall, sessionState): routes to correct handler
  // - handleRollDice(input): calls DiceRoller, saves to dice_rolls
  // - handleQueryWiki(input, npcAllowedPaths?): calls WikiIndex.query()
  // - handleQueryRules(input, sessionState): calls RulesAgent.ask(), records PendingRuling if needed
  // - handleSpawnNpc(input, sessionState): wiki lookup + NpcContext assembly + agent instantiation
  // - handleQueryNpc(input, sessionState): NpcAgent.think() + memory consolidation
  // - handleUpdateCombat(input, sessionState): mutates combatState in place
  // - spawnNpcFromWiki(name, isGroup, sessionState): happy path with wiki page
  // - spawnNpcFromHint(name, hint, isGroup, sessionState): emergent NPC path
  // - retireNpcAgent(npcId, sessionState): final memory consolidation + npc_memories insert
  // - summariseGmHistory(history): sliding window summarisation when > gmHistoryWindowSize
  // - applyGmOnlyGuard(text): delegates to GmAgent.sanitiseOutput()
  // - buildStatePageBlock(writeup, pcState, template): formats state page for recap
}
