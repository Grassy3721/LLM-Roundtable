# AI Roundtable MVP

A local MVP for multi-agent chat in one room. It includes:

- Web UI (React + Vite + TypeScript)
- Local server (Node.js + Express + TypeScript)
- SQLite persistence (better-sqlite3)
- OpenAI-compatible local gateway: `POST /v1/chat/completions`
- SSE streaming support (downstream provider stream passthrough)

## Tech Stack

- Backend: Node.js + Express (port `8787`)
- Frontend: Vite + React + TypeScript (port `5173`)
- Database: SQLite (`apps/server/data/roundtable.db`)

## Directory Structure

```text
/apps
  /server
    /db/schema.sql
    /src
  /web
package.json
README.md
```

## Windows Setup

### 1) Install dependencies

```powershell
cd <your-project-folder>
npm install
npm run install:all
```

### 2) Start backend + frontend (one command)

```powershell
npm run dev
```

- Web UI: [http://localhost:5173](http://localhost:5173)
- Server health: [http://localhost:8787/health](http://localhost:8787/health)

## Environment Variables

Server env file: `apps/server/.env` (optional)

- `PORT` (default `8787`)
- `DB_FILE` (optional absolute/relative SQLite file path)

Frontend env (optional): `apps/web/.env`

- `VITE_API_BASE` (default empty, using Vite proxy)

When sharing this project publicly, do not commit real `.env` files or local database files.

## Built-in Defaults

On first run, DB seeds:

- 3 agents: `Alice`, `Bob`, `Carol`
- 1 room: `Main Room`

Default agent `baseUrl` is `mock://local` so the app can run offline without provider keys.
You can edit each agent to a real OpenAI-compatible provider URL.

## MVP Features

1. Agents panel
- CRUD agent config: `displayName`, `baseUrl`, `apiKey`, `model`, `temperature`, `systemPrompt`
- Test connection button (`/api/agents/:id/test`)

2. Roundtable room
- Unified timeline for user + agent replies
- Message edit/delete in timeline
- Routing rules:
  - normal send follows room speaker mode (`manual` / `sequential` / `random`)
  - `@AgentName` => only that agent
  - `@all` => all agents sequentially (serial)
- Context strategy: keep latest X layers per room (`contextLayers`)
- Streaming responses shown incrementally

3. Right-side tabs
- `Room`: rename/delete room, speaker mode, context layers
- `Prompt Injections`: room-scoped lorebook style knowledge entries (keyword-triggered)
- `Inspector`: payload/meta/recent calls

4. Local OpenAI-compatible API gateway
- `POST http://localhost:8787/v1/chat/completions`
- Route target by:
  - header: `x-target-agent-id`
  - or body: `targetAgentId`
- `stream=true` returns SSE chunks
- `stream=false` returns JSON completion

## API Endpoints

- `GET /health`
- `GET/POST/PUT/DELETE /api/agents`
- `POST /api/agents/:agentId/test`
- `GET/POST/PUT/DELETE /api/rooms`
- `GET/POST/PUT/DELETE /api/messages`
- `GET/POST/PUT/DELETE /api/rooms/:roomId/prompt-injections`
- `GET /api/calls`
- `POST /api/rooms/:roomId/roundtable`
- `POST /v1/chat/completions`

## OpenAI-Compatible Gateway Example

### 1) Get an agent ID

```powershell
Invoke-RestMethod -Method Get "http://localhost:8787/api/agents"
```

### 2) Send non-stream completion via gateway

```powershell
$body = @{
  targetAgentId = "<AGENT_ID>"
  model = "gpt-4o-mini"
  temperature = 0.7
  stream = $false
  messages = @(
    @{ role = "user"; content = "Hello from gateway" }
  )
} | ConvertTo-Json -Depth 10

Invoke-RestMethod -Method Post "http://localhost:8787/v1/chat/completions" -ContentType "application/json" -Body $body
```

## SQLite Schema

Schema file: `apps/server/db/schema.sql`

Main tables:

- `rooms`
- `messages`
- `calls`
- `agents`

## Step 7 Self-test (MVP)

1. Start app (`npm run dev`)
2. Open UI and keep default 3 mock agents
3. In composer input:

```text
@all 请每个 agent 用一句话介绍自己
```

Expected:
- Timeline shows 1 user message + 3 assistant replies (Alice/Bob/Carol), sequentially.
- Inspector updates payload/meta while each call runs.
- `calls` table stores 3 call records for this round.

## Error Handling Covered

- Base URL unreachable: returns provider/network error in UI + call log
- Unauthorized (`401`) and model errors: surfaced from provider body
- Stream interruption/missing `[DONE]`: reported as stream error
- Missing/invalid target agent: OpenAI-style error response from gateway


