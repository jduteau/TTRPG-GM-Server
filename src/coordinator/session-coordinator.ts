import * as fs from 'fs';
import * as crypto from 'crypto';
import * as path from 'path';
import Database from 'better-sqlite3';
import {
  CampaignConfig,
  ContentBlock,
  DiceRollRecord,
  LLMMessage,
  LLMProvider,
  LLMProviderConfig,
  LLMTool,
  NpcAgentState,
  NpcContext,
  NpcMemoryRecord,
  PcSnapshot,
  PendingOperatorItem,
  PendingRuling,
  PendingWikiPage,
  QueryRulesInput,
  RollDiceInput,
  RollDiceOutput,
  RollSummary,
  Session,
  Campaign,
  SessionBriefing,
  SessionEndResult,
  SessionResumeResult,
  SessionStartResult,
  SessionState,
  SessionWriteup,
  SpawnNpcInput,
  SpawnNpcOutput,
  SpawnNpcOutputNoHint,
  STATE_PAGE_PATH,
  COMMON_KNOWLEDGE_PAGE_PATH,
  ToolCall,
  TurnRecord,
  TurnSegment,
  UpdateSceneContextInput,
  WikiIndexStats,
  WikiQueryInput,
  WikiQueryOutput,
} from '../types';
import { AppConfig } from '../config';
import { AnthropicProvider } from '../llm/anthropic-provider';
import { OpenAIProvider } from '../llm/openai-provider';
import { GmAgent } from '../agents/gm-agent';
import { NpcAgent } from '../agents/npc-agent';
import { RulesAgent } from '../agents/rules-agent';
import { WikiIndex } from '../wiki/wiki-index';
import { DieRoller, roll, secureDie } from '../tools/dice-roller';
import { ReferenceIndex } from '../tools/reference-index';
import type { DiceService, RulesContext, RulesModule, RulesTool } from '../rules/module';
import { StateStore } from '../rules/state-store';
import { moduleTools } from '../rules/generic-tools';
import { rulesModuleFor } from '../rules/registry';
import '../rules/modules';
import { insertDiceRoll } from '../persistence/dice-roll.helper';
import { CampaignRepository } from '../persistence/repositories/campaign.repo';
import { SessionRepository } from '../persistence/repositories/session.repo';
import { NpcRepository, NpcRecord } from '../persistence/repositories/npc.repo';
import { NpcMemoryRepository } from '../persistence/repositories/npc-memory.repo';
import { generateRecap, SheetUpdate } from '../recap/recap-generator';
import { logger } from '../logger';

// ── Per-session in-memory runtime ────────────────────────────────────────────

interface SessionRuntime {
  campaignId: string;
  sessionId: string;
  sessionNumber: number;
  gmAgent: GmAgent;
  rulesAgent: RulesAgent;
  activeNpcs: Map<string, NpcAgent>;
  sceneContext: string;
  turnCount: number;
  pcStateJson: Record<string, PcSnapshot>;
  /** The rules module, its tools, reference indexes and the tracker. */
  rules: RulesRuntime;
  pendingOperatorItems: PendingOperatorItem[];
  /** The adventure module text, cached for rules tools. */
  moduleText?: string;
  /** A history summary running in the background after a turn. */
  summaryInFlight?: Promise<void>;
  /** A finished summary, applied at the start of the next turn. */
  readySummary?: { replaced: LLMMessage[]; summary: string };
}

interface RulesRuntime {
  module: RulesModule;
  tools: Map<string, RulesTool>;
  /** Loaded reference indexes, keyed by lookup tool name. */
  references: Record<string, ReferenceIndex>;
  state: StateStore;
}

/** Built-in GM tools that don't count toward maxToolCallsPerTurn. */
const UNCOUNTED_CORE_TOOLS = new Set(['roll_dice', 'update_scene_context']);

// ── Dependency injection interface ───────────────────────────────────────────

export interface SessionCoordinatorDeps {
  config: AppConfig;
  wikiIndexes: Map<string, WikiIndex>;
  campaignRepo: CampaignRepository;
  sessionRepo: SessionRepository;
  npcRepo: NpcRepository;
  npcMemoryRepo: NpcMemoryRepository;
  getDb: (campaignId: string) => Database.Database;
  /**
   * Optional provider factory — overrides the default createProvider() behaviour.
   * Inject a mock factory in tests to avoid real HTTP calls.
   */
  providerFactory?: (overrides?: {
    maxTokens?: number;
    model?: string;
  }) => LLMProvider;
  /** Source of die results. Tests inject fixed sequences; play uses crypto. */
  dieRoller?: DieRoller;
}

/**
 * Session Coordinator — the central orchestrator for all session activity.
 *
 * Not an LLM agent. Its methods are called directly by the REST API route handlers.
 * Owns session lifecycle, inter-agent orchestration, and tool dispatch.
 *
 * Spec §3.
 *
 * Tool dispatch routing:
 *   roll_dice           → DiceRoller (concurrent-safe)
 *   query_wiki          → WikiIndex.query() (concurrent-safe; NPC scope enforced here)
 *   query_rules         → RulesAgent.ask() (concurrent-safe)
 *   spawn_npc           → wiki lookup + NpcContext assembly + NpcAgent instantiation (serial)
 *   query_npc           → NpcAgent.think() + memory consolidation (serial)
 *   update_scene_context → sceneContext string update (not serial)
 *
 * Parallel vs serial batch rule (spec §3.1):
 *   Pure concurrent batch (only roll_dice, query_wiki, query_rules, update_scene_context): execute in parallel.
 *   Any serial tool in batch (spawn_npc, query_npc): execute entire batch in order.
 *
 * maxToolCallsPerTurn (default 10): on limit, inject system message and disable tools.
 * maxNpcAgentsPerTurn (default 3): excess query_npc calls receive busy message.
 */
/** Sheet and tracked values compare equal when they mean the same: +1 and 1, lists in any order. */
function sameSheetValue(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): string => {
    if (Array.isArray(v)) return v.map((x) => String(x).trim().toLowerCase()).sort().join('|');
    if (typeof v === 'string' && /^[+-]?\d+(\.\d+)?$/.test(v.trim())) return String(Number(v));
    return String(v ?? '').trim().toLowerCase();
  };
  return norm(a) === norm(b);
}

export class SessionCoordinator {
  private readonly config: AppConfig;
  private readonly wikiIndexes: Map<string, WikiIndex>;
  private readonly campaignRepo: CampaignRepository;
  private readonly sessionRepo: SessionRepository;
  private readonly npcRepo: NpcRepository;
  private readonly npcMemoryRepo: NpcMemoryRepository;
  private readonly getDb: (campaignId: string) => Database.Database;
  private readonly dieRoller: DieRoller;
  private readonly providerFactory?: (overrides?: {
    maxTokens?: number;
    model?: string;
  }) => LLMProvider;
  private readonly runtimes = new Map<string, SessionRuntime>();
  private readonly endingSessions = new Map<string, Promise<SessionEndResult>>();

  constructor(deps: SessionCoordinatorDeps) {
    this.config = deps.config;
    this.wikiIndexes = deps.wikiIndexes;
    this.campaignRepo = deps.campaignRepo;
    this.sessionRepo = deps.sessionRepo;
    this.npcRepo = deps.npcRepo;
    this.npcMemoryRepo = deps.npcMemoryRepo;
    this.getDb = deps.getDb;
    this.dieRoller = deps.dieRoller ?? secureDie;
    this.providerFactory = deps.providerFactory;
  }

  // ── LLM Provider Factory ─────────────────────────────────────────────────

  private createProvider(overrides?: {
    maxTokens?: number;
    model?: string;
    effort?: 'low' | 'medium' | 'high';
  }): LLMProvider {
    if (this.providerFactory) {
      return this.providerFactory(overrides);
    }
    const cfg = this.config.llm;
    const apiKey = process.env[cfg.apiKeyEnvVar];
    if (!apiKey) {
      throw new Error(`LLM API key not found in env var: ${cfg.apiKeyEnvVar}`);
    }
    const providerConfig: LLMProviderConfig = {
      apiKey,
      model: overrides?.model ?? cfg.model,
      maxTokens: overrides?.maxTokens ?? cfg.maxTokens,
      effort: overrides?.effort ?? cfg.effort,
    };
    return cfg.provider === 'anthropic'
      ? new AnthropicProvider(providerConfig)
      : new OpenAIProvider(providerConfig);
  }

  /**
   * Hand-picked core rules for a rules system, given to the GM in full in place of the
   * generated summary; empty when the system has none.
   */
  private loadCoreRules(rulesDir: string): string {
    const file = path.join(rulesDir, '_core_rules.txt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim() : '';
  }

  /**
   * Full text of the adventure modules for a campaign, from data/modules/{campaignId}/.
   * Kept outside the wiki vault so that published module text is not synced to GitHub.
   */
  private loadModuleText(campaignId: string): string {
    const dir = path.join(process.cwd(), 'data', 'modules', campaignId);
    if (!fs.existsSync(dir)) return '';
    const text = fs
      .readdirSync(dir)
      .filter((f) => /\.(md|txt)$/i.test(f))
      .sort()
      .map((f) => `### Module file: ${f}\n\n${fs.readFileSync(path.join(dir, f), 'utf-8').trim()}`)
      .join('\n\n');
    if (text) {
      logger.info(`[Coordinator] module text loaded ~${Math.round(text.length / 4)} tokens`);
    }
    return text;
  }

  // ── World Context Builder ────────────────────────────────────────────────

  private static applyTemplate(template: string, fields: Record<string, unknown>): string {
    return template.replace(/\{(\w+)\}/g, (_, key: string) => String(fields[key] ?? ''));
  }

  /** Hand-written check procedures for a rules system; empty when the system has none. */
  private readonly referenceCache = new Map<string, { mtimeMs: number; index: ReferenceIndex | null }>();

  private loadReference(file: string): ReferenceIndex | null {
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
    const cached = this.referenceCache.get(file);
    if (cached && cached.mtimeMs === mtimeMs) return cached.index;
    let index: ReferenceIndex | null = null;
    try {
      index = ReferenceIndex.load(file);
      if (index) logger.info(`[Coordinator] loaded ${index.size} ${index.kind} from ${path.basename(file)}`);
    } catch (err) {
      logger.error(`[Coordinator] could not load rules reference ${file}:`, err);
    }
    this.referenceCache.set(file, { mtimeMs, index });
    return index;
  }

  /**
   * The rules module for a rules directory, with its reference indexes, tools and a
   * tracker restored from saved state (or empty).
   */
  private loadRules(rulesDir: string, saved?: unknown): RulesRuntime {
    const module = rulesModuleFor(rulesDir);
    const references: Record<string, ReferenceIndex> = {};
    for (const ref of module.references) {
      const index = this.loadReference(path.join(rulesDir, ref.file));
      if (index) references[ref.tool.name] = index;
    }
    const tools = new Map<string, RulesTool>();
    for (const tool of moduleTools(module, new Set(Object.keys(references)))) {
      tools.set(tool.definition.name, tool);
    }
    const hook = module.onChange ? module.onChange.bind(module) : undefined;
    const state = StateStore.fromJSON(saved, module.tracker, hook);
    if (module.id !== 'default') logger.info(`[Coordinator] rules module: ${module.id}`);
    return { module, tools, references, state };
  }

  private rulesContext(
    runtime: SessionRuntime,
    sessionId: string,
    rollCollector?: RollSummary[],
    turnId?: string,
  ): RulesContext {
    const dice: DiceService = {
      roll: (expression, reason, options) => {
        const result = roll(expression, this.dieRoller);
        this.recordRoll(result, { expression, reason, secret: options?.secret }, sessionId, 'gm', runtime.campaignId, rollCollector, turnId);
        return result;
      },
    };
    const campaign = this.campaignRepo.getById(runtime.campaignId);
    return {
      module: runtime.rules.module,
      state: runtime.rules.state,
      dice,
      references: runtime.rules.references,
      campaign: campaign?.configJson ?? ({} as CampaignConfig),
      moduleText: () => (runtime.moduleText ??= this.loadModuleText(runtime.campaignId)),
    };
  }

  private loadProcedures(rulesDir: string): string {
    const file = path.join(rulesDir, '_procedures.txt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim() : '';
  }

  /**
   * For the recap: each PC with tracked values on top of the sheet (for the state page
   * template), the sheet fields that changed, and the module's state page values.
   */
  private static trackedRecapFields(runtime: SessionRuntime): {
    pcState: Record<string, PcSnapshot>;
    sheetUpdates: SheetUpdate[];
    pageFields: Record<string, unknown>;
  } {
    const rules = runtime.rules;
    const pcState: Record<string, PcSnapshot> = {};
    const sheetUpdates: SheetUpdate[] = [];
    for (const [key, pc] of Object.entries(runtime.pcStateJson)) {
      const fields = SessionCoordinator.liveFields(pc, rules);
      pcState[key] = { ...pc, fields };
      const changes = Object.keys(pc.fields)
        .filter((f) => f in fields && !sameSheetValue(pc.fields[f], fields[f]))
        .map((f) => ({ field: f, from: pc.fields[f], to: fields[f] }));
      sheetUpdates.push({ name: pc.name, wikiPath: pc.wikiPath, changes });
    }
    return { pcState, sheetUpdates, pageFields: rules.module.pageFields?.(rules.state) ?? {} };
  }

  /** A PC's sheet fields with the tracker's current values on top. */
  private static liveFields(pc: PcSnapshot, rules?: RulesRuntime): Record<string, unknown> {
    const entity = rules?.module.sheetFields ? rules.state.find(pc.name).entity : undefined;
    return { ...pc.fields, ...(entity ? rules!.module.sheetFields!(entity, rules!.state) : {}) };
  }

  private buildWorldContext(briefing: SessionBriefing, campaignConfig: CampaignConfig, rules?: RulesRuntime): string {
    if (briefing.situation.startsWith('[Warning:')) {
      return briefing.situation;
    }

    const lines: string[] = [];

    lines.push('## Current State');
    if (briefing.currentLocation) {
      lines.push(`**Location:** [[${briefing.currentLocation.title}]]`);
    }
    lines.push(`**Situation:** ${briefing.situation}`);
    lines.push('');

    if (briefing.partyMembers.length > 0) {
      lines.push('## Party');
      for (const pc of briefing.partyMembers) {
        const line = SessionCoordinator.applyTemplate(campaignConfig.partyLineTemplate, {
          wikiPath: pc.wikiPath,
          name: pc.name,
          ...SessionCoordinator.liveFields(pc, rules),
        });
        lines.push(/^\s*[-*] /.test(line) ? line.trim() : `- ${line}`);
      }
      lines.push('');
    }

    if (briefing.activeThreads.length > 0) {
      lines.push('## Active Threads');
      for (const thread of briefing.activeThreads) {
        lines.push(`- [[${thread.title}]]`);
      }
      lines.push('');
    }

    if (briefing.lastSessionPage) {
      lines.push(`## Last Session\n[[${briefing.lastSessionPage.title}]]`);
      lines.push('');
    }

    if (briefing.rawPages.length > 0) {
      lines.push('## Wiki Context');
      // Pages are injected in full: a cut-off page reads to the GM as the whole story.
      const seen = new Set<string>();
      for (const page of briefing.rawPages) {
        if (seen.has(page.title)) continue;
        seen.add(page.title);
        lines.push(`### ${page.title}`);
        if (page.content) {
          lines.push(page.content);
        }
        lines.push('');
      }
    }

    return lines.join('\n');
  }

  /** Body of the campaign's Common Knowledge page; empty when the vault has none. */
  private loadCommonKnowledge(campaignId: string): string {
    const page = this.wikiIndexes.get(campaignId)?.getPageByPath(COMMON_KNOWLEDGE_PAGE_PATH);
    return page?.body.trim() ?? '';
  }

  private withCommonKnowledge(worldContext: string, campaignId: string): string {
    const common = this.loadCommonKnowledge(campaignId);
    if (!common) return worldContext;
    return (
      `${worldContext}\n\n## Common Knowledge\n` +
      'Everyone in the setting knows these facts, including NPCs you voice yourself.\n\n' +
      common
    );
  }

  // ── NPC Context Assembly ─────────────────────────────────────────────────

  private assembleNpcContext(
    npcId: string,
    name: string,
    hint: string | undefined,
    wikiResult: WikiQueryOutput,
    memories: NpcMemoryRecord[],
    isGroup: boolean,
    campaignId: string,
  ): NpcContext {
    const mainPage = wikiResult.pages[0] ?? null;
    const fm = mainPage?.frontmatter ?? {};
    const allowedWikiPaths = wikiResult.pages.map((p) => p.path);

    const pageContent = mainPage?.content.trim() ?? '';
    // With no page, the GM's hint is all the NPC has to go on.
    const description =
      (fm['description'] as string | undefined) ?? (pageContent ? '' : (hint ?? ''));

    return {
      npcId,
      name,
      description,
      personality: (fm['personality'] as string | undefined) ?? '',
      role: (fm['role'] as string | undefined) ?? '',
      trueAllegiance:
        (fm['true_allegiance'] as string | undefined) ??
        (fm['trueAllegiance'] as string | undefined) ??
        (fm['allegiance_true'] as string | undefined) ??
        '',
      partyRelationship: (fm['party_relationship'] as string | undefined) ?? '',
      gmTruth: (fm['gm_truth'] as string | undefined) ?? '',
      combatStats: fm['combat_stats'] as string | undefined,
      knowledge: (fm['knowledge'] as string | undefined) ?? '',
      pageContent,
      commonKnowledge: this.loadCommonKnowledge(campaignId),
      worldCanon: this.campaignRepo.getById(campaignId)?.configJson.worldCanon,
      memories: memories.map((m) => m.memory),
      wikiPath: mainPage?.path,
      allowedWikiPaths,
      isGroup,
    };
  }

  // ── Rules Directory Resolution ───────────────────────────────────────────

  /**
   * Resolves the rules directory for a campaign.
   * Rules always live at data/rules/{slugified-rulesSystem}/
   * e.g. rulesSystem "OSRIC v3" → data/rules/osric-v3/
   */
  private resolveRulesDir(campaign: import('../types').Campaign): string {
    const slug = campaign.rulesSystem.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    return path.join(process.cwd(), 'data', 'rules', slug);
}

  // ── Tool Handlers ────────────────────────────────────────────────────────

  private async handleRollDice(
    input: RollDiceInput,
    sessionId: string,
    agentId: string,
    campaignId: string,
    rollCollector?: RollSummary[],
    turnId?: string,
  ): Promise<RollDiceOutput> {
    let result: RollDiceOutput;
    try {
      result = roll(input.expression, this.dieRoller);
    } catch {
      console.warn(
        `[SessionCoordinator] roll() failed for "${input.expression}", using Math.random fallback`,
      );
      const fallback = Math.floor(Math.random() * 20) + 1;
      result = { expression: input.expression, rolls: [fallback], modifier: 0, total: fallback, reason: input.reason };
    }
    this.recordRoll(result, input, sessionId, agentId, campaignId, rollCollector, turnId);
    return result;
  }

  /** Saves a roll to dice_rolls and, unless secret, adds it to the turn's visible rolls. */
  private recordRoll(
    result: Pick<RollDiceOutput, 'expression' | 'rolls' | 'modifier' | 'total'>,
    input: RollDiceInput,
    sessionId: string,
    agentId: string,
    campaignId: string,
    rollCollector?: RollSummary[],
    turnId?: string,
  ): void {
    const record: DiceRollRecord = {
      id: crypto.randomUUID(),
      sessionId,
      turnId: turnId ?? null,
      agentId,
      expression: input.expression,
      rollsJson: JSON.stringify(result.rolls),
      modifier: result.modifier,
      total: result.total,
      reason: input.reason ?? null,
      secret: input.secret ?? false,
      createdAt: new Date().toISOString(),
    };

    try {
      insertDiceRoll(this.getDb(campaignId), record);
    } catch (err) {
      console.error('[SessionCoordinator] insertDiceRoll failed:', err);
    }

    if (rollCollector && !(input.secret ?? false)) {
      rollCollector.push({ expression: result.expression, rolls: result.rolls, modifier: result.modifier, total: result.total, reason: input.reason });
    }
  }

  private handleQueryWiki(
    input: WikiQueryInput,
    campaignId: string,
    npcAllowedPaths?: Set<string>,
  ): WikiQueryOutput {
    const wikiIndex = this.wikiIndexes.get(campaignId);
    if (!wikiIndex) {
      console.warn(`[SessionCoordinator] No wiki index for campaign: ${campaignId}`);
      return { pages: [], truncated: false, totalMatches: 0 };
    }
    try {
      return wikiIndex.query(input, npcAllowedPaths);
    } catch (err) {
      console.error('[SessionCoordinator] wiki query failed:', err);
      return { pages: [], truncated: false, totalMatches: 0 };
    }
  }

  private async handleQueryRules(
    question: string,
    runtime: SessionRuntime,
    turn: number,
  ): Promise<import('../types').QueryRulesOutput> {
    logger.info(`[Coordinator] query_rules turn=${turn} question="${question.slice(0, 120)}${question.length > 120 ? '…' : ''}"`)
    let result: import('../types').QueryRulesOutput;
    try {
      result = await runtime.rulesAgent.ask({ question });
    } catch (err) {
      logger.error('[SessionCoordinator] rules agent failed:', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      return { ruling: 'gap', answer: `Rules agent error: ${errMsg}` };
    }

    logger.info(`[Coordinator] query_rules result ruling=${result.ruling} ruleSection=${result.ruleSection ?? 'n/a'}`);

    if (result.ruling !== 'found') {
      const pending: PendingRuling = {
        type: result.ruling === 'ambiguous' ? 'rules_ambiguity' : 'rules_gap',
        question,
        rulesAgentResponse: result.answer,
        turn,
      };
      runtime.pendingOperatorItems.push(pending);
    }

    return result;
  }

  private async handleSpawnNpc(
    input: SpawnNpcInput,
    runtime: SessionRuntime,
    sessionId: string,
  ): Promise<SpawnNpcOutput | SpawnNpcOutputNoHint> {
    // Return existing agent if already spawned
    const normalizedName = input.name.toLowerCase();
    for (const [id, agent] of runtime.activeNpcs) {
      if (agent.npcName.toLowerCase() === normalizedName) {
        return { success: true, npcId: id, name: agent.npcName, hasWikiPage: true };
      }
    }

    // Wiki lookup
    const wikiResult = this.handleQueryWiki(
      { pageTitle: input.name, followLinks: true, linkDepth: 1, maxPages: 5 },
      runtime.campaignId,
    );
    const hasWikiPage = wikiResult.pages.length > 0;

    if (!hasWikiPage && !input.hint) {
      return {
        success: false,
        reason: 'no_wiki_page_no_hint',
        message: `No wiki page found for "${input.name}" and no hint provided. Provide a hint to spawn this NPC.`,
      };
    }

    // One npcs row per NPC per campaign: reuse the existing row (and its id) when this
    // NPC has appeared in an earlier session, so first/last encountered and status persist.
    let existingNpc: NpcRecord | null = null;
    try {
      existingNpc = this.npcRepo.findByName(runtime.campaignId, input.name);
    } catch (err) {
      console.error('[SessionCoordinator] npcRepo.findByName failed:', err);
    }
    const npcId = existingNpc?.id ?? crypto.randomUUID();
    const now = new Date().toISOString();

    // Load any existing session memories
    let memories: NpcMemoryRecord[] = [];
    try {
      memories = this.npcMemoryRepo.getForSession(npcId, sessionId);
    } catch {}

    const context = this.assembleNpcContext(
      npcId,
      input.name,
      input.hint,
      wikiResult,
      memories,
      input.isGroup ?? false,
      runtime.campaignId,
    );

    // Track missing wiki pages for operator
    if (!hasWikiPage && input.hint) {
      const alreadyTracked = runtime.pendingOperatorItems.some(
        (p) => p.type === 'wiki_page' && p.name === input.name,
      );
      if (!alreadyTracked) {
        const pending: PendingWikiPage = {
          type: 'wiki_page',
          name: input.name,
          hint: input.hint,
          firstAppearedTurn: runtime.turnCount,
        };
        runtime.pendingOperatorItems.push(pending);
      }
    }

    const npcProvider = this.createProvider(this.config.llm.agents.world);
    const npcAgent = new NpcAgent(npcProvider, context);
    runtime.activeNpcs.set(npcId, npcAgent);

    try {
      if (existingNpc) {
        this.npcRepo.recordEncounter(
          npcId,
          runtime.sessionNumber,
          wikiResult.pages[0]?.path ?? null,
        );
      } else {
        const npcRecord: NpcRecord = {
          id: npcId,
          campaignId: runtime.campaignId,
          name: input.name,
          wikiPath: wikiResult.pages[0]?.path ?? null,
          status: 'alive',
          firstEncounteredSession: runtime.sessionNumber,
          lastEncounteredSession: runtime.sessionNumber,
          createdAt: now,
          updatedAt: now,
        };
        this.npcRepo.upsert(npcRecord);
      }
    } catch (err) {
      console.error('[SessionCoordinator] npcRepo write failed:', err);
    }

    return { success: true, npcId, name: input.name, hasWikiPage };
  }

  private async handleQueryNpc(
    input: import('../types').QueryNpcInput,
    runtime: SessionRuntime,
    sessionId: string,
    turn: number,
    npcQueriesThisTurn: { count: number },
    rollCollector: RollSummary[],
    pendingConsolidations: Promise<void>[],
    turnId?: string,
  ): Promise<import('../types').QueryNpcOutput> {
    const npcAgent = runtime.activeNpcs.get(input.npcId);
    if (!npcAgent) {
      return {
        npcId: input.npcId,
        name: input.npcId,
        response: '[NPC not found — voice them as GM improvisation]',
      };
    }

    if (npcQueriesThisTurn.count >= this.config.session.maxNpcAgentsPerTurn) {
      console.warn(
        `[SessionCoordinator] maxNpcAgentsPerTurn cap hit for ${npcAgent.npcName}`,
      );
      return {
        npcId: input.npcId,
        name: npcAgent.npcName,
        response: `[${npcAgent.npcName} is occupied — voice them yourself]`,
      };
    }
    npcQueriesThisTurn.count++;

    npcAgent.appendToHistory({ role: 'user', content: input.prompt });

    let npcResponseText = '';
    let npcPendingResponse = '';
    let npcContinuationPrompts = 0;
    const maxNpcToolCalls = 3;
    let npcToolCallCount = 0;

    // Mini tool call loop for the NPC
    while (true) {
      let npcResult: import('../types').LLMResponse;
      try {
        npcResult = await npcAgent.think();
      } catch (err) {
        console.error(`[SessionCoordinator] NPC ${npcAgent.npcName} think() failed:`, err);
        return {
          npcId: input.npcId,
          name: npcAgent.npcName,
          response: `[${npcAgent.npcName} is unresponsive — voice them as GM improvisation]`,
        };
      }

      npcResponseText = typeof npcResult.content === 'string' ? npcResult.content : '';
      const npcToolCalls = npcResult.toolCalls ?? [];

      if (npcResult.stopReason === 'refusal') {
        logger.warn(`[SessionCoordinator] NPC ${npcAgent.npcName}: model refused to answer`);
        return {
          npcId: input.npcId,
          name: npcAgent.npcName,
          response: `[${npcAgent.npcName} is unresponsive — voice them as GM improvisation]`,
        };
      }

      if (npcResult.stopReason === 'max_tokens' || npcResult.stopReason === 'pause_turn') {
        npcPendingResponse += npcResponseText;
        npcAgent.appendToHistory({ role: 'assistant', content: npcResponseText });
        if (npcContinuationPrompts >= 1) {
          npcResponseText = npcPendingResponse || npcResponseText;
          break;
        }
        npcContinuationPrompts++;
        npcAgent.appendToHistory({
          role: 'user',
          content: 'Please continue from exactly where you left off.',
        });
        continue;
      }

      if (npcResult.stopReason === 'end_turn' || npcToolCalls.length === 0 || npcToolCallCount >= maxNpcToolCalls) {
        if (npcResult.stopReason === 'end_turn' && npcPendingResponse) {
          npcResponseText = npcPendingResponse + npcResponseText;
        }
        npcAgent.appendToHistory({ role: 'assistant', content: npcResponseText });
        break;
      }

      // Append NPC assistant message with tool_use blocks
      const npcAssistantContent: ContentBlock[] = [];
      if (npcResponseText) {
        npcAssistantContent.push({ type: 'text', content: npcResponseText });
      }
      for (const tc of npcToolCalls) {
        npcAssistantContent.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
      }
      npcAgent.appendToHistory({ role: 'assistant', content: npcResult.contentBlocks ?? npcAssistantContent });

      // Execute NPC tool calls and inject results
      const npcResultBlocks: ContentBlock[] = [];
      for (const tc of npcToolCalls) {
        let toolResultStr = '';
        try {
          if (tc.name === 'query_wiki') {
            const wikiOut = this.handleQueryWiki(
              tc.input as WikiQueryInput,
              runtime.campaignId,
              npcAgent.allowedWikiPaths,
            );
            toolResultStr = JSON.stringify(wikiOut);
          } else if (tc.name === 'roll_dice') {
            const rollOut = await this.handleRollDice(
              tc.input as RollDiceInput,
              sessionId,
              npcAgent.npcId,
              runtime.campaignId,
              rollCollector,
              turnId,
            );
            toolResultStr = JSON.stringify(rollOut);
          } else {
            toolResultStr = JSON.stringify({ error: `Unknown NPC tool: ${tc.name}` });
          }
        } catch (err) {
          toolResultStr = JSON.stringify({ error: String(err) });
        }
        npcResultBlocks.push({ type: 'tool_result', toolUseId: tc.id, content: toolResultStr });
      }
      npcAgent.appendToHistory({ role: 'user', content: npcResultBlocks });
      npcToolCallCount += npcToolCalls.length;
    }

    // Memory consolidation is deferred — its result is only written to the DB and the GM
    // does not need it to continue. Fire it without awaiting so the GM's next think() call
    // overlaps with consolidation, then await all pending consolidations at turn end.
    const consolidationPromise: Promise<void> = (async () => {
      try {
        const memorySummary = await npcAgent.consolidateMemory();
        if (!memorySummary.skip && memorySummary.memory) {
          const memRecord: NpcMemoryRecord = {
            id: crypto.randomUUID(),
            campaignId: runtime.campaignId,
            sessionId,
            npcId: npcAgent.npcId,
            npcName: npcAgent.npcName,
            memory: memorySummary.memory,
            importance: memorySummary.importance ?? 'minor',
            incorporated: false,
            createdAt: new Date().toISOString(),
          };
          this.npcMemoryRepo.append(memRecord);
        }
      } catch (err) {
        console.error(
          `[SessionCoordinator] memory consolidation failed for ${npcAgent.npcName}:`,
          err,
        );
      }
    })();
    pendingConsolidations.push(consolidationPromise);

    return { npcId: input.npcId, name: npcAgent.npcName, response: npcResponseText };
  }

  private handleUpdateSceneContext(
    input: UpdateSceneContextInput,
    runtime: SessionRuntime,
  ): import('../types').UpdateSceneContextOutput {
    runtime.sceneContext = input.context;
    return { acknowledged: true };
  }

  /** Plain-text block of tracked state, shown to the GM at the top of each player turn. */
  static formatTrackedState(state: StateStore, sceneContext: string): string {
    if (state.size === 0 && !sceneContext.trim()) return '';
    const lines = ['[Tracked state — keep it current with update_party_state and update_scene_context.]'];
    if (state.size > 0) {
      lines.push('Tracked:', state.format());
    } else {
      lines.push('Tracked: nothing recorded yet — record each PC with update_party_state.');
    }
    if (sceneContext.trim()) lines.push(`Scene: ${sceneContext.trim()}`);
    return lines.join('\n');
  }

  private withTrackedState(message: string, runtime: SessionRuntime): string {
    const block = SessionCoordinator.formatTrackedState(runtime.rules.state, runtime.sceneContext);
    return block ? `${block}\n\n[Player]\n${message}` : message;
  }

  // ── Tool Batch Execution ─────────────────────────────────────────────────

  // Tools that must run sequentially (spawn before query, each NPC exchange is atomic).
  private static readonly SERIAL_TOOLS = new Set(['spawn_npc', 'query_npc']);

  private async executeToolBatch(
    toolCalls: ToolCall[],
    runtime: SessionRuntime,
    sessionId: string,
    turn: number,
    npcQueriesThisTurn: { count: number },
    rollCollector: RollSummary[],
    pendingConsolidations: Promise<void>[],
    turnId?: string,
  ): Promise<Array<{ id: string; result: string }>> {
    const executeOne = async (tc: ToolCall): Promise<{ id: string; result: string }> => {
      try {
        logger.info(`[Coordinator] tool call: ${tc.name}`);
        logger.debug(`[Coordinator] tool input (${tc.name}):`, tc.input);
        let resultObj: unknown;
        switch (tc.name) {
          case 'roll_dice':
            resultObj = await this.handleRollDice(
              tc.input as RollDiceInput,
              sessionId,
              'gm',
              runtime.campaignId,
              rollCollector,
              turnId,
            );
            break;
          case 'query_wiki':
            resultObj = this.handleQueryWiki(tc.input as WikiQueryInput, runtime.campaignId);
            break;
          case 'query_rules':
            resultObj = await this.handleQueryRules(
              (tc.input as QueryRulesInput).question,
              runtime,
              turn,
            );
            break;
          case 'spawn_npc':
            resultObj = await this.handleSpawnNpc(tc.input as SpawnNpcInput, runtime, sessionId);
            break;
          case 'query_npc':
            resultObj = await this.handleQueryNpc(
              tc.input as import('../types').QueryNpcInput,
              runtime,
              sessionId,
              turn,
              npcQueriesThisTurn,
              rollCollector,
              pendingConsolidations,
              turnId,
            );
            break;
          case 'update_scene_context':
            resultObj = this.handleUpdateSceneContext(tc.input as UpdateSceneContextInput, runtime);
            break;
          default: {
            const tool = runtime.rules.tools.get(tc.name);
            resultObj = tool
              ? await tool.run(tc.input, this.rulesContext(runtime, sessionId, rollCollector, turnId))
              : { error: `Unknown tool: ${tc.name}` };
          }
        }
        logger.debug(`[Coordinator] tool result (${tc.name}):`, resultObj);
        return { id: tc.id, result: JSON.stringify(resultObj) };
      } catch (err) {
        logger.error(`[Coordinator] tool "${tc.name}" failed:`, err);
        return { id: tc.id, result: JSON.stringify({ error: String(err) }) };
      }
    };

    // Split into parallel-safe and serial groups, preserving original order within each group.
    const isSerial = (tc: ToolCall) =>
      SessionCoordinator.SERIAL_TOOLS.has(tc.name) || runtime.rules.tools.get(tc.name)?.parallelSafe === false;
    const parallelCalls = toolCalls.filter((tc) => !isSerial(tc));
    const serialCalls = toolCalls.filter(isSerial);

    if (serialCalls.length === 0) {
      // Fast path: nothing serial — run everything concurrently.
      return Promise.all(toolCalls.map(executeOne));
    }

    // Run parallel-safe tools concurrently alongside the sequential serial group so that
    // e.g. query_wiki and roll_dice do not block behind spawn_npc / query_npc.
    const [parallelResults, serialResults] = await Promise.all([
      Promise.all(parallelCalls.map(executeOne)),
      (async () => {
        const results: Array<{ id: string; result: string }> = [];
        for (const tc of serialCalls) {
          results.push(await executeOne(tc));
        }
        return results;
      })(),
    ]);

    // Restore original tool call order (LLM expects results keyed by id).
    const resultById = new Map<string, { id: string; result: string }>();
    for (const r of [...parallelResults, ...serialResults]) {
      resultById.set(r.id, r);
    }
    return toolCalls.map((tc) => resultById.get(tc.id)!);
  }

  // ── GM Turn Loop ─────────────────────────────────────────────────────────

  private async runGmTurn(
    userMessage: string,
    runtime: SessionRuntime,
    sessionId: string,
    onSegment: (s: TurnSegment) => void,
    turnId?: string,
  ): Promise<{ narrative: string }> {
    runtime.gmAgent.appendToHistory({ role: 'user', content: userMessage });

    const maxToolCalls = runtime.gmAgent.maxToolCallsPerTurn;
    // Dice rolls, rules lookups and bookkeeping do not count toward maxToolCallsPerTurn;
    // a full combat round needs dozens of rolls. hardCap still stops a runaway loop.
    const hardCap = Math.max(maxToolCalls * 8, 40);
    let toolCallCount = 0; // counted (wiki, rules agent, NPC) calls
    let totalToolCalls = 0;
    let limitNotified = false;
    let roundsAtLimit = 0;
    let continuationPrompts = 0;
    let narrativeNudgeSent = false;
    let narrative = '';
    let pendingNarrative = ''; // Buffers continuation chunks (max_tokens / pause_turn); flushed only at end_turn
    // Text from either side of a tool call is a separate passage. The break goes into the
    // stream and the final narrative alike, so the client's copy stays in step.
    let breakBeforeNextDelta = false;
    const addPassage = (soFar: string, passage: string): string =>
      soFar && passage ? `${soFar}\n\n${passage}` : soFar + passage;
    const npcQueriesThisTurn = { count: 0 };
    const rollCollector: RollSummary[] = [];
    const pendingConsolidations: Promise<void>[] = [];
    const turn = runtime.turnCount;

    while (true) {
      // Once the limit is reached, allow one more round of bookkeeping only (so HP, spells
      // and the scene note still get recorded), then no tools at all.
      const atLimit = toolCallCount >= maxToolCalls || totalToolCalls >= hardCap;
      const overrideTools: LLMTool[] | undefined = !atLimit
        ? undefined
        : roundsAtLimit === 0
          ? runtime.gmAgent.toolList.filter(
              (t) => t.name === 'update_scene_context' || runtime.rules.tools.get(t.name)?.bookkeeping,
            )
          : [];

      let response: import('../types').LLMResponse;
      try {
        // Stream text deltas so the client sees tokens as they arrive.
        response = await runtime.gmAgent.think(
          overrideTools,
          (delta) => {
            if (breakBeforeNextDelta && delta) {
              breakBeforeNextDelta = false;
              onSegment({ type: 'text_delta', content: '\n\n' });
            }
            onSegment({ type: 'text_delta', content: delta });
          },
        );
      } catch (err) {
        console.error('[SessionCoordinator] GM think() failed:', err);
        throw err;
      }

      const responseText = typeof response.content === 'string' ? response.content : '';

      if (response.stopReason === 'refusal') {
        logger.warn('[SessionCoordinator] GM: model refused to answer');
        narrative = addPassage(
          addPassage(narrative, pendingNarrative + responseText),
          '[The GM could not respond to that. Try wording it differently.]',
        );
        break;
      }

      if (response.stopReason === 'end_turn') {
        const candidate = pendingNarrative + responseText;
        runtime.gmAgent.appendToHistory({ role: 'assistant', content: responseText });
        // If the GM made tool calls but the total narrative (accumulated + current) is still
        // empty, nudge it once. Check both already-accumulated narrative AND this response.
        if (!(narrative + candidate).trim() && totalToolCalls > 0 && !narrativeNudgeSent) {
          narrativeNudgeSent = true;
          logger.warn('[SessionCoordinator] GM returned empty narrative after tool use — nudging for response');
          runtime.gmAgent.appendToHistory({
            role: 'user',
            content: '[System: you have not yet responded to the player. Please provide your narrative response now.]',
          });
          continue;
        }
        // Append (not overwrite) so any pending narrative from max_tokens continuation is kept.
        narrative = addPassage(narrative, candidate);
        break;
      }

      if (response.stopReason === 'max_tokens' || response.stopReason === 'pause_turn') {
        continuationPrompts++;
        if (continuationPrompts >= 2) {
          const reasonLabel = response.stopReason === 'pause_turn' ? 'pause_turn' : 'max_tokens';
          console.warn(`[SessionCoordinator] ${reasonLabel} hit twice — returning partial response`);
          narrative = addPassage(narrative, pendingNarrative + responseText);
          if (!narrative) {
            narrative = response.stopReason === 'pause_turn'
              ? '[Narrative paused before completion]'
              : '[Narrative truncated due to length limit]';
          }
          runtime.gmAgent.appendToHistory({ role: 'assistant', content: responseText });
          break;
        }
        // First continuation stop: buffer and ask to continue.
        // Do NOT flush into narrative yet — if tool calls follow this continuation,
        // the buffered text was pre-tool reasoning and should be discarded.
        pendingNarrative += responseText;
        runtime.gmAgent.appendToHistory({ role: 'assistant', content: responseText });
        runtime.gmAgent.appendToHistory({
          role: 'user',
          content: 'Please continue from exactly where you left off.',
        });
        continue;
      }

      // stop_reason === 'tool_use'
      const toolCalls = response.toolCalls ?? [];
      if (toolCalls.length === 0) {
        // Unexpected: treat as end_turn
        narrative = addPassage(narrative, pendingNarrative + responseText);
        runtime.gmAgent.appendToHistory({ role: 'assistant', content: responseText });
        break;
      }

      // Accumulate text that appears alongside tool calls — the model legitimately
      // writes player-facing narrative and then calls tools (e.g. roll_dice) in the same
      // response.
      narrative = addPassage(narrative, pendingNarrative + responseText);
      pendingNarrative = '';
      breakBeforeNextDelta = narrative.length > 0;
      const assistantContent: ContentBlock[] = [];
      if (responseText) {
        assistantContent.push({ type: 'text', content: responseText });
      }
      for (const tc of toolCalls) {
        assistantContent.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
      }
      runtime.gmAgent.appendToHistory({ role: 'assistant', content: response.contentBlocks ?? assistantContent });

      // Execute tools and inject results
      const toolResults = await this.executeToolBatch(
        toolCalls,
        runtime,
        sessionId,
        turn,
        npcQueriesThisTurn,
        rollCollector,
        pendingConsolidations,
        turnId,
      );
      toolCallCount += toolCalls.filter((tc) => {
        if (UNCOUNTED_CORE_TOOLS.has(tc.name)) return false;
        const tool = runtime.rules.tools.get(tc.name);
        return tool ? tool.countsTowardLimit : true;
      }).length;
      totalToolCalls += toolCalls.length;
      if (atLimit) roundsAtLimit++;

      // Emit any rolls produced during this tool batch
      for (const r of rollCollector.splice(0)) {
        onSegment({ type: 'roll', ...r });
      }

      const resultBlocks: ContentBlock[] = toolResults.map((tr) => ({
        type: 'tool_result' as const,
        toolUseId: tr.id,
        content: tr.result,
      }));
      runtime.gmAgent.appendToHistory({ role: 'user', content: resultBlocks });

      // Inject limit message after results once the limit is reached
      if (!limitNotified && (toolCallCount >= maxToolCalls || totalToolCalls >= hardCap)) {
        limitNotified = true;
        runtime.gmAgent.appendToHistory({
          role: 'user',
          content:
            '[System: tool call limit reached — produce your final narrative response now. ' +
            'You may still call update_party_state and update_scene_context once, after the narrative.]',
        });
      }
    }

    const { sanitised, leaks } = GmAgent.sanitiseOutput(narrative);
    if (leaks.length > 0) {
      console.warn('[SessionCoordinator] GM-only content stripped from output:', leaks);
    }

    // Flush any remaining rolls (safety valve — normally emptied after each tool batch)
    for (const r of rollCollector.splice(0)) {
      onSegment({ type: 'roll', ...r });
    }
    if (sanitised.trim()) {
      onSegment({ type: 'text', content: sanitised });
    }

    // Await any NPC memory consolidations that were deferred during this turn.
    // These fire concurrently with the GM's think() calls; by now they should all
    // be complete (or close to it), so this await is typically near-instant.
    if (pendingConsolidations.length > 0) {
      await Promise.all(pendingConsolidations);
    }

    return { narrative: sanitised };
  }

  // ── History Window Management ────────────────────────────────────────────

  /**
   * Returns a safe index to split the history array so that tool_use/tool_result
   * pairs are never separated across the two halves.
   * Walks backward from desiredIndex until the message before the cut is not an
   * assistant tool_use and the message after is not a user tool_result.
   * Returns 0 if no safe split is found (caller should skip summarisation).
   */
  private safeSplitIndex(history: LLMMessage[], desiredIndex: number): number {
    let idx = Math.min(desiredIndex, history.length);
    while (idx > 0) {
      const prevHasToolUse =
        Array.isArray(history[idx - 1].content) &&
        (history[idx - 1].content as ContentBlock[]).some(b => b.type === 'tool_use');
      const nextMsg = idx < history.length ? history[idx] : null;
      const nextHasToolResult =
        nextMsg !== null &&
        Array.isArray(nextMsg.content) &&
        (nextMsg.content as ContentBlock[]).some(b => b.type === 'tool_result');
      if (!prevHasToolUse && !nextHasToolResult) break;
      idx--;
    }
    return idx;
  }

  /**
   * Starts summarising the older half of the history once it passes the window size.
   * Runs in the background after a turn, while the players think, so the next turn does
   * not wait for it. The finished summary is applied by applyReadySummary().
   */
  private startBackgroundSummary(runtime: SessionRuntime): void {
    if (runtime.summaryInFlight || runtime.readySummary) return;
    const history = runtime.gmAgent.getHistory();
    if (history.length <= this.config.session.gmHistoryWindowSize) return;

    // No safe split point found (0): skip rather than corrupt the history.
    const splitIndex = this.safeSplitIndex(history, Math.floor(history.length / 2));
    if (splitIndex === 0) return;

    const replaced = history.slice(0, splitIndex);
    runtime.summaryInFlight = this.summariseMessages(runtime, replaced)
      .then((summary) => {
        if (summary) runtime.readySummary = { replaced, summary };
      })
      .catch((err) => {
        // Keep the full history; it is tried again after the next turn.
        console.error('[SessionCoordinator] History summarisation failed:', err);
      })
      .finally(() => {
        runtime.summaryInFlight = undefined;
      });
  }

  /** Waits for a running summary, then swaps it in for the messages it covers. */
  private async applyReadySummary(runtime: SessionRuntime): Promise<void> {
    if (runtime.summaryInFlight) await runtime.summaryInFlight;
    const ready = runtime.readySummary;
    if (!ready) return;
    runtime.readySummary = undefined;

    // History only grows at the end, so the summarised messages must still lead it.
    const history = runtime.gmAgent.getHistory();
    const stillLeads = ready.replaced.every((m, i) => history[i] === m);
    if (!stillLeads) {
      logger.warn('[SessionCoordinator] history changed under the summary; discarding it');
      return;
    }
    logger.info(
      `[SessionCoordinator] summarised ${ready.replaced.length} messages into ${ready.summary.length} characters`,
    );
    const summaryMessage: LLMMessage = {
      role: 'user',
      content: `[Session Summary — earlier events]\n${ready.summary}`,
    };
    runtime.gmAgent.restoreHistory([summaryMessage, ...history.slice(ready.replaced.length)]);
  }

  private async summariseMessages(runtime: SessionRuntime, messages: LLMMessage[]): Promise<string> {
    const request: LLMMessage[] = [
      ...messages,
      {
        role: 'user',
        content: `You are acting as a continuity archivist. Produce a structured GM reference summary of everything that has been firmly established in the conversation above. Be precise and exhaustive — this summary will replace the raw history and must allow a GM to continue the session without any continuity errors.

Use exactly this format:

## ESTABLISHED FACTS (do not contradict these)
- List every hard fact: NPC deaths and how they occurred, NPC current whereabouts/status, travel times and distances between named locations, items found or lost, promises made, rules rulings made this session.

## CHRONOLOGICAL EVENT LOG
- Bullet each significant event in the order it occurred. Include who was present, what happened, and the outcome.

## CURRENT STATE
- PC location and immediate situation
- Each character's current HP, spells and limited resources remaining, and conditions
- Active quest / objective and its current status
- Any unresolved threads or pending decisions

Be factual and terse. Do not speculate or add flavour. State each fact once, and keep the whole summary under 2,500 words.

Do not restate rules, spell, monster or table text, even in short form: the GM looks those up again when needed, and a paraphrase becomes a wrong second copy. Record what happened ("Michael cast Sleep; the ogre fell asleep") and the GM's own rulings on situations the rules leave open ("fighting blind: -4 to hit"), not what a rule or spell says.`,
      },
    ];
    // Over a copy, so the live history keeps growing untouched. The leading messages match
    // the live prompt, so the cached prefix is reused.
    const response = await runtime.gmAgent.thinkOver(request, []);
    const text = typeof response.content === 'string' ? response.content : '';
    if (response.stopReason !== 'end_turn') {
      // A partial summary would erase events.
      logger.warn(`[SessionCoordinator] history summary incomplete (stopReason=${response.stopReason})`);
      return '';
    }
    return text.trim();
  }

  // ── Session State Builder ────────────────────────────────────────────────

  private buildSessionState(runtime: SessionRuntime): SessionState {
    const activeNpcs: Record<string, NpcAgentState> = {};
    for (const [npcId, agent] of runtime.activeNpcs) {
      activeNpcs[npcId] = {
        npcId,
        npcName: agent.npcName,
        history: agent.getHistory(),
        allowedWikiPaths: Array.from(agent.allowedWikiPaths),
      };
    }

    return {
      sessionId: runtime.sessionId,
      campaignId: runtime.campaignId,
      gmHistory: runtime.gmAgent.getHistory(),
      activeNpcs,
      sceneContext: runtime.sceneContext,
      turnCount: runtime.turnCount,
      pcStateJson: runtime.pcStateJson,
      partyState: runtime.rules.state.toJSON(),
      pendingOperatorItems: runtime.pendingOperatorItems,
      updatedAt: new Date().toISOString(),
    };
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Starts a new session for a campaign.
   * Spec §10.1.
   */
  async startSession(campaignId: string, instructions?: string, onSegment?: (s: TurnSegment) => void): Promise<SessionStartResult> {
    const campaign = this.campaignRepo.getById(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    logger.info(`[Coordinator] startSession campaignId=${campaignId}`);

    const latest = this.sessionRepo.getLatestForCampaign(campaignId);
    const sessionNumber = (latest?.sessionNumber ?? 0) + 1;
    const sessionId = crypto.randomUUID();
    const now = new Date().toISOString();

    const session: Session = {
      id: sessionId,
      campaignId,
      sessionNumber,
      startedAt: now,
      endedAt: null,
      status: 'active',
      writeupJson: null,
      recapMarkdown: null,
      instructions: instructions ?? null,
    };
    this.sessionRepo.create(session);

    try {
      // Reindex wiki
      const wikiIndex = this.wikiIndexFor(campaign);
      const wikiStats = wikiIndex.rebuild();

      // Build world context
      const briefing = wikiIndex.sessionBriefing({
        statePagePath: STATE_PAGE_PATH,
      });
      // Rules module and tracker first: the party lines show tracked values.
      const rulesDir = this.resolveRulesDir(campaign);
      const rules = this.loadRules(rulesDir);
      const sheetProblems = rules.module.seed?.(briefing.partyMembers, rules.state, briefing.stateFields) ?? [];
      for (const problem of sheetProblems) logger.warn(`[Coordinator] sheet check: ${problem}`);
      const worldContext = this.withCommonKnowledge(
        this.buildWorldContext(briefing, campaign.configJson, rules),
        campaignId,
      );

      // Create rules agent
      const rulesProvider = this.createProvider(this.config.llm.agents.rules);
      const rulesAgent = await RulesAgent.create(rulesProvider, rulesDir, {
        gameSystem: campaign.rulesSystem,
        rulesInstructions: campaign.configJson.rulesInstructions,
        rulesContextLimit: this.config.session.rulesContextLimit,
      });
      const rulesSummary =
        this.loadCoreRules(rulesDir) || (await rulesAgent.generateSessionSummary());

      // Create GM agent
      const gmProvider = this.createProvider();
      const gmAgent = new GmAgent(gmProvider, {
        rulesTools: [...rules.tools.values()].map((t) => t.definition),
        rulesToolNotes: rules.module.promptNotes,
        gameSystem: campaign.rulesSystem,
        rulesSummary,
        procedures: this.loadProcedures(rulesDir),
        moduleText: this.loadModuleText(campaignId),
        worldContext,
        campaignInstructions: campaign.configJson.campaignInstructions,
        worldCanon: campaign.configJson.worldCanon,
        sessionInstructions: instructions,
        maxToolCallsPerTurn: this.config.session.maxToolCallsPerTurn,
      });

      // Build runtime
      const pcStateJson: Record<string, PcSnapshot> = {};
      for (const pc of briefing.partyMembers) {
        pcStateJson[pc.name] = pc;
      }

      const runtime: SessionRuntime = {
        campaignId,
        sessionId,
        sessionNumber,
        gmAgent,
        rulesAgent,
        activeNpcs: new Map(),
        sceneContext: '',
        turnCount: 0,
        pcStateJson,
        rules,
        pendingOperatorItems: sheetProblems.map((problem) => ({ type: 'sheet_check' as const, problem })),
      };
      this.runtimes.set(sessionId, runtime);

      // Pre-warm suggested NPCs
      for (const npcName of briefing.suggestedPrewarms) {
        try {
          await this.handleSpawnNpc({ name: npcName }, runtime, sessionId);
        } catch (err) {
          console.warn(`[SessionCoordinator] Pre-warm failed for NPC "${npcName}":`, err);
        }
      }

      // Send opening prompt and get initial narrative
      const openingTurnId = crypto.randomUUID();
      const openingTurnStartedAt = new Date().toISOString();

      // Pre-insert the turn row so dice_rolls.turn_id FK is satisfied during runGmTurn.
      try {
        const db = this.getDb(campaignId);
        db.prepare(
          `INSERT INTO turns (id, session_id, turn_number, player_input, gm_output, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(openingTurnId, sessionId, 0, null, '', openingTurnStartedAt);
      } catch (err) {
        console.error('[SessionCoordinator] Failed to pre-insert opening turn record:', err);
      }

      const openingSegments: TurnSegment[] = [];
      const { narrative } = await this.runGmTurn(
        runtime.rules.state.size > 0 && runtime.rules.module.seededOpening
          ? runtime.rules.module.seededOpening
          : 'A new session is beginning. First record every PC with update_party_state: current HP, ' +
              'spells memorised and other limited resources, taken from their character sheets and the ' +
              'state page. Then greet the player and set the scene.',
        runtime,
        sessionId,
        (s) => { openingSegments.push(s); onSegment?.(s); },
        openingTurnId,
      );

      // Update the opening turn with the actual GM output.
      try {
        const db = this.getDb(campaignId);
        db.prepare(`UPDATE turns SET gm_output = ? WHERE id = ?`).run(narrative, openingTurnId);
      } catch (err) {
        console.error('[SessionCoordinator] Failed to update opening turn record:', err);
      }

      // Save initial state (turn 0)
      this.sessionRepo.saveState(sessionId, this.buildSessionState(runtime));

      logger.info(`[Coordinator] session started sessionId=${sessionId} sessionNumber=${sessionNumber}`);
      return { sessionId, sessionNumber, output: openingSegments, wikiStats };
    } catch (err) {
      // Clean up: delete the orphaned session if anything failed
      logger.error(`[Coordinator] startSession failed, cleaning up sessionId=${sessionId}:`, err);
      try {
        this.sessionRepo.delete(sessionId);
        this.runtimes.delete(sessionId);
      } catch (cleanupErr) {
        logger.error(`[Coordinator] Failed to clean up failed session ${sessionId}:`, cleanupErr);
      }
      throw err;
    }
  }

  /**
   * Resumes a mid-session interruption.
   * Spec §10.2.
   */
  async resumeSession(sessionId: string): Promise<SessionResumeResult> {
    const state = this.sessionRepo.loadState(sessionId);
    if (!state) throw new Error(`Session state not found: ${sessionId}`);

    const session = this.sessionRepo.getById(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);

    const campaign = this.campaignRepo.getById(state.campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${state.campaignId}`);

    // Reindex wiki
    const wikiIndex = this.wikiIndexFor(campaign);
    wikiIndex.rebuild();

    // Rebuild world context
    const briefing = wikiIndex.sessionBriefing({
      statePagePath: STATE_PAGE_PATH,
    });
    const rulesDir = this.resolveRulesDir(campaign);
    const rules = this.loadRules(rulesDir, state.partyState);
    const worldContext = this.withCommonKnowledge(
      this.buildWorldContext(briefing, campaign.configJson, rules),
      state.campaignId,
    );

    // Recreate rules agent
    const rulesProvider = this.createProvider(this.config.llm.agents.rules);
    const rulesAgent = await RulesAgent.create(rulesProvider, rulesDir, {
      gameSystem: campaign.rulesSystem,
      rulesInstructions: campaign.configJson.rulesInstructions,
      rulesContextLimit: this.config.session.rulesContextLimit,
    });
    const rulesSummary =
      this.loadCoreRules(rulesDir) || (await rulesAgent.generateSessionSummary());

    // Recreate GM agent with restored history
    const gmProvider = this.createProvider();
    const gmAgent = new GmAgent(gmProvider, {
      rulesTools: [...rules.tools.values()].map((t) => t.definition),
      rulesToolNotes: rules.module.promptNotes,
      gameSystem: campaign.rulesSystem,
      rulesSummary,
      procedures: this.loadProcedures(rulesDir),
      moduleText: this.loadModuleText(state.campaignId),
      worldContext,
      campaignInstructions: campaign.configJson.campaignInstructions,
      worldCanon: campaign.configJson.worldCanon,
      sessionInstructions: session.instructions ?? undefined,
      maxToolCallsPerTurn: this.config.session.maxToolCallsPerTurn,
    });
    gmAgent.restoreFromHistory(state.gmHistory);

    // Recreate NPC agents from saved state
    const activeNpcs = new Map<string, NpcAgent>();
    for (const [npcId, npcState] of Object.entries(state.activeNpcs)) {
      const wikiResult = this.handleQueryWiki(
        { pageTitle: npcState.npcName, followLinks: true, linkDepth: 1, maxPages: 5 },
        state.campaignId,
      );

      let memories: NpcMemoryRecord[] = [];
      try {
        memories = this.npcMemoryRepo.getForSession(npcId, sessionId);
      } catch {}

      const context: NpcContext = {
        ...this.assembleNpcContext(npcId, npcState.npcName, undefined, wikiResult, memories, false, state.campaignId),
        allowedWikiPaths: npcState.allowedWikiPaths, // restore original scope
      };

      const npcProvider = this.createProvider(this.config.llm.agents.world);
      const npcAgent = new NpcAgent(npcProvider, context);
      npcAgent.restoreFromHistory(npcState.history);
      activeNpcs.set(npcId, npcAgent);
    }

    const runtime: SessionRuntime = {
      campaignId: state.campaignId,
      sessionId,
      sessionNumber: session.sessionNumber,
      gmAgent,
      rulesAgent,
      activeNpcs,
      sceneContext: state.sceneContext,
      turnCount: state.turnCount,
      pcStateJson: state.pcStateJson,
      rules,
      pendingOperatorItems: state.pendingOperatorItems,
    };
    this.runtimes.set(sessionId, runtime);

    const resumeTurnId = crypto.randomUUID();
    const resumeTurnStartedAt = new Date().toISOString();

    // Pre-insert the turn row so dice_rolls.turn_id FK is satisfied during runGmTurn.
    try {
      const db = this.getDb(runtime.campaignId);
      db.prepare(
        `INSERT INTO turns (id, session_id, turn_number, player_input, gm_output, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(resumeTurnId, sessionId, runtime.turnCount, null, '', resumeTurnStartedAt);
    } catch (err) {
      console.error('[SessionCoordinator] Failed to pre-insert resume turn record:', err);
    }

    const resumeSegments: TurnSegment[] = [];
    const { narrative } = await this.runGmTurn(
      this.withTrackedState('The session is resuming. Briefly re-establish the scene.', runtime),
      runtime,
      sessionId,
      (s) => resumeSegments.push(s),
      resumeTurnId,
    );

    // Update the resume turn with the actual GM output.
    try {
      const db = this.getDb(runtime.campaignId);
      db.prepare(`UPDATE turns SET gm_output = ? WHERE id = ?`).run(narrative, resumeTurnId);
    } catch (err) {
      console.error('[SessionCoordinator] Failed to update resume turn record:', err);
    }

    return { sessionId, output: resumeSegments };
  }

  /**
   * Processes a player turn — the core game loop.
   * Spec §3.1 (tool call loop) + §10.3.
   */
  async submitTurn(
    sessionId: string,
    input: string,
    onSegment?: (s: TurnSegment) => void,
  ): Promise<{ turnId: string; sessionId: string; turnNumber: number }> {
    const runtime = this.runtimes.get(sessionId);
    if (!runtime) throw new Error(`No active session: ${sessionId}`);

    logger.info(`[Coordinator] submitTurn sessionId=${sessionId} turn=${runtime.turnCount + 1} input="${input.slice(0, 80)}${input.length > 80 ? '…' : ''}"`);

    await this.applyReadySummary(runtime);

    const turnId = crypto.randomUUID();
    const turnStartedAt = new Date().toISOString();

    // Insert the turn row before running the GM turn so that dice_rolls.turn_id FK is satisfied.
    try {
      const db = this.getDb(runtime.campaignId);
      db.prepare(
        `INSERT INTO turns (id, session_id, turn_number, player_input, gm_output, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(turnId, sessionId, runtime.turnCount + 1, input, '', turnStartedAt);
    } catch (err) {
      console.error('[SessionCoordinator] Failed to pre-insert turn record:', err);
    }

    const emit = onSegment ?? (() => { /* no-op when caller doesn't need streaming */ });
    const { narrative } = await this.runGmTurn(
      this.withTrackedState(input, runtime),
      runtime,
      sessionId,
      emit,
      turnId,
    );

    runtime.turnCount++;

    try {
      const db = this.getDb(runtime.campaignId);
      db.prepare(
        `UPDATE turns SET turn_number = ?, gm_output = ? WHERE id = ?`,
      ).run(runtime.turnCount, narrative, turnId);
    } catch (err) {
      console.error('[SessionCoordinator] Failed to update turn record:', err);
    }

    this.sessionRepo.saveState(sessionId, this.buildSessionState(runtime));

    // Summarise in the background while the players decide what to do next.
    this.startBackgroundSummary(runtime);

    logger.info(`[Coordinator] turn complete sessionId=${sessionId} turn=${runtime.turnCount}`);
    return { turnId, sessionId, turnNumber: runtime.turnCount };
  }

  /**
   * Ends a session.
   * Spec §10.4.
   */
  async endSession(sessionId: string): Promise<SessionEndResult> {
    // A client that times out and retries must not start a second writeup, or get an
    // error once the first has finished: share the running end, or return the saved recap.
    const running = this.endingSessions.get(sessionId);
    if (running) return running;

    const runtime = this.runtimes.get(sessionId);
    if (!runtime) {
      const done = this.sessionRepo.getById(sessionId);
      if (done?.status === 'completed' && done.recapMarkdown) {
        return { sessionId, recapMarkdown: done.recapMarkdown };
      }
      throw new Error(`No active session: ${sessionId}`);
    }

    const ending = this.endSessionOnce(sessionId, runtime).finally(() => {
      this.endingSessions.delete(sessionId);
    });
    this.endingSessions.set(sessionId, ending);
    return ending;
  }

  private async endSessionOnce(sessionId: string, runtime: SessionRuntime): Promise<SessionEndResult> {

    logger.info(`[Coordinator] endSession sessionId=${sessionId}`);

    const session = this.sessionRepo.getById(sessionId);
    if (!session) throw new Error(`Session record not found: ${sessionId}`);

    // Step 1: Prompt GM for SessionWriteup JSON (up to 3 attempts)
    //
    // The GM agent's in-memory history is a compressed sliding window — turns
    // that were summarised earlier are no longer present verbatim. Rebuild the
    // history from the full turn transcript persisted in the DB so the writeup
    // covers every turn of the session, not just those since the last compression.
    const db = this.getDb(runtime.campaignId);
    const allTurnRows = db
      .prepare(`SELECT turn_number, player_input, gm_output FROM turns WHERE session_id = ? ORDER BY turn_number`)
      .all(sessionId) as Array<{ turn_number: number; player_input: string | null; gm_output: string }>;

    // Fetch campaign early so we can tailor the writeup prompt to the rules system.
    const campaign = this.campaignRepo.getById(runtime.campaignId);
    const isOsricSystem = campaign ? /osric/i.test(campaign.rulesSystem) : false;

    const fullTranscript: LLMMessage[] = [];
    for (const row of allTurnRows) {
      if (row.player_input) {
        fullTranscript.push({ role: 'user', content: row.player_input });
      }
      if (row.gm_output) {
        fullTranscript.push({ role: 'assistant', content: row.gm_output });
      }
    }
    // Replace the compressed window with the full session transcript so the
    // writeup call sees every player input and GM response.
    runtime.gmAgent.restoreHistory(fullTranscript);

    const xpAwardsField = isOsricSystem
      ? '  "xpAwards": {\n' +
        '    "partyTxp": <sum of all PCs\' TXP — XP needed from current level to next>,\n' +
        '    "playerCount": <number of PCs present this session, excluding retainers>,\n' +
        '    "monsterXp": [{"creature":"...","count":N,"xpEach":N,"subtotal":N}],\n' +
        '    "treasureXp": [{"description":"...","gpValue":N}],\n' +
        '    "explorationFeats": [{"feat":"...","tier":"minor|major|extraordinary|campaign","instances":N,"description":"...","totalXp":N,"xpPerShare":N}],\n' +
        '    "perCharacterXp": {"<PC name>": N}\n' +
        '  },\n'
      : '';

    const writeupPrompt =
      'The session has ended. Produce a structured writeup as JSON only:\n' +
      '{\n' +
      '  "sessionId": "<string>",\n' +
      '  "summary": "<one paragraph>",\n' +
      '  "narrative": "<full prose narrative>",\n' +
      '  "keyEvents": ["<event>"],\n' +
      '  "npcChanges": [{"npcId":"...","npcName":"...","wikiPath":"...","changeType":"new_encounter|relationship_change|knowledge_gained|status_change","newStatus":"...","description":"..."}],\n' +
      '  "worldStateChanges": ["<change>"],\n' +
      '  "partyStateChanges": {"characterStates":[{"name":"...","wikiPath":"...","statChanges":{},"notes":"..."}],"location":"<wiki path>","situation":"<one sentence>"},\n' +
      '  "questProgress": [{"moduleOrThread":"...","wikiPath":"...","update":"..."}],\n' +
      '  "openThreads": ["<thread>"],\n' +
      xpAwardsField +
      '  "pendingOperatorItems": []\n' +
      '}\n\nRespond with JSON only — no other text.' +
      (runtime.rules.state.size > 0
        ? '\n\nUse this tracked state for each character\'s final HP, spells and conditions:\n' +
          SessionCoordinator.formatTrackedState(runtime.rules.state, '')
        : '');

    let writeup: SessionWriteup | null = null;
    for (let attempt = 0; attempt <= 2; attempt++) {
      const prompt =
        attempt === 0
          ? writeupPrompt
          : 'Your response was not valid JSON. Please respond with valid JSON only matching the SessionWriteup schema.';
      try {
        runtime.gmAgent.appendToHistory({ role: 'user', content: prompt });
        let raw = '';
        let continuationPrompts = 0;
        while (true) {
          const response = await runtime.gmAgent.think([]);
          const chunk = typeof response.content === 'string' ? response.content : '';
          raw += chunk;
          runtime.gmAgent.appendToHistory({ role: 'assistant', content: chunk });

          if (response.stopReason === 'max_tokens' || response.stopReason === 'pause_turn') {
            continuationPrompts++;
            if (continuationPrompts >= 2) {
              const reasonLabel = response.stopReason === 'pause_turn' ? 'pause_turn' : 'max_tokens';
              console.warn(
                `[SessionCoordinator] endSession: ${reasonLabel} hit twice on attempt ${attempt + 1} — parsing partial writeup`,
              );
              break;
            }
            runtime.gmAgent.appendToHistory({
              role: 'user',
              content: 'Please continue from exactly where you left off. Return only JSON with no commentary.',
            });
            continue;
          }

          if (response.stopReason !== 'end_turn') {
            console.warn(
              `[SessionCoordinator] endSession: unexpected stop reason ${response.stopReason} on attempt ${attempt + 1}`,
            );
          }
          break;
        }

        writeup = parseSessionWriteup(raw, sessionId);
        if (writeup) break;
        console.warn(`[SessionCoordinator] endSession: malformed writeup on attempt ${attempt + 1}`);
      } catch (err) {
        console.error('[SessionCoordinator] endSession writeup generation failed:', err);
        break;
      }
    }

    if (!writeup) {
      writeup = {
        sessionId,
        summary: 'Session writeup unavailable.',
        narrative: '',
        keyEvents: [],
        npcChanges: [],
        worldStateChanges: [],
        partyStateChanges: { characterStates: [], location: '', situation: '' },
        questProgress: [],
        openThreads: [],
        pendingOperatorItems: [],
      };
    }

    // Merge accumulated pendingOperatorItems from runtime into writeup
    writeup.pendingOperatorItems = [
      ...runtime.pendingOperatorItems,
      ...(writeup.pendingOperatorItems ?? []),
    ];

    // Apply gm_only guard to all string fields
    writeup.summary = GmAgent.sanitiseOutput(writeup.summary).sanitised;
    writeup.narrative = GmAgent.sanitiseOutput(writeup.narrative).sanitised;
    writeup.keyEvents = writeup.keyEvents.map((e) => GmAgent.sanitiseOutput(e).sanitised);
    writeup.worldStateChanges = writeup.worldStateChanges.map(
      (c) => GmAgent.sanitiseOutput(c).sanitised,
    );
    writeup.openThreads = writeup.openThreads.map((t) => GmAgent.sanitiseOutput(t).sanitised);

    // Step 2: Retire all active NPCs — update status only.
    // Memory consolidation already happened after each query_npc call during the session;
    // calling it again here would produce duplicate memory rows.
    for (const [npcId, npcAgent] of runtime.activeNpcs) {
      try {
        const npcChange = writeup.npcChanges.find(
          (c) => c.npcId === npcId || c.npcName.toLowerCase() === npcAgent.npcName.toLowerCase(),
        );
        if (npcChange?.newStatus) {
          this.npcRepo.updateStatus(npcId, npcChange.newStatus, session.sessionNumber);
        }
      } catch (err) {
        console.error(`[SessionCoordinator] NPC retirement failed for ${npcAgent.npcName}:`, err);
      }
    }

    // Step 3: Compile recap data from DB
    const npcMemories = this.npcMemoryRepo.getUnincorporatedForSession(sessionId);

    const diceRollRows = db
      .prepare(`SELECT id, session_id, turn_id, agent_id, expression, rolls_json, modifier, total, reason, secret, created_at FROM dice_rolls WHERE session_id = ? ORDER BY created_at`)
      .all(sessionId) as Array<{
        id: string;
        session_id: string;
        turn_id: string | null;
        agent_id: string;
        expression: string;
        rolls_json: string;
        modifier: number;
        total: number;
        reason: string | null;
        secret: number;
        created_at: string;
      }>;
    const diceRolls: DiceRollRecord[] = diceRollRows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      turnId: r.turn_id,
      agentId: r.agent_id,
      expression: r.expression,
      rollsJson: r.rolls_json,
      modifier: r.modifier,
      total: r.total,
      reason: r.reason,
      secret: r.secret === 1,
      createdAt: r.created_at,
    }));

    const turns: TurnRecord[] = allTurnRows.map((r) => ({
      id: '',
      sessionId,
      turnNumber: r.turn_number,
      playerInput: r.player_input,
      gmOutput: r.gm_output,
      rolls: [],
      createdAt: '',
    }));

    const recapMarkdown = generateRecap({
      sessionId,
      sessionNumber: session.sessionNumber,
      campaignName: campaign?.name ?? runtime.campaignId,
      sessionDate: new Date().toISOString().split('T')[0]!,
      turnCount: runtime.turnCount,
      writeup,
      npcMemories,
      diceRolls,
      turns,
      ...SessionCoordinator.trackedRecapFields(runtime),
      pendingOperatorItems: writeup.pendingOperatorItems,
      partyLineTemplate: campaign?.configJson.partyLineTemplate ?? '',
      statePageTemplate: campaign?.configJson.statePageTemplate ?? '',
    });

    // Step 4: Mark all memories incorporated
    this.npcMemoryRepo.markAllIncorporated(sessionId);

    // Step 5: Complete session record
    this.sessionRepo.complete(sessionId, writeup, recapMarkdown);

    // Step 6: Remove runtime
    this.runtimes.delete(sessionId);

    return { sessionId, recapMarkdown };
  }

  /**
   * The campaign's wiki index. A new one is made when there is none yet, or when the
   * campaign's repository or branch setting changed since it was made.
   */
  private wikiIndexFor(campaign: Campaign): WikiIndex {
    const { githubRepo, githubBranch } = campaign.configJson;
    const existing = this.wikiIndexes.get(campaign.id);
    if (existing) {
      const source = existing.source;
      // An index made for a local vault (no GitHub: tests, local runs) stays as it is.
      if (!source) return existing;
      if (source.githubRepo === githubRepo && (source.githubBranch ?? 'master') === (githubBranch ?? 'master')) return existing;
      logger.info(`[Coordinator] wiki source for ${campaign.name} changed to ${githubRepo ?? 'none'} ${githubBranch ?? 'master'}`);
    }
    const vaultPath = path.join(process.cwd(), 'data', 'vaults', campaign.id);
    const github = githubRepo != null ? { githubRepo, githubBranch } : null;
    const index = new WikiIndex(vaultPath, [], github);
    this.wikiIndexes.set(campaign.id, index);
    return index;
  }

  /**
   * Triggers a wiki reindex for a campaign.
   * Spec §6.5.
   */
  reindexWiki(campaignId: string): WikiIndexStats {
    const campaign = this.campaignRepo.getById(campaignId);
    const wikiIndex = this.wikiIndexes.has(campaignId) && campaign ? this.wikiIndexFor(campaign) : undefined;
    if (!wikiIndex) {
      console.warn(`[SessionCoordinator] reindexWiki: no wiki index for campaign ${campaignId}`);
      return { pageCount: 0, lastIndexed: new Date().toISOString(), vaultPath: '' };
    }
    return wikiIndex.rebuild();
  }
}

// ── Module-level helpers ──────────────────────────────────────────────────────

function parseSessionWriteup(raw: string, sessionId: string): SessionWriteup | null {
  const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/) ?? raw.match(/(\{[\s\S]*\})/s);
  const jsonStr = match ? match[1].trim() : raw.trim();
  try {
    const parsed = JSON.parse(jsonStr) as Partial<SessionWriteup>;
    if (typeof parsed.summary === 'string' && typeof parsed.narrative === 'string' && Array.isArray(parsed.keyEvents)) {
      const xpAwards = parsed.xpAwards && typeof (parsed.xpAwards as unknown as Record<string, unknown>).partyTxp === 'number'
        ? (parsed.xpAwards as SessionWriteup['xpAwards'])
        : undefined;
      return {
        sessionId: (parsed.sessionId as string | undefined) ?? sessionId,
        summary: parsed.summary,
        narrative: parsed.narrative,
        keyEvents: parsed.keyEvents as string[],
        npcChanges: (parsed.npcChanges ?? []) as SessionWriteup['npcChanges'],
        worldStateChanges: (parsed.worldStateChanges ?? []) as string[],
        partyStateChanges: (parsed.partyStateChanges as SessionWriteup['partyStateChanges']) ?? {
          characterStates: [],
          location: '',
          situation: '',
        },
        questProgress: (parsed.questProgress ?? []) as SessionWriteup['questProgress'],
        openThreads: (parsed.openThreads ?? []) as string[],
        pendingOperatorItems: (parsed.pendingOperatorItems ?? []) as SessionWriteup['pendingOperatorItems'],
        xpAwards,
      };
    }
    return null;
  } catch {
    return null;
  }
}
