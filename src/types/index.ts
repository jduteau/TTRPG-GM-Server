// ============================================================================
// Core LLM Provider Types
// ============================================================================

export type LLMRole = 'system' | 'user' | 'assistant';

export interface TextContentBlock {
  type: 'text';
  content: string;
}

export interface ToolUseContentBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultContentBlock {
  type: 'tool_result';
  toolUseId: string;
  content: string;
}

/** References an Anthropic Files API document by ID. Used by RulesAgent file mode. */
export interface DocumentContentBlock {
  type: 'document';
  fileId: string;
  title?: string;
}

/** Model reasoning. Must be sent back unmodified while its tool loop is still running. */
export interface ThinkingContentBlock {
  type: 'thinking';
  thinking: string;
  signature: string;
}

export interface RedactedThinkingContentBlock {
  type: 'redacted_thinking';
  data: string;
}

export type ContentBlock =
  | TextContentBlock
  | ToolUseContentBlock
  | ToolResultContentBlock
  | DocumentContentBlock
  | ThinkingContentBlock
  | RedactedThinkingContentBlock;

export interface LLMMessage {
  role: LLMRole;
  content: string | ContentBlock[];
}

export interface LLMTool {
  name: string;
  description: string;
  inputSchema: object;
}

export type EffortLevel = 'low' | 'medium' | 'high';

export interface LLMRequest {
  /** Cache tools and system prompt for an hour, for agents whose calls can be far apart. */
  longCache?: boolean;
  messages: LLMMessage[];
  tools?: LLMTool[];
  maxTokens?: number;
  systemPrompt?: string;
  /** Called with each text token as it streams from the provider. Optional. */
  onTextDelta?: (delta: string) => void;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface LLMResponse {
  content: string;
  toolCalls?: ToolCall[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'pause_turn' | 'refusal';
  /** The full assistant turn, in order. Set when it carries thinking that must be replayed with tool results. */
  contentBlocks?: ContentBlock[];
  usage: { inputTokens: number; outputTokens: number };
}

export interface LLMProvider {
  complete(request: LLMRequest): Promise<LLMResponse>;
  embed?(texts: string[]): Promise<number[][]>;
  /**
   * Uploads a file to the provider's Files API and returns the opaque file ID.
   * Optional — providers that don't support file uploads may omit this method.
   */
  uploadFile?(filePath: string, fileName: string): Promise<string>;
}

export interface LLMProviderConfig {
  apiKey: string;
  model: string;
  maxTokens?: number;
  /** How much the model thinks. Only sent to models that support it. */
  effort?: EffortLevel;
  /** Request timeout in milliseconds. Defaults to 120 000 ms (2 minutes). */
  timeoutMs?: number;
}

// ============================================================================
// Campaign & Config Types
// ============================================================================

export const STATE_PAGE_PATH = 'Wiki/State/Current-Session';

/**
 * Optional page of facts everyone in the setting knows (current year, distances,
 * directions, recent history). Given to the GM and every NPC agent in full.
 */
export const COMMON_KNOWLEDGE_PAGE_PATH = 'Wiki/World/Common-Knowledge';

export interface CampaignConfig {
  githubRepo?: string;
  githubBranch?: string;
  statePageTemplate: string;
  partyLineTemplate: string;
  campaignInstructions?: string;
  rulesInstructions?: string;
  /**
   * How tightly the GM must follow the wiki.
   *  - 'strict': published-module play; the wiki is canon and the GM may not invent beyond it.
   *  - 'open':   improvised play; the GM invents freely but never contradicts the wiki. (default)
   */
  worldCanon?: 'strict' | 'open';
  /**
   * House rules for the rules calculator. All off by default: by the book, a natural 20
   * or 1 does nothing special on an attack, and a natural 20 doesn't save.
   */
  houseRules?: {
    naturalTwentyHits?: boolean;
    naturalOneMisses?: boolean;
    naturalTwentySaves?: boolean;
  };
}

export interface Campaign {
  id: string;
  name: string;
  rulesSystem: string;
  createdAt: string;
  configJson: CampaignConfig;
}

// ============================================================================
// Wiki Index Types
// ============================================================================

export interface WikiPage {
  title: string;
  path: string;
  frontmatter: Record<string, unknown>;
  content: string;
  gmOnly: boolean;
  lastModified: string;
}

export interface IndexedPage {
  title: string;
  path: string;
  namespacePath: string;
  frontmatter: Record<string, unknown>;
  body: string;
  outboundLinks: string[];
  pageType: string | null;
  entityType: string | null;
  domain: string | null;
  namespace: string;
  status: string | null;
  gmOnly: boolean;
  aliases: string[];
  confidence: string | null;
  lastModified: number;
}

export type PageMap = Map<string, IndexedPage>;

export interface WikiQueryInput {
  pageTitle?: string;
  searchText?: string;
  entityType?: 'pc' | 'npc' | 'location' | 'faction';
  domain?: 'conspiracy' | 'world' | 'lore' | 'module' | 'state';
  pageType?: 'entity' | 'project' | 'knowledge' | 'hub';
  namespace?: string;
  tags?: string[];
  status?: string;
  followLinks?: boolean;
  linkDepth?: number;
  maxPages?: number;
}

export interface WikiQueryOutput {
  pages: WikiPage[];
  truncated: boolean;
  totalMatches: number;
}

export interface PcSnapshot {
  name: string;
  wikiPath: string;
  fields: Record<string, unknown>;
}

export interface SessionBriefingInput {
  statePagePath: string;
}

export interface SessionBriefing {
  currentLocation: WikiPage | null;
  situation: string;
  activeThreads: WikiPage[];
  lastSessionPage: WikiPage | null;
  partyMembers: PcSnapshot[];
  /** The state page's frontmatter (situation, location, Masks team_pool). */
  stateFields?: Record<string, unknown>;
  suggestedPrewarms: string[];
  rawPages: WikiPage[];
}

// ============================================================================
// Agent Tool I/O Types
// ============================================================================

// roll_dice
export interface RollDiceInput {
  expression: string;
  reason?: string;
  secret?: boolean;
}

export interface RollDiceOutput {
  expression: string;
  rolls: number[];
  modifier: number;
  /** Set when the expression ends in *K: the total is (dice + modifier) * multiplier. */
  multiplier?: number;
  total: number;
  reason?: string;
}

// query_wiki — see WikiQueryInput / WikiQueryOutput above

// query_rules
export interface QueryRulesInput {
  question: string;
}

export interface QueryRulesOutput {
  ruling: 'found' | 'gap' | 'ambiguous';
  answer: string;
  ruleSection?: string;
  gapDescription?: string;
}

// spawn_npc
export interface SpawnNpcInput {
  name: string;
  hint?: string;
  isGroup?: boolean;
}

export interface SpawnNpcOutput {
  success: true;
  npcId: string;
  name: string;
  hasWikiPage: boolean;
}

export interface SpawnNpcOutputNoHint {
  success: false;
  reason: 'no_wiki_page_no_hint';
  message: string;
}

// query_npc
export interface QueryNpcInput {
  npcId: string;
  prompt: string;
}

export interface QueryNpcOutput {
  npcId: string;
  name: string;
  response: string;
}

// update_scene_context
export interface UpdateSceneContextInput {
  context: string;
}

export interface UpdateSceneContextOutput {
  acknowledged: true;
}

/** A character whose HP, spells and conditions the GM tracks across turns. */
// ============================================================================
// NPC Types
// ============================================================================

export interface NpcContext {
  npcId: string;
  name: string;
  description: string;
  personality: string;
  role: string;
  trueAllegiance: string;
  partyRelationship: string;
  gmTruth: string;
  combatStats?: string;
  knowledge: string;
  /** Full body of the NPC's own wiki page. Most vaults keep role, knowledge etc. here. */
  pageContent?: string;
  /** Body of the campaign's Common Knowledge page, if it has one. */
  commonKnowledge?: string;
  worldCanon?: 'strict' | 'open';
  memories: string[];
  wikiPath?: string;
  allowedWikiPaths: string[];
  isGroup: boolean;
}

export interface NpcAgentState {
  npcId: string;
  npcName: string;
  history: LLMMessage[];
  allowedWikiPaths: string[];
}

export interface NpcMemorySummary {
  skip: boolean;
  memory?: string;
  importance?: 'minor' | 'major';
}

export interface NpcMemoryRecord {
  id: string;
  campaignId: string;
  sessionId: string;
  npcId: string;
  npcName: string;
  memory: string;
  importance: 'minor' | 'major';
  incorporated: boolean;
  createdAt: string;
}

// ============================================================================
// Session State
// ============================================================================

export interface PendingWikiPage {
  type: 'wiki_page';
  name: string;
  hint: string;
  firstAppearedTurn: number;
}

export interface PendingRuling {
  type: 'rules_gap' | 'rules_ambiguity';
  question: string;
  rulesAgentResponse: string;
  turn: number;
}

/** A problem the rules module found on a PC sheet at session start. */
export interface PendingSheetCheck {
  type: 'sheet_check';
  problem: string;
}

export type PendingOperatorItem = PendingWikiPage | PendingRuling | PendingSheetCheck;

export interface SessionState {
  sessionId: string;
  campaignId: string;
  gmHistory: LLMMessage[];
  activeNpcs: Record<string, NpcAgentState>;
  sceneContext: string;
  turnCount: number;
  pcStateJson: Record<string, PcSnapshot>;
  /** GM-tracked HP, spells and conditions, keyed by lower-case name. */
  /** The rules tracker's saved state (src/rules/state-store.ts TrackedStateJson). */
  partyState?: unknown;
  pendingOperatorItems: PendingOperatorItem[];
  updatedAt: string;
}

export interface Session {
  id: string;
  campaignId: string;
  sessionNumber: number;
  startedAt: string;
  endedAt: string | null;
  status: 'active' | 'completed' | 'abandoned';
  writeupJson: string | null;
  recapMarkdown: string | null;
  /** Session instructions given at start; reapplied on resume. */
  instructions?: string | null;
}

// ============================================================================
// XP Award Types (OSRIC v3 / Feats of Exploration)
// ============================================================================

export interface MonsterXpEntry {
  creature: string;
  count: number;
  xpEach: number;
  subtotal: number;
}

export interface TreasureXpEntry {
  description: string;
  gpValue: number;
}

export interface ExplorationFeat {
  feat: string;
  tier: 'minor' | 'major' | 'extraordinary' | 'campaign';
  instances: number;
  description: string;
  /** Total XP for all instances of this feat: tier% × partyTxp × instances. */
  totalXp: number;
  /** Per-PC share: totalXp ÷ playerCount. */
  xpPerShare: number;
}

export interface XpAwards {
  partyTxp: number;
  playerCount: number;
  monsterXp: MonsterXpEntry[];
  treasureXp: TreasureXpEntry[];
  explorationFeats: ExplorationFeat[];
  /** Total XP awarded to each PC this session, keyed by PC name. */
  perCharacterXp: Record<string, number>;
}

// ============================================================================
// Session Writeup
// ============================================================================

export interface NpcChange {
  npcId: string;
  npcName: string;
  wikiPath: string;
  changeType: 'new_encounter' | 'relationship_change' | 'knowledge_gained' | 'status_change';
  newStatus?: string;
  description: string;
}

export interface CharacterState {
  name: string;
  wikiPath: string;
  statChanges: Record<string, unknown>;
  notes?: string;
}

export interface PartyChange {
  characterStates: CharacterState[];
  location: string;
  situation: string;
}

export interface QuestProgress {
  moduleOrThread: string;
  wikiPath?: string;
  update: string;
}

export interface SessionWriteup {
  sessionId: string;
  summary: string;
  narrative: string;
  keyEvents: string[];
  npcChanges: NpcChange[];
  worldStateChanges: string[];
  partyStateChanges: PartyChange;
  questProgress: QuestProgress[];
  openThreads: string[];
  pendingOperatorItems: PendingOperatorItem[];
  /** XP awards for the session. Present for OSRIC v3 and compatible systems. */
  xpAwards?: XpAwards;
}

// ============================================================================
// REST API Types
// ============================================================================

export interface RollSummary {
  expression: string;
  /** Individual die values before modifier is applied. */
  rolls: number[];
  modifier: number;
  total: number;
  reason?: string;
}

/** A single element of an ordered turn output. */
export type TurnSegment =
  | ({ type: 'roll' } & RollSummary)
  | { type: 'text'; content: string }
  /** A partial text token streamed while the LLM is still generating. */
  | { type: 'text_delta'; content: string };

/** Metadata sent in the SSE `done` event when a turn completes.
 *  Individual TurnSegments (rolls and text) are streamed via `segment` events before this. */
export interface TurnResponse {
  turnId: string;
  sessionId: string;
  turnNumber: number;
}

export interface ApiError {
  error: string;
  code: string;
  details?: unknown;
}

export interface WikiIndexStats {
  pageCount: number;
  lastIndexed: string;
  vaultPath: string;
  /** The wiki branch read, when the campaign syncs from GitHub. */
  branch?: string;
}

export interface SessionStartResult {
  sessionId: string;
  sessionNumber: number;
  output: TurnSegment[];
  wikiStats: WikiIndexStats;
}

export interface SessionResumeResult {
  sessionId: string;
  output: TurnSegment[];
}

export interface SessionEndResult {
  sessionId: string;
  recapMarkdown: string;
}

export interface HealthResponse {
  status: 'ok';
  campaigns: number;
  wikiStats: Record<string, WikiIndexStats>;
}

// ============================================================================
// Dice Roll DB Record
// ============================================================================

export interface DiceRollRecord {
  id: string;
  sessionId: string;
  agentId: string;
  turnId: string | null;
  expression: string;
  rollsJson: string;
  modifier: number;
  total: number;
  reason: string | null;
  secret: boolean;
  createdAt: string;
}

export interface TurnRecord {
  id: string;
  sessionId: string;
  turnNumber: number;
  playerInput: string | null;
  gmOutput: string;
  createdAt: string;
}
