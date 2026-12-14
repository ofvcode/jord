import { memo, useEffect, useRef } from "react";
import { sfx } from "../sfx";

export type MascotMode =
  | "idle"
  | "thinking"
  | "search"
  | "execute"
  | "edit"
  | "browse";

const BUST_DIM = {
  cap: { w: 293, h: 163 },
  head: { w: 300, h: 248 },
};
const BUST_H = 250;

interface SpringState {
  val: number;
  vel: number;
}

function stepSpring(
  s: SpringState,
  target: number,
  stiffness: number,
  damping: number,
  dt: number,
): number {
  const force = (target - s.val) * stiffness;
  s.vel = (s.vel + force * dt) * Math.exp(-damping * dt);
  s.val += s.vel * dt;
  return s.val;
}

/**
 * 60fps code-animated Club Penguin style Jord bust + separated props per live
 * Hermes ACP state:
 * - idle: calm breathing, glances, natural blinks, springy baseball cap
 * - thinking: glowing lightbulb bobbing beside tilted head
 * - search: magnifying glass sweeping a figure-8 inspection arc
 * - execute: retro mini keyboard bouncing with rhythmic typing keystrokes
 * - edit: separated notepad + pencil actively scribbling back-and-forth
 * - browse: floating mini browser window + animated clicking arrow cursor
 */
export const JordMascot = memo(function JordMascot({
  mode = "idle",
  size = 36,
  capHue = 0,
  skin,
  still = false,
}: {
  /** Static pose, no animation loop or sounds (for avatars repeated down the chat). */
  still?: boolean;
  mode?: MascotMode;
  size?: number;
  /** Fur color (hex), multiplied over the white fur; eye whites stay white. */
  skin?: string;
  /** Rotates the cap's color (0 = Jord's blue) so other bots get their own look. */
  capHue?: number;
}) {
  const sc = size / BUST_H;
  const headScale = 0.74 * sc;
  const headW = BUST_DIM.head.w * headScale;
  const headH = BUST_DIM.head.h * headScale;
  const capScale = 0.74 * sc;
  const capW = BUST_DIM.cap.w * capScale;
  const capH = BUST_DIM.cap.h * capScale;
  const pupilW = Math.max(1.1, headW * 0.072);
  const pupilH = Math.max(2.0, headH * 0.155);
  const glint = Math.max(0.6, pupilW * 0.36);

  const headBoneRef = useRef<HTMLDivElement | null>(null);
  const capBoneRef = useRef<HTMLDivElement | null>(null);
  const eyeLRef = useRef<HTMLDivElement | null>(null);
  const eyeRRef = useRef<HTMLDivElement | null>(null);
  const blinkLRef = useRef<HTMLDivElement | null>(null);
  const blinkRRef = useRef<HTMLDivElement | null>(null);
  const propARef = useRef<HTMLImageElement | null>(null);
  const propBRef = useRef<HTMLImageElement | null>(null);

  const simRef = useRef({
    mode,
    t: 0,
    nextBlinkAt: 2.6,
    blinkTimer: -1,
    nextGlanceAt: 2.2,
    glanceX: 0,
    glanceY: 0,
    // Sound-sync trackers (crossings of the prop animation phases)
    nextKeyAt: 0,
    keysLeft: 0,
    strokeSign: 0,
    sweepSign: 0,
    clickPhase: 0,
    lastCueAt: 0,
    sp: {
      headRot: { val: 0, vel: 0 },
      headY: { val: 0, vel: 0 },
      capRot: { val: 0, vel: 0 },
      capY: { val: 0, vel: 0 },
      eyeX: { val: 0, vel: 0 },
      eyeY: { val: 0, vel: 0 },
      propPop: { val: 0, vel: 0 },
    },
  });

  const stageRef = useRef<HTMLDivElement>(null);
  const activeAnim = !still && mode !== "idle";

  useEffect(() => {
    if (simRef.current.mode !== mode) {
      simRef.current.mode = mode;
      // Pop-in spring impulse when switching active props
      if (mode !== "idle") {
        const sim = simRef.current;
        sim.sp.propPop.val = 0.25;
        sim.sp.propPop.vel = 3.2;
        sim.nextKeyAt = sim.t + 0.2;
        sim.keysLeft = 0;
        // Entry cue, throttled so rapid tool flips don't machine-gun pops
        const now = performance.now();
        if (!still && now - sim.lastCueAt > 450) {
          sim.lastCueAt = now;
          if (mode === "thinking") sfx.ding();
          else sfx.pop();
        }
      }
    }
  }, [mode, still]);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const applyFrame = (
      headRot: number,
      headY: number,
      capRot: number,
      capY: number,
      eyeX: number,
      eyeY: number,
      eyeOpen: number,
      arcOp: number,
    ) => {
      if (headBoneRef.current) {
        headBoneRef.current.style.transform = `translate3d(0, ${(headY * sc).toFixed(2)}px, 0) rotate(${headRot.toFixed(2)}deg)`;
      }
      if (capBoneRef.current) {
        capBoneRef.current.style.transform = `translate3d(0, ${(capY * sc).toFixed(2)}px, 0) rotate(${capRot.toFixed(2)}deg)`;
      }
      const eyeTf = `translate3d(${(eyeX * sc).toFixed(2)}px, ${(eyeY * sc).toFixed(2)}px, 0) scaleY(${eyeOpen.toFixed(3)})`;
      if (eyeLRef.current) eyeLRef.current.style.transform = eyeTf;
      if (eyeRRef.current) eyeRRef.current.style.transform = eyeTf;
      if (blinkLRef.current) blinkLRef.current.style.opacity = arcOp.toFixed(3);
      if (blinkRRef.current) blinkRRef.current.style.opacity = arcOp.toFixed(3);
    };

    // Static pose when still, idle, or reduced motion — zero 60fps idle CPU/GPU wakeups!
    if (!activeAnim || reduced) {
      const m = simRef.current.mode;
      applyFrame(
        m === "thinking" ? -4 : m === "edit" ? 2.5 : 0,
        0,
        0,
        0,
        m === "thinking" ? 2.5 : 0,
        m === "thinking" ? -2.5 : m === "edit" ? 2.5 : 0,
        1,
        0,
      );
      if (propARef.current) propARef.current.style.transform = "scale(1)";
      if (propBRef.current) propBRef.current.style.transform = "scale(1)";
      return;
    }

    let rafId = 0;
    let lastTs = 0;
    let isVisible = true;
    let disposed = false;

    const startLoop = () => {
      if (disposed || rafId || document.hidden || !isVisible) return;
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const tick = (ts: number) => {
      rafId = 0;
      if (disposed || document.hidden || !isVisible) return;
      if (lastTs === 0) lastTs = ts;
      const dt = Math.min(0.033, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;

      const sim = simRef.current;
      sim.t += dt;
      const t = sim.t;
      const m = sim.mode;
      const sp = sim.sp;

      // ---- Sound cues, phase-locked to the prop animations below ----
      if (m === "execute") {
        if (t >= sim.nextKeyAt) {
          if (sim.keysLeft <= 0) sim.keysLeft = 3 + Math.floor(Math.random() * 7);
          sfx.key(sim.keysLeft > 1 && Math.random() < 0.12);
          sim.keysLeft -= 1;
          sim.nextKeyAt =
            t + (sim.keysLeft > 0 ? 0.07 + Math.random() * 0.08 : 0.35 + Math.random() * 0.6);
        }
      } else if (m === "edit") {
        const sign = Math.cos(t * 10.5) >= 0 ? 1 : -1;
        if (sign !== sim.strokeSign) {
          sim.strokeSign = sign;
          const glanceUp = (t % 3.0) / 3.0 > 0.8;
          if (!glanceUp && Math.random() > 0.15) sfx.scribble(0.24);
        }
      } else if (m === "browse") {
        const phase = t % 1.4;
        if (sim.clickPhase < 1.22 && phase >= 1.22) sfx.click();
        sim.clickPhase = phase;
      } else if (m === "search") {
        const sign = Math.cos(t * 2.3) >= 0 ? 1 : -1;
        if (sign !== sim.sweepSign) {
          sim.sweepSign = sign;
          sfx.swish();
        }
      }

      if (sim.blinkTimer >= 0) {
        sim.blinkTimer += dt;
        if (sim.blinkTimer > 0.16) sim.blinkTimer = -1;
      } else if (t >= sim.nextBlinkAt) {
        sim.blinkTimer = 0;
        sim.nextBlinkAt = t + 3.4 + (Math.sin(t * 7.1) + 1) * 1.1;
      }

      let tHeadRot = 0;
      let tHeadY = 0;
      let tEyeX = 0;
      let tEyeY = 0;

      if (m === "thinking") {
        tHeadRot = -5.0 + Math.sin(t * 1.2) * 2.0;
        tHeadY = -Math.sin(t * 2.0) * 2.0;
        tEyeX = 2.6 + Math.sin(t * 1.3) * 1.8;
        tEyeY = -3.4 + Math.cos(t * 1.3) * 0.8;
      } else if (m === "search") {
        tHeadRot = 2.5 + Math.sin(t * 2.3) * 3.2;
        tHeadY = -Math.sin(t * 4.6) * 1.8;
        tEyeX = 1.8 + Math.sin(t * 2.3) * 3.8;
        tEyeY = 0.6 + Math.sin(t * 4.6) * 1.6;
      } else if (m === "execute") {
        tHeadRot = Math.sin(t * 5.2) * 2.6;
        tHeadY = -Math.abs(Math.sin(t * 6.5)) * 2.8;
        tEyeX = Math.sin(t * 7.5) * 2.8;
        tEyeY = 2.6;
      } else if (m === "edit") {
        const glanceUp = (t % 3.0) / 3.0 > 0.8;
        tHeadRot = glanceUp ? -1.8 : 3.6 + Math.sin(t * 3.4) * 1.4;
        tHeadY = -Math.sin(t * 3.4) * 1.9;
        tEyeX = glanceUp ? 0.5 : 2.2 + Math.sin(t * 9.0) * 2.0;
        tEyeY = glanceUp ? -1.4 : 2.9;
      } else if (m === "browse") {
        tHeadRot = 1.5 + Math.sin(t * 1.7) * 2.6;
        tHeadY = -Math.sin(t * 3.0) * 1.8;
        tEyeX = 2.4 + Math.sin(t * 2.1) * 2.6;
        tEyeY = Math.cos(t * 2.1) * 2.2;
      }

      const cHeadRot = stepSpring(sp.headRot, tHeadRot, 92, 11, dt);
      const cHeadY = stepSpring(sp.headY, tHeadY, 118, 12, dt);
      const cEyeX = stepSpring(sp.eyeX, tEyeX, 150, 15, dt);
      const cEyeY = stepSpring(sp.eyeY, tEyeY, 150, 15, dt);
      const cCapRot = stepSpring(
        sp.capRot,
        Math.max(-6.5, Math.min(6.5, -sp.headRot.vel * 0.068)),
        80,
        8.2,
        dt,
      );
      const cCapY = stepSpring(
        sp.capY,
        Math.max(-7, Math.min(3.5, -sp.headY.vel * 0.048)),
        92,
        8.8,
        dt,
      );
      const pop = stepSpring(sp.propPop, 1, 160, 13, dt);

      const blinkClose = sim.blinkTimer >= 0 ? Math.sin((sim.blinkTimer / 0.16) * Math.PI) : 0;
      const eyeOpen = Math.max(0.08, 1 - blinkClose * 0.92);
      const arcOp = blinkClose > 0.62 ? (blinkClose - 0.62) / 0.38 : 0;

      applyFrame(cHeadRot, cHeadY, cCapRot, cCapY, cEyeX, cEyeY, eyeOpen, arcOp);

      const pA = propARef.current;
      const pB = propBRef.current;
      const sPop = Math.max(0.01, pop);

      if (m === "thinking" && pA) {
        const by = -Math.sin(t * 3.2) * 2.4;
        const rot = Math.sin(t * 2.2) * 8;
        const glow = 1 + Math.sin(t * 4.5) * 0.06;
        pA.style.transform = `translate3d(0, ${by.toFixed(2)}px, 0) rotate(${rot.toFixed(1)}deg) scale(${(sPop * glow).toFixed(3)})`;
      } else if (m === "search" && pA) {
        const mx = Math.sin(t * 2.3) * 4.2;
        const my = Math.sin(t * 4.6) * 2.0;
        const rot = -8 + Math.sin(t * 2.3) * 14;
        pA.style.transform = `translate3d(${mx.toFixed(2)}px, ${my.toFixed(2)}px, 0) rotate(${rot.toFixed(1)}deg) scale(${sPop.toFixed(3)})`;
      } else if (m === "execute" && pA) {
        const bounce = -Math.abs(Math.sin(t * 11.5)) * 2.2;
        const tilt = Math.sin(t * 11.5) * 4.5;
        const squash = 1 + Math.abs(Math.sin(t * 11.5)) * 0.05;
        pA.style.transform = `translate3d(0, ${bounce.toFixed(2)}px, 0) rotate(${tilt.toFixed(1)}deg) scale(${(sPop * squash).toFixed(3)}, ${(sPop / squash).toFixed(3)})`;
      } else if (m === "edit") {
        if (pA) {
          const ny = Math.sin(t * 2.8) * 1.2;
          pA.style.transform = `translate3d(0, ${ny.toFixed(2)}px, 0) rotate(-7deg) scale(${sPop.toFixed(3)})`;
        }
        if (pB) {
          const sx = Math.sin(t * 10.5) * 3.4;
          const sy = Math.cos(t * 5.25) * 1.8;
          const rot = -6 + Math.sin(t * 10.5) * 11;
          pB.style.transform = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) rotate(${rot.toFixed(1)}deg) scale(${sPop.toFixed(3)})`;
        }
      } else if (m === "browse") {
        if (pA) {
          const wy = -Math.sin(t * 2.6) * 1.8;
          pA.style.transform = `translate3d(0, ${wy.toFixed(2)}px, 0) rotate(${(Math.sin(t * 1.4) * 3).toFixed(1)}deg) scale(${sPop.toFixed(3)})`;
        }
        if (pB) {
          const cx = Math.sin(t * 2.1) * 4.0;
          const cy = Math.cos(t * 2.1) * 2.6;
          const clickPulse = (t % 1.4) > 1.22 ? 0.82 : 1;
          pB.style.transform = `translate3d(${cx.toFixed(2)}px, ${cy.toFixed(2)}px, 0) scale(${(sPop * clickPulse).toFixed(3)})`;
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    const onVis = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener("visibilitychange", onVis);

    let io: IntersectionObserver | null = null;
    if (stageRef.current && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          isVisible = entries.some((e) => e.isIntersecting);
          if (isVisible) startLoop();
          else stopLoop();
        },
        { threshold: 0.01 },
      );
      io.observe(stageRef.current);
    }

    startLoop();
    return () => {
      disposed = true;
      stopLoop();
      document.removeEventListener("visibilitychange", onVis);
      io?.disconnect();
    };
  }, [sc, activeAnim]);

  const blinkBorder = Math.max(1.4, headW * 0.026);
  const hasProp = mode !== "idle";
  const stageW = hasProp ? Math.round(size * 1.42) : size;
  const wc = activeAnim ? "transform" : undefined;

  return (
    <div
      ref={stageRef}
      aria-hidden="true"
      className="jord-mascot-stage"
      style={{
        width: stageW,
        height: size,
        position: "relative",
        flexShrink: 0,
        pointerEvents: "none",
        userSelect: "none",
      }}
    >
      <div
        ref={headBoneRef}
        style={{
          position: "absolute",
          left: size * 0.5,
          top: size * 0.87,
          width: 0,
          height: 0,
          willChange: wc,
        }}
      >
        <img
          src="/mascot/parts/head.png"
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            left: -headW * 0.5,
            top: -headH * 0.9,
            width: headW,
            height: headH,
            objectFit: "contain",
            maxWidth: "none",
          }}
        />
        {skin ? (
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              left: -headW * 0.5,
              top: -headH * 0.9,
              width: headW,
              height: headH,
              backgroundColor: skin,
              mixBlendMode: "multiply",
              WebkitMaskImage: "url(/mascot/parts/head-fur-mask.png)",
              maskImage: "url(/mascot/parts/head-fur-mask.png)",
              WebkitMaskSize: "100% 100%",
              maskSize: "100% 100%",
              pointerEvents: "none",
            }}
          />
        ) : null}
        {/* Live animated eyes + blink arcs */}
        <div
          style={{
            position: "absolute",
            left: -headW * 0.5,
            top: -headH * 0.9,
            width: headW,
            height: headH,
          }}
        >
          <div
            ref={eyeLRef}
            style={{
              position: "absolute",
              left: headW * 0.438 - pupilW / 2,
              top: headH * 0.56 - pupilH / 2,
              width: pupilW,
              height: pupilH,
              borderRadius: pupilW,
              backgroundColor: "#1b1f27",
              willChange: wc,
            }}
          >
            <div
              style={{
                position: "absolute",
                left: pupilW * 0.18,
                top: pupilH * 0.16,
                width: glint,
                height: glint,
                borderRadius: glint,
                backgroundColor: "#ffffff",
              }}
            />
          </div>
          <div
            ref={eyeRRef}
            style={{
              position: "absolute",
              left: headW * 0.578 - pupilW / 2,
              top: headH * 0.56 - pupilH / 2,
              width: pupilW,
              height: pupilH,
              borderRadius: pupilW,
              backgroundColor: "#1b1f27",
              willChange: wc,
            }}
          >
            <div
              style={{
                position: "absolute",
                left: pupilW * 0.18,
                top: pupilH * 0.16,
                width: glint,
                height: glint,
                borderRadius: glint,
                backgroundColor: "#ffffff",
              }}
            />
          </div>
          <div
            ref={blinkLRef}
            style={{
              position: "absolute",
              left: headW * 0.365,
              top: headH * 0.51,
              width: headW * 0.13,
              height: headH * 0.1,
              borderTop: `${blinkBorder}px solid #1b1f27`,
              borderTopLeftRadius: headW * 0.09,
              borderTopRightRadius: headW * 0.09,
              opacity: 0,
            }}
          />
          <div
            ref={blinkRRef}
            style={{
              position: "absolute",
              left: headW * 0.52,
              top: headH * 0.51,
              width: headW * 0.13,
              height: headH * 0.1,
              borderTop: `${blinkBorder}px solid #1b1f27`,
              borderTopLeftRadius: headW * 0.09,
              borderTopRightRadius: headW * 0.09,
              opacity: 0,
            }}
          />
        </div>
        {/* Independent spring-physics baseball cap */}
        <div
          ref={capBoneRef}
          style={{
            position: "absolute",
            left: -headW * 0.03,
            top: -headH * 0.78,
            width: 0,
            height: 0,
            willChange: wc,
          }}
        >
          <img
            src="/mascot/parts/cap.png"
            alt=""
            draggable={false}
            style={{
              filter: capHue ? `hue-rotate(${capHue}deg)` : undefined,
              position: "absolute",
              left: -capW * 0.55,
              top: -capH * 0.68,
              width: capW,
              height: capH,
              objectFit: "contain",
              maxWidth: "none",
            }}
          />
        </div>
      </div>

      {/* Live state-driven Club Penguin separated props */}
      {mode === "thinking" ? (
        <img
          ref={propARef}
          src="/mascot/props/lightbulb.png"
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            right: 0,
            top: -2,
            width: size * 0.56,
            height: size * 0.56,
            objectFit: "contain",
            willChange: wc,
            filter: "drop-shadow(0 0 6px rgba(255, 212, 59, 0.45))",
          }}
        />
      ) : null}

      {mode === "search" ? (
        <img
          ref={propARef}
          src="/mascot/props/magnifier.png"
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            right: -1,
            bottom: 0,
            width: size * 0.64,
            height: size * 0.64,
            objectFit: "contain",
            willChange: wc,
          }}
        />
      ) : null}

      {mode === "execute" ? (
        <img
          ref={propARef}
          src="/mascot/props/keyboard.png"
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            right: -2,
            bottom: -1,
            width: size * 0.76,
            height: size * 0.52,
            objectFit: "contain",
            willChange: wc,
          }}
        />
      ) : null}

      {mode === "edit" ? (
        <>
          <img
            ref={propARef}
            src="/mascot/props/notepad.png"
            alt=""
            draggable={false}
            style={{
              position: "absolute",
              right: 2,
              bottom: 0,
              width: size * 0.56,
              height: size * 0.56,
              objectFit: "contain",
              willChange: wc,
            }}
          />
          <img
            ref={propBRef}
            src="/mascot/props/pencil.png"
            alt=""
            draggable={false}
            style={{
              position: "absolute",
              right: -2,
              top: 2,
              width: size * 0.52,
              height: size * 0.52,
              objectFit: "contain",
              willChange: wc,
            }}
          />
        </>
      ) : null}

      {mode === "browse" ? (
        <>
          <img
            ref={propARef}
            src="/mascot/props/window.png"
            alt=""
            draggable={false}
            style={{
              position: "absolute",
              right: 0,
              top: 2,
              width: size * 0.66,
              height: size * 0.56,
              objectFit: "contain",
              willChange: wc,
            }}
          />
          <img
            ref={propBRef}
            src="/mascot/props/cursor.png"
            alt=""
            draggable={false}
            style={{
              position: "absolute",
              right: 4,
              bottom: 1,
              width: size * 0.36,
              height: size * 0.36,
              objectFit: "contain",
              willChange: wc,
            }}
          />
        </>
      ) : null}
    </div>
  );
});
