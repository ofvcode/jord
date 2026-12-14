/**
 * Tiny procedural sound engine for the Jord mascot (Web Audio, no assets).
 * Everything is synthesized from short noise bursts + sine blips so it stays
 * subtle and costs nothing to load. Browsers (and WebView2) keep the
 * AudioContext suspended until the first user gesture, so we resume it on the
 * first pointer/key event.
 */

const STORAGE_KEY = "jord.sfx.enabled";
const MASTER_VOLUME = 0.22;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let enabled = loadEnabled();

function loadEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function isSfxEnabled(): boolean {
  return enabled;
}

export function setSfxEnabled(on: boolean): void {
  enabled = on;
  try {
    localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* storage unavailable: setting just won't persist */
  }
  if (on) {
    ensureCtx();
    sfx.key();
  }
}

function ensureCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
    master = ctx.createGain();
    master.gain.value = MASTER_VOLUME;
    master.connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 0.5);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  return ctx;
}

if (typeof window !== "undefined") {
  const unlock = () => {
    ensureCtx();
    if (ctx?.state === "running") {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    }
  };
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
}

/** Returns a running context only when sounds are allowed right now. */
function live(): AudioContext | null {
  if (!enabled) return null;
  if (typeof document !== "undefined" && document.hidden) return null;
  const c = ensureCtx();
  if (!c || c.state !== "running" || !master || !noiseBuf) return null;
  return c;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** Filtered noise burst with a fast attack / exponential decay envelope. */
function noiseHit(
  c: AudioContext,
  at: number,
  opts: {
    type: BiquadFilterType;
    freq: number;
    q: number;
    gain: number;
    decay: number;
    attack?: number;
    freqEnd?: number;
  },
) {
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  src.playbackRate.value = rand(0.9, 1.1);
  const filt = c.createBiquadFilter();
  filt.type = opts.type;
  filt.frequency.setValueAtTime(opts.freq, at);
  if (opts.freqEnd) filt.frequency.exponentialRampToValueAtTime(opts.freqEnd, at + opts.decay);
  filt.Q.value = opts.q;
  const g = c.createGain();
  const attack = opts.attack ?? 0.001;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(opts.gain, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + opts.decay);
  src.connect(filt).connect(g).connect(master!);
  src.start(at, rand(0, 0.4));
  src.stop(at + attack + opts.decay + 0.02);
}

/** Short sine blip, optionally pitch-swept. */
function tone(
  c: AudioContext,
  at: number,
  opts: { freq: number; freqEnd?: number; gain: number; decay: number; type?: OscillatorType },
) {
  const osc = c.createOscillator();
  osc.type = opts.type ?? "sine";
  osc.frequency.setValueAtTime(opts.freq, at);
  if (opts.freqEnd) osc.frequency.exponentialRampToValueAtTime(opts.freqEnd, at + opts.decay);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(opts.gain, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay);
  osc.connect(g).connect(master!);
  osc.start(at);
  osc.stop(at + opts.decay + 0.02);
}

export const sfx = {
  /** Mechanical-ish key tap. `space` gives the deeper, longer spacebar thock. */
  key(space = false) {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const v = rand(0.75, 1);
    noiseHit(c, t, {
      type: "bandpass",
      freq: space ? rand(1300, 1600) : rand(2600, 4200),
      q: space ? 1.2 : 2.2,
      gain: (space ? 0.5 : 0.42) * v,
      decay: space ? 0.05 : rand(0.018, 0.03),
    });
    tone(c, t, {
      freq: space ? 140 : rand(190, 240),
      freqEnd: space ? 90 : 130,
      gain: (space ? 0.22 : 0.12) * v,
      decay: space ? 0.06 : 0.025,
    });
  },

  /** Mouse click: press + softer release. */
  click() {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    noiseHit(c, t, { type: "highpass", freq: 3000, q: 0.8, gain: 0.32, decay: 0.012 });
    tone(c, t, { freq: 2100, gain: 0.07, decay: 0.014, type: "triangle" });
    noiseHit(c, t + 0.075, { type: "highpass", freq: 3600, q: 0.8, gain: 0.16, decay: 0.009 });
  },

  /** One pencil stroke on paper (graphite scratch with a slight pitch sweep). */
  scribble(duration = 0.22) {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    const up = Math.random() > 0.5;
    noiseHit(c, t, {
      type: "bandpass",
      freq: up ? rand(3200, 3800) : rand(4400, 5200),
      freqEnd: up ? rand(4400, 5200) : rand(3200, 3800),
      q: 1.4,
      gain: rand(0.07, 0.1),
      attack: 0.03,
      decay: duration,
    });
  },

  /** Soft air swish for the magnifier sweep. */
  swish() {
    const c = live();
    if (!c) return;
    noiseHit(c, c.currentTime, {
      type: "bandpass",
      freq: 700,
      freqEnd: 1600,
      q: 0.9,
      gain: 0.05,
      attack: 0.08,
      decay: 0.22,
    });
  },

  /** Little "idea" chime when the lightbulb appears. */
  ding() {
    const c = live();
    if (!c) return;
    const t = c.currentTime;
    tone(c, t, { freq: 1046.5, gain: 0.08, decay: 0.5 });
    tone(c, t + 0.07, { freq: 1568, gain: 0.05, decay: 0.55 });
  },

  /** Bubble pop when a prop springs in. */
  pop() {
    const c = live();
    if (!c) return;
    tone(c, c.currentTime, { freq: 720, freqEnd: 300, gain: 0.1, decay: 0.07 });
  },
};
