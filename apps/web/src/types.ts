export type MessageRole = "system" | "user" | "assistant";
export type SpeakerMode = "manual" | "sequential" | "random";

export interface Agent {
  id: string;
  displayName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  systemPrompt: string;
  createdAt: string;
  updatedAt: string;
}

export interface Room {
  id: string;
  name: string;
  speakerMode: SpeakerMode;
  contextLayers: number;
  sequentialCursor: number;
  moderatorName: string;
  moderatorPrompt: string;
  createdAt: string;
}

export interface PromptInjectionEntry {
  id: string;
  bookId: string;
  name: string;
  trigger: string;
  content: string;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PromptInjectionBook {
  id: string;
  roomId: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  entries: PromptInjectionEntry[];
}

export interface Message {
  id: string;
  roomId: string;
  role: MessageRole;
  agentId: string | null;
  agentName: string | null;
  content: string;
  createdAt: string;
  pending?: boolean;
}

export interface CallMeta {
  id: string;
  durationMs: number;
  status: string;
  isStream: boolean;
  httpStatus: number | null;
  error: string | null;
}

export interface CallRecord {
  id: string;
  roomId: string | null;
  agentId: string | null;
  agentName: string | null;
  endpoint: string;
  requestPayload: unknown;
  responseSummary: string | null;
  status: string;
  httpStatus: number | null;
  errorText: string | null;
  isStream: boolean;
  durationMs: number;
  createdAt: string;
}

export interface RoundtableStreamEventBase {
  type: string;
}

export interface UserMessageEvent extends RoundtableStreamEventBase {
  type: "user_message";
  message: Message;
  mode: "manual" | "sequential" | "random" | "mention" | "all";
}

export interface AgentStartEvent extends RoundtableStreamEventBase {
  type: "agent_start";
  agentId: string;
  agentName: string;
  payload: unknown;
}

export interface DeltaEvent extends RoundtableStreamEventBase {
  type: "delta";
  agentId: string;
  delta: string;
}

export interface AgentDoneEvent extends RoundtableStreamEventBase {
  type: "agent_done";
  agentId: string;
  message: Message;
  meta: CallMeta;
}

export interface AgentErrorEvent extends RoundtableStreamEventBase {
  type: "agent_error";
  agentId: string;
  agentName: string;
  error: string;
  meta: CallMeta;
}

export interface DoneEvent extends RoundtableStreamEventBase {
  type: "done";
}

export type RoundtableStreamEvent =
  | UserMessageEvent
  | AgentStartEvent
  | DeltaEvent
  | AgentDoneEvent
  | AgentErrorEvent
  | DoneEvent;

