// Sound (WebAudio): short sounds for events, synthesised from oscillators, noise and
// filters. No audio files, and nothing that plays on its own: the shelter is silent until
// something happens (an agent arrives, starts, stops, asks or loses its temper; a machine
// starts to smoke; a limit is reached or resets). Starts muted; the AudioContext is created
// and resumed only in unlock() (called from a user gesture) and only while sound is on.
// Every method is a no-op, and never throws, when audio is unavailable.
//
//   one-shots ─► sfx ─► master ─► limiter ─► analyser ─► speakers

const MASTER = 0.3;            // master volume, before the limiter
const MAX_SHOTS = 10;          // one-shot voices alive at once

export function createAudio() {
  let ctx = null, master = null, limiter = null, analyser = null, sfx = null;
  let noise = null;
  let muted = true;
  let failed = false;
  let suspendTimer = 0;
  const shots = [];             // end times of live one-shot voices
  const lastShot = new Map();   // rate limiting: key -> ctx time of the last one

  // ── plumbing ─────────────────────────────────────────────────────────────
  function init() {
    if (ctx) return true;
    if (failed) return false;
    const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AC) { failed = true; return false; }
    try {
      ctx = new AC({ latencyHint: 'interactive' });
      master = ctx.createGain();
      master.gain.value = 0;
      limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -14;
      limiter.knee.value = 4;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.2;
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      sfx = gain(1);
      sfx.connect(master);
      master.connect(limiter);
      limiter.connect(analyser);
      analyser.connect(ctx.destination);
      noise = makeNoise();
      return true;
    } catch {
      failed = true;
      try { ctx?.close(); } catch { /* ignore */ }
      ctx = null;
      return false;
    }
  }

  const running = () => !!ctx && !muted && ctx.state === 'running';
  const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  function filter(type, freq, q = 0.7) {
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    return f;
  }
  function osc(type, freq) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; return o; }
  function glide(param, value, tc = 0.25) {
    try { param.setTargetAtTime(value, ctx.currentTime, tc); } catch { /* ignore */ }
  }
  function makeNoise() {
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }
  function noiseSrc() {
    const s = ctx.createBufferSource();
    s.buffer = noise;
    return s;
  }
  /** Reserve a voice slot until `end`; false when the cap is reached. */
  function claim(list, cap, end) {
    const now = ctx.currentTime;
    for (let i = list.length - 1; i >= 0; i--) if (list[i] <= now) list.splice(i, 1);
    if (list.length >= cap) return false;
    list.push(end);
    return true;
  }
  /** Envelope gain: silent -> peak in `a`, held for `hold`, exponential fall over `d`. */
  function envGain(t, peak, a, d, hold = 0) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    if (hold > 0) g.gain.setValueAtTime(Math.max(0.0002, peak), t + a + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + hold + d);
    g.connect(sfx);
    return g;
  }
  /** Start sources at t, stop them at end, and disconnect the whole voice afterwards. */
  function play(sources, nodes, t, end) {
    let left = sources.length;
    for (const s of sources) {
      s.onended = () => {
        if (--left > 0) return;
        for (const n of [...sources, ...nodes]) { try { n.disconnect(); } catch { /* ignore */ } }
      };
      if (s.buffer) s.start(t, Math.random() * 1.5); else s.start(t);
      s.stop(end);
    }
  }
  /** A pitched blip: oscillator (with optional pitch sweep) through an envelope. */
  function blip(t, { type = 'sine', f0, f1 = f0, sweep = 0.1, peak, a = 0.004, d = 0.15, hold = 0, lp = 0 }) {
    const end = t + a + hold + d + 0.03;
    const g = envGain(t, peak, a, d, hold);
    const o = osc(type, f0);
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + sweep);
    const nodes = [g];
    if (lp) { const f = filter('lowpass', lp); o.connect(f); f.connect(g); nodes.push(f); } else o.connect(g);
    play([o], nodes, t, end);
    return end;
  }
  /** A noise burst through a filter (optionally sweeping) and an envelope. */
  function burst(t, { type = 'bandpass', f0, f1 = f0, sweep = 0.1, q = 1, peak, a = 0.002, d = 0.05, hold = 0 }) {
    const end = t + a + hold + d + 0.03;
    const g = envGain(t, peak, a, d, hold);
    const f = filter(type, f0, q);
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t + sweep);
    const s = noiseSrc();
    s.connect(f); f.connect(g);
    play([s], [f, g], t, end);
    return end;
  }

  // ── one-shots ────────────────────────────────────────────────────────────
  /** When to play a one-shot of this key (rate limited, short queue), or null to drop it. */
  function slot(key, gap, maxAhead = 0) {
    const now = ctx.currentTime;
    const last = lastShot.get(key) ?? -Infinity;
    const t = Math.max(now + 0.01, last + gap);
    if (t - now > maxAhead + 0.011) return null;
    lastShot.set(key, t);
    return t;
  }
  function shot(key, gap, dur, maxAhead, fn) {
    const t = slot(key, gap, maxAhead);
    if (t == null || !claim(shots, MAX_SHOTS, t + dur)) return;
    fn(t);
  }

  function ding(t, pitch = 1) {     // elevator bell: a few inharmonic partials
    const f = 1318.5 * pitch;
    for (const [m, p, d] of [[1, 0.2, 1.4], [2.0, 0.05, 0.8], [2.76, 0.07, 0.6], [5.4, 0.025, 0.3]]) {
      blip(t, { f0: f * m, peak: p, a: 0.003, d });
    }
  }
  function chime(t) {               // soft descending pair
    blip(t, { type: 'triangle', f0: 784, peak: 0.08, a: 0.01, d: 0.6 });
    blip(t + 0.15, { type: 'triangle', f0: 587.3, peak: 0.07, a: 0.01, d: 0.8 });
  }
  function startUp(t) {             // an agent gets to work: two quick rising notes
    blip(t, { type: 'triangle', f0: 523.3, peak: 0.07, a: 0.005, d: 0.1 });
    blip(t + 0.09, { type: 'triangle', f0: 784, peak: 0.08, a: 0.005, d: 0.2 });
  }
  function windDown(t) {            // an agent stops and waits for you: one note sinking away
    blip(t, { f0: 660, f1: 440, sweep: 0.28, peak: 0.1, a: 0.006, d: 0.5 });
    blip(t, { type: 'triangle', f0: 330, f1: 220, sweep: 0.28, peak: 0.04, a: 0.006, d: 0.5 });
  }
  function clunk(t, weight = 1) {   // heavy lever: thud + metal click, then the catch
    burst(t, { type: 'lowpass', f0: 380 * weight, peak: 0.45 * weight, d: 0.09 });
    blip(t, { f0: 140, f1: 55, sweep: 0.08, peak: 0.35 * weight, d: 0.12 });
    burst(t, { f0: 3000, q: 4, peak: 0.16, d: 0.015 });
    burst(t + 0.11, { type: 'lowpass', f0: 600, peak: 0.2 * weight, d: 0.05 });
    burst(t + 0.11, { f0: 2400, q: 4, peak: 0.1, d: 0.012 });
  }
  function chirp(t) {
    for (const dt of [0, 0.14]) blip(t + dt, { type: 'square', f0: 900, f1: 1550, sweep: 0.08, peak: 0.07, a: 0.005, d: 0.09, lp: 3200 });
  }
  function popWhoosh(t) {           // a machine blows: pop, then a whoosh of flame
    burst(t, { type: 'highpass', f0: 700, peak: 0.45, d: 0.06 });
    blip(t, { f0: 240, f1: 48, sweep: 0.12, peak: 0.45, d: 0.16 });
    burst(t + 0.03, { f0: 380, f1: 2600, sweep: 0.35, q: 1.3, peak: 0.28, a: 0.25, d: 0.9 });
  }
  function breakerDown(t) {         // breaker clunk, then the power-down whine
    clunk(t, 1.4);
    blip(t + 0.12, { type: 'sawtooth', f0: 900, f1: 50, sweep: 1.6, peak: 0.1, a: 0.02, d: 1.7, lp: 1600 });
  }
  function explosion(t) {           // reactor meltdown
    burst(t, { type: 'highpass', f0: 900, peak: 0.5, d: 0.09 });
    burst(t, { type: 'lowpass', f0: 2400, f1: 60, sweep: 2.4, q: 0.9, peak: 0.95, a: 0.015, d: 3.0 });
    blip(t, { f0: 58, f1: 26, sweep: 2.0, peak: 0.6, a: 0.02, d: 2.6 });
  }
  function resetJingle(t) {         // cooling hiss, then a bright power-up arpeggio
    burst(t, { type: 'highpass', f0: 6000, f1: 1800, sweep: 1.0, q: 0.7, peak: 0.12, a: 0.06, d: 1.0 });
    const notes = [523.3, 659.3, 784, 1046.5, 1318.5];
    notes.forEach((f, i) => {
      const last = i === notes.length - 1;
      blip(t + 0.9 + i * 0.085, { type: 'square', f0: f, peak: 0.06, a: 0.004, d: last ? 0.5 : 0.16, lp: 3600 });
      blip(t + 0.9 + i * 0.085, { type: 'triangle', f0: f / 2, peak: 0.05, a: 0.004, d: last ? 0.5 : 0.16 });
    });
  }
  function hiss(t, stage = 1) {     // a machine starts to smoke, or smokes more: escaping gas
    const n = Math.max(1, Math.min(3, stage));
    for (let i = 0; i < n; i++) burst(t + i * 0.22, { type: 'highpass', f0: 5200, f1: 1500, sweep: 0.45, q: 0.7, peak: 0.05 + 0.02 * n, a: 0.04, d: 0.5 });
  }
  function grumble(t, stage = 1) {  // an agent losing its temper: a low growl, sharper each stage
    const n = Math.max(1, Math.min(3, stage));
    blip(t, { type: 'sawtooth', f0: 120, f1: 72, sweep: 0.3, peak: 0.06 + 0.02 * n, a: 0.02, d: 0.32, lp: 520 });
    if (n >= 2) blip(t + 0.2, { type: 'sawtooth', f0: 150, f1: 84, sweep: 0.25, peak: 0.07 + 0.02 * n, a: 0.02, d: 0.3, lp: 700 });
    if (n >= 3) blip(t + 0.4, { type: 'square', f0: 210, f1: 120, sweep: 0.2, peak: 0.07, a: 0.01, d: 0.28, lp: 900 });
  }
  function sputter(t, starting = true) {   // engine catching (or dying)
    const gaps = starting ? [0.24, 0.3, 0.17, 0.2, 0.12, 0.1, 0.08, 0.07, 0.06, 0.06, 0.06] : [0.08, 0.1, 0.14, 0.2, 0.3];
    let at = t;
    gaps.forEach((g, i) => {
      if (!(starting && i === 2)) {      // one misfire
        const p = (starting ? 0.18 + 0.02 * i : 0.3 - 0.05 * i) * (0.8 + Math.random() * 0.4);
        burst(at, { type: 'lowpass', f0: 260, peak: p, d: 0.05 });
        blip(at, { f0: 62, f1: 45, sweep: 0.05, peak: p * 0.8, d: 0.07 });
      }
      at += g;
    });
  }

  function playEvent(e) {
    const scope = e.scope ?? '';
    switch (e.type) {
      case 'agent_arrived': return shot('arrive', 0.16, 1.5, 0.35, (t) => ding(t, 1 + 0.06 * ((lastShot.size + Math.floor(t * 7)) % 3)));
      case 'agent_left': return shot('left', 0.2, 1.1, 0.3, chime);
      case 'agent_started': return shot('start', 0.25, 0.4, 0.3, startUp);
      case 'agent_stopped': return shot('stop', 0.3, 0.6, 0.3, windDown);
      case 'agent_model_changed': return shot('model', 0.25, 0.3, 0.25, (t) => clunk(t));
      case 'agent_asked': return shot('ask', 1, 1.6, 0, (t) => { ding(t, 1); ding(t + 0.14, 1.26); });   // "ding-ding?": a question for you
      case 'agent_angrier': return shot('angry', 0.7, 0.8, 0.4, (t) => grumble(t, e.stage));
      case 'machine_smoking': return shot(`smoke:${e.modelKey ?? ''}`, 1.5, 1.2, 0, (t) => hiss(t, e.stage));
      case 'reactor_smoking': return shot('smoke:reactor', 1.5, 1.4, 0, (t) => {   // the same hiss over a deep groan
        hiss(t, e.stage);
        blip(t, { f0: 72, f1: 46, sweep: 0.6, peak: 0.14, a: 0.03, d: 0.8 });
      });
      case 'limit_warning': return shot(`warn:${scope}:${e.modelKey ?? ''}`, 1, 0.4, 0, chirp);
      case 'limit_reached':
        if (scope === 'weekly') return shot('reach:weekly', 2, 3.2, 0, explosion);
        if (scope === 'session') return shot('reach:session', 2, 2, 0, breakerDown);
        return shot(`reach:model:${e.modelKey ?? ''}`, 1, 1.3, 0, popWhoosh);
      case 'limit_reset': return shot(`reset:${scope}:${e.modelKey ?? ''}`, 1.5, 1.9, 0, resetJingle);
      case 'generator_started': return shot('gen', 1.5, 2, 0, (t) => sputter(t, true));
      case 'generator_stopped': return shot('gen', 1.5, 1, 0, (t) => sputter(t, false));
      default: return undefined;
    }
  }

  // ── public interface ─────────────────────────────────────────────────────
  const api = {
    /** Call from a user gesture: browsers only allow audio to start after one. Safe to repeat. */
    unlock() {
      try {
        if (muted || !init()) return;          // while muted the context stays absent or suspended
        clearTimeout(suspendTimer);
        if (ctx.state !== 'running') ctx.resume().catch(() => {});
        glide(master.gain, MASTER, 0.3);
      } catch { /* never throw */ }
    },

    setMuted(m) {
      try {
        muted = !!m;
        if (!ctx) return;                      // nothing exists yet: unlock() builds it
        clearTimeout(suspendTimer);
        if (muted) {
          master.gain.cancelScheduledValues(ctx.currentTime);
          glide(master.gain, 0, 0.03);
          suspendTimer = setTimeout(() => { if (muted && ctx.state === 'running') ctx.suspend().catch(() => {}); }, 300);
        } else {
          if (ctx.state !== 'running') ctx.resume().catch(() => {});
          glide(master.gain, MASTER, 0.3);
        }
      } catch { /* never throw */ }
    },

    /** The sound of one ShelterEvent (arrival bell, breaker trip, reset jingle...). */
    event(e) {
      if (!e || !running()) return;            // dropped while muted: nothing bursts out on unmute
      try { playEvent(e); } catch { /* never throw */ }
    },
  };

  // Debug handle (console): __shelterAudio.stats() reports level and voices;
  // __shelterAudio.test({type:'limit_reached', scope:'weekly'}) plays a one-shot.
  try {
    Object.defineProperty(globalThis, '__shelterAudio', {
      configurable: true,
      value: {
        stats() {
          if (!ctx) return { context: 'none', muted, failed };
          const buf = new Float32Array(analyser.fftSize);
          analyser.getFloatTimeDomainData(buf);
          let peak = 0, sum = 0;
          for (const v of buf) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
          const now = ctx.currentTime;
          return {
            context: ctx.state, muted, master: Math.round(master.gain.value * 1000) / 1000,
            peak: Math.round(peak * 1000) / 1000, rms: Math.round(Math.sqrt(sum / buf.length) * 1000) / 1000,
            limiterDb: Math.round((limiter.reduction ?? 0) * 10) / 10,
            shots: shots.filter((x) => x > now).length,
          };
        },
        test(e) { if (running()) playEvent(e); },
      },
    });
  } catch { /* ignore */ }

  return api;
}
