import { LLMTool } from '../types';

/**
 * Assembles LLM tool definition arrays for each agent type.
 * Tool input schemas are defined verbatim from spec §4.
 *
 * These arrays are passed to the LLM provider's `complete()` call.
 * The Session Coordinator intercepts all tool calls and routes them —
 * the agent never executes tools directly.
 */

// ── GM Tools ─────────────────────────────────────────────────────────────────

const rollDiceTool: LLMTool = {
  name: 'roll_dice',
  description:
    'Roll dice using standard notation. Always use this for any mechanical outcome. Never simulate or guess results.',
  inputSchema: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description:
          "Dice expression e.g. '2d6', '1d20+5', '4d6kh3' (keep highest 3), '1d8!' (exploding), '1d3*10' (multiply the total). Nothing else is parsed: an invalid expression returns an error and is not rolled.",
      },
      reason: {
        type: 'string',
        description: "Label for this roll e.g. 'Attack roll', 'Saving throw', 'Damage'",
      },
      secret: {
        type: 'boolean',
        description: 'If true, result is not shown to the player in the turn response',
        default: false,
      },
    },
    required: ['expression'],
  },
};

const queryWikiTool: LLMTool = {
  name: 'query_wiki',
  description:
    "Search the campaign wiki. Use this for all world lookups: retrieving specific pages, checking session history (namespace: 'Wiki/Sessions'), researching NPCs, locations, factions, quests, module content, or any campaign fact. Returns raw page content — you reason over it yourself.",
  inputSchema: {
    type: 'object',
    properties: {
      pageTitle: {
        type: 'string',
        description: 'Title of a specific page to retrieve (matches wiki filename without .md)',
      },
      searchText: {
        type: 'string',
        description: 'Full-text search across all wiki pages',
      },
      entityType: {
        type: 'string',
        enum: ['pc', 'npc', 'location', 'faction'],
        description: 'Filter entity pages by entity-type frontmatter field',
      },
      domain: {
        type: 'string',
        enum: ['conspiracy', 'world', 'lore', 'module', 'state'],
        description: 'Filter knowledge pages by domain frontmatter field',
      },
      pageType: {
        type: 'string',
        enum: ['entity', 'project', 'knowledge', 'hub'],
        description: 'Filter by top-level type frontmatter field',
      },
      namespace: {
        type: 'string',
        description:
          "Filter by wiki namespace path prefix e.g. 'Wiki/NPCs', 'Wiki/Sessions'",
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Filter by frontmatter tags (all must match)',
      },
      status: {
        type: 'string',
        description: "Filter by status field e.g. 'active', 'dead', 'cleared'",
      },
      followLinks: { type: 'boolean', default: true },
      linkDepth: { type: 'integer', default: 1, minimum: 0, maximum: 2 },
      maxPages: { type: 'integer', default: 5 },
    },
  },
};

const queryRulesTool: LLMTool = {
  name: 'query_rules',
  description:
    'Ask the Rules Agent a specific mechanical rules question during play. Use for rules clarification, not for world or narrative questions.',
  inputSchema: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description:
          "The rules question e.g. 'How does grappling work?' or 'What are the rules for morale checks?'",
      },
    },
    required: ['question'],
  },
};

const spawnNpcTool: LLMTool = {
  name: 'spawn_npc',
  description: [
    'Create an NPC agent for a named NPC who meets the criteria below.',
    'Call this the first time such an NPC appears in a scene.',
    '',
    'Spawn an agent when ANY of these are true:',
    '- The NPC has a wiki page (use query_wiki to check)',
    '- The NPC will be questioned about motives, knowledge, loyalties, or past',
    '- The NPC is capable of deceiving, betraying, or surprising the party',
    '- The NPC is likely to appear again in a future scene or session',
    '- The NPC is a named antagonist or ally with an ongoing role',
    '',
    'Voice the NPC yourself — without spawning — when ALL of these are true:',
    '- No wiki page exists for them',
    '- Single transactional exchange (selling goods, giving directions, combat fodder)',
    '- Their inner life and motives are irrelevant to the outcome',
    '- They will not appear again',
    '',
    'When uncertain, check for a wiki page first.',
    'If significant but no wiki page, provide a hint. The system will flag for creation.',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: "The NPC's name, matching their wiki page title if one exists",
      },
      hint: {
        type: 'string',
        description:
          "Brief description if the NPC has no wiki page e.g. 'a corrupt dragon king who rules the northern wastes'. Required when spawning an NPC with no wiki page.",
      },
      isGroup: {
        type: 'boolean',
        default: false,
        description: 'True if this represents a group acting as one unit',
      },
    },
    required: ['name'],
  },
};

const queryNpcTool: LLMTool = {
  name: 'query_npc',
  description:
    'Ask a spawned NPC to speak or act. The NPC responds in character. Use the npcId returned from spawn_npc.',
  inputSchema: {
    type: 'object',
    properties: {
      npcId: {
        type: 'string',
        description: 'The npcId from spawn_npc',
      },
      prompt: {
        type: 'string',
        description:
          "What the NPC is responding to e.g. 'The party asks where you were last night'",
      },
    },
    required: ['npcId', 'prompt'],
  },
};

const updateSceneContextTool: LLMTool = {
  name: 'update_scene_context',
  description:
    'Bookkeeping: update the current scene context note after delivering your narrative response to the player. Call this in any turn where the scene state has changed meaningfully — combat begins or progresses, the party moves to a new location, a significant event alters the situation. Always write your narrative prose to the player first, then call this tool. Write a compact plain-text note describing the current situation; it replaces the previous note entirely.',
  inputSchema: {
    type: 'object',
    properties: {
      context: {
        type: 'string',
        description:
          "Current scene state as a compact plain-text note. Include whatever is relevant for your game system: who is present, rough status of combatants if in combat, current location, any urgent conditions. Max 200 words. Example: 'In combat, round 2. Party in the great hall. Thomas badly wounded, Conrad behind pillar. Three bandits standing, one down. Bandit leader (Rogan) threatening to kill hostage.'",
      },
    },
    required: ['context'],
  },
};

// ── NPC Tools ─────────────────────────────────────────────────────────────────

/**
 * The NPC's query_wiki tool description is modified to reflect the scope restriction.
 * The coordinator enforces the restriction — the NPC tool definition just signals intent.
 */
const npcQueryWikiTool: LLMTool = {
  ...queryWikiTool,
  description:
    'Look up information from the wiki about things your character would plausibly know — your faction, your location, people connected to you. You cannot access information outside your established connections.',
};

// ── Exports ───────────────────────────────────────────────────────────────────

/**
 * The GM's built-in tools. update_party_state, rules lookups and system tools such as
 * resolve_attack come from the campaign's rules module (src/rules).
 */
export function getGmTools(): LLMTool[] {
  return [rollDiceTool, queryWikiTool, queryRulesTool, spawnNpcTool, queryNpcTool, updateSceneContextTool];
}

/** Tools available to NPC Agents (restricted query_wiki, no GM-only tools) */
export function getNpcTools(): LLMTool[] {
  return [npcQueryWikiTool, rollDiceTool];
}
