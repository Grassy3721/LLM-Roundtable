export type MessageRole = "system" | "user" | "assistant";

export type SpeakerMode = "manual" | "sequential" | "random";

export interface AgentRecord {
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

export interface RoomRecord {
  id: string;
  name: string;
  speakerMode: SpeakerMode;
  contextLayers: number;
  sequentialCursor: number;
  moderatorName: string;
  moderatorPrompt: string;
  createdAt: string;
}

export interface PromptInjectionEntryRecord {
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

export interface PromptInjectionBookRecord {
  id: string;
  roomId: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  entries: PromptInjectionEntryRecord[];
}

export interface ActivePromptInjectionEntry {
  bookName: string;
  entryName: string;
  content: string;
}

export interface MessageRecord {
  id: string;
  roomId: string;
  role: MessageRole;
  agentId: string | null;
  agentName: string | null;
  content: string;
  createdAt: string;
}

export interface CallRecord {
  id: string;
  roomId: string | null;
  agentId: string | null;
  agentName: string | null;
  endpoint: string;
  requestPayload: string;
  responseSummary: string | null;
  status: string;
  httpStatus: number | null;
  errorText: string | null;
  isStream: boolean;
  durationMs: number;
  createdAt: string;
}

export interface OpenAIChatMessage {
  role: MessageRole;
  content: string;
  name?: string;
}

export interface OpenAIChatRequest {
  model?: string;
  messages: OpenAIChatMessage[];
  temperature?: number;
  stream?: boolean;
  targetAgentId?: string;
}

