/**
 * Unified Hands — single MediaPipe tracker.
 * Webcam = darkened full-bleed background under the HUD.
 * One circle per hand + landmark nodes.
 *
 * Right index tip = cursor · point-hold 1s = click (loading ring)
 * Fist = drag · both fists = resize · pinch + move = scroll
 *
 * Coordinate spaces are separated:
 *   camera → preview (HUD skeleton) via cameraToPreview
 *   camera → control → desktop via PrecisionController
 */
import { useEffect, useRef } from "react";
import {
  packLandmarks,
  publishHandsFrame,
  requestDesktopOverlay,
  sendDesktopInput,
  setDesktopInjectArmed,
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
  PrecisionController,
  type ScreenRect,
} from "../../lib/hands/precisionControl";
import {
  classifyHandPose,
  clickAtPoint,
  dist,
  indexPointer,
  scrollAtPoint,
  type HandPose,
  type Pt,
} from "../../lib/hands/poses";
import {
  loadTrackingSettings,
  type TrackingQualitySettings,
} from "../../lib/hands/trackingSettings";
import { useStore } from "../../lib/store";

/** Backup tick while the HUD is occluded — Chromium can still starve RAF. */
const HIDDEN_DETECT_MS = 33;
const STATUS_MS = 500;
const DIAG_EMIT_MS = 250;
const POINT_ARM_FRAMES = 3;
const SCROLL_PX_PER_NORM = 920;
const SCROLL_DEADZONE = 0.004;

const CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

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

export default function GestureOverlay() {
  const enabled = useStore((s) => s.gestureEnabled);
  const showCam = useStore((s) => s.handsShowCam);
  const setHandsShowCam = useStore((s) => s.setHandsShowCam);
  const setGestureStatus = useStore((s) => s.setGestureStatus);
  const desktopControlEnabled = useStore((s) => s.desktopControlEnabled);
  const desktopControlMode = useStore((s) => s.desktopControlMode);
  const desktopOverlayEnabled = useStore((s) => s.desktopOverlayEnabled);
  const desktopPaused = useStore((s) => s.desktopPaused);
  const setDesktopGesture = useStore((s) => s.setDesktopGesture);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cloudRef = useRef<HTMLCanvasElement>(null);
  const circleRefs = useRef<[HTMLDivElement | null, HTMLDivElement | null]>([null, null]);
  const holdRingRef = useRef<HTMLDivElement | null>(null);
  const landmarkerRef = useRef<any>(null);
  const schedulerRef = useRef<FrameScheduler | null>(null);
  const processFrameRef = useRef<((now: number) => void) | null>(null);
  const hiddenTimerRef = useRef(0);
  const lastStatusRef = useRef(0);
  const lastDiagRef = useRef(0);
  const dragIdRef = useRef<string | null>(null);
  const lastCursorRef = useRef<Pt>({ x: 0, y: 0 });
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
  const screenRef = useRef<ScreenRect>({ x: 0, y: 0, width: 1920, height: 1080 });
  const desktopInjectRef = useRef(false);
  const desktopControlEnabledRef = useRef(desktopControlEnabled);
  const desktopOverlayEnabledRef = useRef(desktopOverlayEnabled);
  const desktopModeRef = useRef(desktopControlMode);
  const desktopPausedRef = useRef(desktopPaused);

  const pointSinceRef = useRef<number | null>(null);
  const pointFramesRef = useRef(0);
  const pointClickedRef = useRef(false);
  const lastPointClickRef = useRef(0);
  const scrollAnchorYRef = useRef<number | null>(null);
  const scrollCursorRef = useRef<Pt | null>(null);
  const holdProgressRef = useRef(0);

  desktopControlEnabledRef.current = desktopControlEnabled;
  desktopOverlayEnabledRef.current = desktopOverlayEnabled;
  desktopModeRef.current = desktopControlMode;
  desktopPausedRef.current = desktopPaused;
  desktopInjectRef.current =
    desktopControlEnabled &&
    !desktopPaused &&
    (desktopControlMode === "precision" || desktopControlMode === "spatial");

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
      trackingRef.current = detail;
      precisionRef.current.configure(detail);
      vizFiltersRef.current[0].setParams(detail.vizFilter);
      vizFiltersRef.current[1].setParams(detail.vizFilter);
    };
    window.addEventListener("jarvis:tracking-settings", onTrackingSettings);

    const clearPointHold = () => {
      pointSinceRef.current = null;
      pointFramesRef.current = 0;
      pointClickedRef.current = false;
      holdProgressRef.current = 0;
    };

    const paintCircle = (
      idx: number,
      pos: Pt | null,
      mode: HandPose | null,
      hold = 0,
    ) => {
      const el = circleRefs.current[idx];
      if (!el) return;
      if (!pos || !mode) {
        el.style.opacity = "0";
        if (idx === 0) paintHoldRing(null, 0);
        return;
      }
      el.style.opacity = "1";
      const scale =
        mode === "pinch" ? 1.15 : mode === "point" && hold > 0 ? 1.08 : 1;
      el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%) scale(${scale})`;
      el.dataset.mode = mode;
      if (idx === 0) paintHoldRing(pos, hold);
    };

    const paintHoldRing = (pos: Pt | null, hold: number) => {
      const ring = holdRingRef.current;
      if (!ring) return;
      if (!pos || hold <= 0.02) {
        ring.style.opacity = "0";
        return;
      }
      ring.style.opacity = "1";
      ring.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%)`;
      ring.style.setProperty("--hold", String(Math.min(1, Math.max(0, hold))));
    };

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

        setGestureStatus(
          desktopInjectRef.current
            ? "desktop · index cursor · point 1s=click · fist=drag · pinch=scroll"
            : "hands · index cursor · point 1s=click · fist=drag · pinch=scroll",
        );

        const processFrame = (now: number) => {
          const videoEl = videoRef.current;
          const cloud = cloudRef.current;
          const lm = landmarkerRef.current;
          if (!videoEl || !lm || videoEl.readyState < 2) return;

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
            precisionRef.current.onHandIdentityChange();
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

          const tracking = trackingRef.current;
          const primary: { mode: HandPose; tip: Pt }[] = [];

          for (let i = 0; i < Math.min(2, orderedHands.length); i++) {
            const landmarks = orderedHands[i];
            const mode = classifyHandPose(landmarks, tracking.pinchActivate);
            const ptr = indexPointer(landmarks);
            const raw = cameraToPreview(
              ptr.x,
              ptr.y,
              videoW,
              videoH,
              sw,
              sh,
              true,
            );
            const tipPos = vizFiltersRef.current[i].filter(raw.x, raw.y, now);
            primary.push({ mode, tip: tipPos });
            paintCircle(
              i,
              tipPos,
              mode,
              i === 0 ? holdProgressRef.current : 0,
            );
          }
          for (let i = orderedHands.length; i < 2; i++) {
            vizFiltersRef.current[i].reset();
            paintCircle(i, null, null, 0);
          }

          const controlArmed =
            desktopControlEnabledRef.current &&
            !desktopPausedRef.current &&
            (desktopModeRef.current === "precision" ||
              desktopModeRef.current === "spatial");
          let controlPose: string | null = null;
          let controlCursor: {
            phase: string;
            u: number;
            v: number;
            approach: number;
            hold: number;
          } | null = null;

          let cursorForDiag: Pt | undefined;
          if (controlArmed) {
            const controlLm = slots.dominant?.landmarks || null;
            const { ops, pose, viz, cursor } = precisionRef.current.frame(
              controlLm,
              screenRef.current,
              now,
            );
            for (const op of ops) sendDesktopInput(op);
            controlPose = pose;
            controlCursor = viz;
            cursorForDiag = cursor ?? undefined;
            if (viz?.hold != null) holdProgressRef.current = viz.hold;
            setDesktopGesture(pose);
            if (primary[0] && viz) {
              paintCircle(0, primary[0].tip, primary[0].mode, viz.hold || 0);
            }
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
            videoW,
            videoH,
            dominantIndex: 0,
            qualities,
          };
          // When Electron inject is armed, it owns OS input — do not also
          // drive the Python PrecisionEngine (double mouse moves / fights).
          publishHandsFrame(framePayload, {
            overlay: true,
            inject: desktopControlEnabledRef.current && !desktopInjectRef.current,
          });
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
                  point: primary[0].mode === "point",
                  hold: holdProgressRef.current,
                  hands: primary.length,
                  x2: primary[1]?.tip.x,
                  y2: primary[1]?.tip.y,
                },
              }),
            );
          } else {
            holdProgressRef.current = 0;
            paintHoldRing(null, 0);
            window.dispatchEvent(
              new CustomEvent("jarvis:hands-pointer", {
                detail: {
                  x: -1,
                  y: -1,
                  mode: null,
                  pinch: false,
                  pinch2: false,
                  fist: false,
                  point: false,
                  hold: 0,
                  hands: 0,
                },
              }),
            );
          }

          // —— HUD-only DOM gestures when not injecting OS input ——
          if (desktopInjectRef.current) {
            clearPointHold();
            scrollAnchorYRef.current = null;
            scrollCursorRef.current = null;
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
            const { tip: tipPos, mode } = primary[0];
            const bothFists =
              primary.length >= 2 &&
              primary[0].mode === "fist" &&
              primary[1].mode === "fist";

            // Dual-fist resize takes priority over single-fist drag.
            if (bothFists) {
              clearPointHold();
              scrollAnchorYRef.current = null;
              if (dragIdRef.current) {
                window.dispatchEvent(
                  new CustomEvent("jarvis:gesture-release", {
                    detail: {
                      id: dragIdRef.current,
                      x: tipPos.x,
                      y: tipPos.y,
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
            } else {
              if (scaleIdRef.current) {
                window.dispatchEvent(
                  new CustomEvent("jarvis:gesture-release", {
                    detail: { id: scaleIdRef.current },
                  }),
                );
                scaleIdRef.current = null;
                scaleBaseDistRef.current = 0;
                scaleBaseBoxRef.current = null;
              }

              // —— Pinch + vertical move = scroll ——
              if (mode === "pinch") {
                clearPointHold();
                if (dragIdRef.current) {
                  window.dispatchEvent(
                    new CustomEvent("jarvis:gesture-release", {
                      detail: {
                        id: dragIdRef.current,
                        x: tipPos.x,
                        y: tipPos.y,
                      },
                    }),
                  );
                  dragIdRef.current = null;
                }
                const lm0 = orderedHands[0];
                const ny = lm0?.[8]?.y ?? tipPos.y / sh;
                if (scrollAnchorYRef.current == null) {
                  scrollAnchorYRef.current = ny;
                  scrollCursorRef.current = { ...tipPos };
                } else {
                  const dNorm = ny - scrollAnchorYRef.current;
                  if (Math.abs(dNorm) >= SCROLL_DEADZONE) {
                    const dyPx = dNorm * SCROLL_PX_PER_NORM;
                    const aim = scrollCursorRef.current ?? tipPos;
                    scrollAtPoint(aim.x, aim.y, dyPx);
                    scrollAnchorYRef.current = ny;
                  }
                }
                holdProgressRef.current = 0;
                paintCircle(0, tipPos, mode, 0);
              } else {
                scrollAnchorYRef.current = null;
                scrollCursorRef.current = null;

                // —— Fist drag (second hand may be open/point; both-fists handled above) ——
                if (mode === "fist") {
                  clearPointHold();
                  if (!dragIdRef.current) {
                    const hit = document
                      .elementFromPoint(tipPos.x, tipPos.y)
                      ?.closest("[data-floating-id]") as HTMLElement | null;
                    const id = hit?.getAttribute("data-floating-id");
                    if (id) {
                      dragIdRef.current = id;
                      lastCursorRef.current = tipPos;
                      window.dispatchEvent(
                        new CustomEvent("jarvis:gesture-grab", {
                          detail: { id },
                        }),
                      );
                    }
                  } else {
                    const dx = tipPos.x - lastCursorRef.current.x;
                    const dy = tipPos.y - lastCursorRef.current.y;
                    if (Math.abs(dx) > 0.15 || Math.abs(dy) > 0.15) {
                      window.dispatchEvent(
                        new CustomEvent("jarvis:gesture-move", {
                          detail: {
                            id: dragIdRef.current,
                            dx,
                            dy,
                            x: tipPos.x,
                            y: tipPos.y,
                          },
                        }),
                      );
                      lastCursorRef.current = tipPos;
                    }
                  }
                  holdProgressRef.current = 0;
                  paintCircle(0, tipPos, mode, 0);
                } else {
                  if (dragIdRef.current) {
                    window.dispatchEvent(
                      new CustomEvent("jarvis:gesture-release", {
                        detail: {
                          id: dragIdRef.current,
                          x: tipPos.x,
                          y: tipPos.y,
                        },
                      }),
                    );
                    dragIdRef.current = null;
                  }

                  // —— Point hold ≥ 1s = click ——
                  if (mode === "point") {
                    pointFramesRef.current += 1;
                    if (pointFramesRef.current >= POINT_ARM_FRAMES) {
                      if (pointSinceRef.current == null) {
                        pointSinceRef.current = now;
                      }
                      const need = Math.max(400, tracking.pointClickMs || 1000);
                      const holdMs = now - pointSinceRef.current;
                      const hold = Math.min(1, holdMs / need);
                      holdProgressRef.current = pointClickedRef.current
                        ? 0
                        : hold;
                      paintCircle(0, tipPos, mode, holdProgressRef.current);
                      const cooldown = tracking.pointClickCooldownMs || 700;
                      if (
                        !pointClickedRef.current &&
                        holdMs >= need &&
                        now - lastPointClickRef.current >= cooldown
                      ) {
                        const st = useStore.getState();
                        const dockLocked =
                          st.dockHot || Date.now() < st.dockDropLockUntil;
                        const el = document.elementFromPoint(
                          tipPos.x,
                          tipPos.y,
                        ) as HTMLElement | null;
                        const overDock = !!el?.closest("#jarvis-icon-dock");
                        if (!(dockLocked && overDock)) {
                          clickAtPoint(tipPos.x, tipPos.y);
                        }
                        pointClickedRef.current = true;
                        lastPointClickRef.current = now;
                        holdProgressRef.current = 0;
                        paintCircle(0, tipPos, mode, 0);
                      }
                    } else {
                      holdProgressRef.current = 0;
                      paintCircle(0, tipPos, mode, 0);
                    }
                  } else {
                    clearPointHold();
                    paintCircle(0, tipPos, mode, 0);
                  }
                }
              }
            }
          } else {
            clearPointHold();
            scrollAnchorYRef.current = null;
            vizFiltersRef.current[0].reset();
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
              scaleBaseDistRef.current = 0;
              scaleBaseBoxRef.current = null;
            }
          }

          if (now - lastStatusRef.current > STATUS_MS) {
            lastStatusRef.current = now;
            const modes = primary.map((p) => p.mode).join("+") || "—";
            const holdPct = Math.round(holdProgressRef.current * 100);
            setGestureStatus(
              holdPct > 0
                ? `hands · ${primary.length} · ${modes} · click ${holdPct}%`
                : `hands · ${primary.length} · ${modes} · point 1s · fist · pinch↕`,
            );
          }
        };

        processFrameRef.current = processFrame;
        scheduler.start(video, (now) => processFrame(now));
      } catch (e: any) {
        console.error("[hands]", e);
        setGestureStatus(`hands failed: ${e?.message || e}`);
      }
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
    const want = enabled && desktopOverlayEnabled;
    if (want) {
      requestDesktopOverlay(true);
      window.jarvis?.send?.("jarvis:desktop-overlay-meta", {
        mode: desktopControlEnabled ? desktopControlMode : "hud",
        viz_mode: useStore.getState().desktopVizMode,
        paused: desktopPaused,
      });
    } else {
      requestDesktopOverlay(false);
    }
  }, [
    enabled,
    desktopControlEnabled,
    desktopOverlayEnabled,
    desktopControlMode,
    desktopPaused,
  ]);

  useEffect(() => {
    const armed =
      enabled &&
      desktopControlEnabled &&
      !desktopPaused &&
      (desktopControlMode === "precision" || desktopControlMode === "spatial");
    if (!armed) {
      const drop = precisionRef.current.reset();
      for (const op of drop) sendDesktopInput(op);
      sendDesktopInput({ op: "release" });
    }
    setDesktopInjectArmed(armed);
    if (armed && window.jarvis?.invoke) {
      void window.jarvis.invoke("jarvis:virtual-screen").then((b: any) => {
        if (b && b.width && b.height) {
          screenRef.current = {
            x: b.x || 0,
            y: b.y || 0,
            width: b.width,
            height: b.height,
          };
        }
      });
    }
    return () => {
      if (armed) {
        const drop = precisionRef.current.reset();
        for (const op of drop) sendDesktopInput(op);
        sendDesktopInput({ op: "release" });
        setDesktopInjectArmed(false);
      }
    };
  }, [enabled, desktopControlEnabled, desktopControlMode, desktopPaused]);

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
    sendDesktopInput({ op: "release" });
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
    pointSinceRef.current = null;
    pointFramesRef.current = 0;
    pointClickedRef.current = false;
    holdProgressRef.current = 0;
    scrollAnchorYRef.current = null;
    scrollCursorRef.current = null;
    requestDesktopOverlay(false);
    try {
      delete document.body.dataset.jarvisHands;
    } catch { /* noop */ }
  }

  if (!enabled) return null;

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

      <div
        ref={holdRingRef}
        className="hands-hold-ring fixed top-0 left-0 z-[85] pointer-events-none opacity-0"
        style={{ willChange: "transform, opacity" }}
        aria-hidden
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
        .hands-cursor[data-mode="point"] {
          background: #7dd3fc;
          box-shadow: 0 0 12px rgba(125, 211, 252, 0.95);
        }
        .hands-cursor[data-mode="pinch"] {
          background: #a5f3fc;
          box-shadow: 0 0 14px rgba(165, 243, 252, 1), 0 0 0 5px rgba(34, 211, 238, 0.28);
        }
        .hands-cursor[data-mode="fist"] {
          background: #fbbf24;
          box-shadow: 0 0 12px rgba(251, 191, 36, 0.9);
        }
        .hands-hold-ring {
          width: 42px;
          height: 42px;
          border-radius: 50%;
          background: conic-gradient(
            from -90deg,
            rgba(224, 242, 254, 0.98) calc(var(--hold, 0) * 100%),
            rgba(59, 158, 255, 0.12) 0
          );
          -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3.5px), #000 calc(100% - 3px));
          mask: radial-gradient(farthest-side, transparent calc(100% - 3.5px), #000 calc(100% - 3px));
          filter: drop-shadow(0 0 6px rgba(125, 211, 252, 0.55));
          transition: opacity 80ms linear;
        }
      `}</style>
    </>
  );
}
