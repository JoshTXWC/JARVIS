import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import {
  ALWAYS_SLOTTED,
  DEFAULT_DOCKED,
  DOCKABLE_IDS,
  isDockable,
  isWorkspaceDock,
  type DockableId,
  type WorkspaceDockId,
} from "./dockCatalog";

export type OrbState = "idle" | "listening" | "thinking" | "speaking" | "executing" | "error";

export type ChatRole = "user" | "assistant" | "info" | "error";

export interface ChatAttachment {
  type: "image" | "file";
  name: string;
  data_url?: string;  // for images, inline base64
  url?: string;       // for files, server URL
  size?: number;
  mime?: string;
}

/** Per-reply LLM stats (llama.cpp / OpenAI / Ollama style). */
export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  duration_ms?: number;
  tokens_per_second?: number;
  prompt_per_second?: number;
  cache_tokens?: number;
  context_used?: number;
  model?: string;
}

export interface ChatEntry {
  id: string;
  role: ChatRole;
  text: string;
  ts: number;
  streaming?: boolean;    // true while tokens still arriving
  attachments?: ChatAttachment[];
  /** Model id/label that produced this assistant turn. */
  model?: string;
  /** Extracted <thinking> / CoT for this turn. */
  reasoning?: string;
  usage?: ChatUsage;
}

export interface ToolCall {
  id: string;
  tool: string;
  permission: "safe" | "caution" | "dangerous";
  preview: string;
  args: Record<string, unknown>;
  status: "proposed" | "running" | "ok" | "fail" | "denied";
  result?: string;
  duration_s?: number;
  ts: number;
}

export interface ConfirmRequest {
  id: string;
  tool: string;
  permission: "safe" | "caution" | "dangerous";
  preview: string;
  args: Record<string, unknown>;
  /** Single-use approval grant from the backend (not persisted). */
  token?: string;
}

export interface SystemStats {
  cpu: number;
  cpu_count: number;
  ram: { percent: number; used_gb: number; total_gb: number };
  disk: { percent: number; used_gb: number; total_gb: number };
  net: { sent_mb: number; recv_mb: number };
  os: { system: string; release: string; node: string };
  gpu?: {
    available: boolean;
    name?: string;
    vendor?: string;
    shared_memory?: boolean;
    source?: string;
    load_percent?: number;
    mem_percent?: number;
    mem_used_gb?: number;
    mem_total_gb?: number;
    temp_c?: number | null;
  };
  battery?: { percent: number; plugged: boolean };
}

export interface Health {
  status: string;
  name: string;
  model: { provider: string; model: string; endpoint: string; configured: boolean };
  image_model?: string;
  plugins: string[];
  tools: number;
  agents: string[];
  permission_mode: string;
  voice?: { wake_word: string };
}

export interface VoiceProfile {
  name: string;
  lang: string;
  tier: "cinematic" | "british" | "fallback" | "offline";
}

export type MediaKind = "search" | "news" | "image" | "images" | "video" | "videos" | "page" | "pdf" | "webcam" | "galaxy" | "model3d";

export interface SwarmSubtask {
  id: string;
  label: string;
  tool?: string;
  status: "pending" | "running" | "ok" | "fail";
  preview?: string;
  result?: string;
  startedAt: number;
  endedAt?: number;
}

export interface SwarmRun {
  id: string;
  tasks: SwarmSubtask[];
  ts: number;
  active: boolean;
}

export interface PlanState {
  text: string;
  steps: string[];
  done: number;       // steps visually checked off so far
  complete: boolean;  // turn finished — all steps resolved
  ts: number;
}

export interface MediaItem {
  url: string;
  title?: string;
  snippet?: string;
  thumbnail?: string;
  source?: string;
  // Video-specific
  embed_url?: string;
  video_id?: string;
  channel?: string;
  duration?: string;
  published?: string;
  views?: string;
  // Image-specific
  width?: number;
  height?: number;
  host?: string;
}

export interface GalaxyNode {
  id: string;
  category: string;
  color: string;
  title: string;
  body: string;
  ts?: number;
  anchor: [number, number, number];
}

export interface GalaxyCluster {
  name: string;
  color: string;
  count: number;
  anchor: [number, number, number];
}

export interface MediaCard {
  id: string;
  kind: MediaKind;
  items: MediaItem[];
  summary: string;
  tool?: string;
  query?: string;
  ts: number;
  pinned?: boolean;
  // For "page" kind a single expanded item is rendered as iframe
  expanded?: number | null;
  // Galaxy-specific payload (only present when kind === "galaxy")
  galaxy?: { nodes: GalaxyNode[]; clusters: GalaxyCluster[] };
}

interface StoreState {
  // connection
  connected: boolean;
  setConnected: (v: boolean) => void;
  // boot
  booted: boolean;
  setBooted: (v: boolean) => void;
  // orb
  orbState: OrbState;
  setOrb: (s: OrbState) => void;
  audioLevel: number;
  setAudioLevel: (v: number) => void;
  // chat
  chat: ChatEntry[];
  pushChat: (e: ChatEntry) => void;
  dropChat: (id: string) => void;
  clearChat: () => void;
  appendChatText: (id: string, piece: string) => void;
  finalizeChat: (id: string, text?: string, meta?: Partial<ChatEntry>) => void;
  updateChat: (id: string, text: string) => void;
  patchChat: (id: string, patch: Partial<ChatEntry>) => void;
  /** Truncate transcript from `id` onward (edit / regenerate). */
  truncateChatFrom: (id: string) => void;
  /** Last known context fill from the server (prompt+completion). */
  contextUsed: number;
  contextLimit: number;
  setContextMeter: (used: number, limit?: number) => void;
  // pending attachments (drag-dropped, waiting to send with next message)
  pendingAttachments: ChatAttachment[];
  addAttachment: (a: ChatAttachment) => void;
  removeAttachment: (idx: number) => void;
  clearAttachments: () => void;
  // tools
  tools: ToolCall[];
  pushTool: (t: ToolCall) => void;
  updateTool: (id: string, patch: Partial<ToolCall>) => void;
  clearTools: () => void;
  // confirm
  confirmQueue: ConfirmRequest[];
  pushConfirm: (c: ConfirmRequest) => void;
  popConfirm: (id: string) => void;
  // stats
  stats: SystemStats | null;
  setStats: (s: SystemStats) => void;
  // health
  health: Health | null;
  setHealth: (h: Health) => void;
  // voice
  voiceEnabled: boolean;
  setVoiceEnabled: (v: boolean) => void;
  // Full-duplex barge-in: let the user cut JARVIS off mid-sentence by talking.
  bargeIn: boolean;
  setBargeIn: (v: boolean) => void;
  voiceProfile: VoiceProfile | null;
  setVoiceProfile: (v: VoiceProfile | null) => void;
  micEnabled: boolean;
  setMicEnabled: (v: boolean) => void;
  micStatus: string;
  setMicStatus: (v: string) => void;
  // "dormant" : require wake word
  // "armed"   : follow-up window — anything you say submits
  // "speaking": JARVIS is talking, mic paused
  micMode: "dormant" | "armed" | "speaking";
  setMicMode: (v: StoreState["micMode"]) => void;
  wakeEnabled: boolean;
  setWakeEnabled: (v: boolean) => void;
  // Media Bay
  media: MediaCard[];
  pushMedia: (c: MediaCard) => void;
  removeMedia: (id: string) => void;
  pinMedia: (id: string, pinned: boolean) => void;
  expandMedia: (id: string, idx: number | null) => void;
  clearMedia: () => void;
  // Active fullscreen viewer item (image / video lightbox)
  lightbox: { kind: MediaKind; item: MediaItem } | null;
  setLightbox: (v: StoreState["lightbox"]) => void;
  // URL currently displayed in the themed in-app article reader.
  reader: string | null;
  setReader: (url: string | null) => void;
  // When true, the reader renders inside a draggable Floating panel
  // instead of the modal overlay. Toggled from the reader header.
  readerPinned: boolean;
  setReaderPinned: (v: boolean) => void;
  // Active multi-agent swarm runs (parallel_tasks fan-out).
  swarms: SwarmRun[];
  startSwarm: (run: SwarmRun) => void;
  updateSwarmTask: (runId: string, taskId: string, patch: Partial<SwarmSubtask>) => void;
  finishSwarm: (runId: string) => void;
  dismissSwarm: (runId: string) => void;
  // Autonomous plan for the current complex task (renders as a live checklist).
  plan: PlanState | null;
  setPlan: (p: { text: string; steps: string[] }) => void;
  advancePlan: () => void;
  completePlan: () => void;
  clearPlan: () => void;
  // Proactive next-step suggestions (clickable chips after a turn).
  suggestions: string[];
  setSuggestions: (items: string[]) => void;
  clearSuggestions: () => void;
  terminalOpen: boolean;
  setTerminalOpen: (v: boolean) => void;
  // Layout edit mode — reset helpers.
  layoutEdit: boolean;
  setLayoutEdit: (v: boolean) => void;
  // Panels living in the centered icon dock (not on the canvas).
  dockedPanels: string[];
  dockPanel: (id: string) => void;
  undockPanel: (id: string) => void;
  clearDockedPanels: () => void;
  // True while a dockable tile is dragged over the top dock zone.
  dockHot: boolean;
  setDockHot: (v: boolean) => void;
  /** Ignore dock-icon undocks until this timestamp (gesture drop cooldown). */
  dockDropLockUntil: number;
  armDockDropLock: (ms?: number) => void;
  // Legacy aliases used by older restore paths.
  hiddenPanels: string[];
  hidePanel: (id: string) => void;
  showPanel: (id: string) => void;
  clearHiddenPanels: () => void;
  // Previous session: on a cold launch (reboot / app relaunch) the prior
  // chat/media/tools/swarms are stashed instead of auto-reopening. Restore is
  // on-demand only. Backend/semantic memory is unaffected.
  prevSessionAvailable: boolean;
  restoreLastSession: () => void;
  dismissLastSession: () => void;
  // Barehands hand-tracked stage overlay (https://github.com/jaredrhod/barehands).
  barehandsOpen: boolean;
  barehandsUrl: string;
  barehandsBusy: boolean;
  /** Dashboard embed: glass cards over HUD, no Barehands ring, keep JARVIS orb. */
  barehandsEmbed: boolean;
  setBarehandsOpen: (open: boolean, url?: string, opts?: { embed?: boolean }) => void;
  setBarehandsBusy: (v: boolean) => void;
  // Unified Hands = gestures + optional barehands embed on the dashboard.
  gestureEnabled: boolean;
  setGestureEnabled: (v: boolean) => void;
  gestureStatus: string;
  setGestureStatus: (v: string) => void;
  /** Webcam preview: side PiP (gestures-style) or full-screen dimmed feed. */
  handsCamMode: "pip" | "fullscreen";
  setHandsCamMode: (m: "pip" | "fullscreen") => void;
  /** Show webcam under HUD while Hands is on (off = landmark nodes only). */
  handsShowCam: boolean;
  setHandsShowCam: (v: boolean) => void;
  // Barehands 2.0 — system-wide desktop control (opt-in, off by default).
  desktopControlEnabled: boolean;
  setDesktopControlEnabled: (v: boolean) => void;
  desktopControlMode: "hud" | "precision" | "spatial";
  setDesktopControlMode: (m: "hud" | "precision" | "spatial") => void;
  desktopOverlayEnabled: boolean;
  setDesktopOverlayEnabled: (v: boolean) => void;
  desktopVizMode: "skeleton" | "minimal" | "hidden";
  setDesktopVizMode: (m: "skeleton" | "minimal" | "hidden") => void;
  desktopPaused: boolean;
  setDesktopPaused: (v: boolean) => void;
  desktopGesture: string;
  setDesktopGesture: (v: string) => void;
  desktopCalibrating: boolean;
  setDesktopCalibrating: (v: boolean) => void;
  // Orb-centric canvas (chat stage removed).
  backgroundMode: "orb" | "neural";
  setBackgroundMode: (m: "orb" | "neural") => void;
  /** Live voice / STT snippet shown in the voice chip. */
  liveTranscript: string;
  setLiveTranscript: (v: string) => void;
  // Command Center view routing (replaces floating-panel canvas).
  activeView: string;
  setActiveView: (v: string) => void;
  /**
   * Panels that own a dock slot. Main tools always; workspace tools after first open.
   * Undocked = empty slot + floating window. Docked = icon in the rail.
   */
  knownPanels: string[];
  /** Open a workspace tool as a floating window (creates dock slot if needed). */
  openWorkspace: (tab?: WorkspaceTab) => void;
  /** Dismiss a temporary workspace window (X) — removes slot until opened again. */
  closePanel: (id: string) => void;
  // Appearance
  theme: "dark" | "light";
  setTheme: (t: "dark" | "light") => void;
  chatSearchQuery: string;
  setChatSearchQuery: (q: string) => void;
}

export type WorkspaceTab = WorkspaceDockId;

/** Map a media card kind onto the floating workspace window that should show it. */
export function workspaceTabForMedia(kind: MediaKind): WorkspaceTab {
  // Pages/search no longer open an in-app browser — media/3D still do.
  if (kind === "model3d" || kind === "galaxy") return "model3d";
  return "media";
}

function ensureKnown(known: string[], id: string): string[] {
  return known.includes(id) ? known : [...known, id];
}

let _id = 0;
export const nextId = () => `${Date.now().toString(36)}-${(_id++).toString(36)}`;

const BOOT_GREETING_RE =
  /^Good (morning|afternoon|evening), sir\. All systems are online and at your service\.$/;

function isBootGreeting(entry: ChatEntry) {
  return entry.role === "assistant" && BOOT_GREETING_RE.test(entry.text.trim());
}

function dedupeBootGreetings(chat: ChatEntry[]) {
  let seen = false;
  return chat.filter((entry) => {
    if (!isBootGreeting(entry)) return true;
    if (seen) return false;
    seen = true;
    return true;
  });
}

// Session archive. On a cold launch — reboot or app relaunch — the previous
// session is stashed under PREV_SESSION_KEY instead of auto-reopening. We tell
// a cold launch from an in-app reload via SESSION_ALIVE_KEY: sessionStorage is
// wiped when the renderer process dies (quit / reboot) but survives a reload.
const PREV_SESSION_KEY = "jarvis.session.prev.v1";
const SESSION_ALIVE_KEY = "jarvis.session.alive";

export const useStore = create<StoreState>()(persist((set) => ({
  connected: false,
  setConnected: (v) => set({ connected: v }),
  booted: false,
  setBooted: (v) => set({ booted: v }),
  orbState: "idle",
  setOrb: (s) => set({ orbState: s }),
  audioLevel: 0,
  setAudioLevel: (v) => set({ audioLevel: v }),
  chat: [],
  pushChat: (e) =>
    set((st) => {
      if (isBootGreeting(e) && st.chat.some(isBootGreeting)) return {};
      return { chat: [...st.chat, e].slice(-400) };
    }),
  dropChat: (id) => set((st) => ({ chat: st.chat.filter((c) => c.id !== id) })),
  clearChat: () => set({ chat: [] }),
  appendChatText: (id, piece) =>
    set((st) => ({
      chat: st.chat.map((c) => (c.id === id ? { ...c, text: c.text + piece } : c)),
    })),
  finalizeChat: (id, text, meta) =>
    set((st) => ({
      chat: st.chat.map((c) =>
        c.id === id
          ? { ...c, ...meta, streaming: false, text: text ?? c.text }
          : c,
      ),
    })),
  updateChat: (id, text) =>
    set((st) => ({
      chat: st.chat.map((c) => (c.id === id ? { ...c, text } : c)),
    })),
  patchChat: (id, patch) =>
    set((st) => ({
      chat: st.chat.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    })),
  truncateChatFrom: (id) =>
    set((st) => {
      const idx = st.chat.findIndex((c) => c.id === id);
      if (idx < 0) return {};
      return { chat: st.chat.slice(0, idx) };
    }),
  contextUsed: 0,
  contextLimit: 8192,
  setContextMeter: (used, limit) =>
    set((st) => ({
      contextUsed: Math.max(0, used),
      contextLimit: limit && limit > 0 ? limit : st.contextLimit,
    })),
  pendingAttachments: [],
  addAttachment: (a) => set((st) => ({ pendingAttachments: [...st.pendingAttachments, a] })),
  removeAttachment: (idx) =>
    set((st) => ({ pendingAttachments: st.pendingAttachments.filter((_, i) => i !== idx) })),
  clearAttachments: () => set({ pendingAttachments: [] }),
  tools: [],
  pushTool: (t) => set((st) => ({ tools: [...st.tools, t].slice(-60) })),
  updateTool: (id, patch) =>
    set((st) => ({ tools: st.tools.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
  clearTools: () => set({ tools: [] }),
  confirmQueue: [],
  pushConfirm: (c) => set((st) => ({ confirmQueue: [...st.confirmQueue, c] })),
  popConfirm: (id) => set((st) => ({ confirmQueue: st.confirmQueue.filter((x) => x.id !== id) })),
  stats: null,
  setStats: (s) => set({ stats: s }),
  health: null,
  setHealth: (h) => set({ health: h }),
  voiceEnabled: true,
  setVoiceEnabled: (v) => set({ voiceEnabled: v }),
  bargeIn: true,
  setBargeIn: (v) => set({ bargeIn: v }),
  voiceProfile: null,
  setVoiceProfile: (v) => set({ voiceProfile: v }),
  micEnabled: false,
  setMicEnabled: (v) => set({ micEnabled: v }),
  micStatus: "",
  setMicStatus: (v) => set({ micStatus: v }),
  micMode: "dormant",
  setMicMode: (v) => set({ micMode: v }),
  wakeEnabled: false,
  setWakeEnabled: (v) => set({ wakeEnabled: v }),
  media: [],
  pushMedia: (c) =>
    set((st) => {
      const visual =
        c.kind === "image" ||
        c.kind === "images" ||
        c.kind === "video" ||
        c.kind === "videos" ||
        c.kind === "webcam" ||
        c.kind === "model3d" ||
        c.kind === "galaxy";
      const tab = workspaceTabForMedia(c.kind);
      // Only open a floating window for local visual media — pages/search use the system browser.
      const openPatch = visual
        ? {
            knownPanels: ensureKnown(st.knownPanels, tab),
            dockedPanels: st.dockedPanels.filter((p) => p !== tab),
            backgroundMode: "orb" as const,
          }
        : { backgroundMode: "orb" as const };
      // Check if a card of the same kind (e.g., "image") already exists and is not pinned.
      // If so, we append the items to that existing card instead of creating a new one.
      const existingIdx = st.media.findIndex(m => m.kind === c.kind && !m.pinned);
      
      if (existingIdx !== -1) {
        const next = [...st.media];
        const existingCard = next[existingIdx];
        next[existingIdx] = {
          ...existingCard,
          items: [...existingCard.items, ...c.items],
          ts: Date.now(), // Update timestamp to bring it to top
          summary: c.summary // Update summary to the latest request
        };
        
        // Limit to 30 cards
        if (next.length > 30) {
          const trimmed: MediaCard[] = [];
          let removed = 0;
          for (const m of next) {
            if (!m.pinned && removed < next.length - 30) { removed++; continue; }
            trimmed.push(m);
          }
          return { media: trimmed, ...openPatch };
        }
        return { media: next, ...openPatch };
      }

      // Standard push if no matching unpinned card found
      const next = [...st.media, c];
      if (next.length > 30) {
        const cutoff = next.length - 30;
        const trimmed: MediaCard[] = [];
        let removed = 0;
        for (const m of next) {
          if (!m.pinned && removed < cutoff) { removed++; continue; }
          trimmed.push(m);
        }
        return { media: trimmed, ...openPatch };
      }
      return { media: next, ...openPatch };
    }),
  removeMedia: (id) => set((st) => ({ media: st.media.filter((m) => m.id !== id) })),
  pinMedia: (id, pinned) =>
    set((st) => ({ media: st.media.map((m) => (m.id === id ? { ...m, pinned } : m)) })),
  expandMedia: (id, idx) =>
    set((st) => ({ media: st.media.map((m) => (m.id === id ? { ...m, expanded: idx } : m)) })),
  clearMedia: () => set({ media: [] }),
  layoutEdit: false,
  setLayoutEdit: (v) => set({ layoutEdit: v }),
  activeView: "command",
  setActiveView: (v) => set({ activeView: v }),
  dockedPanels: [...DEFAULT_DOCKED],
  knownPanels: [...ALWAYS_SLOTTED],
  dockPanel: (id) =>
    set((st) => {
      if (!isDockable(id)) return {};
      const next = st.dockedPanels.includes(id)
        ? st.dockedPanels
        : [...st.dockedPanels, id];
      return {
        dockedPanels: next,
        knownPanels: ensureKnown(st.knownPanels, id),
        dockHot: false,
        activeView: st.activeView === id ? "command" : st.activeView,
      };
    }),
  undockPanel: (id) =>
    set((st) => {
      if (!isDockable(id)) return {};
      return {
        dockedPanels: st.dockedPanels.filter((p) => p !== id),
        knownPanels: ensureKnown(st.knownPanels, id),
        dockHot: false,
        activeView: id,
      };
    }),
  clearDockedPanels: () => set({ dockedPanels: [], dockHot: false }),
  dockHot: false,
  setDockHot: (v) => set({ dockHot: v }),
  dockDropLockUntil: 0,
  armDockDropLock: (ms = 750) => set({ dockDropLockUntil: Date.now() + ms }),
  // Legacy: map hide/show onto dock
  hiddenPanels: [],
  hidePanel: (id) =>
    set((st) =>
      st.dockedPanels.includes(id)
        ? {}
        : { dockedPanels: [...st.dockedPanels, id], dockHot: false },
    ),
  showPanel: (id) =>
    set((st) => ({
      dockedPanels: st.dockedPanels.filter((p) => p !== id),
      dockHot: false,
    })),
  clearHiddenPanels: () => set({ dockedPanels: [], dockHot: false }),
  lightbox: null,
  setLightbox: (v) => set({ lightbox: v }),
  reader: null,
  setReader: (url) => set({ reader: url }),
  readerPinned: false,
  setReaderPinned: (v) => set({ readerPinned: v }),
  swarms: [],
  startSwarm: (run) => set((st) => ({ swarms: [...st.swarms, run].slice(-6) })),
  updateSwarmTask: (runId, taskId, patch) =>
    set((st) => ({
      swarms: st.swarms.map((r) =>
        r.id !== runId
          ? r
          : { ...r, tasks: r.tasks.map((t) => (t.id === taskId ? { ...t, ...patch } : t)) },
      ),
    })),
  finishSwarm: (runId) =>
    set((st) => ({
      swarms: st.swarms.map((r) => (r.id === runId ? { ...r, active: false } : r)),
    })),
  dismissSwarm: (runId) =>
    set((st) => ({ swarms: st.swarms.filter((r) => r.id !== runId) })),
  plan: null,
  setPlan: ({ text, steps }) =>
    set((st) => ({
      plan: { text, steps, done: 0, complete: false, ts: Date.now() },
      knownPanels: ensureKnown(st.knownPanels, "plan"),
      dockedPanels: st.dockedPanels.filter((p) => p !== "plan"),
    })),
  advancePlan: () =>
    set((st) =>
      st.plan && !st.plan.complete
        ? { plan: { ...st.plan, done: Math.min(st.plan.done + 1, st.plan.steps.length) } }
        : {},
    ),
  completePlan: () =>
    set((st) =>
      st.plan
        ? { plan: { ...st.plan, complete: true, done: st.plan.steps.length } }
        : {},
    ),
  clearPlan: () => set({ plan: null }),
  suggestions: [],
  setSuggestions: (items) => set({ suggestions: items.slice(0, 3) }),
  clearSuggestions: () => set({ suggestions: [] }),
  terminalOpen: false,
  setTerminalOpen: (v) => set({ terminalOpen: v }),
  prevSessionAvailable: false,
  restoreLastSession: () => {
    try {
      const raw = localStorage.getItem(PREV_SESSION_KEY);
      if (!raw) { set({ prevSessionAvailable: false }); return; }
      const prev = JSON.parse(raw);
      set({
        chat:   dedupeBootGreetings((prev.chat || []).map((c: ChatEntry) => ({ ...c, streaming: false }))),
        media:  prev.media  || [],
        tools:  prev.tools  || [],
        swarms: (prev.swarms || []).map((s: SwarmRun) => ({ ...s, active: false })),
        prevSessionAvailable: false,
      });
      localStorage.removeItem(PREV_SESSION_KEY);
    } catch { set({ prevSessionAvailable: false }); }
  },
  dismissLastSession: () => {
    try { localStorage.removeItem(PREV_SESSION_KEY); } catch { /* noop */ }
    set({ prevSessionAvailable: false });
  },
  barehandsOpen: false,
  barehandsUrl: "http://127.0.0.1:8794/stage.html",
  barehandsBusy: false,
  barehandsEmbed: false,
  setBarehandsOpen: (open, url, opts) =>
    set((st) => ({
      barehandsOpen: open,
      barehandsUrl: url || st.barehandsUrl,
      barehandsEmbed: open ? !!opts?.embed : false,
      barehandsBusy: false,
    })),
  setBarehandsBusy: (v) => set({ barehandsBusy: v }),
  gestureEnabled: false,
  setGestureEnabled: (v) => set({ gestureEnabled: v }),
  gestureStatus: "",
  setGestureStatus: (v) => set({ gestureStatus: v }),
  handsCamMode: "pip",
  setHandsCamMode: (m) => set({ handsCamMode: m }),
  handsShowCam: true,
  setHandsShowCam: (v) => set({ handsShowCam: v }),
  desktopControlEnabled: false,
  setDesktopControlEnabled: (v) => set({ desktopControlEnabled: v }),
  desktopControlMode: "hud",
  setDesktopControlMode: (m) => set({ desktopControlMode: m }),
  desktopOverlayEnabled: true,
  setDesktopOverlayEnabled: (v) => set({ desktopOverlayEnabled: v }),
  desktopVizMode: "skeleton",
  setDesktopVizMode: (m) => set({ desktopVizMode: m }),
  desktopPaused: false,
  setDesktopPaused: (v) => set({ desktopPaused: v }),
  desktopGesture: "",
  setDesktopGesture: (v) => set({ desktopGesture: v }),
  desktopCalibrating: false,
  setDesktopCalibrating: (v) => set({ desktopCalibrating: v }),
  backgroundMode: "orb",
  setBackgroundMode: (m) => set({ backgroundMode: m === "neural" ? "neural" : "orb" }),
  liveTranscript: "",
  setLiveTranscript: (v) => set({ liveTranscript: v }),
  openWorkspace: (tab) =>
    set((st) => {
      const id = (tab || "media") as DockableId;
      if (!isWorkspaceDock(id) && id !== "chat") return {};
      return {
        knownPanels: ensureKnown(st.knownPanels, id),
        dockedPanels: st.dockedPanels.filter((p) => p !== id),
        backgroundMode: "orb",
        activeView: id,
      };
    }),
  closePanel: (id) =>
    set((st) => {
      // Main tools cannot be dismissed — only docked.
      if (!isWorkspaceDock(id)) return {};
      return {
        dockedPanels: st.dockedPanels.filter((p) => p !== id),
        knownPanels: st.knownPanels.filter((p) => p !== id),
        dockHot: false,
      };
    }),
  theme: "dark",
  setTheme: (t) => {
    try {
      document.documentElement.dataset.theme = t;
      document.documentElement.classList.toggle("light", t === "light");
    } catch { /* ignore */ }
    set({ theme: t });
  },
  chatSearchQuery: "",
  setChatSearchQuery: (q) => set({ chatSearchQuery: q }),
}), {
  // Persist only durable, user-meaningful slices. Ephemeral runtime state
  // (orb, audio levels, mic flags, transient overlays, attachments) lives
  // in memory only so refresh starts clean.
  name: "jarvis.store.v1",
  version: 6,
  storage: createJSONStorage(() => localStorage),
  migrate: (persisted, version) => {
    const p = (persisted || {}) as Record<string, unknown>;
    // v2: dashboard defaults to chat-only (everything else docked).
    // v3: chat fused into Dialogue — force core tiles back into the dock.
    if (version < 3) {
      p.dockedPanels = [...DEFAULT_DOCKED];
    }
    // v4: Hands must be an explicit opt-in each session (no auto camera).
    if (version < 4) {
      p.gestureEnabled = false;
    }
    // v5: (legacy) agent workspace stage — superseded by v6 orb-only.
    if (version < 5) {
      p.theme = p.theme === "light" ? "light" : "dark";
    }
    // v6: always orb-centric; dock slots for tools.
    if (version < 6) {
      p.backgroundMode = "orb";
      p.knownPanels = [...ALWAYS_SLOTTED];
      // Chat + Health on canvas; Settings in the dock.
      p.dockedPanels = [...DEFAULT_DOCKED];
    }
    if (p.backgroundMode !== "orb" && p.backgroundMode !== "neural") {
      p.backgroundMode = "orb";
    }
    return p as typeof persisted;
  },
  partialize: (state) => ({
    chat:         state.chat,
    media:        state.media,
    tools:        state.tools,
    swarms:       state.swarms,
    voiceEnabled: state.voiceEnabled,
    bargeIn:      state.bargeIn,
    wakeEnabled:  state.wakeEnabled,
    dockedPanels: state.dockedPanels,
    knownPanels:  state.knownPanels,
    // Do NOT persist gestureEnabled — Hands stays off until the user enables it.
    handsCamMode: state.handsCamMode,
    handsShowCam: state.handsShowCam,
    // Persist preference flags only — never auto-enable injection on boot.
    desktopControlMode: state.desktopControlMode,
    desktopOverlayEnabled: state.desktopOverlayEnabled,
    desktopVizMode: state.desktopVizMode,
    backgroundMode: state.backgroundMode === "neural" ? "neural" : "orb",
    theme: state.theme,
  }),
  // After rehydrate, mark streaming chats as finalised (their stream never
  // resumes across a reload) and strip the lightbox/reader overlays.
  onRehydrateStorage: () => (state) => {
    if (!state) return;
    if (state.chat?.length) {
      state.chat = dedupeBootGreetings(state.chat.map((c) => ({ ...c, streaming: false })));
    }
    // Migrate legacy hiddenPanels → dockedPanels if needed.
    const anyState = state as typeof state & { hiddenPanels?: string[] };
    if ((!state.dockedPanels || state.dockedPanels.length === 0) && anyState.hiddenPanels?.length) {
      state.dockedPanels = [...anyState.hiddenPanels];
    }
    // Canvas v4: orb stage + tool dock; chat window on screen by default.
    try {
      if (localStorage.getItem("jarvis.canvas.v4") !== "1") {
        state.dockedPanels = [...DEFAULT_DOCKED];
        localStorage.setItem("jarvis.canvas.v4", "1");
      }
    } catch { /* ignore */ }
    if (!state.dockedPanels) state.dockedPanels = [...DEFAULT_DOCKED];
    const allowed = new Set<string>(DOCKABLE_IDS);
    state.dockedPanels = state.dockedPanels.filter((id) => allowed.has(id));
    for (const id of DEFAULT_DOCKED) {
      if (!state.dockedPanels.includes(id)) {
        state.dockedPanels = [...state.dockedPanels, id];
      }
    }
    if (!state.knownPanels?.length) {
      state.knownPanels = [...ALWAYS_SLOTTED];
    } else {
      state.knownPanels = state.knownPanels.filter((id) => allowed.has(id));
      for (const id of ALWAYS_SLOTTED) {
        if (!state.knownPanels.includes(id)) state.knownPanels = [...state.knownPanels, id];
      }
    }
    // Always orb-centric — migrate away from chat stage.
    state.backgroundMode = state.backgroundMode === "neural" ? "neural" : "orb";
    if (state.theme !== "light" && state.theme !== "dark") {
      state.theme = "dark";
    }
    try {
      document.documentElement.dataset.theme = state.theme;
      document.documentElement.classList.toggle("light", state.theme === "light");
    } catch { /* ignore */ }
    // Hands is always an explicit opt-in — never restore camera/tracking on boot.
    state.gestureEnabled = false;
    state.desktopControlEnabled = false;
    state.desktopPaused = false;
    // Cold launch (reboot / app relaunch) vs in-app reload. No alive marker ⇒
    // fresh process ⇒ don't auto-reopen the prior session; stash it for an
    // on-demand restore and start clean. A reload keeps the marker and the
    // session is left in place as before. Settings/prefs always persist.
    try {
      const alive = sessionStorage.getItem(SESSION_ALIVE_KEY);
      sessionStorage.setItem(SESSION_ALIVE_KEY, "1");
      if (!alive) {
        const hasSession =
          (state.chat?.length || 0) > 0 ||
          (state.media?.length || 0) > 0 ||
          (state.tools?.length || 0) > 0 ||
          (state.swarms?.length || 0) > 0;
        if (hasSession) {
          localStorage.setItem(PREV_SESSION_KEY, JSON.stringify({
            chat:   state.chat   || [],
            media:  state.media  || [],
            tools:  state.tools  || [],
            swarms: state.swarms || [],
          }));
          state.prevSessionAvailable = true;
        }
        state.chat = [];
        state.media = [];
        state.tools = [];
        state.swarms = [];
      }
    } catch { /* noop */ }
  },
}));
