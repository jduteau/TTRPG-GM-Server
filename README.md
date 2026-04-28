# TTRPG AI Game Master Server

A TypeScript/Node.js server that acts as an AI Game Master for TTRPG campaigns, powered by Anthropic Claude or OpenAI models. It manages sessions, NPCs with individual memory, wiki-backed world knowledge, dice rolls, and generates end-of-session recaps.

## Architecture Overview

```
src/
├── api/            # Express routes and middleware
├── agents/         # GM, NPC, and Rules agent classes
├── llm/            # LLM provider abstraction (Anthropic, OpenAI)
├── wiki/           # Obsidian vault parser and in-memory index
├── tools/          # Dice roller and tool registry
├── recap/          # Deterministic Markdown recap generator
├── coordinator/    # Session orchestrator (central controller)
├── persistence/    # SQLite schema, connection, and repositories
├── prompts/        # LLM system prompt templates
└── types/          # Shared TypeScript interfaces
```

## Prerequisites

- Node.js 20+
- An Anthropic or OpenAI API key
- (Optional) An Obsidian vault for world knowledge

## Setup

### 1. Clone and install

```bash
git clone <repo>
cd TTRPG-GM-Server
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and set:

| Variable | Description |
|---|---|
| `ANTHROPIC_API_KEY` | Your Anthropic API key (`sk-ant-…`) |
| `AUTH_TOKEN` | A secret bearer token for API access |

### 3. Configure the application

The default configuration lives in `config/default.yaml`. You can override any value by creating a `config/local.yaml` (loaded automatically if present) or via environment variables.

Key settings:

```yaml
llm:
  provider: anthropic          # or openai
  model: claude-opus-4-5       # model name

session:
  maxToolCallsPerTurn: 10      # safety cap on tool call loops
  maxNpcAgentsPerTurn: 3       # max simultaneous NPC agents

wiki:
  vaultPath: ""                # absolute path to your Obsidian vault
```

### 4. Prepare campaign data

Each campaign has its own directory:

```
data/campaigns/{campaignId}/
├── rules/          # Place your rulebook .md files here
└── (generated)     # Wiki index rebuild artefacts (auto-created)
```

Database files are stored at `data/db/{campaignId}.sqlite` and are auto-created on first use.

### 5. Create a campaign

```bash
curl -X POST http://localhost:3000/api/v1/campaigns \
  -H "Authorization: Bearer $AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My Campaign",
    "config": {
      "vaultPath": "/path/to/obsidian/vault",
      "rulesDir": "data/campaigns/my-campaign/rules",
      "pcStatFieldMapping": {}
    }
  }'
```

### 6. Start the server

```bash
# Development (auto-restart on changes)
npm run dev

# Production
npm run compile && npm start
```

The server starts on port 3000 by default. Health check:

```bash
curl http://localhost:3000/api/v1/health
# → {"status":"ok","timestamp":"..."}
```

## API Reference

All endpoints under `/api/v1` (except `/health`) require:

```
Authorization: Bearer <AUTH_TOKEN>
Content-Type: application/json
```

### Campaigns

| Method | Path | Description |
|---|---|---|
| `POST` | `/campaigns` | Create a campaign |
| `GET` | `/campaigns` | List all campaigns |
| `GET` | `/campaigns/:id` | Get campaign details |
| `PATCH` | `/campaigns/:id` | Update campaign config |
| `DELETE` | `/campaigns/:id` | Delete campaign |
| `POST` | `/campaigns/:id/wiki/reindex` | Rebuild wiki index from vault |
| `GET` | `/campaigns/:id/wiki/stats` | Get wiki index stats |

### Sessions

| Method | Path | Description |
|---|---|---|
| `POST` | `/campaigns/:id/sessions` | Start a new session |
| `GET` | `/campaigns/:id/sessions/:sessionId` | Get session state |
| `POST` | `/campaigns/:id/sessions/:sessionId/turns` | Submit a player turn |
| `POST` | `/campaigns/:id/sessions/:sessionId/resume` | Resume an in-progress session |
| `POST` | `/campaigns/:id/sessions/:sessionId/end` | End a session and generate recap |
| `GET` | `/campaigns/:id/sessions/:sessionId/recap` | Retrieve session recap |

### Example: Run a turn

```bash
curl -X POST http://localhost:3000/api/v1/campaigns/{campaignId}/sessions/{sessionId}/turns \
  -H "Authorization: Bearer $AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"playerInput": "I search the room for hidden doors."}'
```

## Development

```bash
npm run dev          # Start with hot-reload (ts-node-dev)
npm run build        # Type-check only (tsc --noEmit)
npm run compile      # Compile to dist/
npm test             # Run Jest test suite
npm run test:watch   # Watch mode
npm run test:coverage  # Coverage report
npm run db:reset     # Drop and recreate all campaign DBs (dev only)
```

## License

MIT
