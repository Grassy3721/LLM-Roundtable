import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import type {
  ActivePromptInjectionEntry,
  AgentRecord,
  CallRecord,
  MessageRecord,
  MessageRole,
  PromptInjectionBookRecord,
  PromptInjectionEntryRecord,
  RoomRecord,
  SpeakerMode,
} from "./types";

interface AgentInput {
  displayName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  systemPrompt: string;
}

interface RoomInput {
  name: string;
  speakerMode: SpeakerMode;
  contextLayers: number;
  moderatorName: string;
  moderatorPrompt: string;
}

interface MessageInput {
  roomId: string;
  role: MessageRole;
  content: string;
  agentId?: string | null;
}

interface PromptInjectionBookInput {
  name: string;
  description: string;
}

interface PromptInjectionEntryInput {
  name: string;
  trigger: string;
  content: string;
  enabled: boolean;
}

interface CallStartInput {
  roomId?: string | null;
  agentId?: string | null;
  endpoint: string;
  requestPayload: string;
  isStream: boolean;
}

interface CallFinishInput {
  status: string;
  httpStatus?: number | null;
  responseSummary?: string | null;
  errorText?: string | null;
  durationMs: number;
}

const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_SPEAKER_MODE: SpeakerMode = "manual";
const DEFAULT_CONTEXT_LAYERS = 12;

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeSpeakerMode(value: string | undefined): SpeakerMode {
  if (value === "manual" || value === "sequential" || value === "random") {
    return value;
  }
  return DEFAULT_SPEAKER_MODE;
}

function normalizeContextLayers(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_CONTEXT_LAYERS;
  }
  return Math.max(1, Math.min(200, Math.round(value)));
}

function resolveServerRoot(): string {
  const cwd = process.cwd();
  const candidates = [
    cwd,
    path.join(cwd, "apps", "server"),
    path.resolve(__dirname, ".."),
  ];

  for (const candidate of candidates) {
    const schemaPath = path.join(candidate, "db", "schema.sql");
    if (fs.existsSync(schemaPath)) {
      return candidate;
    }
  }

  return cwd;
}

function loadSchema(serverRoot: string): string {
  const schemaPath = path.join(serverRoot, "db", "schema.sql");
  return fs.readFileSync(schemaPath, "utf8");
}

const serverRoot = resolveServerRoot();
const dbPath = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : path.join(serverRoot, "data", "roundtable.db");

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(loadSchema(serverRoot));

function tableExists(tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name: string } | undefined;
  return Boolean(row);
}

function hasColumn(tableName: string, columnName: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === columnName);
}

function migrateLegacyPromptInjections(): void {
  if (!tableExists("prompt_injections")) {
    return;
  }

  const roomRows = db
    .prepare("SELECT DISTINCT room_id FROM prompt_injections")
    .all() as Array<{ room_id: string }>;

  const insertBook = db.prepare(
    `INSERT INTO prompt_injection_books (id, room_id, name, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );

  const insertEntry = db.prepare(
    `INSERT INTO prompt_injection_entries (id, book_id, name, trigger, content, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const row of roomRows) {
    const roomId = row.room_id;

    const oldItems = db
      .prepare(
        `SELECT title, keywords, content, enabled, priority, created_at, updated_at
         FROM prompt_injections
         WHERE room_id = ?
         ORDER BY priority DESC, updated_at DESC`
      )
      .all(roomId) as Array<{
      title: string;
      keywords: string;
      content: string;
      enabled: number;
      priority: number;
      created_at: string;
      updated_at: string;
    }>;

    if (oldItems.length === 0) {
      continue;
    }

    const existingBookCount = db
      .prepare("SELECT COUNT(*) AS count FROM prompt_injection_books WHERE room_id = ?")
      .get(roomId) as { count: number };

    if (existingBookCount.count > 0) {
      continue;
    }

    const bookId = randomUUID();
    const timestamp = nowIso();
    insertBook.run(bookId, roomId, "Imported Lorebook", "Migrated from legacy prompt injections", timestamp, timestamp);

    oldItems.forEach((item, index) => {
      insertEntry.run(
        randomUUID(),
        bookId,
        item.title || `Entry ${index + 1}`,
        item.keywords || "",
        item.content,
        item.enabled === 1 ? 1 : 0,
        index,
        item.created_at || timestamp,
        item.updated_at || timestamp
      );
    });
  }
}

function ensureSchemaUpgrades(): void {
  if (!hasColumn("agents", "system_prompt")) {
    db.exec("ALTER TABLE agents ADD COLUMN system_prompt TEXT NOT NULL DEFAULT ''");
  }

  if (!hasColumn("rooms", "speaker_mode")) {
    db.exec(`ALTER TABLE rooms ADD COLUMN speaker_mode TEXT NOT NULL DEFAULT '${DEFAULT_SPEAKER_MODE}'`);
  }

  if (!hasColumn("rooms", "context_layers")) {
    db.exec(`ALTER TABLE rooms ADD COLUMN context_layers INTEGER NOT NULL DEFAULT ${DEFAULT_CONTEXT_LAYERS}`);
  }

  if (!hasColumn("rooms", "sequential_cursor")) {
    db.exec("ALTER TABLE rooms ADD COLUMN sequential_cursor INTEGER NOT NULL DEFAULT 0");
  }

  if (!hasColumn("rooms", "moderator_name")) {
    db.exec("ALTER TABLE rooms ADD COLUMN moderator_name TEXT NOT NULL DEFAULT ''");
  }

  if (!hasColumn("rooms", "moderator_prompt")) {
    db.exec("ALTER TABLE rooms ADD COLUMN moderator_prompt TEXT NOT NULL DEFAULT ''");
  }

  migrateLegacyPromptInjections();
}

ensureSchemaUpgrades();

function mapAgent(row: Record<string, unknown>): AgentRecord {
  return {
    id: String(row.id),
    displayName: String(row.display_name),
    baseUrl: String(row.base_url),
    apiKey: String(row.api_key ?? ""),
    model: String(row.model),
    temperature: Number(row.temperature),
    systemPrompt: String(row.system_prompt ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRoom(row: Record<string, unknown>): RoomRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    speakerMode: normalizeSpeakerMode(String(row.speaker_mode ?? DEFAULT_SPEAKER_MODE)),
    contextLayers: normalizeContextLayers(Number(row.context_layers ?? DEFAULT_CONTEXT_LAYERS)),
    sequentialCursor: Number(row.sequential_cursor ?? 0),
    moderatorName: String(row.moderator_name ?? ""),
    moderatorPrompt: String(row.moderator_prompt ?? ""),
    createdAt: String(row.created_at),
  };
}

function mapEntry(row: Record<string, unknown>): PromptInjectionEntryRecord {
  return {
    id: String(row.id),
    bookId: String(row.book_id),
    name: String(row.name),
    trigger: String(row.trigger ?? ""),
    content: String(row.content),
    enabled: Number(row.enabled ?? 1) === 1,
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMessage(row: Record<string, unknown>): MessageRecord {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    role: String(row.role) as MessageRole,
    agentId: row.agent_id ? String(row.agent_id) : null,
    agentName: row.agent_name ? String(row.agent_name) : null,
    content: String(row.content),
    createdAt: String(row.created_at),
  };
}

function mapCall(row: Record<string, unknown>): CallRecord {
  return {
    id: String(row.id),
    roomId: row.room_id ? String(row.room_id) : null,
    agentId: row.agent_id ? String(row.agent_id) : null,
    agentName: row.agent_name ? String(row.agent_name) : null,
    endpoint: String(row.endpoint),
    requestPayload: String(row.request_payload),
    responseSummary: row.response_summary ? String(row.response_summary) : null,
    status: String(row.status),
    httpStatus: row.http_status === null ? null : Number(row.http_status),
    errorText: row.error_text ? String(row.error_text) : null,
    isStream: Number(row.is_stream) === 1,
    durationMs: Number(row.duration_ms),
    createdAt: String(row.created_at),
  };
}

function listEntriesByBook(bookId: string): PromptInjectionEntryRecord[] {
  const rows = db
    .prepare(
      `SELECT *
       FROM prompt_injection_entries
       WHERE book_id = ?
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all(bookId) as Record<string, unknown>[];

  return rows.map(mapEntry);
}

function parseTriggerKeywords(triggerRaw: string): string[] {
  return triggerRaw
    .split(/[\n,;|]/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

function seedDefaults(): void {
  const countRow = db
    .prepare("SELECT COUNT(*) AS count FROM agents")
    .get() as { count: number };

  if (countRow.count === 0) {
    const timestamp = nowIso();
    const insertAgent = db.prepare(
      `INSERT INTO agents (id, display_name, base_url, api_key, model, temperature, system_prompt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const defaultAgents = ["Alice", "Bob", "Carol"];
    for (const name of defaultAgents) {
      insertAgent.run(
        randomUUID(),
        name,
        "mock://local",
        "",
        DEFAULT_MODEL,
        0.7,
        "",
        timestamp,
        timestamp
      );
    }
  }

  const roomCount = db.prepare("SELECT COUNT(*) AS count FROM rooms").get() as {
    count: number;
  };

  if (roomCount.count === 0) {
    db.prepare(
      "INSERT INTO rooms (id, name, speaker_mode, context_layers, sequential_cursor, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(randomUUID(), "Main Room", DEFAULT_SPEAKER_MODE, DEFAULT_CONTEXT_LAYERS, 0, nowIso());
  }
}

seedDefaults();

function getMessageById(id: string): MessageRecord | undefined {
  const row = db
    .prepare(
      `SELECT m.id,
              m.room_id,
              m.role,
              m.agent_id,
              m.content,
              m.created_at,
              a.display_name AS agent_name
       FROM messages m
       LEFT JOIN agents a ON a.id = m.agent_id
       WHERE m.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;

  return row ? mapMessage(row) : undefined;
}

function getBookById(bookId: string): PromptInjectionBookRecord | undefined {
  const row = db
    .prepare("SELECT * FROM prompt_injection_books WHERE id = ?")
    .get(bookId) as Record<string, unknown> | undefined;

  if (!row) {
    return undefined;
  }

  return {
    id: String(row.id),
    roomId: String(row.room_id),
    name: String(row.name),
    description: String(row.description ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    entries: listEntriesByBook(String(row.id)),
  };
}

export function listAgents(): AgentRecord[] {
  const rows = db
    .prepare("SELECT * FROM agents ORDER BY created_at ASC")
    .all() as Record<string, unknown>[];
  return rows.map(mapAgent);
}

export function getAgentById(id: string): AgentRecord | undefined {
  const row = db
    .prepare("SELECT * FROM agents WHERE id = ?")
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapAgent(row) : undefined;
}

export function createAgent(input: AgentInput): AgentRecord {
  const id = randomUUID();
  const timestamp = nowIso();
  db.prepare(
    `INSERT INTO agents (id, display_name, base_url, api_key, model, temperature, system_prompt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.displayName.trim(),
    input.baseUrl.trim(),
    input.apiKey,
    input.model.trim() || DEFAULT_MODEL,
    input.temperature,
    input.systemPrompt,
    timestamp,
    timestamp
  );

  const created = getAgentById(id);
  if (!created) {
    throw new Error("Failed to create agent");
  }
  return created;
}

export function updateAgent(id: string, input: AgentInput): AgentRecord | undefined {
  const existing = getAgentById(id);
  if (!existing) {
    return undefined;
  }

  db.prepare(
    `UPDATE agents
       SET display_name = ?,
           base_url = ?,
           api_key = ?,
           model = ?,
           temperature = ?,
           system_prompt = ?,
           updated_at = ?
     WHERE id = ?`
  ).run(
    input.displayName.trim(),
    input.baseUrl.trim(),
    input.apiKey,
    input.model.trim() || DEFAULT_MODEL,
    input.temperature,
    input.systemPrompt,
    nowIso(),
    id
  );

  return getAgentById(id);
}

export function deleteAgent(id: string): boolean {
  const result = db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  return result.changes > 0;
}

export function listRooms(): RoomRecord[] {
  const rows = db
    .prepare("SELECT * FROM rooms ORDER BY created_at ASC")
    .all() as Record<string, unknown>[];
  return rows.map(mapRoom);
}

export function getRoomById(id: string): RoomRecord | undefined {
  const row = db
    .prepare("SELECT * FROM rooms WHERE id = ?")
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapRoom(row) : undefined;
}

export function createRoom(name: string): RoomRecord {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO rooms (id, name, speaker_mode, context_layers, sequential_cursor, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, name.trim(), DEFAULT_SPEAKER_MODE, DEFAULT_CONTEXT_LAYERS, 0, nowIso());

  const room = getRoomById(id);
  if (!room) {
    throw new Error("Failed to create room");
  }
  return room;
}

export function updateRoom(id: string, input: RoomInput): RoomRecord | undefined {
  const existing = getRoomById(id);
  if (!existing) {
    return undefined;
  }

  db.prepare(
    `UPDATE rooms
       SET name = ?,
           speaker_mode = ?,
           context_layers = ?,
           moderator_name = ?,
           moderator_prompt = ?
     WHERE id = ?`
  ).run(
    input.name.trim(),
    normalizeSpeakerMode(input.speakerMode),
    normalizeContextLayers(input.contextLayers),
    input.moderatorName.trim(),
    input.moderatorPrompt,
    id
  );

  return getRoomById(id);
}

export function advanceRoomSequentialCursor(roomId: string, agentCount: number): number {
  if (agentCount <= 0) {
    return 0;
  }

  const room = getRoomById(roomId);
  if (!room) {
    return 0;
  }

  const current = Math.max(0, room.sequentialCursor);
  const selectedIndex = current % agentCount;
  const next = (selectedIndex + 1) % agentCount;

  db.prepare("UPDATE rooms SET sequential_cursor = ? WHERE id = ?").run(next, roomId);

  return selectedIndex;
}

export function duplicateRoom(roomId: string): RoomRecord | undefined {
  const sourceRoom = getRoomById(roomId);
  if (!sourceRoom) {
    return undefined;
  }

  const sourceBooks = listPromptInjectionBooks(roomId);
  const nextRoomId = randomUUID();
  const timestamp = nowIso();

  const insertRoom = db.prepare(
    "INSERT INTO rooms (id, name, speaker_mode, context_layers, sequential_cursor, moderator_name, moderator_prompt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insertBook = db.prepare(
    `INSERT INTO prompt_injection_books (id, room_id, name, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertEntry = db.prepare(
    `INSERT INTO prompt_injection_entries (id, book_id, name, trigger, content, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const copyTransaction = db.transaction(() => {
    insertRoom.run(
      nextRoomId,
      `${sourceRoom.name} Copy`,
      sourceRoom.speakerMode,
      sourceRoom.contextLayers,
      0,
      sourceRoom.moderatorName,
      sourceRoom.moderatorPrompt,
      timestamp
    );

    for (const book of sourceBooks) {
      const nextBookId = randomUUID();
      insertBook.run(nextBookId, nextRoomId, book.name, book.description, timestamp, timestamp);

      for (const entry of book.entries) {
        insertEntry.run(
          randomUUID(),
          nextBookId,
          entry.name,
          entry.trigger,
          entry.content,
          entry.enabled ? 1 : 0,
          entry.sortOrder,
          timestamp,
          timestamp
        );
      }
    }
  });

  copyTransaction();
  return getRoomById(nextRoomId);
}

export function deleteRoom(id: string): boolean {
  const result = db.prepare("DELETE FROM rooms WHERE id = ?").run(id);
  return result.changes > 0;
}

export function listPromptInjectionBooks(roomId: string): PromptInjectionBookRecord[] {
  const rows = db
    .prepare(
      `SELECT *
       FROM prompt_injection_books
       WHERE room_id = ?
       ORDER BY updated_at DESC`
    )
    .all(roomId) as Record<string, unknown>[];

  return rows.map((row) => {
    const bookId = String(row.id);
    return {
      id: bookId,
      roomId: String(row.room_id),
      name: String(row.name),
      description: String(row.description ?? ""),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      entries: listEntriesByBook(bookId),
    };
  });
}

export function createPromptInjectionBook(
  roomId: string,
  input: PromptInjectionBookInput
): PromptInjectionBookRecord {
  const id = randomUUID();
  const timestamp = nowIso();
  db.prepare(
    `INSERT INTO prompt_injection_books (id, room_id, name, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, roomId, input.name.trim(), input.description, timestamp, timestamp);

  const created = getBookById(id);
  if (!created) {
    throw new Error("Failed to create prompt injection book");
  }
  return created;
}

export function updatePromptInjectionBook(
  roomId: string,
  bookId: string,
  input: PromptInjectionBookInput
): PromptInjectionBookRecord | undefined {
  const result = db.prepare(
    `UPDATE prompt_injection_books
       SET name = ?,
           description = ?,
           updated_at = ?
     WHERE id = ? AND room_id = ?`
  ).run(input.name.trim(), input.description, nowIso(), bookId, roomId);

  if (result.changes === 0) {
    return undefined;
  }

  return getBookById(bookId);
}

export function deletePromptInjectionBook(roomId: string, bookId: string): boolean {
  const result = db
    .prepare("DELETE FROM prompt_injection_books WHERE id = ? AND room_id = ?")
    .run(bookId, roomId);
  return result.changes > 0;
}

export function createPromptInjectionEntry(
  roomId: string,
  bookId: string,
  input: PromptInjectionEntryInput
): PromptInjectionEntryRecord | undefined {
  const book = db
    .prepare("SELECT id FROM prompt_injection_books WHERE id = ? AND room_id = ?")
    .get(bookId, roomId) as { id: string } | undefined;

  if (!book) {
    return undefined;
  }

  const maxRow = db
    .prepare("SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM prompt_injection_entries WHERE book_id = ?")
    .get(bookId) as { max_sort: number };

  const id = randomUUID();
  const timestamp = nowIso();
  db.prepare(
    `INSERT INTO prompt_injection_entries (id, book_id, name, trigger, content, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    bookId,
    input.name.trim(),
    input.trigger,
    input.content,
    input.enabled ? 1 : 0,
    Number(maxRow.max_sort) + 1,
    timestamp,
    timestamp
  );

  const row = db
    .prepare("SELECT * FROM prompt_injection_entries WHERE id = ?")
    .get(id) as Record<string, unknown> | undefined;

  return row ? mapEntry(row) : undefined;
}

export function updatePromptInjectionEntry(
  roomId: string,
  bookId: string,
  entryId: string,
  input: PromptInjectionEntryInput
): PromptInjectionEntryRecord | undefined {
  const book = db
    .prepare("SELECT id FROM prompt_injection_books WHERE id = ? AND room_id = ?")
    .get(bookId, roomId) as { id: string } | undefined;

  if (!book) {
    return undefined;
  }

  const result = db.prepare(
    `UPDATE prompt_injection_entries
       SET name = ?,
           trigger = ?,
           content = ?,
           enabled = ?,
           updated_at = ?
     WHERE id = ? AND book_id = ?`
  ).run(
    input.name.trim(),
    input.trigger,
    input.content,
    input.enabled ? 1 : 0,
    nowIso(),
    entryId,
    bookId
  );

  if (result.changes === 0) {
    return undefined;
  }

  const row = db
    .prepare("SELECT * FROM prompt_injection_entries WHERE id = ?")
    .get(entryId) as Record<string, unknown> | undefined;

  return row ? mapEntry(row) : undefined;
}

export function deletePromptInjectionEntry(roomId: string, bookId: string, entryId: string): boolean {
  const book = db
    .prepare("SELECT id FROM prompt_injection_books WHERE id = ? AND room_id = ?")
    .get(bookId, roomId) as { id: string } | undefined;

  if (!book) {
    return false;
  }

  const result = db
    .prepare("DELETE FROM prompt_injection_entries WHERE id = ? AND book_id = ?")
    .run(entryId, bookId);

  return result.changes > 0;
}

export function listActivePromptInjectionEntries(
  roomId: string,
  inputText: string
): ActivePromptInjectionEntry[] {
  const rows = db
    .prepare(
      `SELECT b.name AS book_name,
              e.name AS entry_name,
              e.trigger,
              e.content,
              e.sort_order,
              e.created_at
       FROM prompt_injection_books b
       JOIN prompt_injection_entries e ON e.book_id = b.id
       WHERE b.room_id = ? AND e.enabled = 1
       ORDER BY e.sort_order ASC, e.created_at ASC`
    )
    .all(roomId) as Array<{
    book_name: string;
    entry_name: string;
    trigger: string;
    content: string;
    sort_order: number;
    created_at: string;
  }>;

  const lowerInput = inputText.toLowerCase();

  return rows
    .filter((row) => {
      const keywords = parseTriggerKeywords(row.trigger ?? "");
      if (keywords.length === 0) {
        return true;
      }

      return keywords.some((keyword) => lowerInput.includes(keyword));
    })
    .map((row) => ({
      bookName: row.book_name,
      entryName: row.entry_name,
      content: row.content,
    }));
}

export function listMessagesByRoom(roomId: string, limit = 200): MessageRecord[] {
  const rows = db
    .prepare(
      `SELECT m.id,
              m.room_id,
              m.role,
              m.agent_id,
              m.content,
              m.created_at,
              a.display_name AS agent_name
       FROM messages m
       LEFT JOIN agents a ON a.id = m.agent_id
       WHERE m.room_id = ?
       ORDER BY m.created_at ASC
       LIMIT ?`
    )
    .all(roomId, limit) as Record<string, unknown>[];

  return rows.map(mapMessage);
}

export function createMessage(input: MessageInput): MessageRecord {
  const id = randomUUID();
  const timestamp = nowIso();
  db.prepare(
    `INSERT INTO messages (id, room_id, role, agent_id, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, input.roomId, input.role, input.agentId ?? null, input.content, timestamp);

  const message = getMessageById(id);
  if (!message) {
    throw new Error("Failed to create message");
  }

  return message;
}

export function updateMessage(id: string, content: string): MessageRecord | undefined {
  const result = db.prepare("UPDATE messages SET content = ? WHERE id = ?").run(content, id);
  if (result.changes === 0) {
    return undefined;
  }

  return getMessageById(id);
}

export function deleteMessage(id: string): boolean {
  const result = db.prepare("DELETE FROM messages WHERE id = ?").run(id);
  return result.changes > 0;
}

export function listCalls(roomId?: string, limit = 30): CallRecord[] {
  const rows = roomId
    ? (db
        .prepare(
          `SELECT c.*,
                  a.display_name AS agent_name
           FROM calls c
           LEFT JOIN agents a ON a.id = c.agent_id
           WHERE c.room_id = ?
           ORDER BY c.created_at DESC
           LIMIT ?`
        )
        .all(roomId, limit) as Record<string, unknown>[])
    : (db
        .prepare(
          `SELECT c.*,
                  a.display_name AS agent_name
           FROM calls c
           LEFT JOIN agents a ON a.id = c.agent_id
           ORDER BY c.created_at DESC
           LIMIT ?`
        )
        .all(limit) as Record<string, unknown>[]);

  return rows.map(mapCall);
}

export function startCallAudit(input: CallStartInput): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO calls
       (id, room_id, agent_id, endpoint, request_payload, response_summary, status, http_status, error_text, is_stream, duration_ms, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, 'in_progress', NULL, NULL, ?, 0, ?)`
  ).run(
    id,
    input.roomId ?? null,
    input.agentId ?? null,
    input.endpoint,
    input.requestPayload,
    input.isStream ? 1 : 0,
    nowIso()
  );
  return id;
}

export function finishCallAudit(callId: string, update: CallFinishInput): void {
  db.prepare(
    `UPDATE calls
       SET status = ?,
           http_status = ?,
           response_summary = ?,
           error_text = ?,
           duration_ms = ?
     WHERE id = ?`
  ).run(
    update.status,
    update.httpStatus ?? null,
    update.responseSummary ?? null,
    update.errorText ?? null,
    update.durationMs,
    callId
  );
}

export function getDbPath(): string {
  return dbPath;
}


