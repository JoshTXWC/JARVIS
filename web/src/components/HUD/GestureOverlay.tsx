/**
 * Unified Hands — single MediaPipe tracker.
 * Webcam = darkened full-bleed background under the HUD.
 * One circle per hand + landmark nodes.
 * Pinch=click · fist=drag · two hands=scale.
 *
 * Coordinate spaces are separated:
 *   camera → preview (HUD skeleton) via cameraToPreview
 *   camera → control → desktop via PrecisionController
 */
import { useEffect, useRef } from "react";
import {
  getDesktopLayout,
  packLandmarks,
  publishHandsFrame,
  requestDesktopOverlay,
  sendDesktopInput,
  setDesktopInjectArmed,
  setBarehandsPaused,
  type DesktopLayout,
} from "../../lib/hands/desktopBridge";
import { cameraToPreview, edgeProximity } from "../../lib/hands/coords";
import { handsDiagnostics } from "../../lib/hands/diagnostics";
import { HandIdentityTracker } from "../../lib/hands/handIdentity";
import {
  createHandLandmarker,
  FrameScheduler,
  openCamera,
} from "../../lib/hands/handsPipeline";
import { OneEuroFilter2D } from "../../lib/hands/oneEuro";
import {
  normalizedPinch,
  PrecisionController,
} from "../../lib/hands/precisionControl";
import {
  loadTrackingSettings,
  type TrackingQualitySettings,
} from "../../lib/hands/trackingSettings";
import { useStore } from "../../lib/store";
import type { HandsFrame } from "../../lib/hands/types";

/** Backup tick while the HUD is occluded — Chromium can still starve RAF. */
const HIDDEN_DETECT_MS = 33;
const STATUS_MS = 500;
const DIAG_EMIT_MS = 250;

const CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

type Pt = { x: number; y: number };

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isFingerFolded(
  landmarks: Array<{ x: number; y: number; z: number }>,
  tipIdx: number,
  mcpIdx: number,
): boolean {
  const tip = landmarks[tipIdx];
  const mcp = landmarks[mcpIdx];
  const wrist = landmarks[0];
  return dist(tip, wrist) < dist(mcp, wrist);
}

function handLabel(
  landmarks: Array<{ x: number; y: number; z: number }>,
  pinchActivate = 0.2,
): "pinch" | "fist" | "open" {
  // Match desktop click: require a real tip pinch, not a casual point.
  if (landmarks.length >= 21) {
    const size = Math.max(
      1e-4,
      Math.hypot(landmarks[0].x - landmarks[9].x, landmarks[0].y - landmarks[9].y),
    );
    const tipDist =
      Math.hypot(landmarks[8].x - landmarks[4].x, landmarks[8].y - landmarks[4].y) / size;
    const thumbToMcp =
      Math.hypot(landmarks[4].x - landmarks[5].x, landmarks[4].y - landmarks[5].y) / size;
    if (tipDist <= pinchActivate && tipDist <= thumbToMcp * 0.98) {
      return "pinch";
    }
  }
  const fist =
    isFingerFolded(landmarks, 8, 5) &&
    isFingerFolded(landmarks, 12, 9) &&
    isFingerFolded(landmarks, 16, 13) &&
    isFingerFolded(landmarks, 20, 17);
  return fist ? "fist" : "open";
}

function drawHandNodes(
  ctx: CanvasRenderingContext2D,
  landmarks: Array<{ x: number; y: number; z: number }>,
  videoW: number,
  videoH: number,
  sw: number,
  sh: number,
  quality: number,
) {
  const pts = landmarks.map((p) =>
    cameraToPreview(p.x, p.y, videoW, videoH, sw, sh, true),
  );
  const edgeFade = 0.35 + quality * 0.65;
  ctx.strokeStyle = `rgba(34,211,238,${0.55 * edgeFade})`;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  for (const [a, b] of CONNECTIONS) {
    const A = pts[a];
    const B = pts[b];
    if (!A || !B) continue;
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
  }
  for (let i = 0; i < pts.length; i++) {
    const M = pts[i];
    const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    ctx.beginPath();
    ctx.fillStyle = tip
      ? `rgba(224,242,254,${0.95 * edgeFade})`
      : `rgba(125,211,252,${0.9 * edgeFade})`;
    ctx.arc(M.x, M.y, tip ? 4.5 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

export default function GestureOverlay({ headless = false }: { headless?: boolean }) {
  const enabled = useStore((s) => (s.gestureEnabled || s.desktopCalibrating) && !s.barehandsOpen);
  const showCam = useStore((s) => s.handsShowCam);
  const setHandsShowCam = useStore((s) => s.setHandsShowCam);
  const setGestureStatus = useStore((s) => s.setGestureStatus);
  const desktopControlEnabled = useStore((s) => s.desktopControlEnabled);
  const desktopControlMode = useStore((s) => s.desktopControlMode);
  const desktopOverlayEnabled = useStore((s) => s.desktopOverlayEnabled);
  const desktopPaused = useStore((s) => s.desktopPaused);
  const desktopCalibrating = useStore((s) => s.desktopCalibrating);
  const desktopVizMode = useStore((s) => s.desktopVizMode);
  const desktopSupported = !!window.jarvis?.desktopSupported;
  const setDesktopGesture = useStore((s) => s.setDesktopGesture);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cloudRef = useRef<HTMLCanvasElement>(null);
  const circleRefs = useRef<[HTMLDivElement | null, HTMLDivElement | null]>([null, null]);
  const landmarkerRef = useRef<any>(null);
  const schedulerRef = useRef<FrameScheduler | null>(null);
  const processFrameRef = useRef<((now: number) => void) | null>(null);
  const hiddenTimerRef = useRef(0);
  const lastStatusRef = useRef(0);
  const lastDiagRef = useRef(0);
  const lastPinchRef = useRef([false, false]);
  const dragIdRef = useRef<string | null>(null);
  const lastCursorRef = useRef<Pt>({ x: 0, y: 0 });
  /** Last open index-tip per hand — HUD cursor freezes here during pinch. */
  const openTipRef = useRef<[Pt | null, Pt | null]>([null, null]);
  const vizFiltersRef = useRef<[OneEuroFilter2D, OneEuroFilter2D]>([
    new OneEuroFilter2D(),
    new OneEuroFilter2D(),
  ]);
  const scaleIdRef = useRef<string | null>(null);
  const scaleBaseDistRef = useRef(0);
  const scaleBaseBoxRef = useRef<{ w: number; h: number } | null>(null);
  const precisionRef = useRef(new PrecisionController());
  const identityRef = useRef(new HandIdentityTracker());
  const trackingRef = useRef<TrackingQualitySettings>(loadTrackingSettings());
  const layoutRef = useRef<DesktopLayout | null>(null);
  const desktopInjectRef = useRef(false);
  const desktopControlEnabledRef = useRef(desktopControlEnabled);
  const desktopOverlayEnabledRef = useRef(desktopOverlayEnabled);
  const desktopModeRef = useRef(desktopControlMode);
  const desktopPausedRef = useRef(desktopPaused || desktopCalibrating);
  desktopControlEnabledRef.current = desktopControlEnabled;
  desktopOverlayEnabledRef.current = desktopOverlayEnabled;
  desktopModeRef.current = desktopControlMode;
  desktopPausedRef.current = desktopPaused || desktopCalibrating;
  desktopInjectRef.current = desktopCalibrating ||
    (desktopControlEnabled && desktopControlMode !== "hud");

  useEffect(() => {
    if (!enabled) {
      stop();
      setGestureStatus("");
      requestDesktopOverlay(false);
      window.jarvis?.send?.("jarvis:hands-active", false);
      try {
        delete document.body.dataset.jarvisHands;
      } catch { /* noop */ }
      return;
    }
    try {
      document.body.dataset.jarvisHands = "1";
    } catch { /* noop */ }
    window.jarvis?.send?.("jarvis:hands-active", true);

    let cancelled = false;
    const scheduler = new FrameScheduler();
    schedulerRef.current = scheduler;

    const onTrackingSettings = (e: Event) => {
      const detail = (e as CustomEvent).detail as TrackingQualitySettings | undefined;
      if (!detail) return;
      const prior = trackingRef.current;
      if (prior.monitorPolicy !== detail.monitorPolicy || prior.monitorDisplayId !== detail.monitorDisplayId ||
          prior.primaryHand !== detail.primaryHand) {
        for (const op of precisionRef.current.reset()) sendDesktopInput(op);
        identityRef.current.reset();
      }
      trackingRef.current = detail;
      precisionRef.current.configure(detail);
      window.jarvis?.send("jarvis:desktop-overlay-meta", { menu_enabled: detail.palmMenuHoldMs > 0 });
      vizFiltersRef.current[0].setParams(detail.vizFilter);
      vizFiltersRef.current[1].setParams(detail.vizFilter);
    };
    window.addEventListener("jarvis:tracking-settings", onTrackingSettings);

    const boot = async () => {
      try {
        setGestureStatus("hands loading…");
        const tracking = loadTrackingSettings();
        trackingRef.current = tracking;
        precisionRef.current.configure(tracking);
        vizFiltersRef.current[0].setParams(tracking.vizFilter);
        vizFiltersRef.current[1].setParams(tracking.vizFilter);

        const { landmarker, delegate } = await createHandLandmarker({
          confidence: tracking.confidenceMin,
        });
        if (cancelled) {
          landmarker.close?.();
          return;
        }
        landmarkerRef.current = landmarker;

        const stream = await openCamera({
          deviceId: tracking.cameraDeviceId || undefined,
          width: tracking.captureWidth,
          height: tracking.captureHeight,
          fps: tracking.captureFps,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const track = stream.getVideoTracks()[0];
        const settings = track?.getSettings?.() || {};
        handsDiagnostics.setMeta({
          delegate,
          resolution: `${settings.width || tracking.captureWidth}×${settings.height || tracking.captureHeight}`,
          cameraLabel: track?.label || "camera",
        });

        setGestureStatus("Hand tracking active");
        let lastVideoTime = -1;

        const processFrame = (now: number) => {
          const videoEl = videoRef.current;
          const cloud = cloudRef.current;
          const lm = landmarkerRef.current;
          if (!videoEl || !lm || videoEl.readyState < 2 || track?.muted ||
              track?.readyState !== "live" || videoEl.currentTime === lastVideoTime) return;
          lastVideoTime = videoEl.currentTime;

          handsDiagnostics.markCameraFrame(now);

          const videoW = videoEl.videoWidth || 1280;
          const videoH = videoEl.videoHeight || 720;
          const sw = window.innerWidth;
          const sh = window.innerHeight;

          if (cloud) {
            if (cloud.width !== sw || cloud.height !== sh) {
              cloud.width = sw;
              cloud.height = sh;
            }
          }

          const t0 = performance.now();
          let result: any;
          try {
            result = lm.detectForVideo(videoEl, now);
          } catch {
            handsDiagnostics.markDropped();
            return;
          }
          const t1 = performance.now();

          const hands = (result?.landmarks || []) as Array<
            Array<{ x: number; y: number; z: number }>
          >;
          const handednessLabels: string[] = (result?.handednesses || []).map(
            (h: any) => h?.[0]?.categoryName || h?.[0]?.displayName || "",
          );
          const scores: number[] = (result?.handednesses || []).map(
            (h: any) => h?.[0]?.score ?? 1,
          );

          const slots = identityRef.current.update(
            hands,
            handednessLabels,
            scores,
            trackingRef.current.primaryHand,
          );
          if (slots.remapped) {
            for (const op of precisionRef.current.reset()) sendDesktopInput(op);
          }

          const orderedHands: typeof hands = [];
          if (slots.dominant) orderedHands.push(slots.dominant.landmarks as any);
          if (slots.secondary) orderedHands.push(slots.secondary.landmarks as any);

          const qualities = orderedHands.map((h) => {
            const tip8 = h[8];
            return 1 - edgeProximity(tip8.x, tip8.y, 0.1);
          });

          const cctx = cloud?.getContext("2d", { alpha: true });
          if (cctx && cloud) {
            cctx.clearRect(0, 0, cloud.width, cloud.height);
            for (let i = 0; i < orderedHands.length; i++) {
              drawHandNodes(
                cctx,
                orderedHands[i],
                videoW,
                videoH,
                sw,
                sh,
                qualities[i] ?? 1,
              );
            }
          }

          const primary: {
            mode: "pinch" | "fist" | "open";
            tip: Pt;
          }[] = [];
          const tracking = trackingRef.current;

          for (let i = 0; i < Math.min(2, orderedHands.length); i++) {
            const landmarks = orderedHands[i];
            const mode = handLabel(landmarks, tracking.pinchActivate);
            const raw = cameraToPreview(
              landmarks[8].x,
              landmarks[8].y,
              videoW,
              videoH,
              sw,
              sh,
              true,
            );
            // Separate viz filter — does not drive desktop cursor.
            const liveTip = vizFiltersRef.current[i].filter(raw.x, raw.y, now);
            const pinchNorm =
              landmarks.length >= 21 ? normalizedPinch(landmarks) : 1;
            const closing = pinchNorm <= tracking.pinchApproach;

            // Cursor stays on index tip while open; freeze at that tip for pinch/click.
            let tip = liveTip;
            if (mode === "fist") {
              openTipRef.current[i] = { x: liveTip.x, y: liveTip.y };
              tip = liveTip;
            } else if (closing || mode === "pinch") {
              tip = openTipRef.current[i] ?? liveTip;
              if (!openTipRef.current[i]) {
                openTipRef.current[i] = { x: tip.x, y: tip.y };
              }
            } else {
              openTipRef.current[i] = { x: liveTip.x, y: liveTip.y };
              tip = liveTip;
            }

            primary.push({ mode, tip });
            paintCircle(i, tip, mode);
          }
          for (let i = orderedHands.length; i < 2; i++) {
            vizFiltersRef.current[i].reset();
            openTipRef.current[i] = null;
            paintCircle(i, null, null);
          }

          const layout = layoutRef.current;
          const controlArmed = desktopSupported && layout &&
            desktopControlEnabledRef.current && !desktopPausedRef.current &&
            desktopModeRef.current !== "hud";
          let controlPose: string | null = null;
          let controlCursor: HandsFrame["cursor"] = null;
          let controlMenu: HandsFrame["menu"] = null;

          let cursorForDiag: Pt | undefined;
          if (controlArmed) {
            const selected = tracking.monitorPolicy === "virtual" ? undefined :
              layout.displays.find((display) => display.id === (
                tracking.monitorPolicy === "display" ? tracking.monitorDisplayId : layout.primaryId
              )) ?? layout.displays.find((display) => display.id === layout.primaryId);
            const output = precisionRef.current.frame(
              slots.dominant?.landmarks ?? null,
              {
                area: selected ?? layout.bounds,
                overlay: layout.bounds,
                displays: selected ? [selected] : layout.displays,
              },
              now,
              videoW,
              videoH,
              desktopOverlayEnabledRef.current,
              slots.secondary?.landmarks ?? null,
            );
            sendDesktopInput(output.ops);
            if (output.pause) setBarehandsPaused(true);
            controlPose = output.pose;
            controlCursor = output.viz;
            controlMenu = output.menu && {
              ...output.menu,
              bounds: {
                ...output.menu.bounds,
                x: output.menu.bounds.x - layout.bounds.x,
                y: output.menu.bounds.y - layout.bounds.y,
              },
            };
            cursorForDiag = output.cursor ?? undefined;
            setDesktopGesture(output.pose);
          } else if (primary[0]) {
            setDesktopGesture(primary[0].mode);
          } else {
            setDesktopGesture(hands.length ? "track" : "seeking");
          }

          const avgQ =
            qualities.length > 0
              ? qualities.reduce((a, b) => a + b, 0) / qualities.length
              : 0;
          handsDiagnostics.markInference(t0, t1, avgQ, cursorForDiag);

          if (now - lastDiagRef.current >= DIAG_EMIT_MS) {
            lastDiagRef.current = now;
            window.dispatchEvent(
              new CustomEvent("jarvis:hands-diagnostics", {
                detail: handsDiagnostics.snapshot(),
              }),
            );
          }

          const framePayload = {
            t: now,
            hands: packLandmarks(orderedHands),
            lost: orderedHands.length === 0,
            poses: controlPose
              ? [controlPose, ...primary.slice(1).map((p) => p.mode)]
              : primary.map((p) => p.mode),
            cursor: controlCursor,
            menu: controlMenu,
            videoW,
            videoH,
            dominantIndex: 0,
            qualities,
          };
          publishHandsFrame(framePayload, {
            overlay: true,
            inject: !window.jarvis && desktopControlEnabledRef.current && !desktopPausedRef.current,
          });
          // Local event for calibration wizard (camera-space landmarks).
          window.dispatchEvent(
            new CustomEvent("jarvis:hands-frame-local", { detail: framePayload }),
          );

          if (primary[0]) {
            window.dispatchEvent(
              new CustomEvent("jarvis:hands-pointer", {
                detail: {
                  x: primary[0].tip.x,
                  y: primary[0].tip.y,
                  mode: primary[0].mode,
                  pinch: primary[0].mode === "pinch",
                  pinch2: primary[1]?.mode === "pinch",
                  fist: primary[0].mode === "fist",
                  hands: primary.length,
                  x2: primary[1]?.tip.x,
                  y2: primary[1]?.tip.y,
                },
              }),
            );
          } else {
            window.dispatchEvent(
              new CustomEvent("jarvis:hands-pointer", {
                detail: {
                  x: -1, y: -1, mode: null, pinch: false, pinch2: false, fist: false, hands: 0,
                },
              }),
            );
          }

          // —— HUD-only DOM gestures when not injecting OS input ——
          if (desktopInjectRef.current) {
            lastPinchRef.current[0] = primary[0]?.mode === "pinch";
            if (dragIdRef.current) {
              window.dispatchEvent(
                new CustomEvent("jarvis:gesture-release", {
                  detail: { id: dragIdRef.current, x: -1, y: -1 },
                }),
              );
              dragIdRef.current = null;
            }
            if (scaleIdRef.current) {
              window.dispatchEvent(
                new CustomEvent("jarvis:gesture-release", {
                  detail: { id: scaleIdRef.current },
                }),
              );
              scaleIdRef.current = null;
            }
          } else if (primary[0]) {
            const { tip, mode } = primary[0];
            const pinchNow = mode === "pinch";
            if (pinchNow && !lastPinchRef.current[0] && !dragIdRef.current) {
              const st = useStore.getState();
              const dockLocked =
                st.dockHot || Date.now() < st.dockDropLockUntil;
              const el = document.elementFromPoint(tip.x, tip.y) as HTMLElement | null;
              const overDock = !!el?.closest("#jarvis-icon-dock");
              if (!(dockLocked && overDock)) {
                const clickable = el?.closest(
                  "button, a, input, [role='button'], [data-floating-id], [data-reticle]",
                ) as HTMLElement | null;
                if (!(overDock && dockLocked) && clickable && typeof clickable.click === "function") {
                  if (!(clickable.closest("#jarvis-icon-dock") && dockLocked)) {
                    clickable.click();
                  }
                } else if (el && typeof (el as any).click === "function" && !overDock) {
                  (el as any).click();
                }
                window.dispatchEvent(
                  new CustomEvent("jarvis:hands-click", {
                    detail: { x: tip.x, y: tip.y },
                  }),
                );
              }
            }
            lastPinchRef.current[0] = pinchNow;

            if (mode === "fist" && primary.length < 2) {
              if (!dragIdRef.current) {
                const hit = document
                  .elementFromPoint(tip.x, tip.y)
                  ?.closest("[data-floating-id]") as HTMLElement | null;
                const id = hit?.getAttribute("data-floating-id");
                if (id) {
                  dragIdRef.current = id;
                  lastCursorRef.current = tip;
                  window.dispatchEvent(
                    new CustomEvent("jarvis:gesture-grab", { detail: { id } }),
                  );
                }
              } else {
                const dx = tip.x - lastCursorRef.current.x;
                const dy = tip.y - lastCursorRef.current.y;
                if (Math.abs(dx) > 0.15 || Math.abs(dy) > 0.15) {
                  window.dispatchEvent(
                    new CustomEvent("jarvis:gesture-move", {
                      detail: {
                        id: dragIdRef.current,
                        dx,
                        dy,
                        x: tip.x,
                        y: tip.y,
                      },
                    }),
                  );
                  lastCursorRef.current = tip;
                }
              }
            } else if (dragIdRef.current && primary.length < 2) {
              window.dispatchEvent(
                new CustomEvent("jarvis:gesture-release", {
                  detail: {
                    id: dragIdRef.current,
                    x: tip.x,
                    y: tip.y,
                  },
                }),
              );
              dragIdRef.current = null;
            }
          } else {
            lastPinchRef.current[0] = false;
            vizFiltersRef.current[0].reset();
            if (dragIdRef.current) {
              window.dispatchEvent(
                new CustomEvent("jarvis:gesture-release", {
                  detail: { id: dragIdRef.current, x: -1, y: -1 },
                }),
              );
              dragIdRef.current = null;
            }
          }

          if (!desktopInjectRef.current) {
            if (primary.length >= 2) {
              if (dragIdRef.current) {
                window.dispatchEvent(
                  new CustomEvent("jarvis:gesture-release", {
                    detail: {
                      id: dragIdRef.current,
                      x: primary[0].tip.x,
                      y: primary[0].tip.y,
                    },
                  }),
                );
                dragIdRef.current = null;
              }
              const d = dist(primary[0].tip, primary[1].tip);
              if (!scaleIdRef.current) {
                const mid = {
                  x: (primary[0].tip.x + primary[1].tip.x) / 2,
                  y: (primary[0].tip.y + primary[1].tip.y) / 2,
                };
                const hit = document
                  .elementFromPoint(mid.x, mid.y)
                  ?.closest("[data-floating-id]") as HTMLElement | null;
                const id = hit?.getAttribute("data-floating-id");
                if (id && d > 40) {
                  scaleIdRef.current = id;
                  scaleBaseDistRef.current = d;
                  const rect = hit!.getBoundingClientRect();
                  scaleBaseBoxRef.current = { w: rect.width, h: rect.height };
                }
              } else if (scaleBaseDistRef.current > 1 && scaleBaseBoxRef.current) {
                const factor = Math.max(
                  0.55,
                  Math.min(2.4, d / scaleBaseDistRef.current),
                );
                window.dispatchEvent(
                  new CustomEvent("jarvis:gesture-scale", {
                    detail: {
                      id: scaleIdRef.current,
                      factor,
                      baseW: scaleBaseBoxRef.current.w,
                      baseH: scaleBaseBoxRef.current.h,
                    },
                  }),
                );
              }
            } else if (scaleIdRef.current) {
              window.dispatchEvent(
                new CustomEvent("jarvis:gesture-release", {
                  detail: { id: scaleIdRef.current },
                }),
              );
              scaleIdRef.current = null;
              scaleBaseDistRef.current = 0;
              scaleBaseBoxRef.current = null;
            }
          }

          if (now - lastStatusRef.current > STATUS_MS) {
            lastStatusRef.current = now;
            setGestureStatus(primary.length ? "Hand tracking active" : "Show your hand to the camera");
          }
        };

        processFrameRef.current = processFrame;
        if (!document.hidden) scheduler.start(video, (now) => processFrame(now));
      } catch (error) {
        if (cancelled) return;
        console.error("[hands]", error);
        stop();
        setGestureStatus(error instanceof Error ? error.message : "Could not start hand tracking");
      }
    };

    const paintCircle = (
      idx: number,
      pos: Pt | null,
      mode: "pinch" | "fist" | "open" | null,
    ) => {
      const el = circleRefs.current[idx];
      if (!el) return;
      if (!pos || !mode) {
        el.style.opacity = "0";
        return;
      }
      el.style.opacity = "1";
      const scale = mode === "pinch" ? 1.2 : 1;
      el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%) scale(${scale})`;
      el.dataset.mode = mode;
    };

    // When the HUD is occluded, rVFC may stall — pause scheduler, use interval only.
    const onVis = () => {
      const video = videoRef.current;
      if (document.hidden) {
        schedulerRef.current?.stop();
        if (!hiddenTimerRef.current) {
          hiddenTimerRef.current = window.setInterval(() => {
            processFrameRef.current?.(performance.now());
          }, HIDDEN_DETECT_MS);
        }
      } else {
        if (hiddenTimerRef.current) {
          window.clearInterval(hiddenTimerRef.current);
          hiddenTimerRef.current = 0;
        }
        if (video && processFrameRef.current) {
          const sched = new FrameScheduler();
          schedulerRef.current = sched;
          sched.start(video, (now) => processFrameRef.current?.(now));
        }
      }
    };
    document.addEventListener("visibilitychange", onVis);
    onVis();

    void boot();
    return () => {
      cancelled = true;
      window.removeEventListener("jarvis:tracking-settings", onTrackingSettings);
      document.removeEventListener("visibilitychange", onVis);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    const want = desktopSupported && enabled && desktopOverlayEnabled && desktopControlEnabled &&
      desktopControlMode !== "hud";
    if (want) {
      requestDesktopOverlay(true);
      window.jarvis?.send?.("jarvis:desktop-overlay-meta", {
        mode: desktopControlEnabled ? desktopControlMode : "hud",
        viz_mode: desktopVizMode,
        paused: desktopPaused || desktopCalibrating,
        menu_enabled: trackingRef.current.palmMenuHoldMs > 0,
      });
    } else {
      requestDesktopOverlay(false);
    }
  }, [
    desktopSupported,
    enabled,
    desktopControlEnabled,
    desktopOverlayEnabled,
    desktopControlMode,
    desktopPaused,
    desktopCalibrating,
    desktopVizMode,
  ]);

  useEffect(() => {
    const armed = desktopSupported && enabled && desktopControlEnabled &&
      desktopControlMode !== "hud" && !desktopPaused && !desktopCalibrating;
    if (!armed) return;

    let active = true;
    let layoutRequest = 0;
    const updateLayout = () => {
      const request = ++layoutRequest;
      // Ignore incoming frames until fresh display geometry is available.
      layoutRef.current = null;
      for (const op of precisionRef.current.reset()) sendDesktopInput(op);
      void getDesktopLayout().then((layout) => {
        if (!active || request !== layoutRequest || !layout?.displays.length) return;
        layoutRef.current = layout;
        setDesktopInjectArmed(true);
      }).catch(() => undefined);
    };
    const off = window.jarvis?.on("jarvis:desktop-layout-changed", updateLayout);
    updateLayout();
    return () => {
      active = false;
      off?.();
      layoutRef.current = null;
      precisionRef.current.reset();
      setDesktopInjectArmed(false);
    };
  }, [desktopSupported, enabled, desktopControlEnabled, desktopControlMode, desktopPaused, desktopCalibrating]);

  function stop() {
    schedulerRef.current?.stop();
    schedulerRef.current = null;
    processFrameRef.current = null;
    if (hiddenTimerRef.current) {
      window.clearInterval(hiddenTimerRef.current);
      hiddenTimerRef.current = 0;
    }
    window.jarvis?.send?.("jarvis:hands-active", false);
    setDesktopInjectArmed(false);
    layoutRef.current = null;
    precisionRef.current.reset();
    identityRef.current.reset();
    handsDiagnostics.reset();
    const video = videoRef.current;
    const stream = video?.srcObject as MediaStream | null;
    stream?.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
    try {
      landmarkerRef.current?.close?.();
    } catch { /* noop */ }
    landmarkerRef.current = null;
    dragIdRef.current = null;
    scaleIdRef.current = null;
    vizFiltersRef.current[0].reset();
    vizFiltersRef.current[1].reset();
    openTipRef.current = [null, null];
    requestDesktopOverlay(false);
    try {
      delete document.body.dataset.jarvisHands;
    } catch { /* noop */ }
  }

  if (!enabled) return null;

  if (headless) {
    return (
      <video
        ref={videoRef}
        className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
        playsInline
        muted
        autoPlay
        aria-hidden
      />
    );
  }

  return (
    <>
      <div
        className={`fixed inset-0 z-[1] pointer-events-none overflow-hidden transition-opacity duration-300 ${
          showCam ? "opacity-100" : "opacity-0"
        }`}
      >
        <video
          ref={videoRef}
          className="absolute inset-0 w-full h-full object-cover"
          style={{ transform: "scaleX(-1)" }}
          playsInline
          muted
          autoPlay
        />
        {showCam && (
          <>
            <div className="absolute inset-0 bg-[#020814]/55" />
            <div
              className="absolute inset-0"
              style={{
                background:
                  "radial-gradient(ellipse at center, transparent 20%, rgba(2,8,20,0.55) 100%)",
              }}
            />
          </>
        )}
      </div>

      <canvas
        ref={cloudRef}
        className="fixed inset-0 z-[84] pointer-events-none w-full h-full"
      />

      {[0, 1].map((i) => (
        <div
          key={i}
          ref={(el) => {
            circleRefs.current[i] = el;
          }}
          className="hands-cursor fixed top-0 left-0 z-[86] pointer-events-none w-3.5 h-3.5 rounded-full opacity-0"
          data-mode="open"
          style={{ willChange: "transform" }}
        />
      ))}

      <button
        type="button"
        className="fixed bottom-20 right-3 z-[87] pointer-events-auto rounded-lg border border-jarvis-cyan/25 bg-black/70 px-2.5 py-1.5 text-mono text-[9px] tracking-[0.18em] uppercase text-jarvis-cyan/80 hover:text-jarvis-ice"
        title={showCam ? "Hide webcam — keep hand nodes" : "Show webcam background"}
        onClick={() => setHandsShowCam(!showCam)}
      >
        {showCam ? "cam on · tap=nodes only" : "cam off · tap=show cam"}
      </button>

      <style>{`
        .hands-cursor {
          border: none;
          background: #3b9eff;
          box-shadow: 0 0 10px rgba(59, 158, 255, 0.85), 0 0 2px rgba(255,255,255,0.9);
        }
        .hands-cursor[data-mode="pinch"] {
          background: #e0f2fe;
          box-shadow: 0 0 14px rgba(224, 242, 254, 1), 0 0 0 6px rgba(59, 158, 255, 0.35);
        }
        .hands-cursor[data-mode="fist"] {
          background: #fbbf24;
          box-shadow: 0 0 12px rgba(251, 191, 36, 0.9);
        }
      `}</style>
    </>
  );
}
