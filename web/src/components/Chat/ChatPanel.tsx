/**
 * Chat window — reasoning + tool rails, copy/edit/regen/delete.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  Copy,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useStore, type ChatAttachment, type ChatEntry, type ToolCall } from "../../lib/store";
import { wsClient } from "../../lib/ws";
import {
  ThinkingState,
  Markdown,
  type TraceNode,
} from "@/components/ui/ai-thinking-and-tool-calls";
import { cn } from "@/lib/utils";

export default function ChatPanel({ embedded = false }: { embedded?: boolean }) {
  const chat = useStore((s) => s.chat);
  const tools = useStore((s) => s.tools);
  const orbState = useStore((s) => s.orbState);
  const chatSearchQuery = useStore((s) => s.chatSearchQuery);
  const media = useStore((s) => s.media);
  const openWorkspace = useStore((s) => s.openWorkspace);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const autoScroll = useRef(true);
  const q = chatSearchQuery.trim().toLowerCase();

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    autoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (autoScroll.current) scrollToBottom();
  }, [chat, tools, orbState, scrollToBottom]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (autoScroll.current) scrollToBottom();
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [scrollToBottom]);

  const spoken = chat.filter(
    (m) => (m.role === "user" || m.role === "assistant") && !isSystemNoise(m.text),
  );

  const turns = useMemo(() => buildTurns(spoken, tools, orbState), [spoken, tools, orbState]);

  const visibleTurns = useMemo(() => {
    if (!q) return turns;
    return turns.filter((turn) => {
      if (turn.kind === "tools") {
        return turn.nodes.some((n) =>
          JSON.stringify(n).toLowerCase().includes(q),
        );
      }
      return (turn.entry.text || "").toLowerCase().includes(q);
    });
  }, [turns, q]);

  const recentImages = useMemo(() => {
    const items: { url: string; title?: string; cardId: string }[] = [];
    for (const card of [...media].reverse()) {
      if (card.kind !== "image" && card.kind !== "images") continue;
      for (const it of card.items) {
        if (it.url || it.thumbnail) {
          items.push({ url: it.thumbnail || it.url, title: it.title, cardId: card.id });
        }
        if (items.length >= 6) return items;
      }
    }
    return items;
  }, [media]);

  return (
    <div className={cn("flex flex-col h-full overflow-hidden bg-transparent", embedded && "min-h-0")}>
      <div ref={scrollRef} onScroll={handleScroll} className="flex-1 min-h-0 overflow-y-auto">
        {spoken.length === 0 && turns.every((t) => t.kind !== "tools") ? (
          <EmptyState />
        ) : (
          <div
            ref={contentRef}
            className="mx-auto w-full max-w-3xl min-w-0 px-4 pt-6 pb-8 flex flex-col gap-6 selection:bg-primary/20 antialiased [font-synthesis:none] sm:px-8"
          >
            {q && visibleTurns.length === 0 && (
              <p className="text-center text-sm text-muted-foreground py-8">
                No messages match “{chatSearchQuery}”
              </p>
            )}
            {visibleTurns.map((turn) => {
              if (turn.kind === "user") {
                return <UserBubble key={turn.entry.id} entry={turn.entry} highlight={q} />;
              }
              if (turn.kind === "tools") {
                return (
                  <ThinkingState
                    key={turn.key}
                    nodes={turn.nodes}
                    autoPlay={false}
                  />
                );
              }
              return <AssistantBubble key={turn.entry.id} entry={turn.entry} highlight={q} />;
            })}
            {recentImages.length > 0 && !q && (
              <div className="rounded-2xl border border-border bg-card/60 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
                    Recent media
                  </span>
                  <button
                    type="button"
                    onClick={() => openWorkspace("media")}
                    className="text-[11px] text-primary hover:underline"
                  >
                    Open workspace
                  </button>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {recentImages.map((img, i) => (
                    <button
                      key={`${img.cardId}-${i}`}
                      type="button"
                      onClick={() => openWorkspace("media")}
                      className="shrink-0 overflow-hidden rounded-xl border border-border"
                    >
                      <img src={img.url} alt={img.title || ""} className="h-16 w-16 object-cover" />
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>
    </div>
  );
}

type Turn =
  | { kind: "user"; entry: ChatEntry }
  | { kind: "assistant"; entry: ChatEntry }
  | { kind: "tools"; key: string; nodes: TraceNode[]; live: boolean };

function buildTurns(spoken: ChatEntry[], tools: ToolCall[], orbState: string): Turn[] {
  const turns: Turn[] = [];
  const usedToolIds = new Set<string>();

  for (let i = 0; i < spoken.length; i++) {
    const entry = spoken[i];
    if (entry.role === "user") {
      turns.push({ kind: "user", entry });
      continue;
    }

    const prevUserTs = (() => {
      for (let j = i - 1; j >= 0; j--) {
        if (spoken[j].role === "user") return spoken[j].ts;
      }
      return 0;
    })();
    const nextTs = spoken[i + 1]?.ts ?? Number.POSITIVE_INFINITY;
    const related = tools.filter(
      (t) => !usedToolIds.has(t.id) && t.ts >= prevUserTs && t.ts <= Math.max(entry.ts + 30_000, nextTs),
    );
    related.forEach((t) => usedToolIds.add(t.id));

    const nodes: TraceNode[] = [];
    if (entry.reasoning?.trim()) {
      nodes.push({
        type: "reasoning",
        sentences: splitReasoning(entry.reasoning),
        durationSeconds: entry.usage?.duration_ms
          ? Math.max(0.1, entry.usage.duration_ms / 1000)
          : undefined,
        status: entry.streaming ? "running" : "completed",
      });
    }
    nodes.push(...related.map(toolToNode));

    // Show reasoning + tool traces above the reply (including while streaming).
    if (nodes.length > 0) {
      turns.push({
        kind: "tools",
        key: `tools-${entry.id}`,
        nodes,
        live:
          !!entry.streaming ||
          related.some((t) => t.status === "running" || t.status === "proposed"),
      });
    }

    turns.push({ kind: "assistant", entry });
  }

  const leftover = tools.filter((t) => !usedToolIds.has(t.id));
  const liveLeftover = leftover.filter(
    (t) => t.status === "running" || t.status === "proposed" || Date.now() - t.ts < 60_000,
  );
  if (liveLeftover.length > 0) {
    const lastUser = [...spoken].reverse().find((m) => m.role === "user");
    const afterUser = lastUser
      ? liveLeftover.filter((t) => t.ts >= lastUser.ts)
      : liveLeftover;
    if (afterUser.length > 0) {
      turns.push({
        kind: "tools",
        key: `tools-live-${afterUser.map((t) => t.id).join("-")}`,
        nodes: afterUser.map(toolToNode),
        live: afterUser.some((t) => t.status === "running" || t.status === "proposed"),
      });
    }
  } else if (
    (orbState === "thinking" || orbState === "executing" || orbState === "speaking") &&
    spoken.length > 0 &&
    spoken[spoken.length - 1]?.role === "user"
  ) {
    turns.push({
      kind: "assistant",
      entry: {
        id: "__pending_stream__",
        role: "assistant",
        text: "",
        streaming: true,
        ts: Date.now(),
      },
    });
  }

  return turns;
}

function splitReasoning(text: string): string[] {
  return text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 48);
}

function toolToNode(t: ToolCall): TraceNode {
  const name = (t.tool || "tool").toLowerCase();
  const isShell = /shell|exec|command|powershell|bash|cmd|run_shell/.test(name);
  const isSearch = /search|web_search|browse|fetch/.test(name);
  const isRead = /read|file_read|get_file/.test(name);
  const isWrite = /write|edit|patch|apply_patch|file_write/.test(name);
  const failed = t.status === "fail" || t.status === "denied";
  const status =
    t.status === "ok"
      ? "completed"
      : failed
        ? "failed"
        : t.status === "running" || t.status === "proposed"
          ? "running"
          : "completed";

  if (isShell) {
    const cmd =
      (typeof t.args?.command === "string" && t.args.command) ||
      (typeof t.args?.cmd === "string" && t.args.cmd) ||
      t.preview ||
      t.tool;
    return {
      id: t.id,
      type: "terminal",
      toolName: t.tool,
      command: String(cmd),
      output: t.result,
      exitCode: failed ? 1 : 0,
      durationMs: t.duration_s != null ? Math.round(t.duration_s * 1000) : undefined,
      status,
    };
  }

  if (isSearch) {
    return {
      id: t.id,
      type: "search",
      toolName: t.tool,
      secondary: t.preview || singleArg(t.args) || t.tool,
      details: t.result
        ? t.result.split("\n").slice(0, 24).map((text) => ({ text, tone: "muted" as const }))
        : undefined,
      status,
    };
  }

  return {
    id: t.id,
    type: "tool",
    toolName: isRead ? "read_file" : isWrite ? "edit_file" : t.tool,
    primary: prettyToolLabel(t.tool),
    secondary: t.preview || singleArg(t.args),
    args: t.args,
    details: t.result
      ? t.result.split("\n").slice(0, 24).map((text) => ({
          text,
          tone: failed ? ("error" as const) : ("muted" as const),
        }))
      : undefined,
    status,
    durationSeconds: t.duration_s,
  };
}

function singleArg(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  const path = args.path ?? args.file ?? args.query ?? args.url ?? args.pattern;
  if (typeof path === "string" && path.trim()) return path;
  try {
    const s = JSON.stringify(args);
    return s === "{}" ? undefined : s.length > 120 ? `${s.slice(0, 117)}…` : s;
  } catch {
    return undefined;
  }
}

function prettyToolLabel(tool: string): string {
  return (tool || "Tool")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isSystemNoise(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return true;
  if (t.startsWith("[brain error]")) return true;
  return false;
}

/** Hide raw tool-call JSON dumps that leaked into assistant text. */
function sanitizeAssistantText(text: string): string {
  if (!text) return "";
  let out = text;
  // Strip <tool_call>...</tool_call>
  out = out.replace(/<tool_call>\s*\{[\s\S]*?\}\s*<\/tool_call>/gi, "");
  // Strip bare {"name":"...","parameters"|"args":{...}} objects
  out = out.replace(
    /\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"(?:parameters|args|arguments)"\s*:\s*\{[\s\S]*?\}\s*\}/g,
    "",
  );
  return out.trim();
}

function MessageActions({
  entry,
  align = "left",
  onEdit,
}: {
  entry: ChatEntry;
  align?: "left" | "right";
  onEdit?: () => void;
}) {
  const dropChat = useStore((s) => s.dropChat);
  const truncateChatFrom = useStore((s) => s.truncateChatFrom);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(entry.text || "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* ignore */
    }
  };

  const regenerate = () => {
    if (entry.role === "assistant") {
      // Find preceding user message and resend it after truncating this reply onward.
      const chat = useStore.getState().chat;
      const idx = chat.findIndex((c) => c.id === entry.id);
      let userText = "";
      for (let i = idx - 1; i >= 0; i--) {
        if (chat[i].role === "user") {
          userText = chat[i].text;
          break;
        }
      }
      truncateChatFrom(entry.id);
      if (userText.trim()) wsClient.chat(userText);
      return;
    }
    // User message: truncate from next message and resend.
    const chat = useStore.getState().chat;
    const idx = chat.findIndex((c) => c.id === entry.id);
    const next = chat[idx + 1];
    if (next) truncateChatFrom(next.id);
    else {
      // No assistant yet — just resend
    }
    dropChat(entry.id);
    if (entry.text.trim()) wsClient.chat(entry.text);
  };

  const remove = () => {
    dropChat(entry.id);
  };

  return (
    <div
      className={cn(
        "mt-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
        align === "right" && "justify-end",
      )}
    >
      <ActionBtn label={copied ? "Copied" : "Copy"} onClick={() => void copy()}>
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </ActionBtn>
      {onEdit && (
        <ActionBtn label="Edit" onClick={onEdit}>
          <Pencil className="size-3.5" />
        </ActionBtn>
      )}
      <ActionBtn label="Regenerate" onClick={regenerate}>
        <RefreshCw className="size-3.5" />
      </ActionBtn>
      <ActionBtn label="Delete" onClick={remove}>
        <Trash2 className="size-3.5" />
      </ActionBtn>
    </div>
  );
}

function ActionBtn({
  children,
  label,
  onClick,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground outline-none"
    >
      {children}
    </button>
  );
}

function EmptyState() {
  return (
    <div className="h-full flex flex-col items-center justify-center px-6 text-center">
      <p className="text-base font-semibold text-foreground">Start a conversation</p>
      <p className="mt-1 text-sm text-muted-foreground max-w-xs">
        Speak with “Hey JARVIS” or type below. Replies, tools, and media open as windows around the orb.
      </p>
    </div>
  );
}

function highlightText(text: string, q: string): ReactNode {
  if (!q) return text;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let i = 0;
  let idx = lower.indexOf(q, i);
  let key = 0;
  while (idx >= 0) {
    if (idx > i) parts.push(text.slice(i, idx));
    parts.push(
      <mark key={key++} className="chat-highlight">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    i = idx + q.length;
    idx = lower.indexOf(q, i);
  }
  if (i < text.length) parts.push(text.slice(i));
  return parts;
}

function UserBubble({ entry, highlight = "" }: { entry: ChatEntry; highlight?: string }) {
  const { text, attachments } = entry;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const truncateChatFrom = useStore((s) => s.truncateChatFrom);

  const beginSave = () => {
    const next = draft.trim();
    if (!next) return;
    // Branch like llama.cpp: truncate from this message onward, then resend.
    truncateChatFrom(entry.id);
    setEditing(false);
    wsClient.chat(next);
  };

  return (
    <div className="group flex flex-col items-end">
      <div className="max-w-[80%] rounded-2xl bg-muted px-4 py-2.5 text-[14px] leading-relaxed text-foreground text-balance shadow-xs">
        {attachments && attachments.length > 0 && <AttachmentRow atts={attachments} />}
        {editing ? (
          <div className="flex flex-col gap-2 min-w-[220px]">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="w-full min-h-[72px] resize-y rounded-lg bg-background/60 px-2 py-1.5 text-sm outline-none"
              autoFocus
            />
            <div className="flex justify-end gap-1">
              <button
                type="button"
                onClick={() => {
                  setDraft(text);
                  setEditing(false);
                }}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                aria-label="Cancel edit"
              >
                <X className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={beginSave}
                className="inline-flex size-7 items-center justify-center rounded-md text-primary hover:bg-primary/10"
                aria-label="Save edit"
              >
                <Check className="size-3.5" />
              </button>
            </div>
          </div>
        ) : (
          text && (
            <p className="whitespace-pre-wrap break-words select-text">
              {highlightText(text, highlight)}
            </p>
          )
        )}
      </div>
      {!editing && (
        <MessageActions entry={entry} align="right" onEdit={() => setEditing(true)} />
      )}
    </div>
  );
}

function AssistantBubble({ entry, highlight = "" }: { entry: ChatEntry; highlight?: string }) {
  const text = sanitizeAssistantText(entry.text || "");
  const streaming = entry.streaming;

  if (streaming && !text) {
    return (
      <div
        className="group flex min-w-0 items-center gap-2 text-[13px] text-muted-foreground"
        aria-busy="true"
        aria-label="Responding"
      >
        <span className="inline-flex gap-1">
          <span className="size-1.5 rounded-full bg-muted-foreground/70 animate-pulse" />
          <span className="size-1.5 rounded-full bg-muted-foreground/70 animate-pulse [animation-delay:120ms]" />
          <span className="size-1.5 rounded-full bg-muted-foreground/70 animate-pulse [animation-delay:240ms]" />
        </span>
        Thinking…
      </div>
    );
  }

  if (!text && !streaming) return null;

  return (
    <div className="group flex flex-col gap-1 min-w-0">
      <div
        className="font-sans text-[14px] leading-[22px] text-foreground/90 select-text text-pretty"
        aria-busy={streaming || undefined}
      >
        {highlight ? (
          <p className="whitespace-pre-wrap break-words">{highlightText(text, highlight)}</p>
        ) : (
          <Markdown text={text} />
        )}
        {streaming && (
          <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/50 align-middle" />
        )}
      </div>
      {!streaming && <MessageActions entry={entry} align="left" />}
    </div>
  );
}

function AttachmentRow({ atts }: { atts: ChatAttachment[] }) {
  return (
    <div className="flex flex-wrap gap-2 mb-2">
      {atts.map((a, i) => (
        <div key={i} className="overflow-hidden rounded-xl border border-border/60">
          {a.type === "image" && (a.data_url || a.url) ? (
            <img src={a.data_url || a.url} alt="" className="w-16 h-16 object-cover" />
          ) : (
            <span className="block px-3 py-2 text-xs truncate max-w-[140px]">{a.name}</span>
          )}
        </div>
      ))}
    </div>
  );
}
