import { randomUUID } from "node:crypto";
import type { AgentRecord, OpenAIChatMessage, OpenAIChatRequest } from "./types";

export class ProviderCallError extends Error {
  readonly httpStatus: number;
  readonly providerBody: string;

  constructor(message: string, httpStatus = 500, providerBody = "") {
    super(message);
    this.name = "ProviderCallError";
    this.httpStatus = httpStatus;
    this.providerBody = providerBody;
  }
}

interface StreamOptions {
  onData: (chunkData: string) => void;
}

interface StreamResult {
  assistantText: string;
  httpStatus: number;
}

interface JsonResult {
  body: unknown;
  assistantText: string;
  httpStatus: number;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function buildChatCompletionsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized.endsWith("/chat/completions")) {
    return normalized;
  }
  if (normalized.endsWith("/v1")) {
    return `${normalized}/chat/completions`;
  }
  return `${normalized}/v1/chat/completions`;
}

export function buildModelsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized.endsWith("/models")) {
    return normalized;
  }
  if (normalized.endsWith("/v1")) {
    return `${normalized}/models`;
  }
  return `${normalized}/v1/models`;
}

function isMockProvider(baseUrl: string): boolean {
  return normalizeBaseUrl(baseUrl).startsWith("mock://");
}

function authHeaders(agent: AgentRecord): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (agent.apiKey.trim()) {
    headers.Authorization = `Bearer ${agent.apiKey.trim()}`;
  }

  return headers;
}

function stringifyContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }

        if (item && typeof item === "object" && "text" in item) {
          return String((item as { text: unknown }).text ?? "");
        }

        return "";
      })
      .join("");
  }

  if (content === null || content === undefined) {
    return "";
  }

  return String(content);
}

function findLatestUserMessage(messages: OpenAIChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) {
      continue;
    }
    if (message.role === "user") {
      return stringifyContent(message.content).trim();
    }
  }
  return "";
}

function splitTextByChunkSize(text: string, size = 12): string[] {
  if (!text) {
    return [];
  }

  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

function buildMockResponseText(agent: AgentRecord, payload: OpenAIChatRequest): string {
  const lastUserText = findLatestUserMessage(payload.messages);
  const normalized = lastUserText || "(empty input)";
  return `${agent.displayName} says: I received \"${normalized}\".`;
}

function buildMockCompletion(agent: AgentRecord, payload: OpenAIChatRequest): JsonResult {
  const content = buildMockResponseText(agent, payload);
  const created = Math.floor(Date.now() / 1000);

  return {
    assistantText: content,
    httpStatus: 200,
    body: {
      id: `chatcmpl-mock-${randomUUID()}`,
      object: "chat.completion",
      created,
      model: payload.model ?? agent.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content,
          },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      },
    },
  };
}

function extractAssistantTextFromCompletion(body: unknown): string {
  if (!body || typeof body !== "object") {
    return "";
  }

  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return "";
  }

  const first = choices[0] as {
    message?: { content?: unknown };
    delta?: { content?: unknown };
    text?: unknown;
  };

  if (first.message) {
    return stringifyContent(first.message.content).trim();
  }

  if (first.delta) {
    return stringifyContent(first.delta.content).trim();
  }

  if (first.text) {
    return stringifyContent(first.text).trim();
  }

  return "";
}

function extractDeltaFromChunk(chunk: unknown): string {
  if (!chunk || typeof chunk !== "object") {
    return "";
  }

  const choices = (chunk as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return "";
  }

  const first = choices[0] as { delta?: { content?: unknown } };
  if (!first.delta) {
    return "";
  }

  return stringifyContent(first.delta.content);
}

function safeJsonParse(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

async function readTextBody(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

async function parseSseStream(
  body: ReadableStream<Uint8Array>,
  onData: (dataLine: string) => void
): Promise<boolean> {
  const decoder = new TextDecoder("utf-8");
  const reader = body.getReader();
  let buffer = "";
  let sawDone = false;

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? "";

    for (const eventBlock of events) {
      const lines = eventBlock.split(/\r?\n/);
      const dataLines = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart());

      if (dataLines.length === 0) {
        continue;
      }

      const dataLine = dataLines.join("\n");
      if (dataLine === "[DONE]") {
        sawDone = true;
        continue;
      }

      onData(dataLine);
    }
  }

  return sawDone;
}

function providerPayload(agent: AgentRecord, request: OpenAIChatRequest, stream: boolean): OpenAIChatRequest {
  return {
    model: request.model ?? agent.model,
    messages: request.messages,
    temperature: request.temperature ?? agent.temperature,
    stream,
  };
}

export async function callProviderJson(
  agent: AgentRecord,
  request: OpenAIChatRequest
): Promise<JsonResult> {
  const payload = providerPayload(agent, request, false);

  if (isMockProvider(agent.baseUrl)) {
    return buildMockCompletion(agent, payload);
  }

  const response = await fetch(buildChatCompletionsUrl(agent.baseUrl), {
    method: "POST",
    headers: authHeaders(agent),
    body: JSON.stringify(payload),
  });

  const responseText = await readTextBody(response);
  const responseJson = safeJsonParse(responseText);

  if (!response.ok) {
    throw new ProviderCallError(
      `Provider request failed with status ${response.status}`,
      response.status,
      responseText
    );
  }

  if (!responseJson) {
    throw new ProviderCallError("Provider returned invalid JSON", response.status, responseText);
  }

  return {
    body: responseJson,
    assistantText: extractAssistantTextFromCompletion(responseJson),
    httpStatus: response.status,
  };
}

export async function callProviderStream(
  agent: AgentRecord,
  request: OpenAIChatRequest,
  options: StreamOptions
): Promise<StreamResult> {
  const payload = providerPayload(agent, request, true);

  if (isMockProvider(agent.baseUrl)) {
    const assistantText = buildMockResponseText(agent, payload);
    const model = payload.model ?? agent.model;
    const created = Math.floor(Date.now() / 1000);

    for (const part of splitTextByChunkSize(assistantText, 8)) {
      const chunk = {
        id: `chatcmpl-mock-${randomUUID()}`,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [
          {
            index: 0,
            delta: {
              content: part,
            },
            finish_reason: null,
          },
        ],
      };
      options.onData(JSON.stringify(chunk));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }

    const finalChunk = {
      id: `chatcmpl-mock-${randomUUID()}`,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: "stop",
        },
      ],
    };
    options.onData(JSON.stringify(finalChunk));

    return {
      assistantText,
      httpStatus: 200,
    };
  }

  const response = await fetch(buildChatCompletionsUrl(agent.baseUrl), {
    method: "POST",
    headers: authHeaders(agent),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorBody = await readTextBody(response);
    throw new ProviderCallError(
      `Provider request failed with status ${response.status}`,
      response.status,
      errorBody
    );
  }

  if (!response.body) {
    throw new ProviderCallError("Provider stream body is empty", response.status);
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  if (!contentType.includes("text/event-stream")) {
    const fallbackText = await readTextBody(response);
    const fallbackJson = safeJsonParse(fallbackText);

    if (!fallbackJson) {
      throw new ProviderCallError(
        "Provider did not return SSE or valid JSON",
        response.status,
        fallbackText
      );
    }

    const deltaChunk = {
      id: `chatcmpl-fallback-${randomUUID()}`,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: payload.model ?? agent.model,
      choices: [
        {
          index: 0,
          delta: {
            content: extractAssistantTextFromCompletion(fallbackJson),
          },
          finish_reason: "stop",
        },
      ],
    };
    options.onData(JSON.stringify(deltaChunk));

    return {
      assistantText: extractAssistantTextFromCompletion(fallbackJson),
      httpStatus: response.status,
    };
  }

  let assistantText = "";
  let sawDone = false;

  try {
    sawDone = await parseSseStream(response.body, (dataLine) => {
      options.onData(dataLine);
      const parsed = safeJsonParse(dataLine);
      assistantText += extractDeltaFromChunk(parsed);
    });
  } catch (error) {
    const streamError = error instanceof Error ? error : new Error(String(error));
    throw new ProviderCallError(`Provider stream interrupted: ${streamError.message}`, response.status);
  }

  if (!sawDone) {
    throw new ProviderCallError("Provider stream ended before [DONE]", response.status);
  }

  return {
    assistantText,
    httpStatus: response.status,
  };
}

export function extractAssistantFromBody(body: unknown): string {
  return extractAssistantTextFromCompletion(body);
}


