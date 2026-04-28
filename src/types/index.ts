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

export type ContentBlock = TextContentBlock | ToolUseContentBlock | ToolResultContentBlock;

export interface LLMMessage {
  role: LLMRole;
  content: string | ContentBlock[];
}

export interface LLMTool {
  name: string;
  description: string;
  inputSchema: object;
}

export interface LLMRequest {
  messages: LLMMessage[];
  tools?: LLMTool[];
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface LLMResponse {
  content: string;
  toolCalls?: ToolCall[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens';
  usage: { inputTokens: number; outputTokens: number };
}

export interface LLMProvider {
  complete(request: LLMRequest): Promise<LLMResponse>;
  embed?(texts: string[]): Promise<number[][]>;
}

export interface LLMProviderConfig {
  apiKey: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
}

// ============================================================================
// Campaign & Config Types
// ============================================================================

export interface PcStatFieldMapping {
  currentHp: string;
  maxHp: string;
  armourClass: string;
  combatStat: string;
  level: string;
  xpCurrent?: string;
  xpNextLevel?: string;
}

export interface CampaignConfig {
  vaultPath: string;
  statePagePath: string;
  statePageTemplate: string;
  pcStatFields: PcStatFieldMapping;
  gameSystem: string;
  setting: string;
  sessionInstructions?: string;
  rulesInstructions?: string;
}

export interface Campaign {
  id: string;
  name: string;
  setting: string | null;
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
  linkedPages: WikiPage[];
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
  campaignId: string;
  statePagePath: string;
  pcStatFields: Record<string, string>;
}

export interface SessionBriefing {
  currentLocation: WikiPage | null;
  situation: string;
  activeThreads: WikiPage[];
  lastSessionPage: WikiPage | null;
  partyMembers: PcSnapshot[];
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

// update_combat
export type CombatAction =
  | 'start_combat'
  | 'end_combat'
  | 'set_initiative'
  | 'update_hp'
  | 'set_condition'
  | 'clear_condition'
  | 'next_round';

export interface CombatantInput {
  id: string;
  name: string;
  maxHp: number;
  currentHp: number;
  isNpc: boolean;
  npcAgentId?: string;
}

export interface UpdateCombatInput {
  action: CombatAction;
  combatantId?: string;
  value?: number | string;
  combatants?: CombatantInput[];
}

export interface UpdateCombatOutput {
  combatState: CombatState;
}

// ============================================================================
// Combat State
// ============================================================================

export interface InitiativeEntry {
  combatantId: string;
  name: string;
  initiative: number;
  isPlayer: boolean;
}

export interface Combatant {
  id: string;
  name: string;
  maxHp: number;
  currentHp: number;
  conditions: string[];
  isNpc: boolean;
  npcAgentId?: string;
}

export interface CombatState {
  inCombat: boolean;
  round: number;
  initiativeOrder: InitiativeEntry[];
  combatants: Combatant[];
}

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
  memories: string[];
  wikiPath?: string;
  allowedWikiPaths: string[];
  isGroup: boolean;
}

export interface NpcAgentState {
  npcId: string;
  npcName: string;
  history: LLMMessage[];
  systemPrompt: string;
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

export type PendingOperatorItem = PendingWikiPage | PendingRuling;

export interface SessionState {
  sessionId: string;
  campaignId: string;
  gmHistory: LLMMessage[];
  activeNpcs: Record<string, NpcAgentState>;
  combatState: CombatState | null;
  lastSceneDescription: string;
  turnCount: number;
  pcStateJson: Record<string, PcSnapshot>;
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
}

// ============================================================================
// REST API Types
// ============================================================================

export interface TurnResponse {
  turnId: string;
  sessionId: string;
  output: string;
  rolls: RollSummary[];
  turnNumber: number;
}

export interface RollSummary {
  expression: string;
  total: number;
  reason?: string;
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
}

export interface SessionStartResult {
  sessionId: string;
  sessionNumber: number;
  output: string;
  wikiStats: WikiIndexStats;
}

export interface SessionResumeResult {
  sessionId: string;
  output: string;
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
