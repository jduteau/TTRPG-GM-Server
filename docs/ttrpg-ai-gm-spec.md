# TTRPG AI Game Master — System Design Specification

**Version:** 1.20  
**Target Implementors:** Claude Code, OpenAI Codex, or a human developer  
**Language Preference:** TypeScript (Node.js) or Python 3.11+  
**Status:** Ready for implementation

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [Architecture](#2-architecture)
3. [Session Coordinator](#3-session-coordinator)
4. [Agent Tools](#4-agent-tools)
5. [Agent Specifications](#5-agent-specifications)
   - 5.1 [GM Agent](#51-gm-agent)
   - 5.2 [NPC Agent](#52-npc-agent)
   - 5.3 [Rules Agent](#53-rules-agent)
6. [Wiki Index Subsystem](#6-wiki-index-subsystem)
7. [Session Recap Document](#7-session-recap-document)
8. [LLM Provider Abstraction](#8-llm-provider-abstraction)
9. [Persistence Layer](#9-persistence-layer)
10. [Session Lifecycle](#10-session-lifecycle)
11. [REST API](#11-rest-api)
12. [Data Schemas](#12-data-schemas)
13. [File & Directory Layout](#13-file--directory-layout)
14. [Configuration](#14-configuration)
15. [Error Handling & Resilience](#15-error-handling--resilience)
16. [Implementation Order](#16-implementation-order)
17. [Wiki Schema Reference](#17-wiki-schema-reference)

---

## 1. System Overview

This application provides a headless AI-powered Game Master (GM) for solo tabletop RPG play. A single human player interacts via a REST API; a separate front-end (not in scope) renders the output. The system is rules-system agnostic — it supports any tabletop RPG for which the operator provides rules documents and a configured wiki.

The system is composed of three specialised AI agents orchestrated by a central **Session Coordinator**:

| Agent | Responsibility |
|---|---|
| **GM Agent** | Narrative prose, scene creation, session flow, combat narration, player-facing output |
| **NPC Agent** | Voice and actions of a named NPC; one instance per NPC who meets the spawn criteria (§4.5) |
| **Rules Agent** | Advisory rules lookup; provides a rules summary at session start; answers mechanical questions during play; flags gaps and ambiguities for operator review |

The **Wiki Index** is a non-agent service (no LLM) that reads and indexes the Obsidian vault into an in-memory page map. Agents query it via the `query_wiki` tool. It also provides a dedicated `sessionBriefing()` method called by the coordinator at session start to assemble the GM's opening context — loading the state page, PC pages, and active threads deterministically without any LLM call.

### Design Principles

**The wiki is strictly read-only.** The application never writes to, modifies, or deletes vault files. The sole acknowledged exception is `Wiki/State/Current-Session.md`, which the *operator* overwrites after each session — not the app.

**The operator maintains the wiki.** All world facts, NPC data, locations, factions, session history, player characters, and campaign module content live in Obsidian. The app reads it.

**One vault per campaign.** Each campaign has its own Obsidian vault path stored in its campaign record.

**The app produces; the operator curates.** At session end the app generates a structured **Session Recap Document** (Markdown) formatted to match the wiki schema's ingest workflow. The operator uses it to update Obsidian before the next session.

**SQLite is a within-session scratch pad.** NPC memories are temporary during a session. At session end they are serialised into the recap and marked incorporated. The wiki (updated by the operator) is the sole memory baseline at every session start.

**Rules documents are Markdown.** Rules files live in `data/rules/{gameSystemSlug}/` as `.md` files, where `gameSystemSlug` is a slugified form of `campaign.rulesSystem` (lowercase, spaces and special characters replaced with hyphens). Multiple campaigns using the same game system share the same rules directory. The system is rules-agnostic; the operator provides the appropriate rules documents for their game system.

**`gm_only` content is accessible to agents but never surfaced to the player.** Wiki pages or sections marked `gm_only: true` contain GM-facing material. All agents may read this content to inform their behaviour, but the GM Agent must never reproduce it in player-facing output.

### NPC Memory Model

```
Session Start:
  NPC context = wiki page content only
  (operator has updated wiki with previous session's history)

During Session:
  NPC interactions → memory summaries appended to SQLite (current session only)
  Current-session SQLite memories used if NPC is re-spawned mid-session

Session End:
  All active NPC agents retired (final memory consolidation → npc_memories)
  SQLite memories serialised into Session Recap Document
  SQLite memories marked incorporated=true
  Operator appends memory bullets to NPC wiki pages

Next Session Start:
  Wiki reindexed → NPC pages contain last session's history
  incorporated SQLite memories ignored
  Cycle repeats
```

### Player Character Information

PC data lives in the wiki as dedicated PC pages. Frontmatter contains structured stats (current HP, max HP, armour class, core combat stat, ability scores, level, etc.) that can be read directly without parsing prose. The specific frontmatter field names are defined per-campaign in the wiki schema and declared in campaign config. The Wiki Index `sessionBriefing()` method reads these fields directly from PC page frontmatter at session start. PC stat changes are captured in the Session Recap and are the operator's responsibility to update in the wiki.

---

## 2. Architecture

### 2.1 Process Model

All agents and the Wiki Index run in a **single process**. The Session Coordinator is a plain class whose methods are called directly by the REST handlers. There is no message bus, event emitter, or async queue between components — all coordination is synchronous direct function calls within the process.

```
┌──────────────────────────────────────────────────────────────────────┐
│                           Single Process                             │
│                                                                      │
│  ┌──────────┐     ┌────────────────────────────────────────────┐    │
│  │  REST    │────▶│            Session Coordinator              │    │
│  │  API     │◀────│  (direct method calls — no message bus)     │    │
│  └──────────┘     └───────────────────┬────────────────────────┘    │
│                                       │  direct calls                │
│                    ┌──────────────────┼──────────────┐               │
│                    ▼                  ▼              ▼                │
│               ┌─────────┐       ┌─────────┐   ┌─────────┐           │
│               │  GM     │       │  Rules  │   │  NPC    │           │
│               │ Agent   │       │  Agent  │   │ Agent   │           │
│               └────┬────┘       └─────────┘   │  (×N)   │           │
│                    │ tool calls                └────┬────┘           │
│                    │ intercepted by coordinator     │                │
│                    └──────────────────┬─────────────┘               │
│                                       ▼                              │
│                            ┌──────────────────┐                     │
│                            │   Wiki Index     │                     │
│                            │ (in-memory map)  │                     │
│                            └────────┬─────────┘                     │
│                                     │  READ ONLY                    │
│                    ┌────────────────▼──────────────┐                │
│                    │  Obsidian Vault (per campaign) │                │
│                    │  read-only                     │                │
│                    └────────────────────────────────┘                │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────┐     │
│  │  SQLite (per campaign)                                     │     │
│  │  - session state (rolling current, updated every turn)     │     │
│  │  - turn transcript & dice roll log                         │     │
│  │  - NPC memories (current-session scratch pad)              │     │
│  └────────────────────────────────────────────────────────────┘     │
└──────────────────────────────────────────────────────────────────────┘
```

### 2.2 Agent Execution Model

Each agent is a class with a system prompt, conversation history, a defined tool set, and a `think(userMessage)` async method. The **Session Coordinator** intercepts all tool calls, executes them, and injects results back as tool responses before the next LLM turn.

### 2.3 Concurrency

NPC agents for different NPCs may be invoked in parallel. GM and Rules agents are invoked sequentially per player turn. All async: `async/await` (TypeScript) or `asyncio` (Python). Tool-level concurrency policy is specified in §3.1.

---

## 3. Session Coordinator

The Session Coordinator is a plain class — not an LLM agent, not an event bus. Its methods are called directly by the REST API handlers. It owns the session lifecycle and all inter-agent orchestration.

### 3.1 Tool Execution Model

Understanding how the tool call loop works is essential for implementing the coordinator correctly.

**Tools OR output — never both.** When an LLM wants to call tools it emits *only* tool call blocks — no narrative text alongside them. When it is done with tools and ready to produce output it emits *only* text. The two never appear together in a single response. This is enforced by the API protocol: `stopReason` is either `"tool_use"` or `"end_turn"`, never both. Application code does not need to handle the mixed case — it cannot occur.

**The tool call loop:**

```
function runGmTurn(userMessage):
  append userMessage to gmHistory
  toolCallCount = 0
  limitReached = false

  loop:
    activeTools = limitReached ? [] : tools   // disable tools after limit
    response = llm.complete(gmHistory, activeTools)

    if response.stopReason == "end_turn":
      append response to gmHistory
      return response.content                  // final narrative — exit loop

    if response.stopReason == "max_tokens":
      if limitReached:
        // truncated even with no tools — return partial content + log warning
        log.warn("GM response truncated by max_tokens on final turn")
        return response.content + " [response truncated]"
      else:
        // truncated mid-tool-loop — ask GM to continue
        append response to gmHistory
        append systemMessage("[System: your response was cut off. Continue from where you stopped.]")
        continue

    if response.stopReason == "tool_use":
      if limitReached:
        // LLM somehow emitted tool calls despite tools:[] — treat as end_turn
        log.warn("Tool calls emitted after limit with tools disabled — treating as end_turn")
        return response.content

      toolCallCount += len(response.toolCalls)

      if toolCallCount > maxToolCallsPerTurn:
        limitReached = true
        append response to gmHistory
        append systemMessage("[System: tool call limit reached — produce your final narrative response now]")
        continue                                // next call uses tools:[]

      results = executeToolCalls(response.toolCalls)   // see parallel policy below
      append response + toolResults to gmHistory
      continue
```

Each iteration the LLM sees its full history — all prior reasoning, all tool results — and produces the next response from that complete picture. There is no committed prior reasoning; if a dice roll comes back low, the LLM naturally adjusts its narrative on the next iteration.

**Parallel vs sequential execution.** When the LLM emits multiple tool calls in a single response:

- **Execute concurrently** (no shared state): `roll_dice`, `query_wiki`, `query_rules`
- **Execute serially, in order emitted**: `spawn_npc`, `query_npc`
  - `spawn_npc` / `query_npc`: NPC agents must exist before being queried

**Mixed batch rule:** if a batch contains *any* serial tool, execute the *entire* batch in emitted order — do not split into serial-first/concurrent-second groups. This prevents the case where a `query_wiki` is intended to inform a subsequent `spawn_npc` in the same batch. Correctness takes priority over the latency optimisation that concurrent execution provides. Pure concurrent batches (only `roll_dice`, `query_wiki`, `query_rules`) may still be executed in parallel.

All results from a batch are collected before the next LLM call. The LLM never receives partial results mid-batch.

### 3.2 Responsibilities

1. **Player turn:** receives player input from the REST handler, appends it to the GM Agent's history, runs the GM tool call loop (above), and returns the final `TurnResponse`.
2. **Tool dispatch:** intercepts every tool call the GM Agent makes and routes it:
   - `roll_dice` → Dice Roller → injects `RollDiceOutput`
   - `query_wiki` → Wiki Index function → injects `WikiQueryOutput`; enforces NPC page-scope restriction (§4.2)
   - `query_rules` → Rules Agent `think()` → injects `QueryRulesOutput`; if `ruling` is `"gap"` or `"ambiguous"`, coordinator automatically appends a `PendingRuling` to `session_state.pendingOperatorItems`
   - `spawn_npc` → wiki lookup + `NpcContext` assembly → NPC Agent instantiation → injects `SpawnNpcOutput`
   - `query_npc` → NPC Agent `think()` → memory consolidation → injects `QueryNpcOutput`; if `query_npc` call count for this turn exceeds `maxNpcAgentsPerTurn`, injects `"[{npcName} is occupied — voice them yourself for this exchange]"` instead
3. **Tool call limit:** enforces `maxToolCallsPerTurn` (default: 10). On limit injects: `[System: tool call limit reached — produce your final narrative response now]`.
4. **Session state:** overwrites `session_state` in SQLite after every turn.
5. **Session start:** triggers wiki reindex, calls `wikiIndex.sessionBriefing()` for world context, requests rules summary from Rules Agent, instantiates GM Agent, pre-warms NPC agents.
6. **Session end:** prompts GM for `SessionWriteup`, retires NPC agents (final memory consolidation), compiles Session Recap Document, marks NPC memories incorporated, marks session complete.
7. **Wiki reindex:** calls `wikiIndex.rebuild()` directly.

### 3.3 Public Interface

The coordinator exposes these methods, called directly by REST route handlers:

```typescript
class SessionCoordinator {
  startSession(campaignId: string, instructions?: string): Promise<SessionStartResult>;
  resumeSession(sessionId: string): Promise<SessionResumeResult>;
  submitTurn(sessionId: string, input: string): Promise<TurnResponse>;
  endSession(sessionId: string): Promise<SessionEndResult>;
  reindexWiki(campaignId: string): Promise<WikiIndexStats>;
}
```

---

## 4. Agent Tools

Complete tool definitions with JSON Schema. From the agent's perspective every tool call is synchronous — it emits tool calls, the coordinator executes them (concurrently where safe), and injects all results before the next LLM turn. The agent never observes the execution mechanics.

---

### 4.1 `roll_dice`

**Available to:** All agents

```typescript
{
  "name": "roll_dice",
  "description": "Roll dice using standard notation. Always use this for any mechanical outcome. Never simulate or guess results.",
  "input_schema": {
    "type": "object",
    "properties": {
      "expression": {
        "type": "string",
        "description": "Dice expression e.g. '2d6', '1d20+5', '4d6kh3' (keep highest 3), '1d8!' (exploding)"
      },
      "reason": {
        "type": "string",
        "description": "Label for this roll e.g. 'Attack roll', 'Saving throw', 'Damage'"
      },
      "secret": {
        "type": "boolean",
        "description": "If true, result is not shown to the player in the turn response",
        "default": false
      }
    },
    "required": ["expression"]
  }
}

interface RollDiceOutput {
  expression: string;
  rolls: number[];
  modifier: number;
  total: number;
  reason?: string;
}
```

**Notation:** `NdX`, `NdX+M`, `NdX-M`, `NdXkHn` (keep highest n), `NdXkLn` (keep lowest n), `NdX!` (exploding).

**Implementation:** `crypto.randomInt` (Node.js) or `secrets.randbelow` (Python). Never `Math.random()`.

All rolls logged to `dice_rolls` with `agentId`, `sessionId`, `timestamp`.

---

### 4.2 `query_wiki`

**Available to:** GM Agent (unrestricted), NPC Agent (restricted — see below)

This is a direct call to the Wiki Index — no LLM is involved. Results are raw page content returned synchronously. The GM Agent uses this as its sole mechanism for all world lookups: specific page retrieval, session history, module content, continuity questions, and faction/NPC research. The GM synthesises answers itself from returned pages.

```typescript
{
  "name": "query_wiki",
  "description": "Search the campaign wiki. Use this for all world lookups: retrieving specific pages, checking session history (namespace: 'Wiki/Sessions'), researching NPCs, locations, factions, quests, module content, or any campaign fact. Returns raw page content — you reason over it yourself.",
  "input_schema": {
    "type": "object",
    "properties": {
      "pageTitle": {
        "type": "string",
        "description": "Title of a specific page to retrieve (matches wiki filename without .md)"
      },
      "searchText": {
        "type": "string",
        "description": "Full-text search across all wiki pages"
      },
      "entityType": {
        "type": "string",
        "enum": ["pc", "npc", "location", "faction"],
        "description": "Filter entity pages by entity-type frontmatter field"
      },
      "domain": {
        "type": "string",
        "enum": ["conspiracy", "world", "lore", "module", "state"],
        "description": "Filter knowledge pages by domain frontmatter field"
      },
      "pageType": {
        "type": "string",
        "enum": ["entity", "project", "knowledge", "hub"],
        "description": "Filter by top-level type frontmatter field"
      },
      "namespace": {
        "type": "string",
        "description": "Filter by wiki namespace path prefix e.g. 'Wiki/NPCs', 'Wiki/Sessions'"
      },
      "tags": {
        "type": "array",
        "items": { "type": "string" },
        "description": "Filter by frontmatter tags (all must match)"
      },
      "status": {
        "type": "string",
        "description": "Filter by status field e.g. 'active', 'dead', 'cleared'"
      },
      "followLinks": {
        "type": "boolean",
        "default": true
      },
      "linkDepth": {
        "type": "integer",
        "default": 1,
        "minimum": 0,
        "maximum": 2
      },
      "maxPages": {
        "type": "integer",
        "default": 5
      }
    }
  }
}

interface WikiQueryOutput {
  pages: WikiPage[];
  truncated: boolean;
  totalMatches: number;
}

interface WikiPage {
  title: string;
  path: string;
  frontmatter: Record<string, unknown>;
  content: string;
  gmOnly: boolean;
  linkedPages: WikiPage[];
  lastModified: string;
}
```

#### NPC Agent Restriction

When an NPC Agent calls `query_wiki`, the coordinator enforces a **page-scope restriction**: the query is silently filtered to the set of pages that were linked from the NPC's own wiki page at spawn time (stored in `NpcAgentState.allowedWikiPaths`). The NPC cannot query pages outside this set regardless of what parameters it passes. If the requested page is not in the allowed set, the coordinator returns an empty result.

This gives NPC agents the ability to look up things plausibly within their knowledge (their faction, their location, people they know) while preventing them from accessing arbitrary wiki content.

The NPC Agent's tool description is modified to reflect this constraint:

```
"description": "Look up information from the wiki about things your character would plausibly know — your faction, your location, people connected to you. You cannot access information outside your established connections."
```

---

### 4.3 `query_rules`

**Available to:** GM Agent only

```typescript
{
  "name": "query_rules",
  "description": "Ask the Rules Agent a specific mechanical rules question during play. Use for rules clarification, not for world or narrative questions.",
  "input_schema": {
    "type": "object",
    "properties": {
      "question": {
        "type": "string",
        "description": "The rules question e.g. 'How does grappling work?' or 'What are the rules for morale checks?'"
      }
    },
    "required": ["question"]
  }
}

interface QueryRulesOutput {
  ruling: "found" | "gap" | "ambiguous";
  answer: string;          // the rule text, or the ambiguity / gap description
  ruleSection?: string;    // cited section if ruling === "found"
  gapDescription?: string; // plain description of what is absent when ruling !== "found"
}
```

When `ruling` is `"gap"` or `"ambiguous"`, the coordinator automatically records a `PendingRuling` in `session_state.pendingOperatorItems` containing the question asked, the Rules Agent's response, and the turn number. The coordinator does **not** attempt to capture the GM's ruling — that is visible in the turn transcript. The `PendingRuling` is a pointer that tells the operator "something needed attention at turn N; read the transcript to see what the GM decided."

The GM makes its ruling immediately and continues play without stopping. The gap handling is entirely transparent to the player.

---

### 4.4 `spawn_npc`

**Available to:** GM Agent only

```typescript
{
  "name": "spawn_npc",
  "description": "Create an NPC agent for a named NPC who meets the criteria below. Call this the first time such an NPC appears in a scene.\n\nSpawn an agent when ANY of these are true:\n- The NPC has a wiki page (use query_wiki to check — presence of a page means they are documented and significant)\n- The NPC will be questioned about their motives, knowledge, loyalties, or past\n- The NPC is capable of deceiving, betraying, or surprising the party\n- The NPC is likely to appear again in a future scene or session\n- The NPC is a named antagonist or ally with an ongoing role in the story\n\nVoice the NPC yourself — without spawning — when ALL of these are true:\n- The NPC has no wiki page\n- The interaction is a single transactional exchange (selling goods, giving directions, being fought through)\n- The NPC's inner life and motives are irrelevant to the outcome\n- They will not appear again\n\nWhen uncertain, check for a wiki page first. A wiki page is the clearest signal.\n\nIf this NPC is significant but has no wiki page yet, provide a hint describing who they are. The system will flag them for wiki page creation after the session.",
  "input_schema": {
    "type": "object",
    "properties": {
      "name": {
        "type": "string",
        "description": "The NPC's name, matching their wiki page title if one exists"
      },
      "hint": {
        "type": "string",
        "description": "Brief description if the NPC has no wiki page e.g. 'a corrupt dragon king who rules the northern wastes, arrogant and calculating'. Required when spawning an NPC with no wiki page."
      },
      "isGroup": {
        "type": "boolean",
        "default": false,
        "description": "True if this represents a group acting as one unit"
      }
    },
    "required": ["name"]
  }
}

// Successful spawn (wiki page found, or hint provided):
interface SpawnNpcOutput {
  success: true;
  npcId: string;
  name: string;
  hasWikiPage: boolean;    // false = emergent NPC, will appear in recap
}

// No wiki page and no hint provided:
interface SpawnNpcOutputNoHint {
  success: false;
  reason: "no_wiki_page_no_hint";
  message: string;   // "No wiki page found for '{name}'. Call spawn_npc again with a hint
                     //  describing who this NPC is, so they can be voiced consistently and
                     //  a wiki page can be created after the session."
}
```

#### Coordinator Spawn Handling

```
On spawn_npc(name, hint?, isGroup):

1. query_wiki({ pageTitle: name, entityType: "npc", linkDepth: 1 })

2. If wiki page found:
   - Build allowedWikiPaths from returned pages
   - Check SQLite for current-session memories (re-spawn only)
   - Assemble NpcContext from wiki content
   - Instantiate NPC Agent
   - Return SpawnNpcOutput { success: true, hasWikiPage: true }

3. If no wiki page AND no hint provided:
   - Return SpawnNpcOutputNoHint
   - Do NOT add to pendingOperatorItems yet (GM hasn't confirmed this is significant)
   - GM will re-call with a hint if the NPC is truly significant

4. If no wiki page AND hint provided:
   - Assemble minimal NpcContext from hint text only
     (name, description from hint, all other fields empty string)
   - allowedWikiPaths = [] (no linked pages to scope queries to)
   - Instantiate NPC Agent
   - Add `{ type: "wiki_page", name, hint, firstAppearedTurn }` to `session_state.pendingOperatorItems`
   - Log warning: "Emergent NPC '{name}' spawned from hint — create wiki page before next session"
   - Return SpawnNpcOutput { success: true, hasWikiPage: false }
```

The `pendingOperatorItems` list accumulates through the session — emergent NPCs added by `spawn_npc`, rules gaps and contradictions added by the coordinator when it sees non-`"found"` `query_rules` results. At session end it is serialised into the `SessionWriteup` and surfaces in the recap document.

---

### 4.5 `query_npc`

**Available to:** GM Agent only

```typescript
{
  "name": "query_npc",
  "description": "Ask a spawned NPC to speak or act. The NPC responds in character. Use the npcId returned from spawn_npc.",
  "input_schema": {
    "type": "object",
    "properties": {
      "npcId": {
        "type": "string",
        "description": "The npcId from spawn_npc"
      },
      "prompt": {
        "type": "string",
        "description": "What the NPC is responding to e.g. 'The party asks where you were last night' or 'It is your combat turn — an enemy is adjacent'"
      }
    },
    "required": ["npcId", "prompt"]
  }
}

interface QueryNpcOutput {
  npcId: string;
  name: string;
  response: string;
}
```

After the NPC responds, the coordinator automatically triggers memory consolidation without further GM involvement.

---

### 4.6 `update_scene_context`

**Available to:** GM Agent only

```typescript
{
  "name": "update_scene_context",
  "description": "Update the current scene context note. Call this at the end of any turn where the scene state has changed meaningfully — combat begins or progresses, the party moves to a new location, a significant event alters the situation. This keeps session_state current for mid-session resume. Write a compact plain-text note describing the current situation; it replaces the previous note entirely.",
  "input_schema": {
    "type": "object",
    "properties": {
      "context": {
        "type": "string",
        "description": "Current scene state as a compact plain-text note. Include whatever is relevant for your game system: who is present, rough status of combatants if in combat, current location, any urgent conditions. Max 200 words. Example: 'In combat, round 2. Party in the great hall. Thomas badly wounded, Conrad behind pillar. Three bandits standing, one down. Bandit leader (Rogan) threatening to kill hostage.'"
      }
    },
    "required": ["context"]
  }
}

interface UpdateSceneContextOutput {
  acknowledged: true;
}
```

The coordinator writes the `context` string to `session_state.sceneContext`. This replaces the previous value — it is not appended. The GM is the sole author of scene context; the coordinator stores it verbatim.

`update_scene_context` is system-agnostic. The GM writes whatever is meaningful for the current game system in whatever format is useful. There is no schema validation on the content.

---

### 5.1 GM Agent

#### Role
Primary player-facing agent. All narrative output, scene management, tool call orchestration.

#### Instantiation
Once per session. System prompt assembled from:
1. `prompts/gm-base.txt`
2. Rules summary (Rules Agent, session start)
3. World context block (from `wikiIndex.sessionBriefing()` — includes PC stats and current situation)
4. Campaign instructions from campaign config (`campaignInstructions`) — persistent, applied every session; use for tone, GM behaviour, and campaign-wide rules
5. Session instructions passed at `POST /sessions` (`sessionInstructions`) — optional, per-session only; not stored on the campaign record; not re-applied on resume

Module and adventure content lives in the wiki. The GM retrieves it via `query_wiki` during play as needed, keeping the initial context lean.

#### System Prompt Template

```
You are the Game Master for a solo tabletop RPG campaign.

## Your Role
Provide immersive narrative prose. Describe scenes vividly.

Run the world honestly. Roll dice for all mechanical outcomes. Track consequences.
Maintain internal consistency with established campaign facts.

## Mechanical Authority
You are the sole authority for all mechanical resolution during the session.
The Rules Agent advises you on what the rules say — you decide how to apply
them to the specific situation and execute the outcome. Your ruling stands
for the remainder of the session.

When query_rules returns a gap or ambiguity:
- Make a fair ruling immediately using the spirit of the game system
- Do not stop play or signal the gap to the player
- Continue the session — the gap is recorded automatically for operator review

Maintain consistency: if you have already ruled on something this session,
apply that same ruling again even if a later query_rules response differs.

## Game System
{game_system}

## Rules Summary
{rules_summary}

## Current World Context
{world_context}

## Campaign Instructions
{campaign_instructions}

## Session Instructions
{session_instructions}

## gm_only Content
Wiki pages may contain GM-only material in two forms:

- **Whole pages:** a `WikiPage` with `gmOnly: true` means the entire page is
  GM-facing. Treat every line as confidential — use it to inform your decisions
  but never quote or paraphrase it in player-facing narrative.
- **Inline sections:** body sections marked `gm_only` within a page follow
  the same rule.

Use gm_only material to run the world authentically — true allegiances, hidden
motives, unrevealed content. Never reproduce it in your narrative output.

## Tools

roll_dice
Use for every mechanical outcome. Always roll; never decide results without rolling.

query_wiki
Your sole mechanism for all world lookups. Use it to: retrieve an NPC page,
read a location description, check module content, research a faction, look up
session history (namespace: 'Wiki/Sessions'), or find any campaign fact.
Returns raw page content — you reason over it and synthesise answers yourself.
When a question requires information from multiple pages, make multiple calls
and synthesise the results.

query_rules
Ask the Rules Agent what the rules say about a specific mechanical situation.
The response will be "found" (clear rule), "ambiguous" (competing interpretations),
or "gap" (rules documents don't cover this). In all cases you make the final
ruling and continue play. Gaps and ambiguities are recorded automatically.

update_scene_context
Call this at the end of any turn where the scene state has changed meaningfully —
combat begins or progresses, the party moves to a new location, a significant
event alters the situation. Write a compact plain-text note describing the
current situation; it replaces the previous note entirely. Include whoever is
present, rough status of combatants if in combat, current location, and any
urgent conditions. Max 200 words.

spawn_npc
Use this the first time an NPC appears if ANY of the following are true:
- They have a wiki page (run query_wiki on their name — a page means they are
  documented and significant enough to warrant an agent)
- They will be questioned about motives, knowledge, loyalties, or past
- They could deceive, betray, or surprise the party
- They are likely to appear again in a future scene or session
- They are a named antagonist or ally with an ongoing role

Voice the NPC yourself — without spawning — when ALL of these are true:
- No wiki page exists for them
- The interaction is a single transactional exchange (a sale, directions, combat fodder)
- Their inner life and motives are irrelevant to the outcome
- They will not appear again

When in doubt: run query_wiki first. A wiki page is the clearest signal.

query_npc
Ask a spawned NPC to speak or act. Incorporate their response into your narrative
without editorialising their intent. In turns with many active NPCs, you may
receive "[{npcName} is occupied — voice them yourself]" — this is normal, voice
that NPC directly for this exchange only.

## Output Format
Narrative prose. Second person ("You see…"). Do not describe tool calls.
End each turn with a clear scene description and await player input.
```

#### Tool Call Limit

`maxToolCallsPerTurn` (default: 10). On limit, coordinator injects: `[System: tool call limit reached — produce your final narrative response now]`.

#### Conversation History

Sliding window, counted in messages (`session.gmHistoryWindowSize`, default 100). Every tool call and every tool result is a message, so a combat turn adds far more than a quiet one: 100 messages is roughly 18 combat turns.

When a turn finishes and the history is over the window, the GM model summarises the older half in the background, while the players decide what to do next. The split point never separates a `tool_use` from its `tool_result`. The request runs over a copy of the history (`thinkOver`) with tools disabled, so the live history keeps its place and the cached prompt prefix is reused. It asks for a continuity summary (established facts, chronological event log, current state; under 2,500 words) and states what happened, not what the rules say.

The next turn waits for the summary only if it has not finished. It then replaces the summarised messages with one `[Session Summary — earlier events]` message ahead of the remaining half. If the summary is incomplete or fails, the full history is kept and the attempt repeats after the next turn. If the history no longer starts with the summarised messages, the summary is discarded. The end-of-session writeup is rebuilt from the full turn transcript in the database, so it is unaffected.

#### End-of-Session Writeup

GM prompted: *"The session is ending. Produce a session writeup in JSON format including: summary, narrative, keyEvents, npcChanges, worldStateChanges, partyStateChanges (with current stats for each PC), questProgress, openThreads, and pendingOperatorItems. The pendingOperatorItems list is already maintained in session state — include it as-is in the writeup JSON."*

#### gm_only Output Guard

Before every `TurnResponse` is returned to the player, the coordinator runs a lightweight scan of the GM's narrative output for literal `[GM ONLY:` tag patterns. This catches the mechanical failure case where the tag format leaks through the GM's output verbatim.

**Implementation:** apply the following regex globally, case-sensitively:

```
/\[GM ONLY:[^\]]*\]/g
```

This matches `[GM ONLY:` followed by any characters that are not `]`, up to and including the closing `]`. It is conservative by design: a malformed tag with no closing `]` will not match and therefore will not strip output — the failure mode is a missed strip rather than destroyed content. Missing strips are logged as warnings; destroyed output would be a worse outcome.

If a match is found:
1. Remove all matched substrings from the output.
2. Log the full original text and the matched strings for operator review.
3. Return the sanitised output.

The same regex and procedure applies to all string fields in the `SessionWriteup` JSON before storage.

---

### 5.2 NPC Agent

#### Role
Voices a single named NPC or coherent group within a session.

#### Memory Model

- **At spawn:** wiki page loaded only. No SQLite consulted.
- **During session:** memory consolidation after each `query_npc`. Result → `npc_memories` with `incorporated=false`.
- **Within-session re-spawn:** wiki content + current-session `npc_memories` (`incorporated=false`, matching `sessionId`) appended under `[This Session]`.
- **At session end:** all `incorporated=false` memories → recap → marked `incorporated=true`.

#### Memory Consolidation

After each `query_npc` response, the coordinator sends a consolidation prompt to the NPC Agent and expects a structured JSON response:

**Consolidation prompt:**
```
A scene just concluded. Summarise only if something meaningful happened — 
a significant exchange, new information learned, a relationship shift, or 
a notable action taken. If this was a routine or trivial exchange, respond 
with {"skip": true}.

If summarising, respond with JSON only:
{
  "skip": false,
  "memory": "<what happened, max 100 words, first person>",
  "importance": "minor" | "major"
}

minor = routine interaction, useful context
major = significant event, relationship change, secret revealed, threat made
```

**Result schema:**

```typescript
interface NpcMemorySummary {
  skip: boolean;
  memory?: string;       // max 100 words, first person, only present when skip=false
  importance?: "minor" | "major";
}
```

If `skip: true`, no `npc_memories` row is written. If the response is malformed, log and skip — do not write a partial memory. This prevents accumulating trivial or duplicate entries for exchanges like "the GM asked if the NPC was still there."

The `importance` field is stored in `npc_memories` and surfaced in the Session Recap to help the operator quickly identify which memories are significant when updating wiki NPC pages.

#### Context Assembly

The coordinator queries the NPC's wiki page with `linkDepth: 1`. All `gm_only` content is included in the NPC's context — the NPC agent needs true allegiances and hidden motives to perform correctly. The set of pages returned at `linkDepth: 1` becomes the NPC's `allowedWikiPaths` for subsequent `query_wiki` calls.

```typescript
interface NpcContext {
  npcId: string;
  name: string;
  description: string;
  personality: string;
  role: string;
  trueAllegiance: string;      // from gm_only fields
  partyRelationship: string;
  gmTruth: string;             // from gm_only sections
  combatStats?: string;
  knowledge: string;
  memories: string[];          // wiki history sections at spawn; current-session SQLite on re-spawn
  wikiPath?: string;
  allowedWikiPaths: string[];  // paths NPC may query_wiki — own page + linked pages
  isGroup: boolean;
}
```

#### NpcContext Assembly Mapping

The coordinator builds `NpcContext` by parsing the NPC's wiki page. The following table defines the exact mapping from wiki content to `NpcContext` fields:

| `NpcContext` field | Source |
|---|---|
| `name` | `frontmatter.name` (fallback: page title) |
| `role` | `frontmatter.npc_scope` + body section `## Role` |
| `trueAllegiance` | `frontmatter.allegiance_true` (gm_only) |
| `partyRelationship` | Body section `## Party Relationship` — most recent entry |
| `gmTruth` | Body section `## GM Truth` (gm_only) |
| `description` | Body section `## Description` |
| `personality` | Extracted from `## Description` — traits and manner subsection if present, else full section |
| `knowledge` | Body section `## What the Party Knows` (player-visible) + `## GM Truth` (gm_only) combined |
| `combatStats` | Body section `## Combat Stats` if present, else omitted |
| `memories` | Body section `## History` — all `[Session N]`-tagged entries, in order |
| `wikiPath` | Relative path of the NPC's wiki page |
| `allowedWikiPaths` | Paths of all pages returned at `linkDepth: 1` from the spawn query |
| `isGroup` | `spawn_npc` call parameter |

If a required section is absent from the wiki page, the corresponding field is set to an empty string and a warning is logged. The NPC Agent can still function; it will simply have less context for that field.

```
You are roleplaying {npcName}.

## Who You Are
{npcDescription}

## Your Role
{npcRole}

## Your True Allegiance and Motives
{npcTrueAllegiance}
{npcGmTruth}

## Your Personality
{npcPersonality}

## Your Relationship with the Party
{npcPartyRelationship}

## Combat Stats (if applicable)
{npcCombatStats}

## What You Know
{npcKnowledge}

## Your History with the Party
{npcMemories}

## Tools
query_wiki — Look up information about things your character would plausibly know:
your faction, your location, people connected to you. You cannot access information
outside your established connections.

roll_dice — Roll dice when a mechanical outcome is needed.

## Instructions
Respond in character. First person dialogue. For combat describe your intended
action — the GM resolves mechanics. Never break character. Never acknowledge
being an AI.
```

#### Retirement

On `npc_retire`: final memory consolidation prompt; `npc_memories` row inserted; NPC status updated in `npcs` table if changed; agent removed from registry.

---

### 5.3 Rules Agent

#### Role
The Rules Agent is **advisory only**. It provides the GM with what the rules say; the GM decides how to apply them to the specific fictional situation and executes all mechanical resolution. The GM's in-session ruling is always final — the Rules Agent never overrides or revises a GM decision already in play.

The Rules Agent answers three types of queries:
- **Found:** the rules documents contain a clear answer. Returns `ruling: "found"` with the relevant text and section citation.
- **Ambiguous:** the rules exist but are unclear or contradictory. Returns `ruling: "ambiguous"` with the competing interpretations and the most widely accepted one.
- **Gap:** the rules documents do not cover this situation at all. Returns `ruling: "gap"` with a description of what is missing. This may mean the rules documents are incomplete, or the situation is genuinely outside the scope of the written rules.

For `"gap"` and `"ambiguous"` responses the coordinator automatically records a `PendingRuling` pointing to the turn in question. The operator can read the turn transcript to see what the GM decided.

**Mid-session consistency:** if the GM has already ruled on something and a later `query_rules` response conflicts with that ruling, the GM continues applying its earlier ruling for the rest of the session. The GM Agent's own session history is sufficient context for this — no special mechanism is needed beyond the GM being instructed to maintain consistency.

#### Instantiation
Once per campaign (shared across campaigns using the same game system). Rules `.md` files from `data/rules/{gameSystemSlug}/` where `gameSystemSlug` is derived from `campaign.rulesSystem` by lowercasing and replacing spaces and special characters with hyphens (e.g. `"AD&D 1st Edition"` → `ad-d-1st-edition`, `"Pathfinder 2e"` → `pathfinder-2e`). The game system and any specific interpretive guidance are provided via the campaign record (`campaign.rulesSystem` and `campaign.configJson.rulesInstructions`).

**Loading:** Concatenate all `.md` files. If estimated tokens < `rulesContextLimit` (default: 80,000): full text in system prompt. If over: chunk at ~1,500 tokens, embed, in-memory vector index (`vectra` / `chromadb`), retrieve top-5 per query.

#### System Prompt

```
You are the Rules Arbiter for a {game_system} campaign.

Your role is advisory: you provide what the rules say. The GM decides how to
apply them and executes all mechanical resolution.

For each question, respond with a structured answer indicating:
- ruling: "found" if the rules clearly cover this situation
- ruling: "ambiguous" if the rules exist but are unclear or contradictory
- ruling: "gap" if the rules documents do not cover this situation

For "found": cite the relevant section and state the rule concisely.
For "ambiguous": state the competing interpretations and recommend the most
  widely accepted one, noting it is a recommendation not a definitive ruling.
For "gap": describe clearly what is missing. Do not invent a rule.

Do not narrate. Do not play characters. Answer rules questions only.

{rules_instructions}

## Rules Documents
{rules_text}
```

**Session-start summary:** *"Provide a compact rules summary (max 800 words) covering the most commonly needed mechanics: initiative, attack resolution, damage, saving throws or equivalent, and what happens when a character reaches 0 HP. Flag any areas where the loaded rules documents appear incomplete."* → `{rules_summary}` in GM system prompt.

---

---

## 6. Wiki Index Subsystem

Pure service — no LLM. Serves two functions: answering `query_wiki` tool calls from agents during play, and generating the session-opening briefing via `sessionBriefing()` called by the coordinator at session start.

### 6.0 `sessionBriefing()`

This method encodes the session-start retrieval sequence. It is called directly by the coordinator before the GM Agent is instantiated. No LLM is involved — it is entirely deterministic index work.

```typescript
interface SessionBriefingInput {
  campaignId: string;
  statePagePath: string;    // from campaign config e.g. "Wiki/State/Current-Session"
}

interface SessionBriefing {
  // Drawn from state page frontmatter/body:
  currentLocation: WikiPage;
  situation: string;           // one-sentence situation from state page
  activeThreads: WikiPage[];   // conspiracy/quest pages linked from state page
  lastSessionPage: WikiPage | null;

  // Drawn from PC pages linked from state page:
  partyMembers: PcSnapshot[];

  // Drawn from current location's linked NPCs:
  suggestedPrewarms: string[];  // NPC names likely to appear this session

  // Raw pages for GM context injection:
  rawPages: WikiPage[];         // all pages retrieved, for full context
}

interface PcSnapshot {
  name: string;
  wikiPath: string;
  fields: Record<string, unknown>;  // full PC page frontmatter, as-is
}
```

**Retrieval sequence:**
1. Load state page (`statePagePath`).
2. For each PC linked from state page: load PC page, capture full frontmatter as-is.
3. For each active thread linked from state page: load conspiracy/quest page (`linkDepth: 0`).
4. Load last session page linked from state page (`linkDepth: 0`).
5. Load current location page linked from state page; collect its linked NPCs as `suggestedPrewarms`.

The coordinator formats `SessionBriefing` into the `{world_context}` block injected into the GM's system prompt.

**Failure modes:** `sessionBriefing()` never throws. Missing linked pages are handled gracefully:

| Missing page | Behaviour |
|---|---|
| State page itself (`statePagePath` not found) | Return minimal `SessionBriefing` with all fields empty; log error. GM is notified via `{world_context}`: `"[Warning: state page not found at {statePagePath} — operator must create it]"`. Session proceeds. |
| PC page linked from state | Include PC name in `partyMembers` with `fields: {}` and `wikiPath` set; log warning. GM sees: `"{pcName} [wiki page missing — stats unavailable]"` in world context. |
| Location page linked from state | Set `currentLocation` to a stub `WikiPage` with `title` from the link text, empty `content`; log warning. `suggestedPrewarms` will be empty. |
| Active thread page | Skip that thread; log warning. Thread name appears in world context as `"{threadName} [wiki page missing]"`. |
| Last session page | Set `lastSessionPage: null`; log info (common for first session). GM receives no prior session summary. |

### 6.1 Index Structure

The entire wiki is held in a single **in-memory page map** loaded at startup and rebuilt on reindex. At ~60 pages this is trivially small. It is the sole data structure — there is no SQLite table for wiki pages and no FTS5 index.

```typescript
interface IndexedPage {
  title: string;
  path: string;
  namespacePath: string;       // relative path within vault
  frontmatter: Record<string, unknown>;
  body: string;
  outboundLinks: string[];
  // Extracted filter dimensions for fast in-memory filtering:
  pageType: string | null;     // top-level 'type' field
  entityType: string | null;   // 'entity-type' field
  domain: string | null;       // 'domain' field
  namespace: string;           // top-level namespace e.g. "Wiki/NPCs"
  status: string | null;       // resolved from npc_status / location_status / pc_status etc.
  gmOnly: boolean;
  aliases: string[];
  confidence: string | null;
  lastModified: number;        // mtime ms
}

type PageMap = Map<string, IndexedPage>;  // key: normalised title (lowercase, trimmed)
```

Alias keys are registered as additional map entries pointing to the same `IndexedPage` object, so alias lookups are also O(1).

### 6.2 Parsing Rules

- **Title:** filename without `.md`. Register aliases as additional keys.
- **Namespace:** derived from the relative vault path (e.g. `Wiki/NPCs/Burne.md` → namespace `Wiki/NPCs`).
- **Frontmatter:** parse YAML between `---`. Extract `type`, `entity-type`, `domain`, `gm_only`, `confidence`, `aliases` as first-class fields. Preserve all other fields in the `frontmatter` map.
- **Status field resolution:** entity sub-types use different status field names (`npc_status`, `location_status`, `pc_status`). The index normalises these into a single `status` field for filtering. The original field names remain available in `frontmatter`.
- **Links:** regex for `[[target]]` and `[[target|display]]`. Target normalised (trim, lowercase). Embedded images (`![[...]]`) ignored.
- **Hub/schema pages:** `pageType === "hub"` or `pageType === "schema"` → indexed, but outbound links never followed during expansion.

### 6.3 Link-Following Strategy

**Depth cap:** max 2 hops. Default 1. `linkDepth: 0` returns page(s) only, no expansion.

**Relevance filter:**

| Source type | Allowed follow targets |
|---|---|
| `entity: npc` | `entity: faction`, `entity: location`, `entity: pc` |
| `entity: pc` | `entity: faction`, `entity: location`, `knowledge: conspiracy` |
| `entity: location` | `entity: faction`, `entity: npc`, `entity: pc` |
| `entity: faction` | `entity: location`, `entity: npc`, `knowledge: conspiracy` |
| `knowledge: conspiracy` | `entity: npc`, `entity: faction`, `entity: location` |
| `knowledge: module` | `entity: location`, `entity: npc`, `entity: faction` |
| `project` (session) | `entity: npc`, `entity: location`, `entity: faction`, `entity: pc` |
| *(any)* | Never follow `hub`, `schema`; never follow `knowledge: state` |

**Page budget:** `maxPages` (default: 5) caps total pages including linked. `truncated: true` when hit.

**De-duplication:** pages reachable via multiple paths included once.

**`gm_only` propagation:** `gm_only: true` pages are included in results — agents need the content. The `gmOnly` flag on the returned `WikiPage` signals to the GM Agent not to reproduce it in player output.

### 6.4 Search Modes (combinable, AND logic)

All search modes operate by iterating or directly looking up the in-memory page map. No SQL is involved.

- **Title lookup** (`pageTitle`): direct map key lookup on normalised title; falls back to alias keys; then prefix match; then Levenshtein ≤ 2. Scoring: exact=100, alias=90, prefix=70, fuzzy=50+(2-dist)×10. Returns best match; if top two scores within 10 points of each other, returns both.
- **Full-text** (`searchText`): iterate all pages, check whether `title` or `body` contains all search terms (case-insensitive). Returns all matches in map iteration order. No ranking — for a small wiki this is sufficient.
- **Entity type** (`entityType`): iterate, filter by `indexedPage.entityType`.
- **Domain** (`domain`): iterate, filter by `indexedPage.domain`.
- **Page type** (`pageType`): iterate, filter by `indexedPage.pageType`.
- **Namespace** (`namespace`): iterate, filter by `indexedPage.namespace` prefix match.
- **Tags** (`tags`): iterate, filter pages where all specified tags appear in `frontmatter.tags`.
- **Status** (`status`): iterate, filter by `indexedPage.status`.

When multiple modes are combined, the result set is the intersection (AND) of all individual mode results. Title lookup short-circuits — if a title match is found, other modes are applied as additional filters rather than independent scans.

**Scaling note:** if the wiki grows significantly and unranked full-text search becomes inadequate, SQLite FTS5 can be added as a targeted enhancement to the `searchText` mode without changing any other part of the system.

### 6.5 Reindex

- **Startup:** full build. Scan vault directory, parse all `.md` files, populate page map. Expected < 1s for ~60 pages.
- **On API call (`POST /campaigns/{id}/wiki/reindex`):** full rebuild, atomic swap — build a new map, then replace the old one in a single assignment.
- **Incremental reindex (optional):** track `lastModified` mtimes; only re-parse files that have changed since the last build.
- **File watcher (optional):** `chokidar` (Node.js) / `watchdog` (Python) to trigger reindex automatically on vault file changes. Manual API trigger sufficient for v1.

### 6.6 Vault Path

Stored in campaign `config_json`. The Wiki Index is instantiated per campaign with its vault path.

---

## 7. Session Recap Document

Generated at session end. Never written to the vault by the app. Retrieved via `GET /sessions/{id}/recap`. Formatted to align with the wiki schema's session ingest workflow.

### 7.1 Document Structure

```markdown
# Session {number} Recap — {campaignName}
**Date Played:** {sessionDate}  
**In-World Date:** {campaignDate if tracked}  
**Duration:** {turnCount} turns

---

## Summary
{2-3 sentence summary — suitable for the wiki session page Summary section}

---

## Narrative
{Full session narrative — suitable for the wiki session page Narrative section}

---

## Key Events
*(Tag each [Session {n}] when copying to wiki)*
- {wikilink if applicable} — {event}

---

## World State Changes
*(For updating affected location, faction, and conspiracy pages)*
- {change with wikilinks where known}

---

## Party Status at End of Session
*(Update each PC's wiki page with these values before the next session)*

| Character | Current Stats | Location | Notes |
|-----------|--------------|----------|-------|
| {wikilink} | {stat block} | {wikilink} | {level-up, items, etc.} |

---

## NPC Updates
*(For each NPC: append to their History section tagged [Session {n}])*

### {wikilink to NPC page}
**Status:** {status value}  
**Party Relationship Change:** {description if any}

**Session Memories:**
- [MAJOR] {major memory from this session}
- {minor memory from this session}

*(Repeat per NPC)*

---

## Quest / Module Progress
*(Update relevant module and conspiracy pages)*
- {module or thread}: {update note with wikilinks}

---

## Open Threads
*(Suitable for wiki session page Open Threads section)*
- {wikilink} — {unresolved situation}

---

## Items Requiring Operator Attention
*(Omitted if empty. Address these before the next session.)*

### New Wiki Pages Needed
*(These NPCs appeared this session but have no wiki page.
Create a page for each before the next session.)*

#### {npcName}
**Original description:** {hint provided at spawn}

**Session Memories:**
- {memory from this session}

*(Repeat per emergent NPC. Omitted if none.)*

### Rules Gaps and Ambiguities
*(The Rules Agent returned "gap" or "ambiguous" for these situations.
Review your rules documents or add house rules to the wiki.
See the Raw Transcript at the turn noted to read the GM's ruling.)*

| Turn | Question | Type | Rules Agent Response |
|------|----------|------|---------------------|
| {n} | {question} | gap / ambiguous | {rules agent answer} |

*(Omitted if no gaps or ambiguities this session.)*

---

## Wiki/State/Current-Session.md
*(Overwrite this file in Obsidian with the block below before the next session)*

```
{pre-formatted state block matching the campaign's state page schema}
```

---

## Dice Roll Summary
*(Non-secret rolls only)*

| Expression | Result | Reason | Agent |
|-----------|--------|--------|-------|
| {expr} | {total} | {reason} | {agentId} |

---

## Raw Transcript

**Turn {n}**  
**Player:** {input}  
**GM:** {output}
```

The state page block is pre-formatted by the recap generator using the PC frontmatter values cached at session start and the `partyStateChanges` from the `SessionWriteup`. The exact format of this block is determined by the campaign's `statePageTemplate` config field.

### 7.2 Generation

Compiled deterministically by the coordinator — no additional LLM call:

1. `SessionWriteup` JSON (GM-generated) — provides Summary, Narrative, Key Events, Quest Progress, Open Threads, and `pendingOperatorItems`
2. `npc_memories` (current session, `incorporated=false`) — NPC memory bullets including emergent NPCs
3. `dice_rolls` (current session, `secret=false`)
4. `turns` (current session)
5. PC frontmatter snapshot from `session_state.pcStateJson` (full frontmatter as-is, used to populate `statePageTemplate` variables)
6. `session_state.pendingOperatorItems` — drives the "Items Requiring Operator Attention" section

### 7.3 Configuration

```yaml
recap:
  includeSummary: true
  includeNarrative: true
  includeKeyEvents: true
  includeWorldStateChanges: true
  includePartyStatus: true
  includeNpcUpdates: true
  includeQuestProgress: true
  includeOpenThreads: true
  includeOperatorItems: true     # new wiki pages, rules gaps, contradictions; omitted if empty
  includeStatePageBlock: true
  includeDiceRollSummary: true
  includeRawTranscript: true
```

---

## 8. LLM Provider Abstraction

### 8.1 Interface

```typescript
interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentBlock[];
}

interface LLMTool {
  name: string;
  description: string;
  inputSchema: object;
}

interface LLMRequest {
  messages: LLMMessage[];
  tools?: LLMTool[];
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
}

interface LLMResponse {
  content: string;
  toolCalls?: ToolCall[];
  stopReason: "end_turn" | "tool_use" | "max_tokens";
  usage: { inputTokens: number; outputTokens: number };
}

interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

interface LLMProvider {
  complete(request: LLMRequest): Promise<LLMResponse>;
  embed?(texts: string[]): Promise<number[][]>;
}
```

### 8.2 Implementations

**`AnthropicProvider`:** Messages API. System prompt as top-level `system` parameter. Tools in Anthropic native format.

**`OpenAIProvider`:** Chat Completions API. System prompt as `{ role: "system" }` message. Tools in OpenAI `functions`/`tools` format.

Both normalise provider-specific response formats into the shared `LLMResponse` interface.

### 8.3 Provider Normalisation Reference

The key differences an implementor must handle when normalising between providers. Get these wrong and tool calls fail silently.

| Concern | Anthropic | OpenAI |
|---|---|---|
| System prompt | Top-level `system` field on request | `{ role: "system", content: "..." }` as first message |
| Tool definition field | `input_schema` (JSON Schema object) | `parameters` (JSON Schema object) |
| Tool call in response | `content` array contains `{ type: "tool_use", id, name, input }` blocks | `tool_calls` array on message: `[{ id, type: "function", function: { name, arguments } }]` |
| Tool call input | `input` is already a parsed object | `arguments` is a JSON string — must `JSON.parse()` |
| Tool result injection | New `user` message with `content: [{ type: "tool_result", tool_use_id: id, content: result }]` | New message with `role: "tool"`, `tool_call_id: id`, `content: result` |
| ID field name | `tool_use_id` in tool result | `tool_call_id` in tool result |
| Stop reason | `stop_reason: "tool_use"` or `"end_turn"` | `finish_reason: "tool_calls"` or `"stop"` |
| Multiple tool calls | Multiple `tool_use` blocks in single `content` array | Multiple entries in `tool_calls` array |

**Critical:** when injecting tool results, every tool call ID from the LLM's response must have a corresponding result injected, even if the tool errored. Anthropic requires all `tool_use` blocks to be acknowledged; missing results cause API errors on the next call. OpenAI has the same requirement. Implement a fallback: if a tool call throws, inject an error string as the result rather than omitting it.

---

## 9. Persistence Layer

### 9.1 Storage: SQLite

One file per campaign at `data/db/{campaignId}.sqlite`.

**Library:** `better-sqlite3` (TypeScript/Node.js) or built-in `sqlite3` (Python).

**Migration strategy:** On application startup, run `schema.sql` inside a `CREATE TABLE IF NOT EXISTS` transaction. For development, a `--reset-db` CLI flag drops and recreates all tables. For production, schema changes require a manual migration script — no auto-migration is implemented. Since this is a single-user personal tool, the simplest recovery from a schema change is to export any recap documents and reset the database.

### 9.2 Session State

`session_state` is one row per session, overwritten after every turn. It always reflects the last completed turn. On resume it is loaded directly — there is no fallback because there is nothing to fall back to. If `session_state` is missing or corrupt, the session cannot be resumed and the operator starts a new one.

Course corrections during play (narrative rewinds, undoing a GM decision) are handled conversationally — the player tells the GM what to disregard — not mechanically.

### 9.3 Schema

```sql
CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rules_system TEXT NOT NULL,    -- slugified to derive data/rules/{slug}/ path
  created_at TEXT NOT NULL,
  config_json TEXT NOT NULL
  -- config_json includes:
  --   statePageTemplate: string    ({field} substitution template; see CampaignConfig in §14)
  --   partyLineTemplate: string    (per-PC line format used inside statePageTemplate)
  --   campaignInstructions: string (optional — tone, GM behaviour, persistent campaign rules)
  --   rulesInstructions: string    (optional — interpretive guidance for the Rules Agent)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  session_number INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  writeup_json TEXT,
  recap_markdown TEXT,
  UNIQUE(campaign_id, session_number)
);

-- Rolling current state. Overwritten after every turn.
CREATE TABLE session_state (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id),
  gm_history_json TEXT NOT NULL,
  active_npcs_json TEXT NOT NULL,   -- map of npcId → NpcAgentState (includes allowedWikiPaths)
  scene_description TEXT,           -- freeform GM note on current situation (sceneContext)
  turn_count INTEGER NOT NULL DEFAULT 0,
  pc_state_json TEXT NOT NULL DEFAULT '{}',              -- PC frontmatter snapshot from session start
  pending_operator_items_json TEXT NOT NULL DEFAULT '[]', -- wiki pages needed + rules gaps/contradictions
  updated_at TEXT NOT NULL
);

CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_number INTEGER NOT NULL,
  player_input TEXT,
  gm_output TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- NPC within-session memory scratch pad.
CREATE TABLE npc_memories (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  npc_id TEXT NOT NULL,
  npc_name TEXT NOT NULL,
  memory TEXT NOT NULL,
  importance TEXT NOT NULL DEFAULT 'minor',  -- 'minor' | 'major'
  incorporated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- NPC status tracking only. All NPC content is in the wiki.
CREATE TABLE npcs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  name TEXT NOT NULL,
  wiki_path TEXT,
  status TEXT NOT NULL DEFAULT 'alive',
  first_encountered_session INTEGER,
  last_encountered_session INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE dice_rolls (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  agent_id TEXT NOT NULL,
  expression TEXT NOT NULL,
  rolls_json TEXT NOT NULL,
  modifier INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  reason TEXT,
  secret INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Rules documents are loaded from disk at data/rules/{gameSystemSlug}/*.md
-- Slug derived from campaign.rulesSystem: lowercase, spaces/special chars → hyphens.
-- Multiple campaigns sharing a game system use the same rules directory.
-- NOT stored in SQLite. The data/rules/ directory is the sole source of truth.
-- The Rules Agent reads these files directly at instantiation.
```

### 9.4 Repository Pattern

All database access through typed repository classes.

```typescript
interface NpcMemoryRepository {
  append(memory: NpcMemoryRecord): Promise<void>;
  getForSession(npcId: string, sessionId: string): Promise<NpcMemoryRecord[]>;
  markAllIncorporated(sessionId: string): Promise<void>;
}

interface SessionRepository {
  create(session: Session): Promise<void>;
  getById(id: string): Promise<Session | null>;
  getLatestForCampaign(campaignId: string): Promise<Session | null>;
  saveState(sessionId: string, state: SessionState): Promise<void>;
  loadState(sessionId: string): Promise<SessionState | null>;
  complete(sessionId: string, writeup: SessionWriteup, recap: string): Promise<void>;
}
```

---

## 10. Session Lifecycle

### 10.1 Starting a New Session

```
POST /sessions   Body: { campaignId, sessionInstructions? }

1.  Create Session record (status='active').
2.  Trigger wiki reindex for this campaign's vault.
3.  Coordinator calls `wikiIndex.sessionBriefing()` — deterministic retrieval
    of state page, PC pages (full frontmatter captured as-is),
    active threads, last session page, and suggested NPC prewarms.
    Result formatted into {world_context} for GM system prompt.
4.  Rules Agent generates rules summary (max 800 words).
5.  GM Agent instantiated with assembled system prompt.
6.  NPC agents pre-warmed: for each name in worldContext.suggestedPrewarms,
    coordinator calls spawn_npc logic (wiki lookup + NpcContext assembly).
    Agents are instantiated but idle until queried.
7.  GM sent: "A new session is beginning. Greet the player and set the scene."
8.  Opening response returned to player.
9.  session_state saved (turn 0).
```

### 10.2 Resuming a Mid-Session Interruption

```
POST /sessions/{id}/resume

1.  Load session_state from SQLite.
2.  Trigger wiki reindex.
3.  GM Agent reinstantiated with restored gm_history_json.
4.  Active NPC agents reinstantiated from active_npcs_json:
    - Fresh wiki content loaded for each NPC.
    - allowedWikiPaths restored from NpcAgentState.
    - Current-session npc_memories (incorporated=false) appended as [This Session].
5.  GM sent: "The session is resuming. The current scene context is: {sceneContext}. Briefly re-establish the scene for the player."
6.  Re-orientation response returned to player.
```

### 10.3 Player Turn

```
POST /sessions/{id}/turns   Body: { input: string }

1.  Append player input to GM history.
2.  Run the GM tool call loop as specified in §3.1.
    NPC query_wiki calls are silently restricted to allowedWikiPaths
    before reaching the index.
3.  Turn saved to turns table.
4.  session_state overwritten.
5.  TurnResponse returned.
```

### 10.4 Ending a Session

```
POST /sessions/{id}/end

1.  GM prompted for SessionWriteup JSON.
    On malformed response: retry with clarification, max 2 retries.
2.  All active NPC agents retired (final memory consolidation first):
    - Each NPC agent receives memory consolidation prompt
    - Resulting memory appended to npc_memories (incorporated=0)
    - NPC status updated in npcs table if changed
    - Agent removed from registry
3.  Coordinator compiles Session Recap Document from:
    - SessionWriteup (including pendingOperatorItems from session_state)
    - npc_memories WHERE sessionId=current AND incorporated=0
      (now includes final retirement memories from step 2)
    - dice_rolls WHERE sessionId=current AND secret=0
    - turns WHERE sessionId=current
    - session_state.pc_state_json
4.  All npc_memories for session marked incorporated=1.
5.  Session record completed.
6.  Recap returned to caller.

Operator then:
  GET /sessions/{id}/recap
  Copy NPC history bullets to wiki NPC pages
  Update PC wiki pages with stat changes
  Overwrite campaign state page with block from recap
  Create new wiki session page from recap content
  Update affected location, faction, conspiracy pages
  Next session start triggers wiki reindex automatically
```

---

## 11. REST API

Base URL: `http://localhost:{port}/api/v1`

### Authentication

Single Bearer token. All endpoints except `GET /health` require `Authorization: Bearer {token}`. Invalid/missing → `401 { "error": "Unauthorized", "code": "AUTH_REQUIRED" }`. Single-user personal tool; no multi-user support.

### Endpoints

#### Campaigns
```
POST   /campaigns
       Body: { name, rulesSystem,
               statePageTemplate, partyLineTemplate, campaignInstructions?,
               rulesInstructions? }
       Rules documents are loaded from disk at data/rules/{gameSystemSlug}/
       where gameSystemSlug = rulesSystem.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
       Place .md files there before starting the first session.
       Multiple campaigns sharing a rulesSystem share the same rules directory.

GET    /campaigns
GET    /campaigns/{id}
PATCH  /campaigns/{id}
DELETE /campaigns/{id}

POST   /campaigns/{id}/rules/reload   Rescan data/rules/{gameSystemSlug}/ and reload Rules Agent
                                      Note: takes effect at next session start only.
                                      If called during an active session, the active Rules Agent
                                      is not modified — a warning is logged and the response
                                      body includes { "activeSessionWarning": true }.
GET    /campaigns/{id}/rules           List .md files currently in data/rules/{gameSystemSlug}/
GET    /campaigns/{id}/sessions        List the sessions for the given campaign
```

#### Sessions
```
POST   /sessions                Body: { campaignId, sessionInstructions? }
GET    /sessions/{id}
GET    /sessions/{id}/transcript

POST   /sessions/{id}/resume
POST   /sessions/{id}/turns     Body: { input: string }  →  TurnResponse
POST   /sessions/{id}/end

GET    /sessions/{id}/recap         text/markdown
GET    /sessions/{id}/writeup       application/json
GET    /sessions/{id}/rolls
```

#### Wiki
```
GET    /campaigns/{id}/wiki/search
       ?q=text&entityType=npc&domain=conspiracy&namespace=Wiki/NPCs&status=alive

GET    /campaigns/{id}/wiki/page
       ?title=PageTitle

POST   /campaigns/{id}/wiki/reindex

GET    /campaigns/{id}/npcs
GET    /campaigns/{id}/npcs/{nid}
```

#### Utilities
```
GET    /health
       Response: { status, campaigns: number,
                   wikiStats: { [campaignId]: { pageCount, lastIndexed, vaultPath } } }
```

### Response Shapes

```typescript
interface TurnResponse {
  turnId: string;
  sessionId: string;
  output: string;
  rolls: RollSummary[];
  turnNumber: number;
}

interface RollSummary {
  expression: string;
  total: number;
  reason?: string;
}

interface ApiError {
  error: string;
  code: string;
  details?: unknown;
}
```

### Streaming (Optional)

SSE on `POST /sessions/{id}/turns` with `Accept: text/event-stream`:

```
data: {"type":"token","content":"The door"}
data: {"type":"roll","expression":"1d20","total":14,"reason":"Attack roll"}
data: {"type":"done","turnId":"abc123","turnNumber":7}
```

---

## 12. Data Schemas

### SessionState

```typescript
interface SessionState {
  sessionId: string;
  campaignId: string;
  gmHistory: LLMMessage[];
  activeNpcs: Record<string, NpcAgentState>;
  sceneContext: string;          // freeform GM note, updated by update_scene_context tool
  turnCount: number;
  pcStateJson: Record<string, PcSnapshot>;
  pendingOperatorItems: PendingOperatorItem[];  // accumulates through session, surfaces in recap
  updatedAt: string;
}

// All items requiring operator attention after the session
type PendingOperatorItem =
  | PendingWikiPage
  | PendingRuling;

interface PendingWikiPage {
  type: "wiki_page";
  name: string;
  hint: string;
  firstAppearedTurn: number;
}

interface PendingRuling {
  type: "rules_gap" | "rules_ambiguity";
  question: string;              // the question the GM asked
  rulesAgentResponse: string;    // what the Rules Agent returned
  turn: number;                  // see turn transcript for GM's actual ruling
}

interface NpcAgentState {
  npcId: string;
  npcName: string;
  history: LLMMessage[];
  systemPrompt: string;
  allowedWikiPaths: string[];   // paths this NPC may query_wiki
}

interface PcSnapshot {
  name: string;
  wikiPath: string;
  fields: Record<string, unknown>;  // full PC page frontmatter, as-is
}
```

### SessionWriteup

```typescript
interface SessionWriteup {
  sessionId: string;
  summary: string;
  narrative: string;
  keyEvents: string[];
  npcChanges: NpcChange[];
  worldStateChanges: string[];
  partyStateChanges: PartyChange;
  questProgress: QuestProgress[];
  openThreads: string[];
  pendingOperatorItems: PendingOperatorItem[];  // from session_state, passed through for recap
}

interface NpcChange {
  npcId: string;
  npcName: string;
  wikiPath: string;
  changeType: "new_encounter" | "relationship_change" | "knowledge_gained" | "status_change";
  newStatus?: string;
  description: string;
}

interface PartyChange {
  characterStates: CharacterState[];
  location: string;       // wiki path to end-of-session location
  situation: string;      // one sentence for state page
}

interface CharacterState {
  name: string;
  wikiPath: string;
  statChanges: Record<string, unknown>;  // updated frontmatter values
  notes?: string;
}

interface QuestProgress {
  moduleOrThread: string;
  wikiPath?: string;
  update: string;
}
```

### NpcMemoryRecord

```typescript
interface NpcMemoryRecord {
  id: string;
  campaignId: string;
  sessionId: string;
  npcId: string;
  npcName: string;
  memory: string;
  importance: "minor" | "major";
  incorporated: boolean;
  createdAt: string;
}
```

---

## 13. File & Directory Layout

```
ttrpg-gm/
├── src/
│   ├── agents/
│   │   ├── base-agent.ts
│   │   ├── gm-agent.ts
│   │   ├── npc-agent.ts
│   │   └── rules-agent.ts
│   ├── wiki/
│   │   ├── wiki-index.ts       # scan, parse, in-memory page map, query_wiki impl,
│   │   │                       # sessionBriefing()
│   │   ├── wiki-parser.ts      # frontmatter + body parsing, link extraction,
│   │   │                       # entity-type / domain / status resolution
│   │   └── link-resolver.ts    # relevance filter, depth cap, page budget,
│   │                           # NPC scope enforcement
│   ├── recap/
│   │   └── recap-generator.ts  # deterministic Markdown assembly,
│   │                           # state page block generation
│   ├── coordinator/
│   │   └── session-coordinator.ts
│   ├── tools/
│   │   ├── dice-roller.ts
│   │   └── tool-registry.ts    # assembles LLM tool definitions per agent type
│   ├── llm/
│   │   ├── provider.interface.ts
│   │   ├── anthropic-provider.ts
│   │   └── openai-provider.ts
│   ├── persistence/
│   │   ├── database.ts
│   │   ├── repositories/
│   │   │   ├── campaign.repo.ts
│   │   │   ├── session.repo.ts
│   │   │   ├── npc.repo.ts
│   │   │   └── npc-memory.repo.ts
│   │   └── schema.sql
│   ├── api/
│   │   ├── server.ts
│   │   ├── routes/
│   │   │   ├── campaigns.ts
│   │   │   ├── sessions.ts
│   │   │   └── wiki.ts
│   │   └── middleware/
│   │       ├── auth.ts
│   │       └── error-handler.ts
│   ├── prompts/
│   │   ├── gm-base.txt
│   │   ├── npc-base.txt
│   │   └── rules-base.txt
│   └── types/
│       └── index.ts
├── data/
│   ├── rules/
│   │   └── {gameSystemSlug}/   # shared across all campaigns using this system
│   │       └── *.md            # e.g. data/rules/ad-d-1st-edition/phb.md
│   └── db/
│       └── {campaignId}.sqlite
├── tests/
│   ├── unit/
│   │   ├── wiki-index.test.ts
│   │   ├── wiki-parser.test.ts
│   │   ├── link-resolver.test.ts
│   │   ├── recap-generator.test.ts
│   │   ├── dice-roller.test.ts
│   │   └── repositories.test.ts
│   └── integration/
│       ├── session-lifecycle.test.ts
│       ├── npc-memory-lifecycle.test.ts
│       └── npc-wiki-scope.test.ts
├── config/
│   └── default.yaml
├── .env.example
├── package.json (or pyproject.toml)
└── README.md
```

---

## 14. Configuration

### `config/default.yaml`

```yaml
server:
  port: 3000
  authToken: "${AUTH_TOKEN}"

llm:
  provider: "anthropic"
  apiKeyEnvVar: "ANTHROPIC_API_KEY"
  model: "claude-opus-4-5"
  temperature: 0.8
  maxTokens: 4096
  agents:
    rules:
      temperature: 0.2
      maxTokens: 2048
      model: "claude-haiku-4-5-20251001"
    world:
      temperature: 0.3
      maxTokens: 2048

session:
  maxToolCallsPerTurn: 10
  maxNpcAgentsPerTurn: 3         # max query_npc calls per turn; excess NPCs voiced by GM directly
  gmHistoryWindowSize: 100
  rulesContextLimit: 80000

wiki:
  # vaultPath is per-campaign (in campaigns.config_json)
  excludePatterns:
    - ".obsidian/**"
    - "_templates/**"
    - "*.excalidraw.md"
  hubPageTypes:
    - "hub"
    - "schema"
  defaultLinkDepth: 1
  defaultMaxPages: 5
  maxLinkDepth: 2
  reindexOnSessionStart: true

recap:
  includeSummary: true
  includeNarrative: true
  includeKeyEvents: true
  includeWorldStateChanges: true
  includePartyStatus: true
  includeNpcUpdates: true
  includeQuestProgress: true
  includeOpenThreads: true
  includeOperatorItems: true
  includeStatePageBlock: true
  includeDiceRollSummary: true
  includeRawTranscript: true

persistence:
  dbDirectory: "./data/db"

logging:
  level: "info"
  logDiceRolls: true
  logWikiQueries: true
  logToolCalls: true
```

### `.env.example`

```dotenv
# LLM provider — uncomment the one in use
ANTHROPIC_API_KEY=sk-ant-...
# OPENAI_API_KEY=sk-...

# API bearer token (single static token)
AUTH_TOKEN=your-secret-token-here

# Wiki vault path is configured per-campaign via POST /campaigns, not here.
```

### Campaign Config Fields (`config_json`)

When creating a campaign via `POST /campaigns`, the following fields are stored in `config_json`:

```typescript
interface CampaignConfig {
  statePageTemplate: string;     // {field} substitution template for the state page block in recap.
                                 // Top-level variables:
                                 //   {partyLines} — one formatted line per PC, built by iterating
                                 //                  pcStateJson entries. Within partyLines, any
                                 //                  PC frontmatter field can be referenced as
                                 //                  {fieldName} e.g. {hp_current}, {level}, {class}.
                                 //                  The operator defines the per-PC line format in
                                 //                  a companion field: partyLineTemplate.
                                 //   {location}   — wikilink to end-of-session location
                                 //   {situation}  — one-sentence situation from SessionWriteup
                                 //   {threads}    — bullet list of active thread wikilinks
                                 //   {lastSession}— wikilink to last session page
                                 //
                                 // Example for AD&D:
                                 // statePageTemplate: "Party:\n{partyLines}\n\nLocation: {location}\n\nSituation: {situation}\n\nActive Threads:\n{threads}\n\nLast Session: {lastSession}"
                                 // partyLineTemplate: "- [[{wikiPath}]] ({class} {level}) — {hp_current}/{hp_max} HP, AC {ac}"
                                 //
                                 // Example for Ironsworn:
                                 // partyLineTemplate: "- [[{wikiPath}]] — Health {health}, Spirit {spirit}, Supply {supply}"
  partyLineTemplate: string;     // per-PC line format used to build {partyLines}
                                 // any PC frontmatter field usable as {fieldName}
                                 // must include {wikiPath} to generate correct wikilinks
  campaignInstructions?: string; // Persistent GM guidance applied every session.
                                 // Injected between world context and session instructions.
                                 // Use for tone, GM behaviour, and campaign-wide rules:
                                 // e.g. "This campaign is dark and gritty — maintain dread"
                                 // or "You are voicing all characters directly."
  rulesInstructions?: string;
}
```

---

## 15. Error Handling & Resilience

### LLM Failures
- Exponential backoff with jitter, max 3 retries.
- HTTP 429: respect `Retry-After`, default 30s.
- Timeout / 5xx: retry 3×, surface error.
- Mid-turn failure: `session_state` from last completed turn intact. Player retries.

### Tool Call Failures
- `roll_dice` failure: fallback to `Math.random()`, log as non-cryptographic, continue.
- `query_wiki` failure: return empty `WikiQueryOutput` with `warning` field. Agent proceeds without wiki data.
- NPC `query_wiki` outside allowed scope: return empty result silently. Log the attempt.
- `query_rules` failure: inject error string as tool result. GM continues.
- `spawn_npc` with no wiki page: spawn from hint only, log warning.
- `query_npc` agent failure: return `"[{npcName} is unresponsive — voice them as GM improvisation]"`.
- `query_npc` over `maxNpcAgentsPerTurn`: return `"[{npcName} is occupied — voice them yourself]"`. Log the cap hit.
- Tool call limit hit: inject limit message with `tools: []`, GM produces final response.

### gm_only Output Guard
- Apply `/\[GM ONLY:[^\]]*\]/g` to all player-facing output before returning `TurnResponse`.
- Log leakage events with full original text and matched strings for operator review.
- Apply same regex to `SessionWriteup` string fields before storage.
- Malformed tags (no closing `]`) are not stripped — logged as warning, not removed.
- See §5.1 for full specification.

### Session State
- `session_state` overwritten every turn — crash loses at most one turn.
- On resume: load `session_state`. If missing, session cannot be resumed; start a new one.
- Course corrections handled conversationally, not mechanically.

### sessionBriefing Failures
- Missing linked pages produce partial briefings with `[wiki page missing]` markers rather than errors. See §6.0 for per-case behaviour.
- State page missing: session proceeds with empty world context; GM is notified via system message.

### Rules Corpus Reload
- Reload during active session: no-op on the active Rules Agent; log warning; response includes `activeSessionWarning: true`. Takes effect at next session start.

### Malformed SessionWriteup JSON
- Retry with clarification prompt, max 2×. Log raw text. Generate partial recap from parseable fields. Raw writeup always available via `GET /sessions/{id}/writeup`.

### Wiki Index
- Single file parse error: log and skip; index all other files normally.
- Vault path not found: log; all wiki queries return empty results. System degrades without crashing.
- Reindex during active session: atomic map swap — in-flight queries complete against old map; new queries use new map.

### Validation
- `zod` (TypeScript) or `pydantic` (Python) on all API inputs.
- Invalid input → `400` with field-level error details.

---

## 16. Implementation Order

1. **LLM Provider abstraction** — both providers; smoke-test with a tool call roundtrip; verify normalisation table (§8.3) against both provider APIs before proceeding.
2. **Dice Roller** — all notation variants; cryptographic path verification.
3. **Wiki Parser** — frontmatter parsing including `entity-type`, `domain`, `gm_only`, `confidence`, status field resolution; link extraction; test against fixture pages.
4. **Wiki Index** — in-memory page map; all filter dimensions; title lookup with scoring; in-memory search modes; test with a fixture vault.
5. **Link Resolver** — relevance filter table; depth cap; page budget; NPC scope enforcement; `gm_only` propagation.
6. **Persistence Layer** — full schema; all repositories; in-memory SQLite unit tests.
7. **Recap Generator** — Markdown assembly including state page block, operator items section; test with fixture data including emergent NPCs and rules gaps.
8. **Rules Agent** — `.md` file loading; session-start summary; `found`/`ambiguous`/`gap` response types; verify coordinator records `PendingRuling` on non-`found` responses.
9. **Wiki Index `sessionBriefing()`** — implement retrieval sequence; test all failure modes (missing state page, missing PC page, missing location, missing thread, missing last session); verify partial briefings with markers.
10. **NPC Agent** — wiki-only spawn; `allowedWikiPaths`; within-session memory accumulation; re-spawn with current memories.
11. **NPC memory lifecycle test** — spawn → interact → consolidate → session end (retire first) → incorporated → new session → wiki-only spawn.
12. **NPC wiki scope test** — verify coordinator restricts NPC `query_wiki` calls to `allowedWikiPaths`.
13. **GM Agent** — scene generation; `gm_only` handling; all tools including `update_scene_context`; `gm_only` output guard; verify GM synthesises multi-page answers.
14. **Session Coordinator** — full tool dispatch loop; `maxNpcAgentsPerTurn` enforcement; `maxToolCallsPerTurn` with hard `tools:[]` retry; `max_tokens` handling; NPC scope enforcement; player turn integration test.
15. **REST API** — auth middleware; all endpoints; `activeSessionWarning` on mid-session rules reload; error responses.
16. **Session lifecycle integration test** — full start→turns→resume→end; verify correct session end order (retire → recap → mark incorporated); verify recap operator items section.
17. **History summarisation** — GM sliding window; test beyond `gmHistoryWindowSize`: the summary starts in the background after the turn that passes the window, and is applied at the start of the next turn.
18. **Rules vector retrieval (optional)** — activate when corpus > `rulesContextLimit`.

---

## 17. Wiki Schema Reference

This section documents the Obsidian vault schema that the Wiki Index must correctly parse. It reflects the schema of the reference campaign wiki. Other campaigns may use a different schema; the system's filter dimensions (`entityType`, `domain`, `pageType`, `namespace`) are designed to accommodate any consistent frontmatter-based wiki structure.

### Namespace Structure

| Namespace | Contains | `type` | Sub-type field |
|---|---|---|---|
| `Wiki/Locations` | Places: villages, dungeons, regions, buildings | `entity` | `entity-type: location` |
| `Wiki/NPCs` | Named characters the party has met or heard of | `entity` | `entity-type: npc` |
| `Wiki/PCs` | Player characters, active and retired | `entity` | `entity-type: pc` |
| `Wiki/Factions` | Organizations, cults, guilds, conspiracies | `entity` | `entity-type: faction` |
| `Wiki/Sessions` | Individual play session records | `project` | — |
| `Wiki/Conspiracy` | Synthesised conspiracy thread analysis | `knowledge` | `domain: conspiracy` |
| `Wiki/World` | Canon geography, politics, deities | `knowledge` | `domain: world` |
| `Wiki/Lore` | In-world documents, rumors, legends | `knowledge` | `domain: lore` |
| `Wiki/Modules` | Module metadata and campaign placement | `knowledge` | `domain: module` |
| `Wiki/State` | Current session state block | `knowledge` | `domain: state` |

### Key Frontmatter Fields

**All entity pages:**
`type: entity`, `entity-type`, `name`, `status`, `source`, `confidence`, `created`, `updated`

**NPC pages additionally:**
`npc_status`, `npc_scope` (world/regional/local), `allegiance_known`, `allegiance_true` (gm_only), `faction`, `first_session`, `gm_only: true` when allegiance_true differs

**PC pages additionally:**
`player`, `race`, `class`, `level`, `alignment`, `hp_current`, `hp_max`, `ac`, combat stat (system-specific), ability scores, `xp_current`, `xp_next_level`, `pc_status`, `last_location`

**Session pages (`type: project`):**
`session_number`, `date_played`, `campaign_date`, `party_level`, `primary_location`
Sections: Summary, Narrative, Key Events, World State Changes, Open Threads, Party Status at End

**State page (`Wiki/State/Current-Session.md`):**
The single non-append-only page — overwritten by the operator after each session.
Contains: party roster with HP/AC/class/level, current location, active threads, last session link.
Loaded by `sessionBriefing()` at session start.

### Visibility Flags

- `gm_only: true` in frontmatter: entire page is GM-facing. Agents read it; must never reproduce it in player output.
- `gm_only` sections within body: specific sections GM-only; rest of page may be player-facing.
- `player_known: true`: explicitly revealed to characters in play.
- Default (no flag): GM wiki only.

### Confidence Levels

| Level | Meaning |
|---|---|
| `canon` | Published source material. Do not contradict without explicit campaign decision. |
| `established` | Confirmed in play, recorded in a session page. Authoritative. |
| `inferred` | Logical conclusion. Flag when asserting. |
| `emergent` | GM improvisation. Treat as established once filed. |

Campaign facts supersede published canon where they conflict.

---

*End of Specification — Version 1.6*
