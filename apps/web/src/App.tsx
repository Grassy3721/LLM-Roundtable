
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import "./App.css";
import {
  createAgent,
  createPromptInjectionBook,
  createPromptInjectionEntry,
  createRoom,
  duplicateRoom,
  deleteAgent,
  deleteMessage,
  deletePromptInjectionBook,
  deletePromptInjectionEntry,
  deleteRoom,
  getAgents,
  getCalls,
  getMessages,
  getPromptInjectionBooks,
  getRooms,
  sendRoundtable,
  sendRoundtableStream,
  testAgent,
  updateAgent,
  updateMessage,
  updatePromptInjectionBook,
  updatePromptInjectionEntry,
  updateRoom,
} from "./api";
import type {
  Agent,
  CallMeta,
  CallRecord,
  Message,
  PromptInjectionBook,
  PromptInjectionEntry,
  Room,
  SpeakerMode,
} from "./types";

interface AgentDraft {
  displayName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  systemPrompt: string;
}

interface PromptBookDraft {
  name: string;
  description: string;
}

interface PromptEntryDraft {
  name: string;
  trigger: string;
  content: string;
  enabled: boolean;
}

const DEFAULT_DRAFT: AgentDraft = {
  displayName: "",
  baseUrl: "mock://local",
  apiKey: "",
  model: "gpt-4o-mini",
  temperature: 0.7,
  systemPrompt: "",
};

const DEFAULT_BOOK_DRAFT: PromptBookDraft = {
  name: "",
  description: "",
};

const DEFAULT_ENTRY_DRAFT: PromptEntryDraft = {
  name: "",
  trigger: "",
  content: "",
  enabled: true,
};

function toDraft(agent?: Agent): AgentDraft {
  if (!agent) {
    return DEFAULT_DRAFT;
  }

  return {
    displayName: agent.displayName,
    baseUrl: agent.baseUrl,
    apiKey: agent.apiKey,
    model: agent.model,
    temperature: agent.temperature,
    systemPrompt: agent.systemPrompt,
  };
}

function nowLabel(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString();
}

const AVATAR_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f59e0b",
  "#10b981", "#06b6d4", "#3b82f6", "#ef4444",
  "#14b8a6", "#f97316", "#84cc16", "#a855f7",
];

function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function avatarInitial(name: string): string {
  return (name || "?").charAt(0).toUpperCase();
}

function App() {
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [errorText, setErrorText] = useState<string>("");

  const [agents, setAgents] = useState<Agent[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [promptBooks, setPromptBooks] = useState<PromptInjectionBook[]>([]);

  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [expandedAgentId, setExpandedAgentId] = useState<string>("");
  const [activeRoomId, setActiveRoomId] = useState<string>("");

  const [draft, setDraft] = useState<AgentDraft>(DEFAULT_DRAFT);
  const [composerValue, setComposerValue] = useState("");
  const [streamMode, setStreamMode] = useState(true);

  const [testingAgent, setTestingAgent] = useState(false);
  const [testResultText, setTestResultText] = useState<string>("");

  const [inspectorPayload, setInspectorPayload] = useState<unknown>(null);
  const [inspectorMeta, setInspectorMeta] = useState<CallMeta | null>(null);

  const [editingMessageId, setEditingMessageId] = useState<string>("");
  const [editingMessageContent, setEditingMessageContent] = useState("");

  const [openRightTab, setOpenRightTab] = useState<"room" | "prompt" | "inspector" | null>("room");

  const [roomNameDraft, setRoomNameDraft] = useState("");
  const [roomSpeakerModeDraft, setRoomSpeakerModeDraft] = useState<SpeakerMode>("manual");
  const [roomContextLayersDraft, setRoomContextLayersDraft] = useState(12);
  const [moderatorNameDraft, setModeratorNameDraft] = useState("");
  const [moderatorPromptDraft, setModeratorPromptDraft] = useState("");
  const [selectedBookId, setSelectedBookId] = useState("");
  const [editingBookId, setEditingBookId] = useState("");
  const [bookDraft, setBookDraft] = useState<PromptBookDraft>(DEFAULT_BOOK_DRAFT);
  const [expandedBookId, setExpandedBookId] = useState("");
  const [addingEntryBookId, setAddingEntryBookId] = useState("");

  const [editingEntryId, setEditingEntryId] = useState("");
  const [entryDraft, setEntryDraft] = useState<PromptEntryDraft>(DEFAULT_ENTRY_DRAFT);

  // Drag-and-drop agent reorder
  const [dragAgentId, setDragAgentId] = useState<string | null>(null);
  const [dragOverAgentId, setDragOverAgentId] = useState<string | null>(null);

  function handleAgentDragStart(e: React.DragEvent, agentId: string) {
    setDragAgentId(agentId);
    e.dataTransfer.effectAllowed = "move";
    // Make the drag image semi-transparent
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = "0.5";
    }
  }

  function handleAgentDragEnd(e: React.DragEvent) {
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = "1";
    }
    setDragAgentId(null);
    setDragOverAgentId(null);
  }

  function handleAgentDragOver(e: React.DragEvent, agentId: string) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragAgentId && agentId !== dragAgentId) {
      setDragOverAgentId(agentId);
    }
  }

  function handleAgentDrop(e: React.DragEvent, targetAgentId: string) {
    e.preventDefault();
    if (!dragAgentId || dragAgentId === targetAgentId) return;
    setAgents((prev) => {
      const fromIdx = prev.findIndex((a) => a.id === dragAgentId);
      const toIdx = prev.findIndex((a) => a.id === targetAgentId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const updated = [...prev];
      const [moved] = updated.splice(fromIdx, 1);
      updated.splice(toIdx, 0, moved);
      return updated;
    });
    setDragAgentId(null);
    setDragOverAgentId(null);
  }

  const selectedAgent = useMemo(
    () => agents.find((item) => item.id === selectedAgentId),
    [agents, selectedAgentId]
  );

  const activeRoom = useMemo(
    () => rooms.find((item) => item.id === activeRoomId),
    [rooms, activeRoomId]
  );


  useEffect(() => {
    const bootstrap = async () => {
      try {
        setLoading(true);
        const [agentList, roomList] = await Promise.all([getAgents(), getRooms()]);
        setAgents(agentList);
        setRooms(roomList);

        if (agentList.length > 0) {
          setSelectedAgentId(agentList[0].id);
        }

        if (roomList.length > 0) {
          const roomId = roomList[0].id;
          setActiveRoomId(roomId);
          const [messageList, callList, books] = await Promise.all([
            getMessages(roomId),
            getCalls(roomId),
            getPromptInjectionBooks(roomId),
          ]);
          setMessages(messageList);
          setCalls(callList);
          setPromptBooks(books);
        }
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      } finally {
        setLoading(false);
      }
    };

    void bootstrap();
  }, []);

  useEffect(() => {
    setDraft(toDraft(selectedAgent));
    setTestResultText("");
  }, [selectedAgent]);

  useEffect(() => {
    if (!activeRoom) {
      setRoomNameDraft("");
      setRoomSpeakerModeDraft("manual");
      setRoomContextLayersDraft(12);
      setModeratorNameDraft("");
      setModeratorPromptDraft("");
      return;
    }

    setRoomNameDraft(activeRoom.name);
    setRoomSpeakerModeDraft(activeRoom.speakerMode);
    setRoomContextLayersDraft(activeRoom.contextLayers);
    setModeratorNameDraft(activeRoom.moderatorName);
    setModeratorPromptDraft(activeRoom.moderatorPrompt);
  }, [activeRoom]);

  useEffect(() => {
    if (promptBooks.length === 0) {
      if (selectedBookId) {
        setSelectedBookId("");
      }
      return;
    }

    if (!selectedBookId || !promptBooks.some((item) => item.id === selectedBookId)) {
      setSelectedBookId(promptBooks[0].id);
    }
  }, [promptBooks, selectedBookId]);

  async function refreshRoom(roomId: string): Promise<void> {
    if (!roomId) {
      setMessages([]);
      setCalls([]);
      setPromptBooks([]);
      return;
    }

    const [messageList, callList, books] = await Promise.all([
      getMessages(roomId),
      getCalls(roomId),
      getPromptInjectionBooks(roomId),
    ]);
    setMessages(messageList);
    setCalls(callList);
    setPromptBooks(books);
  }

  async function reloadAgentsWithSelection(preferredId?: string, autoExpand = false): Promise<void> {
    const list = await getAgents();
    setAgents(list);

    if (list.length === 0) {
      setSelectedAgentId("");
      setExpandedAgentId("");
      return;
    }

    let nextSelectedId = "";
    if (preferredId && list.some((item) => item.id === preferredId)) {
      nextSelectedId = preferredId;
    } else if (selectedAgentId && list.some((item) => item.id === selectedAgentId)) {
      nextSelectedId = selectedAgentId;
    } else {
      nextSelectedId = list[0].id;
    }

    setSelectedAgentId(nextSelectedId);

    if (autoExpand && nextSelectedId) {
      setExpandedAgentId(nextSelectedId);
      return;
    }

    if (!list.some((item) => item.id === expandedAgentId)) {
      setExpandedAgentId("");
    }
  }

  async function handleCreateAgent(): Promise<void> {
    try {
      setErrorText("");
      const nextIndex = agents.length + 1;
      const created = await createAgent({
        displayName: `Agent ${nextIndex}`,
        baseUrl: "mock://local",
        apiKey: "",
        model: "gpt-4o-mini",
        temperature: 0.7,
        systemPrompt: "",
      });

      await reloadAgentsWithSelection(created.id, true);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleDuplicateAgent(): Promise<void> {
    if (!selectedAgent) {
      return;
    }

    try {
      setErrorText("");
      const created = await createAgent({
        displayName: `${(draft.displayName.trim() || selectedAgent.displayName)} Copy`,
        baseUrl: draft.baseUrl.trim() || selectedAgent.baseUrl,
        apiKey: draft.apiKey,
        model: draft.model.trim() || selectedAgent.model,
        temperature: Number.isFinite(Number(draft.temperature)) ? Number(draft.temperature) : selectedAgent.temperature,
        systemPrompt: draft.systemPrompt,
      });

      await reloadAgentsWithSelection(created.id, true);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleSaveAgent(): Promise<void> {
    if (!selectedAgentId) {
      return;
    }

    try {
      setErrorText("");
      const updated = await updateAgent(selectedAgentId, {
        displayName: draft.displayName,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        model: draft.model,
        temperature: Number(draft.temperature),
        systemPrompt: draft.systemPrompt,
      });

      await reloadAgentsWithSelection(updated.id, true);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleDeleteAgent(): Promise<void> {
    if (!selectedAgentId) {
      return;
    }

    try {
      setErrorText("");
      await deleteAgent(selectedAgentId);
      await reloadAgentsWithSelection();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleTestAgent(): Promise<void> {
    if (!selectedAgentId) {
      return;
    }

    try {
      setTestingAgent(true);
      setErrorText("");
      const result = await testAgent(selectedAgentId);
      setTestResultText(result.ok ? `OK: ${result.detail ?? "Connected"}` : `Failed: ${result.error ?? "Unknown"}`);
    } catch (error) {
      setTestResultText("");
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setTestingAgent(false);
    }
  }

  async function handleCreateRoom(): Promise<void> {
    try {
      setErrorText("");
      const created = await createRoom(`Room ${rooms.length + 1}`);
      const updatedRooms = await getRooms();
      setRooms(updatedRooms);
      setActiveRoomId(created.id);
      await refreshRoom(created.id);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleDuplicateRoom(): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    try {
      setErrorText("");
      setEditingMessageId("");
      setEditingBookId("");
      setEditingEntryId("");
      setBookDraft(DEFAULT_BOOK_DRAFT);
      setEntryDraft(DEFAULT_ENTRY_DRAFT);

      const duplicated = await duplicateRoom(activeRoomId);
      const updatedRooms = await getRooms();
      setRooms(updatedRooms);
      setActiveRoomId(duplicated.id);
      await refreshRoom(duplicated.id);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleSaveRoomSettings(): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    try {
      setErrorText("");
      const updated = await updateRoom(activeRoomId, {
        name: roomNameDraft.trim() || "Untitled Room",
        speakerMode: roomSpeakerModeDraft,
        contextLayers: Number(roomContextLayersDraft),
        moderatorName: moderatorNameDraft,
        moderatorPrompt: moderatorPromptDraft,
      });

      setRooms((previous) =>
        previous.map((room) => (room.id === updated.id ? updated : room))
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleSpeakerModeChange(newMode: SpeakerMode): Promise<void> {
    setRoomSpeakerModeDraft(newMode);
    if (!activeRoomId) {
      return;
    }

    try {
      setErrorText("");
      const updated = await updateRoom(activeRoomId, {
        name: roomNameDraft.trim() || activeRoom?.name || "Untitled Room",
        speakerMode: newMode,
        contextLayers: Number(roomContextLayersDraft),
        moderatorName: moderatorNameDraft,
        moderatorPrompt: moderatorPromptDraft,
      });

      setRooms((previous) =>
        previous.map((room) => (room.id === updated.id ? updated : room))
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleDeleteRoom(): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    const confirmed = window.confirm("Delete this room and all its messages?");
    if (!confirmed) {
      return;
    }

    try {
      setErrorText("");
      await deleteRoom(activeRoomId);
      const updatedRooms = await getRooms();
      setRooms(updatedRooms);

      if (updatedRooms.length === 0) {
        setActiveRoomId("");
        setMessages([]);
        setCalls([]);
        setPromptBooks([]);
        return;
      }

      const nextRoomId = updatedRooms[0].id;
      setActiveRoomId(nextRoomId);
      await refreshRoom(nextRoomId);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleSwitchRoom(roomId: string): Promise<void> {
    setActiveRoomId(roomId);
    setEditingMessageId("");
    setEditingBookId("");
    setEditingEntryId("");
    setBookDraft(DEFAULT_BOOK_DRAFT);
    setEntryDraft(DEFAULT_ENTRY_DRAFT);

    try {
      await refreshRoom(roomId);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  function handleAgentItemClick(agentId: string): void {
    setSelectedAgentId(agentId);
    setExpandedAgentId((previous) => (previous === agentId ? "" : agentId));
  }

  function startEditMessage(message: Message): void {
    setEditingMessageId(message.id);
    setEditingMessageContent(message.content);
  }

  function cancelEditMessage(): void {
    setEditingMessageId("");
    setEditingMessageContent("");
  }

  async function saveEditedMessage(messageId: string): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    const nextText = editingMessageContent.trim();
    if (!nextText) {
      setErrorText("Edited message cannot be empty");
      return;
    }

    try {
      setErrorText("");
      await updateMessage(messageId, nextText);
      await refreshRoom(activeRoomId);
      cancelEditMessage();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleDeleteMessage(messageId: string): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    const confirmed = window.confirm("Delete this message?");
    if (!confirmed) {
      return;
    }

    try {
      setErrorText("");
      await deleteMessage(messageId);
      await refreshRoom(activeRoomId);
      if (editingMessageId === messageId) {
        cancelEditMessage();
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  function editBook(book: PromptInjectionBook): void {
    setSelectedBookId(book.id);
    setEditingBookId(book.id);
    setBookDraft({
      name: book.name,
      description: book.description,
    });
  }

  function resetBookForm(): void {
    setEditingBookId("");
    setBookDraft(DEFAULT_BOOK_DRAFT);
  }

  function toggleBookExpanded(bookId: string): void {
    setExpandedBookId((prev) => (prev === bookId ? "" : bookId));
    setAddingEntryBookId("");
    resetEntryForm();
  }

  function startAddingEntry(bookId: string): void {
    setAddingEntryBookId(bookId);
    setEditingEntryId("");
    setEntryDraft(DEFAULT_ENTRY_DRAFT);
    setSelectedBookId(bookId);
  }

  async function saveBook(): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    if (!bookDraft.name.trim()) {
      setErrorText("Book name is required");
      return;
    }

    try {
      setErrorText("");

      let targetBookId = selectedBookId;
      if (editingBookId) {
        const updated = await updatePromptInjectionBook(activeRoomId, editingBookId, {
          name: bookDraft.name,
          description: bookDraft.description,
        });
        targetBookId = updated.id;
      } else {
        const created = await createPromptInjectionBook(activeRoomId, {
          name: bookDraft.name,
          description: bookDraft.description,
        });
        targetBookId = created.id;
      }

      const books = await getPromptInjectionBooks(activeRoomId);
      setPromptBooks(books);
      if (targetBookId) {
        setSelectedBookId(targetBookId);
      }
      resetBookForm();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function removeBook(bookId: string): Promise<void> {
    if (!activeRoomId) {
      return;
    }

    const confirmed = window.confirm("Delete this prompt injection book and all entries?");
    if (!confirmed) {
      return;
    }

    try {
      setErrorText("");
      await deletePromptInjectionBook(activeRoomId, bookId);
      const books = await getPromptInjectionBooks(activeRoomId);
      setPromptBooks(books);

      if (selectedBookId === bookId) {
        setSelectedBookId(books[0]?.id ?? "");
      }
      if (editingBookId === bookId) {
        resetBookForm();
      }
      if (!books.some((item) => item.id === selectedBookId)) {
        resetEntryForm();
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  function editEntry(bookId: string, entry: PromptInjectionEntry): void {
    setSelectedBookId(bookId);
    setAddingEntryBookId(bookId);
    setEditingEntryId(entry.id);
    setEntryDraft({
      name: entry.name,
      trigger: entry.trigger,
      content: entry.content,
      enabled: entry.enabled,
    });
  }

  function resetEntryForm(): void {
    setEditingEntryId("");
    setEntryDraft(DEFAULT_ENTRY_DRAFT);
  }

  async function saveEntry(bookId?: string): Promise<void> {
    const targetBookId = bookId || selectedBookId;
    if (!activeRoomId || !targetBookId) {
      return;
    }

    if (!entryDraft.name.trim() || !entryDraft.content.trim()) {
      setErrorText("Entry name and content are required");
      return;
    }

    try {
      setErrorText("");
      const payload = {
        name: entryDraft.name,
        trigger: entryDraft.trigger,
        content: entryDraft.content,
        enabled: entryDraft.enabled,
      };

      if (editingEntryId) {
        await updatePromptInjectionEntry(activeRoomId, targetBookId, editingEntryId, payload);
      } else {
        await createPromptInjectionEntry(activeRoomId, targetBookId, payload);
      }

      setPromptBooks(await getPromptInjectionBooks(activeRoomId));
      resetEntryForm();
      setAddingEntryBookId("");
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function toggleEntryEnabled(bookId: string, entry: PromptInjectionEntry): Promise<void> {
    if (!activeRoomId || !bookId) {
      return;
    }

    try {
      setErrorText("");
      await updatePromptInjectionEntry(activeRoomId, bookId, entry.id, {
        name: entry.name,
        trigger: entry.trigger,
        content: entry.content,
        enabled: !entry.enabled,
      });
      setPromptBooks(await getPromptInjectionBooks(activeRoomId));
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  async function removeEntry(bookId: string, entryId: string): Promise<void> {
    if (!activeRoomId || !bookId) {
      return;
    }

    const confirmed = window.confirm("Delete this entry?");
    if (!confirmed) {
      return;
    }

    try {
      setErrorText("");
      await deletePromptInjectionEntry(activeRoomId, bookId, entryId);
      setPromptBooks(await getPromptInjectionBooks(activeRoomId));
      if (editingEntryId === entryId) {
        resetEntryForm();
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }

    event.preventDefault();
    void handleSend();
  }

  async function handleSend(): Promise<void> {
    if (!activeRoomId || sending) {
      return;
    }

    const rawContent = composerValue.trim();
    if (!rawContent) {
      return;
    }

    const tempUserId = `temp-user-${Date.now()}`;
    const optimisticUser: Message = {
      id: tempUserId,
      roomId: activeRoomId,
      role: "user",
      agentId: null,
      agentName: null,
      content: rawContent,
      createdAt: new Date().toISOString(),
      pending: true,
    };

    setMessages((previous) => [...previous, optimisticUser]);
    setComposerValue("");
    setSending(true);
    setErrorText("");
    setInspectorMeta(null);

    const requestPayload = {
      content: rawContent,
      selectedAgentId: selectedAgentId || undefined,
      stream: streamMode,
      agentOrder: agents.map((a) => a.id),
    };
    setInspectorPayload(requestPayload);

    try {
      if (streamMode) {
        const temporaryAssistantMessageByAgent = new Map<string, string>();

        await sendRoundtableStream(activeRoomId, requestPayload, (event) => {
          if (event.type === "user_message") {
            setMessages((previous) => {
              const withoutTemp = previous.filter((msg) => msg.id !== tempUserId);
              return [...withoutTemp, event.message];
            });
          }

          if (event.type === "agent_start") {
            setInspectorPayload(event.payload);
            const tempAssistantId = `temp-assistant-${event.agentId}-${Date.now()}`;
            temporaryAssistantMessageByAgent.set(event.agentId, tempAssistantId);

            setMessages((previous) => [
              ...previous,
              {
                id: tempAssistantId,
                roomId: activeRoomId,
                role: "assistant",
                agentId: event.agentId,
                agentName: event.agentName,
                content: "",
                createdAt: new Date().toISOString(),
                pending: true,
              },
            ]);
          }

          if (event.type === "delta") {
            const tempId = temporaryAssistantMessageByAgent.get(event.agentId);
            if (!tempId) {
              return;
            }

            setMessages((previous) =>
              previous.map((msg) => {
                if (msg.id !== tempId) {
                  return msg;
                }
                return {
                  ...msg,
                  content: msg.content + event.delta,
                };
              })
            );
          }

          if (event.type === "agent_done") {
            setInspectorMeta(event.meta);
            const tempId = temporaryAssistantMessageByAgent.get(event.agentId);
            if (!tempId) {
              setMessages((previous) => [...previous, event.message]);
              return;
            }

            setMessages((previous) =>
              previous.map((msg) => (msg.id === tempId ? event.message : msg))
            );
          }

          if (event.type === "agent_error") {
            setInspectorMeta(event.meta);
            setErrorText(`${event.agentName}: ${event.error}`);
          }
        });
      } else {
        await sendRoundtable(activeRoomId, requestPayload);
      }

      await refreshRoom(activeRoomId);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
      await refreshRoom(activeRoomId);
    } finally {
      setSending(false);
    }
  }

  if (loading) {
    return <div className="loading">Loading AI Roundtable...</div>;
  }

  return (
    <div className="app-shell">
      <aside className="panel panel-agents">
        <div className="panel-header">
          <h2>Agents</h2>
          <button type="button" onClick={() => void handleCreateAgent()}>
            + New
          </button>
        </div>

        <div className="agent-list">
          {agents.map((agent) => {
            const expanded = expandedAgentId === agent.id;
            const active = selectedAgentId === agent.id;
            return (
              <div
                key={agent.id}
                className={`agent-item-wrap ${expanded ? "expanded" : ""} ${dragOverAgentId === agent.id ? "drag-over" : ""}`}
                draggable
                onDragStart={(e) => handleAgentDragStart(e, agent.id)}
                onDragEnd={handleAgentDragEnd}
                onDragOver={(e) => handleAgentDragOver(e, agent.id)}
                onDrop={(e) => handleAgentDrop(e, agent.id)}
              >
                <button
                  className={`${active ? "agent-item active" : "agent-item"} ${expanded ? "expanded" : ""}`}
                  onClick={() => handleAgentItemClick(agent.id)}
                  type="button"
                >
                  <span
                    className="agent-avatar"
                    style={{ background: avatarColor(agent.displayName) }}
                  >
                    {avatarInitial(agent.displayName)}
                  </span>
                  <div className="agent-info">
                    <strong>{agent.displayName}</strong>
                    <span>{agent.model}</span>
                  </div>
                  <span className="agent-drag-handle" title="Drag to reorder">
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
                      <rect x="2" y="2" width="10" height="1.5" rx="0.75" />
                      <rect x="2" y="6.25" width="10" height="1.5" rx="0.75" />
                      <rect x="2" y="10.5" width="10" height="1.5" rx="0.75" />
                    </svg>
                  </span>
                </button>

                {expanded && (
                  <div className="agent-form-inline" onClick={(e) => e.stopPropagation()}>
                    <label>
                      Display Name
                      <input
                        value={draft.displayName}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, displayName: event.target.value }))
                        }
                      />
                    </label>

                    <label>
                      Base URL
                      <input
                        value={draft.baseUrl}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, baseUrl: event.target.value }))
                        }
                      />
                    </label>

                    <label>
                      API Key
                      <input
                        type="password"
                        value={draft.apiKey}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, apiKey: event.target.value }))
                        }
                      />
                    </label>

                    <label>
                      Model
                      <input
                        value={draft.model}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, model: event.target.value }))
                        }
                      />
                    </label>

                    <label>
                      Temperature
                      <input
                        type="number"
                        min={0}
                        max={2}
                        step={0.1}
                        value={draft.temperature}
                        onChange={(event) =>
                          setDraft((prev) => ({
                            ...prev,
                            temperature: Number(event.target.value),
                          }))
                        }
                      />
                    </label>

                    <label>
                      System Prompt
                      <textarea
                        value={draft.systemPrompt}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, systemPrompt: event.target.value }))
                        }
                        rows={3}
                      />
                    </label>

                    <div className="agent-actions">
                      <button type="button" onClick={() => void handleSaveAgent()} disabled={!selectedAgentId}>
                        Save
                      </button>
                      <button type="button" onClick={() => void handleTestAgent()} disabled={!selectedAgentId || testingAgent}>
                        {testingAgent ? "Testing..." : "Test"}
                      </button>
                      <button type="button" onClick={() => void handleDeleteAgent()} disabled={!selectedAgentId}>
                        Delete
                      </button>
                      <button type="button" className="agent-duplicate-button" onClick={() => void handleDuplicateAgent()} disabled={!selectedAgentId}>
                        Duplicate
                      </button>
                    </div>

                    {testResultText && <div className="hint ok">{testResultText}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="agent-hint">Tip: @all or @AgentName to route messages</div>
      </aside>

      <main className="panel panel-main">
        <div className="panel-header">
          <h2>Roundtable Room</h2>
          <div className="room-controls">
            <select
              value={activeRoomId}
              onChange={(event) => void handleSwitchRoom(event.target.value)}
            >
              {rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => void handleCreateRoom()}>
              + Room
            </button>
          </div>
        </div>

        <div className="timeline">
          {messages.map((message) => {
            const isEditing = editingMessageId === message.id;
            const canEdit = !message.pending;

            return (
              <article key={message.id} className={`bubble ${message.role}`}>
                <header>
                  <strong>
                    {message.role === "assistant" && (
                      <span
                        className="bubble-avatar"
                        style={{ background: avatarColor(message.agentName ?? "?") }}
                      >
                        {avatarInitial(message.agentName ?? "?")}
                      </span>
                    )}
                    {message.role === "assistant"
                      ? message.agentName ?? "Assistant"
                      : message.role === "user"
                        ? activeRoom?.moderatorName.trim() || "You"
                        : "System"}
                  </strong>
                  <span>{nowLabel(message.createdAt)}</span>
                </header>

                {isEditing ? (
                  <div className="message-editor">
                    <textarea
                      value={editingMessageContent}
                      onChange={(event) => setEditingMessageContent(event.target.value)}
                      rows={3}
                    />
                    <div className="message-actions">
                      <button type="button" onClick={() => void saveEditedMessage(message.id)}>
                        Save
                      </button>
                      <button type="button" onClick={() => cancelEditMessage()}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p>{message.content || "..."}</p>
                )}

                {!isEditing && canEdit && (
                  <div className="message-actions">
                    <button type="button" onClick={() => startEditMessage(message)}>
                      Edit
                    </button>
                    <button type="button" onClick={() => void handleDeleteMessage(message.id)}>
                      Delete
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>

        <div className="composer">
          <textarea
            placeholder="Type message, use @all or @Alice"
            value={composerValue}
            onChange={(event) => setComposerValue(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            rows={3}
          />
          <div className="composer-controls">
            <label>
              <input
                type="checkbox"
                checked={streamMode}
                onChange={(event) => setStreamMode(event.target.checked)}
              />
              Stream SSE
            </label>
            {activeRoom && (
              <span className="speaker-mode-badge">
                Mode: {activeRoom.speakerMode}
              </span>
            )}
            <button type="button" className="btn-primary" onClick={() => void handleSend()} disabled={sending || !activeRoomId}>
              {sending ? "Sending..." : "Send"}
            </button>
          </div>
        </div>

        {errorText && <div className="error-banner">{errorText}</div>}
      </main>

      <aside className="panel panel-inspector">
        <div className="panel-header">
          <h2>Room Console</h2>
        </div>

        <div className="accordion">
          <section className={`accordion-item ${openRightTab === "room" ? "open" : ""}`}>
            <button
              type="button"
              className="accordion-trigger"
              onClick={() => setOpenRightTab(openRightTab === "room" ? null : "room")}
            >
              Room
            </button>
            {openRightTab === "room" && (
              <div className="accordion-content">
                <label>
                  Room Name
                  <input
                    value={roomNameDraft}
                    onChange={(event) => setRoomNameDraft(event.target.value)}
                    disabled={!activeRoomId}
                  />
                </label>

                <label>
                  Speaker Mode
                  <select
                    value={roomSpeakerModeDraft}
                    onChange={(event) => void handleSpeakerModeChange(event.target.value as SpeakerMode)}
                    disabled={!activeRoomId}
                  >
                    <option value="manual">Manual (1 agent)</option>
                    <option value="sequential">Sequential (all agents)</option>
                    <option value="random">Random (all agents)</option>
                  </select>
                </label>

                <label>
                  Context Layers
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={roomContextLayersDraft}
                    onChange={(event) => setRoomContextLayersDraft(Number(event.target.value))}
                    disabled={!activeRoomId}
                  />
                </label>

                <label>
                  Moderator Name
                  <input
                    value={moderatorNameDraft}
                    onChange={(event) => setModeratorNameDraft(event.target.value)}
                    disabled={!activeRoomId}
                    placeholder="Host / moderator name"
                  />
                </label>

                <label>
                  Moderator Prompt
                  <textarea
                    rows={4}
                    value={moderatorPromptDraft}
                    onChange={(event) => setModeratorPromptDraft(event.target.value)}
                    disabled={!activeRoomId}
                    placeholder="What should the host prioritize or enforce in this room?"
                  />
                </label>

                <div className="row-actions">
                  <button type="button" onClick={() => void handleSaveRoomSettings()} disabled={!activeRoomId}>
                    Save Room
                  </button>
                  <button type="button" onClick={() => void handleDuplicateRoom()} disabled={!activeRoomId}>
                    Duplicate Room
                  </button>
                  <button type="button" onClick={() => void handleDeleteRoom()} disabled={!activeRoomId}>
                    Delete Room
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className={`accordion-item ${openRightTab === "prompt" ? "open" : ""}`}>
            <button
              type="button"
              className="accordion-trigger"
              onClick={() => setOpenRightTab(openRightTab === "prompt" ? null : "prompt")}
            >
              Prompt Injections
            </button>
            {openRightTab === "prompt" && (
              <div className="accordion-content">
                {/* Add/Edit Book Form */}
                <section>
                  <h3>{editingBookId ? "Edit Book" : "New Book"}</h3>
                  <label>
                    Name
                    <input
                      value={bookDraft.name}
                      onChange={(event) =>
                        setBookDraft((prev) => ({ ...prev, name: event.target.value }))
                      }
                      disabled={!activeRoomId}
                      placeholder="Book name"
                    />
                  </label>

                  <label>
                    Description
                    <textarea
                      rows={2}
                      value={bookDraft.description}
                      onChange={(event) =>
                        setBookDraft((prev) => ({ ...prev, description: event.target.value }))
                      }
                      disabled={!activeRoomId}
                      placeholder="Optional description"
                    />
                  </label>

                  <div className="row-actions">
                    <button type="button" onClick={() => void saveBook()} disabled={!activeRoomId}>
                      {editingBookId ? "Update Book" : "Add Book"}
                    </button>
                    {editingBookId && (
                      <button type="button" onClick={() => resetBookForm()} disabled={!activeRoomId}>
                        Cancel
                      </button>
                    )}
                  </div>
                </section>

                {/* Books with inline entries */}
                {promptBooks.map((book) => {
                  const isBookExpanded = expandedBookId === book.id;
                  const isAddingEntry = addingEntryBookId === book.id;

                  return (
                    <section key={book.id} className="pi-book-section">
                      <div
                        className="pi-book-header"
                        onClick={() => toggleBookExpanded(book.id)}
                      >
                        <div className="pi-book-title">
                          <span className="pi-expand-icon">{isBookExpanded ? "-" : "+"}</span>
                          <strong>{book.name}</strong>
                          <span className="pi-entry-count">{book.entries.length} entries</span>
                        </div>
                        <div className="pi-book-actions" onClick={(e) => e.stopPropagation()}>
                          <button type="button" onClick={() => editBook(book)} title="Edit book">
                            Edit
                          </button>
                          <button type="button" onClick={() => void removeBook(book.id)} title="Delete book">
                            Del
                          </button>
                        </div>
                      </div>

                      {book.description && (
                        <p className="pi-book-desc">{book.description}</p>
                      )}

                      {isBookExpanded && (
                        <div className="pi-entries-container">
                          {/* Entry list */}
                          {book.entries.length === 0 && (
                            <p className="small pi-empty">No entries yet.</p>
                          )}
                          {book.entries.map((entry) => (
                            <div key={entry.id} className={`pi-entry-item ${entry.enabled ? "" : "disabled"}`}>
                              <div className="pi-entry-header">
                                <label className="pi-toggle" onClick={(e) => e.stopPropagation()}>
                                  <input
                                    type="checkbox"
                                    checked={entry.enabled}
                                    onChange={() => void toggleEntryEnabled(book.id, entry)}
                                  />
                                  <strong>{entry.name}</strong>
                                </label>
                                <div className="pi-entry-actions">
                                  <button type="button" onClick={() => editEntry(book.id, entry)} title="Edit">
                                    Edit
                                  </button>
                                  <button type="button" onClick={() => void removeEntry(book.id, entry.id)} title="Delete">
                                    Del
                                  </button>
                                </div>
                              </div>
                              {entry.trigger && (
                                <p className="small">Trigger: {entry.trigger}</p>
                              )}
                              <p className="pi-entry-content small">{entry.content}</p>
                            </div>
                          ))}

                          {/* Add/Edit entry form */}
                          {isAddingEntry ? (
                            <div className="pi-entry-form">
                              <label>
                                Entry Name
                                <input
                                  value={entryDraft.name}
                                  onChange={(event) =>
                                    setEntryDraft((prev) => ({ ...prev, name: event.target.value }))
                                  }
                                  placeholder="Entry name"
                                />
                              </label>
                              <label>
                                Trigger Keywords
                                <input
                                  value={entryDraft.trigger}
                                  onChange={(event) =>
                                    setEntryDraft((prev) => ({ ...prev, trigger: event.target.value }))
                                  }
                                  placeholder="keyword1, keyword2 (optional)"
                                />
                              </label>
                              <label>
                                Content
                                <textarea
                                  rows={3}
                                  value={entryDraft.content}
                                  onChange={(event) =>
                                    setEntryDraft((prev) => ({ ...prev, content: event.target.value }))
                                  }
                                  placeholder="Injection content"
                                />
                              </label>
                              <label className="checkbox-line">
                                <input
                                  type="checkbox"
                                  checked={entryDraft.enabled}
                                  onChange={(event) =>
                                    setEntryDraft((prev) => ({ ...prev, enabled: event.target.checked }))
                                  }
                                />
                                Enabled
                              </label>
                              <div className="row-actions">
                                <button type="button" onClick={() => void saveEntry(book.id)}>
                                  {editingEntryId ? "Update" : "Add"}
                                </button>
                                <button type="button" onClick={() => { resetEntryForm(); setAddingEntryBookId(""); }}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="pi-add-entry-btn"
                              onClick={() => startAddingEntry(book.id)}
                            >
                              + Add Entry
                            </button>
                          )}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </section>

          <section className={`accordion-item ${openRightTab === "inspector" ? "open" : ""}`}>
            <button
              type="button"
              className="accordion-trigger"
              onClick={() => setOpenRightTab(openRightTab === "inspector" ? null : "inspector")}
            >
              Inspector
            </button>
            {openRightTab === "inspector" && (
              <div className="accordion-content">
                <section>
                  <h3>Last Payload</h3>
                  <pre>{JSON.stringify(inspectorPayload, null, 2)}</pre>
                </section>

                <section>
                  <h3>Last Call Meta</h3>
                  <div className="meta-grid">
                    <span>Status</span>
                    <strong>{inspectorMeta?.status ?? "-"}</strong>
                    <span>Duration</span>
                    <strong>{inspectorMeta ? `${inspectorMeta.durationMs}ms` : "-"}</strong>
                    <span>Stream</span>
                    <strong>{inspectorMeta ? String(inspectorMeta.isStream) : "-"}</strong>
                    <span>HTTP</span>
                    <strong>{inspectorMeta?.httpStatus ?? "-"}</strong>
                    <span>Error</span>
                    <strong>{inspectorMeta?.error ?? "-"}</strong>
                  </div>
                </section>

                <section>
                  <h3>Recent Calls</h3>
                  <div className="call-list">
                    {calls.map((call) => (
                      <article key={call.id} className="call-item">
                        <header>
                          <strong>{call.agentName ?? call.agentId ?? "Unknown"}</strong>
                          <span>{call.status}</span>
                        </header>
                        <p>{call.durationMs}ms | HTTP {call.httpStatus ?? "-"}</p>
                        {call.errorText && <p className="error-inline">{call.errorText}</p>}
                      </article>
                    ))}
                  </div>
                </section>
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}

export default App;







