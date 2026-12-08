/**
 * Hands-free dictation → focused OS text field.
 * Records with MediaRecorder, posts /api/stt, types via Electron inject worker.
 */
import { apiFetch } from "./session";
import { useStore } from "./store";
import { detectWake, stripWakeWord } from "./wakeWord";

const SILENCE_THRESHOLD = 0.035;
const SILENCE_TIMEOUT_MS = 900;
const MAX_RECORD_MS = 12_000;
const BASELINE_WINDOW_MS = 700;
const BASELINE_MULTIPLIER = 2.4;
const HALLUCINATION_RE =
  /\b(thank you for watching|subscribe|like and subscribe|please subscribe)\b/i;
const FILLER_RE = /^(uh+|um+|hmm+|mhm+|ah+|oh+|huh+|mm+|erm+)\.?$/i;
const FOLLOWUP_MS = 12_000;

export type DictationState = "asleep" | "awake" | "transcribing";

type Listener = (state: DictationState, status: string) => void;

class DictationController {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private isRecording = false;
  private silenceStart = 0;
  private recordingStart = 0;
  private baselineLvl = 0;
  private baselineSamples = 0;
  private baselineStartedAt = 0;
  private active = false;
  private transcribing = false;
  private listeners = new Set<Listener>();
  private state: DictationState = "asleep";
  private status = "";
  private awakeUntil = 0;

  onChange(cb: Listener): () => void {
    this.listeners.add(cb);
    cb(this.state, this.status);
    return () => this.listeners.delete(cb);
  }

  isActive() {
    return this.active;
  }

  getState() {
    return { state: this.state, status: this.status, active: this.active };
  }

  private publish(state: DictationState, status: string) {
    this.state = state;
    this.status = status;
    for (const cb of this.listeners) cb(state, status);
    if (state === "awake") useStore.getState().setOrb("listening");
    else if (state === "transcribing") useStore.getState().setOrb("thinking");
    else useStore.getState().setOrb("idle");
  }

  async toggle() {
    if (this.active) this.stop();
    else await this.start();
  }

  async start() {
    if (this.active) return;
    this.active = true;
    this.awakeUntil = 0;
    this.publish("asleep", "");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (e) {
      console.warn("[dictation] mic blocked", e);
      this.active = false;
      this.publish("asleep", "mic blocked");
      return;
    }

    this.audioCtx = new AudioContext();
    const src = this.audioCtx.createMediaStreamSource(this.stream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.4;
    src.connect(this.analyser);

    this.baselineLvl = 0;
    this.baselineSamples = 0;
    this.baselineStartedAt = Date.now();
    window.jarvis?.send?.("jarvis:float-blur");
    this.publish("asleep", "");

    const freq = new Uint8Array(this.analyser.frequencyBinCount);
    const tick = () => {
      if (!this.analyser || !this.active) return;
      this.analyser.getByteFrequencyData(freq);
      let sum = 0;
      for (let i = 0; i < freq.length; i++) sum += freq[i];
      const lvl = sum / freq.length / 255;
      useStore.getState().setAudioLevel(lvl);

      const elapsed = Date.now() - this.baselineStartedAt;
      if (elapsed < BASELINE_WINDOW_MS && !this.isRecording) {
        this.baselineSamples++;
        this.baselineLvl =
          (this.baselineLvl * (this.baselineSamples - 1) + lvl) / this.baselineSamples;
      }

      const thr = Math.max(SILENCE_THRESHOLD, this.baselineLvl * BASELINE_MULTIPLIER);
      if (lvl > thr) {
        this.silenceStart = 0;
        if (!this.isRecording && !this.transcribing) this.startRecording();
      } else if (this.isRecording) {
        if (!this.silenceStart) this.silenceStart = Date.now();
        else if (Date.now() - this.silenceStart > SILENCE_TIMEOUT_MS) this.stopRecording();
      }
      if (this.isRecording && Date.now() - this.recordingStart > MAX_RECORD_MS) {
        this.stopRecording();
      }
      if (
        this.state !== "asleep" &&
        !this.isRecording &&
        !this.transcribing &&
        Date.now() > this.awakeUntil
      ) {
        this.publish("asleep", "");
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    this.active = false;
    this.stopRecording();
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.audioCtx?.close().catch(() => undefined);
    this.audioCtx = null;
    this.analyser = null;
    this.awakeUntil = 0;
    useStore.getState().setAudioLevel(0);
    this.publish("asleep", "");
  }

  private startRecording() {
    if (!this.stream || this.isRecording) return;
    this.chunks = [];
    this.isRecording = true;
    this.recordingStart = Date.now();
    this.silenceStart = 0;
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : undefined;
    try {
      this.recorder = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    } catch (e) {
      console.warn("[dictation] MediaRecorder failed", e);
      this.isRecording = false;
      return;
    }
    this.recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.recorder.onstop = () => {
      const blob = new Blob(this.chunks, { type: this.recorder?.mimeType || "audio/webm" });
      this.chunks = [];
      this.recorder = null;
      if (blob.size > 800) void this.transcribe(blob);
    };
    this.recorder.start(100);
  }

  private stopRecording() {
    if (!this.isRecording || !this.recorder) return;
    this.isRecording = false;
    try {
      if (this.recorder.state === "recording") this.recorder.stop();
    } catch {
      /* noop */
    }
  }

  private async transcribe(blob: Blob) {
    if (this.transcribing) return;
    this.transcribing = true;
    const wasAwake = Date.now() < this.awakeUntil;
    if (wasAwake) this.publish("transcribing", "");
    try {
      const form = new FormData();
      form.append("audio", blob, "speech.webm");
      const resp = await apiFetch("/api/stt", { method: "POST", body: form });
      const result = (await resp.json()) as { text?: string };
      const text = (result.text || "").trim();
      if (!this.active) return;
      if (!text || HALLUCINATION_RE.test(text) || FILLER_RE.test(text)) {
        this.publish(wasAwake && Date.now() < this.awakeUntil ? "awake" : "asleep", "");
        return;
      }
      const wake = detectWake(text);
      if (!wasAwake && !wake) {
        this.publish("asleep", "");
        return;
      }
      const command = stripWakeWord(text);
      this.awakeUntil = Date.now() + FOLLOWUP_MS;
      window.jarvis?.send?.("jarvis:float-blur");
      if (command) window.jarvis?.send?.("jarvis:type-text", { text: command + " " });
      this.publish("awake", "");
    } catch (e) {
      console.error("[dictation] STT failed", e);
      if (this.active) this.publish(Date.now() < this.awakeUntil ? "awake" : "asleep", "");
    } finally {
      this.transcribing = false;
    }
  }
}

export const dictation = new DictationController();
