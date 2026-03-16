import type {
  Agent,
  CallRecord,
  PromptInjectionBook,
  PromptInjectionEntry,
  RoundtableStreamEvent,
  Room,
  Message,
  SpeakerMode,
} from "./types";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

type AgentUpsertPayload = Omit<Agent, "id" | "createdAt" | "updatedAt">;

export interface RoomUpdatePayload {
  name: string;
  speakerMode: SpeakerMode;
  contextLayers: number;
  moderatorName: string;
  moderatorPrompt: string;
}

export interface PromptInjectionBookPayload {
  name: string;
  description: string;
}

export interface PromptInjectionEntryPayload {
  name: string;
  trigger: string;
  content: string;
  enabled: boolean;
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as T) : ({} as T);
  if (!res.ok) {
    const errorMessage =
      (parsed as { error?: string | { message?: string } }).error;
    if (typeof errorMessage === "string") {
      throw new Error(errorMessage);
    }
    if (errorMessage && typeof errorMessage === "object" && "message" in errorMessage) {
      throw new Error(String(errorMessage.message ?? `HTTP ${res.status}`));
    }
    throw new Error(`HTTP ${res.status}`);
  }
  return parsed;
}

function url(path: string): string {
  return `${API_BASE}${path}`;
}

export async function getAgents(): Promise<Agent[]> {
  const res = await fetch(url("/api/agents"));
  const data = await parseJsonResponse<{ agents: Agent[] }>(res);
  return data.agents;
}

export async function createAgent(payload: AgentUpsertPayload): Promise<Agent> {
  const res = await fetch(url("/api/agents"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<Agent>(res);
}

export async function updateAgent(
  agentId: string,
  payload: AgentUpsertPayload
): Promise<Agent> {
  const res = await fetch(url(`/api/agents/${agentId}`), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<Agent>(res);
}

export async function deleteAgent(agentId: string): Promise<void> {
  const res = await fetch(url(`/api/agents/${agentId}`), {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseJsonResponse(res);
  }
}

export async function testAgent(agentId: string): Promise<{ ok: boolean; detail?: string; error?: string }> {
  const res = await fetch(url(`/api/agents/${agentId}/test`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: "{}",
  });

  return parseJsonResponse<{ ok: boolean; detail?: string; error?: string }>(res);
}

export async function getRooms(): Promise<Room[]> {
  const res = await fetch(url("/api/rooms"));
  const data = await parseJsonResponse<{ rooms: Room[] }>(res);
  return data.rooms;
}

export async function createRoom(name: string): Promise<Room> {
  const res = await fetch(url("/api/rooms"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name }),
  });

  return parseJsonResponse<Room>(res);
}

export async function duplicateRoom(roomId: string): Promise<Room> {
  const res = await fetch(url(`/api/rooms/${roomId}/duplicate`), {
    method: "POST",
  });

  return parseJsonResponse<Room>(res);
}

export async function updateRoom(roomId: string, payload: RoomUpdatePayload): Promise<Room> {
  const res = await fetch(url(`/api/rooms/${roomId}`), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<Room>(res);
}

export async function deleteRoom(roomId: string): Promise<void> {
  const res = await fetch(url(`/api/rooms/${roomId}`), {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseJsonResponse(res);
  }
}

export async function getPromptInjectionBooks(roomId: string): Promise<PromptInjectionBook[]> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections`));
  const data = await parseJsonResponse<{ books: PromptInjectionBook[] }>(res);
  return data.books;
}

export async function createPromptInjectionBook(
  roomId: string,
  payload: PromptInjectionBookPayload
): Promise<PromptInjectionBook> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<PromptInjectionBook>(res);
}

export async function updatePromptInjectionBook(
  roomId: string,
  bookId: string,
  payload: PromptInjectionBookPayload
): Promise<PromptInjectionBook> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections/${bookId}`), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<PromptInjectionBook>(res);
}

export async function deletePromptInjectionBook(roomId: string, bookId: string): Promise<void> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections/${bookId}`), {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseJsonResponse(res);
  }
}

export async function createPromptInjectionEntry(
  roomId: string,
  bookId: string,
  payload: PromptInjectionEntryPayload
): Promise<PromptInjectionEntry> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections/${bookId}/entries`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<PromptInjectionEntry>(res);
}

export async function updatePromptInjectionEntry(
  roomId: string,
  bookId: string,
  entryId: string,
  payload: PromptInjectionEntryPayload
): Promise<PromptInjectionEntry> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections/${bookId}/entries/${entryId}`), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  return parseJsonResponse<PromptInjectionEntry>(res);
}

export async function deletePromptInjectionEntry(
  roomId: string,
  bookId: string,
  entryId: string
): Promise<void> {
  const res = await fetch(url(`/api/rooms/${roomId}/prompt-injections/${bookId}/entries/${entryId}`), {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseJsonResponse(res);
  }
}

export async function getMessages(roomId: string): Promise<Message[]> {
  const query = new URLSearchParams({ roomId });
  const res = await fetch(url(`/api/messages?${query.toString()}`));
  const data = await parseJsonResponse<{ messages: Message[] }>(res);
  return data.messages;
}

export async function updateMessage(messageId: string, content: string): Promise<Message> {
  const res = await fetch(url(`/api/messages/${messageId}`), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ content }),
  });

  return parseJsonResponse<Message>(res);
}

export async function deleteMessage(messageId: string): Promise<void> {
  const res = await fetch(url(`/api/messages/${messageId}`), {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseJsonResponse(res);
  }
}

export async function getCalls(roomId: string, limit = 20): Promise<CallRecord[]> {
  const query = new URLSearchParams({ roomId, limit: String(limit) });
  const res = await fetch(url(`/api/calls?${query.toString()}`));
  const data = await parseJsonResponse<{ calls: CallRecord[] }>(res);
  return data.calls;
}

export interface RoundtableRequestBody {
  content: string;
  selectedAgentId?: string;
  stream: boolean;
}

export async function sendRoundtable(roomId: string, payload: RoundtableRequestBody): Promise<void> {
  const res = await fetch(url(`/api/rooms/${roomId}/roundtable`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  await parseJsonResponse(res);
}

export async function sendRoundtableStream(
  roomId: string,
  payload: RoundtableRequestBody,
  onEvent: (event: RoundtableStreamEvent) => void
): Promise<void> {
  const res = await fetch(url(`/api/rooms/${roomId}/roundtable`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({ ...payload, stream: true }),
  });

  if (!res.ok || !res.body) {
    await parseJsonResponse(res);
    return;
  }

  const decoder = new TextDecoder("utf-8");
  const reader = res.body.getReader();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const segments = buffer.split(/\r?\n\r?\n/);
    buffer = segments.pop() ?? "";

    for (const segment of segments) {
      const dataLines = segment
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart());

      if (dataLines.length === 0) {
        continue;
      }

      const dataText = dataLines.join("\n");
      if (dataText === "[DONE]") {
        return;
      }

      const event = JSON.parse(dataText) as RoundtableStreamEvent;
      onEvent(event);
    }
  }
}


