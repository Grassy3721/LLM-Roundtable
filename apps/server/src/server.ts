import cors from "cors";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import {
  advanceRoomSequentialCursor,
  createAgent,
  createMessage,
  createPromptInjectionBook,
  createPromptInjectionEntry,
  createRoom,
  duplicateRoom,
  deleteAgent,
  deleteMessage,
  deletePromptInjectionBook,
  deletePromptInjectionEntry,
  deleteRoom,
  finishCallAudit,
  getAgentById,
  getDbPath,
  getRoomById,
  listActivePromptInjectionEntries,
  listAgents,
  listCalls,
  listMessagesByRoom,
  listPromptInjectionBooks,
  listRooms,
  startCallAudit,
  updateAgent,
  updateMessage,
  updatePromptInjectionBook,
  updatePromptInjectionEntry,
  updateRoom,
} from "./db";
import {
  ProviderCallError,
  buildModelsUrl,
  callProviderJson,
  callProviderStream,
  extractAssistantFromBody,
} from "./provider";
import type {
  AgentRecord,
  CallRecord,
  MessageRecord,
  OpenAIChatMessage,
  OpenAIChatRequest,
  RoomRecord,
  SpeakerMode,
} from "./types";

dotenv.config();

const PORT = Number(process.env.PORT ?? 8787);
const app = express();

app.use(
  cors({
    origin: true,
    credentials: false,
  })
);
app.use(express.json({ limit: "2mb" }));

function safeJsonParse(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function ensureString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${fieldName} is required`);
  }
  return value.trim();
}

function optionalString(value: unknown, fallback = ""): string {
  if (typeof value !== "string") {
    return fallback;
  }
  return value;
}

function toTemperature(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    return fallback;
  }
  return Math.min(2, Math.max(0, parsed));
}

function boolFlag(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }
  return fallback;
}

function normalizeSpeakerMode(value: unknown, fallback: SpeakerMode = "manual"): SpeakerMode {
  if (value === "manual" || value === "sequential" || value === "random") {
    return value;
  }
  return fallback;
}

function normalizeContextLayers(value: unknown, fallback = 12): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.min(200, Math.round(parsed)));
}

function redactLongText(text: string, limit = 1200): string {
  return text.length > limit ? `${text.slice(0, limit)}...(truncated)` : text;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof ProviderCallError) {
    const detailFromBody = safeJsonParse(error.providerBody) as
      | { error?: { message?: string } }
      | null;
    const providerMessage = detailFromBody?.error?.message;
    const detail = providerMessage || redactLongText(error.providerBody || "");
    if (!detail) {
      return error.message;
    }
    return `${error.message}: ${detail}`;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function providerStatus(error: unknown): number {
  if (error instanceof ProviderCallError) {
    return error.httpStatus;
  }
  return 502;
}

function parseRequestMessages(input: unknown): OpenAIChatMessage[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("messages must be a non-empty array");
  }

  return input.map((item) => {
    const source = (item ?? {}) as {
      role?: string;
      content?: unknown;
      name?: string;
    };

    const role = ["system", "user", "assistant"].includes(source.role ?? "")
      ? (source.role as "system" | "user" | "assistant")
      : "user";

    let content = "";
    if (typeof source.content === "string") {
      content = source.content;
    } else if (Array.isArray(source.content)) {
      content = source.content
        .map((part) => {
          if (typeof part === "string") {
            return part;
          }
          if (part && typeof part === "object" && "text" in part) {
            return String((part as { text: unknown }).text ?? "");
          }
          return "";
        })
        .join("");
    } else if (source.content !== undefined && source.content !== null) {
      content = String(source.content);
    }

    const message: OpenAIChatMessage = {
      role,
      content,
    };

    if (typeof source.name === "string" && source.name.trim()) {
      message.name = source.name.trim();
    }

    return message;
  });
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function detectMentionTargets(
  rawInput: string,
  agents: AgentRecord[]
): {
  targets: AgentRecord[];
  cleanedInput: string;
  mode: "all" | "mention" | "default";
} {
  let cleanedInput = rawInput;

  const mentions = Array.from(rawInput.matchAll(/@([A-Za-z0-9_-]+)/g))
    .map((item) => item[1]?.toLowerCase() ?? "")
    .filter((item) => item.length > 0);

  if (mentions.includes("all")) {
    cleanedInput = cleanedInput.replace(/@all/gi, "").trim();
    return {
      targets: agents,
      cleanedInput,
      mode: "all",
    };
  }

  const mentioned: AgentRecord[] = [];
  for (const agent of agents) {
    if (mentions.includes(agent.displayName.toLowerCase())) {
      mentioned.push(agent);
      const pattern = new RegExp(`@${escapeRegex(agent.displayName)}`, "gi");
      cleanedInput = cleanedInput.replace(pattern, "").trim();
    }
  }

  if (mentioned.length > 0) {
    return {
      targets: mentioned,
      cleanedInput,
      mode: "mention",
    };
  }

  return {
    targets: [],
    cleanedInput,
    mode: "default",
  };
}

function rotateAgents(agents: AgentRecord[], startIndex: number): AgentRecord[] {
  const result: AgentRecord[] = [];
  for (let i = 0; i < agents.length; i += 1) {
    const index = (startIndex + i) % agents.length;
    const item = agents[index];
    if (item) {
      result.push(item);
    }
  }
  return result;
}

function shuffleAgents(agents: AgentRecord[]): AgentRecord[] {
  const copy = [...agents];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j] as AgentRecord;
    copy[j] = tmp as AgentRecord;
  }
  return copy;
}

function pickDefaultTargets(options: {
  room: RoomRecord;
  selectedAgentId?: string;
  agents: AgentRecord[];
}): { targets: AgentRecord[]; mode: SpeakerMode } {
  const { room, selectedAgentId, agents } = options;
  const firstAgent = agents[0];

  if (!firstAgent) {
    return { targets: [], mode: room.speakerMode };
  }

  if (room.speakerMode === "sequential") {
    const startIndex = advanceRoomSequentialCursor(room.id, agents.length);
    return {
      targets: rotateAgents(agents, startIndex),
      mode: "sequential",
    };
  }

  if (room.speakerMode === "random") {
    return {
      targets: shuffleAgents(agents),
      mode: "random",
    };
  }

  const selected = selectedAgentId
    ? agents.find((agent) => agent.id === selectedAgentId)
    : undefined;

  return {
    targets: [selected ?? firstAgent],
    mode: "manual",
  };
}

function buildModeratorSystemMessage(room: RoomRecord): OpenAIChatMessage | null {
  const moderatorName = room.moderatorName.trim();
  const moderatorPrompt = room.moderatorPrompt.trim();

  if (!moderatorName && !moderatorPrompt) {
    return null;
  }

  if (moderatorName && moderatorPrompt) {
    return {
      role: "system",
      content: `The human moderator for this room is ${moderatorName}.\nFollow these moderator preferences while responding:\n${moderatorPrompt}`,
    };
  }

  if (moderatorPrompt) {
    return {
      role: "system",
      content: `Follow these moderator preferences while responding:\n${moderatorPrompt}`,
    };
  }

  return {
    role: "system",
    content: `The human moderator for this room is ${moderatorName}.`,
  };
}

function buildRoundtablePayload(
  room: RoomRecord,
  agent: AgentRecord,
  latestUserMessageId: string,
  cleanedUserContent: string,
  stream: boolean,
  modelOverride?: string,
  temperatureOverride?: number
): OpenAIChatRequest {
  const fullTimeline = listMessagesByRoom(room.id, 600);
  const contextLayers = Math.max(1, room.contextLayers);
  const timeline = fullTimeline.slice(Math.max(0, fullTimeline.length - contextLayers));

  const roomMessages: OpenAIChatMessage[] = timeline.map((message) => {
    let content = message.content;

    if (message.id === latestUserMessageId) {
      content = cleanedUserContent;
    }

    if (message.role === "assistant" && message.agentName) {
      content = `[${message.agentName}] ${content}`;
    }

    return {
      role: message.role,
      content,
    };
  });

  const defaultPrompt = `You are ${agent.displayName}, one participant in an AI roundtable. Keep responses focused and concise.`;
  const moderatorSystemMessage = buildModeratorSystemMessage(room);

  const injectionMessages: OpenAIChatMessage[] = listActivePromptInjectionEntries(
    room.id,
    cleanedUserContent || ""
  ).map((entry) => ({
    role: "system",
    content: `[Injection:${entry.bookName}/${entry.entryName}] ${entry.content}`,
  }));

  return {
    model: modelOverride || agent.model,
    temperature: temperatureOverride ?? agent.temperature,
    stream,
    messages: [
      {
        role: "system",
        content: agent.systemPrompt.trim() ? agent.systemPrompt : defaultPrompt,
      },
      ...(moderatorSystemMessage ? [moderatorSystemMessage] : []),
      ...injectionMessages,
      ...roomMessages,
    ],
  };
}

function setupSse(res: Response): void {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
}

function writeSseEvent(res: Response, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function extractDeltaFromChunkData(chunkData: string): string {
  const parsed = safeJsonParse(chunkData) as
    | { choices?: Array<{ delta?: { content?: unknown } }> }
    | null;

  const raw = parsed?.choices?.[0]?.delta?.content;
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw.join("");
  }
  return "";
}

function callToClient(call: CallRecord): Omit<CallRecord, "requestPayload"> & { requestPayload: unknown } {
  return {
    ...call,
    requestPayload: safeJsonParse(call.requestPayload) ?? call.requestPayload,
  };
}

interface AuditedCallResult {
  ok: boolean;
  body?: unknown;
  assistantText: string;
  call: {
    id: string;
    durationMs: number;
    status: string;
    isStream: boolean;
    httpStatus: number | null;
    error: string | null;
  };
}

async function runAuditedProviderCall(options: {
  roomId?: string;
  agent: AgentRecord;
  payload: OpenAIChatRequest;
  endpoint: string;
  stream: boolean;
  onChunk?: (chunkData: string) => void;
}): Promise<AuditedCallResult> {
  const startedAt = Date.now();
  const callId = startCallAudit({
    roomId: options.roomId ?? null,
    agentId: options.agent.id,
    endpoint: options.endpoint,
    requestPayload: JSON.stringify(options.payload),
    isStream: options.stream,
  });

  try {
    if (options.stream) {
      const streamResult = await callProviderStream(options.agent, options.payload, {
        onData: (chunkData) => {
          options.onChunk?.(chunkData);
        },
      });

      const durationMs = Date.now() - startedAt;
      finishCallAudit(callId, {
        status: "success",
        httpStatus: streamResult.httpStatus,
        responseSummary: redactLongText(streamResult.assistantText, 1000),
        durationMs,
      });

      return {
        ok: true,
        assistantText: streamResult.assistantText,
        call: {
          id: callId,
          durationMs,
          status: "success",
          isStream: true,
          httpStatus: streamResult.httpStatus,
          error: null,
        },
      };
    }

    const jsonResult = await callProviderJson(options.agent, options.payload);
    const assistantText = extractAssistantFromBody(jsonResult.body);
    const durationMs = Date.now() - startedAt;

    finishCallAudit(callId, {
      status: "success",
      httpStatus: jsonResult.httpStatus,
      responseSummary: redactLongText(assistantText, 1000),
      durationMs,
    });

    return {
      ok: true,
      body: jsonResult.body,
      assistantText,
      call: {
        id: callId,
        durationMs,
        status: "success",
        isStream: false,
        httpStatus: jsonResult.httpStatus,
        error: null,
      },
    };
  } catch (error) {
    const message = formatErrorMessage(error);
    const durationMs = Date.now() - startedAt;
    const statusCode = providerStatus(error);

    finishCallAudit(callId, {
      status: "error",
      httpStatus: statusCode,
      responseSummary: null,
      errorText: redactLongText(message, 1000),
      durationMs,
    });

    return {
      ok: false,
      assistantText: "",
      call: {
        id: callId,
        durationMs,
        status: "error",
        isStream: options.stream,
        httpStatus: statusCode,
        error: message,
      },
    };
  }
}

function sendOpenAiError(res: Response, status: number, message: string): void {
  res.status(status).json({
    error: {
      message,
      type: "invalid_request_error",
    },
  });
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    timestamp: new Date().toISOString(),
    dbPath: getDbPath(),
  });
});

app.get("/api/agents", (_req, res) => {
  res.json({ agents: listAgents() });
});

app.post("/api/agents", (req, res) => {
  try {
    const agent = createAgent({
      displayName: ensureString(req.body.displayName, "displayName"),
      baseUrl: ensureString(req.body.baseUrl, "baseUrl"),
      apiKey: optionalString(req.body.apiKey),
      model: ensureString(req.body.model, "model"),
      temperature: toTemperature(req.body.temperature, 0.7),
      systemPrompt: optionalString(req.body.systemPrompt),
    });
    res.status(201).json(agent);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.put("/api/agents/:agentId", (req, res) => {
  try {
    const updated = updateAgent(req.params.agentId, {
      displayName: ensureString(req.body.displayName, "displayName"),
      baseUrl: ensureString(req.body.baseUrl, "baseUrl"),
      apiKey: optionalString(req.body.apiKey),
      model: ensureString(req.body.model, "model"),
      temperature: toTemperature(req.body.temperature, 0.7),
      systemPrompt: optionalString(req.body.systemPrompt),
    });

    if (!updated) {
      res.status(404).json({ error: "Agent not found" });
      return;
    }

    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.delete("/api/agents/:agentId", (req, res) => {
  const deleted = deleteAgent(req.params.agentId);
  if (!deleted) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.status(204).send();
});

app.post("/api/agents/:agentId/test", async (req, res) => {
  const agent = getAgentById(req.params.agentId);
  if (!agent) {
    res.status(404).json({ ok: false, error: "Agent not found" });
    return;
  }

  const startedAt = Date.now();

  try {
    if (agent.baseUrl.trim().startsWith("mock://")) {
      res.json({
        ok: true,
        target: "mock-provider",
        durationMs: Date.now() - startedAt,
        detail: "Mock provider is reachable",
      });
      return;
    }

    const headers: Record<string, string> = {};
    if (agent.apiKey.trim()) {
      headers.Authorization = `Bearer ${agent.apiKey.trim()}`;
    }

    const modelsResponse = await fetch(buildModelsUrl(agent.baseUrl), {
      method: "GET",
      headers,
    });

    if (modelsResponse.ok) {
      const modelsData = (await modelsResponse.json()) as { data?: Array<{ id?: string }> };
      res.json({
        ok: true,
        target: "/v1/models",
        durationMs: Date.now() - startedAt,
        detail: agent.model,
      });
      return;
    }

    const testCall = await runAuditedProviderCall({
      agent,
      endpoint: "/v1/chat/completions",
      stream: false,
      payload: {
        model: agent.model,
        temperature: agent.temperature,
        stream: false,
        messages: [{ role: "user", content: "ping" }],
      },
    });

    if (!testCall.ok) {
      res.status(testCall.call.httpStatus ?? 400).json({
        ok: false,
        durationMs: Date.now() - startedAt,
        target: "/v1/chat/completions",
        error: testCall.call.error,
      });
      return;
    }

    res.json({
      ok: true,
      target: "/v1/chat/completions",
      durationMs: Date.now() - startedAt,
      detail: "Connection OK",
    });
  } catch (error) {
    res.status(providerStatus(error)).json({
      ok: false,
      durationMs: Date.now() - startedAt,
      error: formatErrorMessage(error),
    });
  }
});

app.get("/api/rooms", (_req, res) => {
  res.json({ rooms: listRooms() });
});

app.post("/api/rooms", (req, res) => {
  try {
    const name = typeof req.body.name === "string" && req.body.name.trim()
      ? req.body.name.trim()
      : `Room ${new Date().toLocaleString()}`;
    const room = createRoom(name);
    res.status(201).json(room);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.post("/api/rooms/:roomId/duplicate", (req, res) => {
  try {
    const duplicated = duplicateRoom(req.params.roomId);
    if (!duplicated) {
      res.status(404).json({ error: "Room not found" });
      return;
    }

    res.status(201).json(duplicated);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.put("/api/rooms/:roomId", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  try {
    const updated = updateRoom(room.id, {
      name: typeof req.body.name === "string" && req.body.name.trim()
        ? req.body.name.trim()
        : room.name,
      speakerMode: normalizeSpeakerMode(req.body.speakerMode, room.speakerMode),
      contextLayers: normalizeContextLayers(req.body.contextLayers, room.contextLayers),
      moderatorName: typeof req.body.moderatorName === "string" ? req.body.moderatorName : room.moderatorName,
      moderatorPrompt: typeof req.body.moderatorPrompt === "string" ? req.body.moderatorPrompt : room.moderatorPrompt,
    });

    if (!updated) {
      res.status(404).json({ error: "Room not found" });
      return;
    }

    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.delete("/api/rooms/:roomId", (req, res) => {
  const deleted = deleteRoom(req.params.roomId);
  if (!deleted) {
    res.status(404).json({ error: "Room not found" });
    return;
  }
  res.status(204).send();
});

app.get("/api/rooms/:roomId/prompt-injections", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  res.json({ books: listPromptInjectionBooks(room.id) });
});

app.post("/api/rooms/:roomId/prompt-injections", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  try {
    const created = createPromptInjectionBook(room.id, {
      name: ensureString(req.body.name, "name"),
      description: optionalString(req.body.description),
    });

    res.status(201).json(created);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.put("/api/rooms/:roomId/prompt-injections/:bookId", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  try {
    const updated = updatePromptInjectionBook(room.id, req.params.bookId, {
      name: ensureString(req.body.name, "name"),
      description: optionalString(req.body.description),
    });

    if (!updated) {
      res.status(404).json({ error: "Prompt injection book not found" });
      return;
    }

    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.delete("/api/rooms/:roomId/prompt-injections/:bookId", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  const deleted = deletePromptInjectionBook(room.id, req.params.bookId);
  if (!deleted) {
    res.status(404).json({ error: "Prompt injection book not found" });
    return;
  }

  res.status(204).send();
});

app.post("/api/rooms/:roomId/prompt-injections/:bookId/entries", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  try {
    const entry = createPromptInjectionEntry(room.id, req.params.bookId, {
      name: ensureString(req.body.name, "name"),
      trigger: optionalString(req.body.trigger),
      content: ensureString(req.body.content, "content"),
      enabled: boolFlag(req.body.enabled, true),
    });

    if (!entry) {
      res.status(404).json({ error: "Prompt injection book not found" });
      return;
    }

    res.status(201).json(entry);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.put("/api/rooms/:roomId/prompt-injections/:bookId/entries/:entryId", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  try {
    const entry = updatePromptInjectionEntry(room.id, req.params.bookId, req.params.entryId, {
      name: ensureString(req.body.name, "name"),
      trigger: optionalString(req.body.trigger),
      content: ensureString(req.body.content, "content"),
      enabled: boolFlag(req.body.enabled, true),
    });

    if (!entry) {
      res.status(404).json({ error: "Prompt injection entry not found" });
      return;
    }

    res.json(entry);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.delete("/api/rooms/:roomId/prompt-injections/:bookId/entries/:entryId", (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  const deleted = deletePromptInjectionEntry(room.id, req.params.bookId, req.params.entryId);
  if (!deleted) {
    res.status(404).json({ error: "Prompt injection entry not found" });
    return;
  }

  res.status(204).send();
});

app.get("/api/messages", (req, res) => {
  const roomId = typeof req.query.roomId === "string" ? req.query.roomId : "";
  if (!roomId) {
    res.status(400).json({ error: "roomId is required" });
    return;
  }

  res.json({ messages: listMessagesByRoom(roomId, 500) });
});

app.post("/api/messages", (req, res) => {
  try {
    const message = createMessage({
      roomId: ensureString(req.body.roomId, "roomId"),
      role: ensureString(req.body.role, "role") as "system" | "user" | "assistant",
      content: ensureString(req.body.content, "content"),
      agentId: typeof req.body.agentId === "string" ? req.body.agentId : null,
    });

    res.status(201).json(message);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.put("/api/messages/:messageId", (req, res) => {
  try {
    const content = ensureString(req.body.content, "content");
    const updated = updateMessage(req.params.messageId, content);
    if (!updated) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: formatErrorMessage(error) });
  }
});

app.delete("/api/messages/:messageId", (req, res) => {
  const deleted = deleteMessage(req.params.messageId);
  if (!deleted) {
    res.status(404).json({ error: "Message not found" });
    return;
  }
  res.status(204).send();
});

app.get("/api/calls", (req, res) => {
  const roomId = typeof req.query.roomId === "string" ? req.query.roomId : undefined;
  const limitRaw = Number(req.query.limit);
  const limit = Number.isNaN(limitRaw) ? 30 : Math.min(100, Math.max(1, limitRaw));

  const calls = listCalls(roomId, limit).map(callToClient);
  res.json({ calls });
});

app.post("/v1/chat/completions", async (req: Request, res: Response) => {
  let payload: OpenAIChatRequest;
  try {
    payload = {
      model: typeof req.body.model === "string" ? req.body.model : undefined,
      messages: parseRequestMessages(req.body.messages),
      temperature: toTemperature(req.body.temperature, 0.7),
      stream: boolFlag(req.body.stream, false),
    };
  } catch (error) {
    sendOpenAiError(res, 400, formatErrorMessage(error));
    return;
  }

  const targetAgentIdHeader = req.header("x-target-agent-id");
  const targetAgentIdBody = typeof req.body.targetAgentId === "string"
    ? req.body.targetAgentId
    : undefined;
  const targetAgentId = targetAgentIdHeader || targetAgentIdBody;

  if (!targetAgentId) {
    sendOpenAiError(res, 400, "targetAgentId is required in x-target-agent-id header or request body");
    return;
  }

  const agent = getAgentById(targetAgentId);
  if (!agent) {
    sendOpenAiError(res, 404, "targetAgentId not found");
    return;
  }

  const roomId = typeof req.body.roomId === "string" ? req.body.roomId : undefined;
  const stream = payload.stream === true;

  if (stream) {
    setupSse(res);

    const result = await runAuditedProviderCall({
      roomId,
      agent,
      endpoint: "/v1/chat/completions",
      payload,
      stream: true,
      onChunk: (chunkData) => {
        res.write(`data: ${chunkData}\n\n`);
      },
    });

    if (!result.ok) {
      const errorChunk = {
        id: `chatcmpl-error-${Date.now()}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: payload.model ?? agent.model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        error: { message: result.call.error },
      };
      res.write(`data: ${JSON.stringify(errorChunk)}\n\n`);
    }

    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  const result = await runAuditedProviderCall({
    roomId,
    agent,
    endpoint: "/v1/chat/completions",
    payload,
    stream: false,
  });

  if (!result.ok) {
    sendOpenAiError(res, result.call.httpStatus ?? 502, result.call.error ?? "Unknown provider error");
    return;
  }

  res.json(result.body);
});

app.post("/api/rooms/:roomId/roundtable", async (req, res) => {
  const room = getRoomById(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  const content = typeof req.body.content === "string" ? req.body.content.trim() : "";
  if (!content) {
    res.status(400).json({ error: "content is required" });
    return;
  }

  let agents = listAgents();
  if (agents.length === 0) {
    res.status(400).json({ error: "No agents configured" });
    return;
  }

  // Allow frontend to specify agent order (e.g. from drag-reorder)
  const agentOrder = Array.isArray(req.body.agentOrder) ? req.body.agentOrder as string[] : null;
  if (agentOrder && agentOrder.length > 0) {
    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const ordered: typeof agents = [];
    for (const id of agentOrder) {
      const found = agentMap.get(id);
      if (found) {
        ordered.push(found);
        agentMap.delete(id);
      }
    }
    // Append any agents not in the order list
    for (const remaining of agentMap.values()) {
      ordered.push(remaining);
    }
    agents = ordered;
  }

  const selectedAgentId = typeof req.body.selectedAgentId === "string"
    ? req.body.selectedAgentId
    : undefined;
  const stream = boolFlag(req.body.stream, true);

  const mentionDispatch = detectMentionTargets(content, agents);
  const defaultDispatch = pickDefaultTargets({ room, selectedAgentId, agents });

  const targets = mentionDispatch.mode === "default"
    ? defaultDispatch.targets
    : mentionDispatch.targets;

  if (targets.length === 0) {
    res.status(400).json({ error: "No target agent resolved" });
    return;
  }

  const routeMode = mentionDispatch.mode === "default" ? defaultDispatch.mode : mentionDispatch.mode;

  const userMessage = createMessage({
    roomId: room.id,
    role: "user",
    content,
  });

  if (stream) {
    setupSse(res);
    writeSseEvent(res, {
      type: "user_message",
      message: userMessage,
      mode: routeMode,
    });

    for (const agent of targets) {
      const payload = buildRoundtablePayload(
        room,
        agent,
        userMessage.id,
        mentionDispatch.cleanedInput || content,
        true,
        typeof req.body.model === "string" ? req.body.model : undefined,
        typeof req.body.temperature === "number" ? req.body.temperature : undefined
      );

      writeSseEvent(res, {
        type: "agent_start",
        agentId: agent.id,
        agentName: agent.displayName,
        payload,
      });

      let liveText = "";
      const callResult = await runAuditedProviderCall({
        roomId: room.id,
        agent,
        endpoint: "/v1/chat/completions",
        payload,
        stream: true,
        onChunk: (chunkData) => {
          const delta = extractDeltaFromChunkData(chunkData);
          if (!delta) {
            return;
          }
          liveText += delta;
          writeSseEvent(res, {
            type: "delta",
            agentId: agent.id,
            delta,
          });
        },
      });

      if (!callResult.ok) {
        writeSseEvent(res, {
          type: "agent_error",
          agentId: agent.id,
          agentName: agent.displayName,
          error: callResult.call.error,
          meta: callResult.call,
        });
        continue;
      }

      const finalText = callResult.assistantText || liveText || "(no response)";
      const assistantMessage = createMessage({
        roomId: room.id,
        role: "assistant",
        agentId: agent.id,
        content: finalText,
      });

      writeSseEvent(res, {
        type: "agent_done",
        agentId: agent.id,
        message: assistantMessage,
        meta: callResult.call,
      });
    }

    writeSseEvent(res, { type: "done" });
    res.end();
    return;
  }

  const assistantMessages: MessageRecord[] = [];
  const callSummaries: AuditedCallResult["call"][] = [];

  for (const agent of targets) {
    const payload = buildRoundtablePayload(
      room,
      agent,
      userMessage.id,
      mentionDispatch.cleanedInput || content,
      false,
      typeof req.body.model === "string" ? req.body.model : undefined,
      typeof req.body.temperature === "number" ? req.body.temperature : undefined
    );

    const callResult = await runAuditedProviderCall({
      roomId: room.id,
      agent,
      endpoint: "/v1/chat/completions",
      payload,
      stream: false,
    });

    callSummaries.push(callResult.call);

    if (!callResult.ok) {
      continue;
    }

    const assistantMessage = createMessage({
      roomId: room.id,
      role: "assistant",
      agentId: agent.id,
      content: callResult.assistantText || "(no response)",
    });

    assistantMessages.push(assistantMessage);
  }

  const latestCalls = listCalls(room.id, 20).map(callToClient);

  res.json({
    roomId: room.id,
    mode: routeMode,
    userMessage,
    assistantMessages,
    calls: callSummaries,
    latestCalls,
  });
});

app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  res.status(500).json({
    error: formatErrorMessage(err),
  });
});

app.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`);
});




