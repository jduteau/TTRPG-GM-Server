-- TTRPG GM Server — SQLite Schema
-- One database file per campaign at data/db/{campaignId}.sqlite
-- Run inside CREATE TABLE IF NOT EXISTS transaction at startup.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS campaigns (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  rules_system TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  config_json  TEXT NOT NULL
  -- config_json includes:
  --   githubRepo: string           (optional — "owner/repo" for GitHub vault sync)
  --   githubBranch: string         (optional — branch to sync, defaults to "main")
  --   statePageTemplate: string    ({field} substitution template for recap state page block)
  --   partyLineTemplate: string    (per-PC line format used inside statePageTemplate)
  --   campaignInstructions: string (optional — tone, GM behaviour, persistent campaign rules)
  --   rulesInstructions: string    (optional — interpretive guidance for the Rules Agent)
  -- statePagePath is always "Wiki/State/Current-Session" (hard-coded)
  -- vaultPath is always data/vaults/{campaignId}/ (derived from campaign ID)
);

CREATE TABLE IF NOT EXISTS sessions (
  id             TEXT PRIMARY KEY,
  campaign_id    TEXT NOT NULL REFERENCES campaigns(id),
  session_number INTEGER NOT NULL,
  started_at     TEXT NOT NULL,
  ended_at       TEXT,
  status         TEXT NOT NULL DEFAULT 'active',  -- 'active' | 'completed' | 'abandoned'
  writeup_json   TEXT,
  recap_markdown TEXT,
  instructions   TEXT,           -- session instructions, reapplied on resume
  UNIQUE(campaign_id, session_number)
);

-- Rolling current state. Overwritten after every turn.
CREATE TABLE IF NOT EXISTS session_state (
  session_id               TEXT PRIMARY KEY REFERENCES sessions(id),
  gm_history_json          TEXT NOT NULL,
  active_npcs_json         TEXT NOT NULL,    -- map of npcId → NpcAgentState (includes allowedWikiPaths)
  scene_description        TEXT,
  turn_count               INTEGER NOT NULL DEFAULT 0,
  pc_state_json            TEXT NOT NULL DEFAULT '{}',               -- PC frontmatter snapshot from session start
  pending_operator_items_json TEXT NOT NULL DEFAULT '[]',            -- wiki pages needed + rules gaps/contradictions
  party_state_json         TEXT NOT NULL DEFAULT '{}',               -- GM-tracked HP, spells, conditions
  updated_at               TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS turns (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES sessions(id),
  turn_number  INTEGER NOT NULL,
  player_input TEXT,
  gm_output    TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

-- NPC within-session memory scratch pad.
-- Cleared (marked incorporated) at session end.
CREATE TABLE IF NOT EXISTS npc_memories (
  id           TEXT PRIMARY KEY,
  campaign_id  TEXT NOT NULL REFERENCES campaigns(id),
  session_id   TEXT NOT NULL REFERENCES sessions(id),
  npc_id       TEXT NOT NULL,
  npc_name     TEXT NOT NULL,
  memory       TEXT NOT NULL,
  importance   TEXT NOT NULL DEFAULT 'minor',   -- 'minor' | 'major'
  incorporated INTEGER NOT NULL DEFAULT 0,       -- 0=false, 1=true
  created_at   TEXT NOT NULL
);

-- NPC status tracking only. All NPC content is in the wiki.
CREATE TABLE IF NOT EXISTS npcs (
  id                       TEXT PRIMARY KEY,
  campaign_id              TEXT NOT NULL REFERENCES campaigns(id),
  name                     TEXT NOT NULL,
  wiki_path                TEXT,
  status                   TEXT NOT NULL DEFAULT 'alive',
  first_encountered_session INTEGER,
  last_encountered_session  INTEGER,
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dice_rolls (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_id    TEXT REFERENCES turns(id),
  agent_id   TEXT NOT NULL,
  expression TEXT NOT NULL,
  rolls_json TEXT NOT NULL,     -- JSON array of individual die results
  modifier   INTEGER NOT NULL DEFAULT 0,
  total      INTEGER NOT NULL,
  reason     TEXT,
  secret     INTEGER NOT NULL DEFAULT 0,   -- 0=false, 1=true
  created_at TEXT NOT NULL
);

-- Rules documents are loaded from disk at data/campaigns/{campaignId}/rules/*.md
-- They are NOT stored in SQLite. The data/campaigns/ directory is the sole source of truth.
-- The Rules Agent reads these files directly at instantiation.

CREATE INDEX IF NOT EXISTS idx_sessions_campaign    ON sessions(campaign_id);
CREATE INDEX IF NOT EXISTS idx_turns_session        ON turns(session_id, turn_number);
CREATE INDEX IF NOT EXISTS idx_npc_memories_session ON npc_memories(session_id, npc_id);
CREATE INDEX IF NOT EXISTS idx_npc_memories_inc     ON npc_memories(incorporated);
CREATE INDEX IF NOT EXISTS idx_dice_rolls_session   ON dice_rolls(session_id);
CREATE INDEX IF NOT EXISTS idx_npcs_campaign        ON npcs(campaign_id);
