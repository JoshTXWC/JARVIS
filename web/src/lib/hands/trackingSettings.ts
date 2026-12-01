/**
 * Tracking & Precision settings — presets, persistence helpers, defaults.
 */
import type { CalibrationRect } from "./coords";
import { DEFAULT_CALIBRATION } from "./coords";
import type { OneEuroParams } from "./oneEuro";
import {
  DEFAULT_VIZ_EURO,
  PRESET_BALANCED_EURO,
  PRESET_FAST_EURO,
  PRESET_PRECISION_EURO,
} from "./oneEuro";

export type TrackingPreset = "fast" | "balanced" | "precision";

export type TrackingQualitySettings = {
  cameraDeviceId: string;
  /** Ideal capture width. */
  captureWidth: number;
  /** Ideal capture height. */
  captureHeight: number;
  /** Ideal FPS request (actual may differ). */
  captureFps: number;
  primaryHand: "right" | "left";
  calibration: CalibrationRect;
  /** Independent sensitivity multipliers on control UV. */
  sensX: number;
  sensY: number;
  /** Soft edge compression 0–1. */
  edgeCompress: number;
  /** One Euro params for OS cursor. */
  cursorFilter: OneEuroParams;
  /** One Euro params for HUD/skeleton viz (lighter). */
  vizFilter: OneEuroParams;
  /** Pinch distance as fraction of hand size (wrist→middle MCP). */
  pinchActivate: number;
  pinchRelease: number;
  pinchApproach: number;
  /** Hold ms before drag can arm (legacy pinch-drag; HUD uses fist). */
  dragArmMs: number;
  /** Anchor movement (desktop px) required to start drag. */
  dragMovePx: number;
  /** Point-pose hold (ms) before a click fires. */
  pointClickMs: number;
  /** Cooldown after a point-click before another can arm. */
  pointClickCooldownMs: number;
  confidenceMin: number;
  /** Reject landmark tip jumps above this (control UV units). */
  maxUvJump: number;
  /** Show tracking quality overlays. */
  showQualityViz: boolean;
  /** Show performance diagnostics panel. */
  showDiagnostics: boolean;
  preset: TrackingPreset;
  /** Monitor target: virtual desktop, primary, or specific display id. */
  monitorPolicy: "virtual" | "primary" | "display";
  monitorDisplayId: number | null;
};

export const DEFAULT_TRACKING: TrackingQualitySettings = {
  cameraDeviceId: "",
  captureWidth: 1280,
  captureHeight: 720,
  captureFps: 60,
  primaryHand: "right",
  calibration: { ...DEFAULT_CALIBRATION },
  sensX: 0.92,
  sensY: 0.92,
  edgeCompress: 0,
  cursorFilter: { ...PRESET_BALANCED_EURO },
  vizFilter: { ...DEFAULT_VIZ_EURO },
  pinchActivate: 0.28,
  pinchRelease: 0.36,
  pinchApproach: 0.55,
  dragArmMs: 400,
  dragMovePx: 28,
  pointClickMs: 1000,
  pointClickCooldownMs: 700,
  confidenceMin: 0.45,
  maxUvJump: 0.22,
  showQualityViz: false,
  showDiagnostics: false,
  preset: "balanced",
  monitorPolicy: "virtual",
  monitorDisplayId: null,
};

export function applyPreset(
  base: TrackingQualitySettings,
  preset: TrackingPreset,
): TrackingQualitySettings {
  const next = { ...base, preset };
  if (preset === "fast") {
    next.cursorFilter = { ...PRESET_FAST_EURO };
    next.vizFilter = {
      minCutoff: 2.2,
      beta: 0.055,
      dCutoff: 1.2,
      deadZone: 0.6,
      maxJump: 220,
    };
    next.sensX = 1;
    next.sensY = 1;
    next.edgeCompress = 0.08;
    next.dragArmMs = 320;
    next.dragMovePx = 34;
  } else if (preset === "precision") {
    next.cursorFilter = { ...PRESET_PRECISION_EURO };
    next.vizFilter = {
      minCutoff: 1.2,
      beta: 0.025,
      dCutoff: 1.0,
      deadZone: 1.2,
      maxJump: 140,
    };
    next.sensX = 0.85;
    next.sensY = 0.85;
    next.edgeCompress = 0;
    next.dragArmMs = 480;
    next.dragMovePx = 22;
    next.pinchActivate = 0.26;
    next.pinchRelease = 0.34;
  } else {
    next.cursorFilter = { ...PRESET_BALANCED_EURO };
    next.vizFilter = { ...DEFAULT_VIZ_EURO };
    next.sensX = 0.92;
    next.sensY = 0.92;
    next.edgeCompress = 0;
    next.dragArmMs = 400;
    next.dragMovePx = 28;
    next.pinchActivate = 0.28;
    next.pinchRelease = 0.36;
  }
  return next;
}

const LS_KEY = "jarvis.hands.tracking.v2";

function isLegacyCalibration(c: Partial<CalibrationRect> | undefined): boolean {
  if (!c) return true;
  // Prior default inset that made the cursor feel hot + off-tip.
  return (
    Math.abs((c.x0 ?? 0) - 0.12) < 1e-6 &&
    Math.abs((c.y0 ?? 0) - 0.08) < 1e-6 &&
    Math.abs((c.x1 ?? 1) - 0.88) < 1e-6 &&
    Math.abs((c.y1 ?? 1) - 0.92) < 1e-6
  );
}

export function loadTrackingSettings(): TrackingQualitySettings {
  try {
    const raw =
      localStorage.getItem(LS_KEY) || localStorage.getItem("jarvis.hands.tracking.v1");
    if (!raw) return { ...DEFAULT_TRACKING, calibration: { ...DEFAULT_CALIBRATION } };
    const parsed = JSON.parse(raw) as Partial<TrackingQualitySettings>;
    // Migrate prior default (2s) → 1s; no UI ever exposed a custom 2000 value.
    const pointClickMs =
      parsed.pointClickMs === 2000 || parsed.pointClickMs == null
        ? DEFAULT_TRACKING.pointClickMs
        : parsed.pointClickMs;
    const calibration = isLegacyCalibration(parsed.calibration)
      ? { ...DEFAULT_CALIBRATION }
      : { ...DEFAULT_CALIBRATION, ...(parsed.calibration || {}) };
    // Refresh filter defaults when persisted deadZone was the old sub-pixel value.
    const oldDead =
      parsed.cursorFilter?.deadZone != null && parsed.cursorFilter.deadZone < 1;
    const cursorFilter = oldDead
      ? { ...DEFAULT_TRACKING.cursorFilter }
      : {
          ...DEFAULT_TRACKING.cursorFilter,
          ...(parsed.cursorFilter || {}),
        };
    const vizFilter = oldDead
      ? { ...DEFAULT_TRACKING.vizFilter }
      : { ...DEFAULT_TRACKING.vizFilter, ...(parsed.vizFilter || {}) };
    const edgeCompress =
      parsed.edgeCompress == null || parsed.edgeCompress >= 0.2
        ? DEFAULT_TRACKING.edgeCompress
        : parsed.edgeCompress;
    const sensX =
      parsed.sensX == null || parsed.sensX >= 0.99
        ? DEFAULT_TRACKING.sensX
        : parsed.sensX;
    const sensY =
      parsed.sensY == null || parsed.sensY >= 0.99
        ? DEFAULT_TRACKING.sensY
        : parsed.sensY;
    return {
      ...DEFAULT_TRACKING,
      ...parsed,
      pointClickMs,
      calibration,
      cursorFilter,
      vizFilter,
      edgeCompress,
      sensX,
      sensY,
    };
  } catch {
    return { ...DEFAULT_TRACKING, calibration: { ...DEFAULT_CALIBRATION } };
  }
}

export function saveTrackingSettings(s: TrackingQualitySettings) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(s));
  } catch {
    /* quota / private mode */
  }
}

export type CalibrationProfile = {
  id: string;
  name: string;
  updatedAt: number;
  cameraDeviceId: string;
  captureWidth: number;
  captureHeight: number;
  displayId: number | null;
  calibration: CalibrationRect;
  sensX: number;
  sensY: number;
  edgeCompress: number;
  /** Optional affine samples (control UV → desktop UV). */
  affineSamples?: Array<{ src: { x: number; y: number }; dst: { x: number; y: number } }>;
  residualRms?: number;
};

const CAL_KEY = "jarvis.hands.calibrationProfiles.v1";

export function loadCalibrationProfiles(): CalibrationProfile[] {
  try {
    const raw = localStorage.getItem(CAL_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveCalibrationProfile(profile: CalibrationProfile) {
  const all = loadCalibrationProfiles().filter((p) => p.id !== profile.id);
  all.unshift(profile);
  try {
    localStorage.setItem(CAL_KEY, JSON.stringify(all.slice(0, 12)));
  } catch {
    /* noop */
  }
}

export function deleteCalibrationProfile(id: string) {
  const all = loadCalibrationProfiles().filter((p) => p.id !== id);
  try {
    localStorage.setItem(CAL_KEY, JSON.stringify(all));
  } catch {
    /* noop */
  }
}
