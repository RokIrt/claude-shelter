// Token Shelter: browser entry point. Wires data source -> derive -> world / HUD / audio.
import { Framebuffer } from '/src/gfx/fb.mjs';
import { createWorld } from '/src/world/world.mjs';
import { derive, diffStates } from '/src/shared/derive.mjs';
import { scenarioSnapshot, SCENARIOS } from '/src/shared/scenarios.mjs';
import { createPresenter } from './present.js';
import { createUI } from './ui.js';
import { createAudio } from './audio.js';

const params = new URLSearchParams(location.search);
const stage = document.getElementById('stage');
const canvas = document.getElementById('screen');
const presenter = createPresenter(canvas);

// ── settings ────────────────────────────────────────────────────────────────
const settings = {
  whatIf: 1,                                    // usage-rate multiplier for forecasts and heat
  layout: params.get('layout') ?? 'auto',       // auto | full | compact
  muted: params.get('sound') !== 'on',
  source: params.get('sim') ? { kind: 'sim', name: params.get('sim') } : { kind: 'live' },
};

const world = createWorld({ layout: 'full' });
const audio = createAudio();
audio.setMuted(settings.muted);

// ── data source: live telemetry over SSE, or the built-in simulation ────────
let snapshot = null;          // latest Snapshot from the current source
let state = null;             // latest ShelterState
let prevState = null;         // previous one, for diffing (null after a source change)
let pendingEvents = [];
let live = null;              // EventSource
let liveStatus = 'connecting';// connecting | ok | lost | unavailable
let simStart = performance.now();

function stopLive() { if (live) { live.close(); live = null; } }

function startSource(src) {
  settings.source = src.kind === 'sim' ? { kind: 'sim', name: SCENARIOS.includes(src.name) ? src.name : 'tour' } : { kind: 'live' };
  snapshot = null; state = null; prevState = null; pendingEvents = [];
  if (selection) select(null);   // what was selected belongs to the old source
  stopLive();
  if (settings.source.kind === 'sim') {
    simStart = performance.now();
  } else {
    liveStatus = 'connecting';
    live = new EventSource('/api/events');
    live.onmessage = (e) => {
      try { snapshot = JSON.parse(e.data); setLive('ok'); } catch { /* ignore a bad frame */ }
    };
    live.onerror = () => {
      // Never connected: there is no telemetry server behind this page.
      if (liveStatus === 'connecting' && !snapshot) { liveStatus = 'unavailable'; stopLive(); startSource({ kind: 'sim', name: 'tour' }); ui.notify('No live telemetry server: showing the simulation.'); }
      else setLive('lost');
    };
  }
  ui.setSource({ ...settings.source, liveStatus, scenarios: SCENARIOS });
  const url = new URL(location.href);
  if (settings.source.kind === 'sim') url.searchParams.set('sim', settings.source.name); else url.searchParams.delete('sim');
  history.replaceState(null, '', url);
}

/** The server sends a snapshot every second; this long without one and the link is lost. */
const LIVE_SILENT_MS = 6_000;
const MAX_PENDING_EVENTS = 100;

/** Track the live link. Losing it and getting it back are both news to the user. */
function setLive(next) {
  if (next === liveStatus) return;
  const was = liveStatus;
  liveStatus = next;
  if (next === 'lost') ui.notify('Lost the connection to the shelter server: showing the last reading until it is back.');
  if (next === 'ok' && was === 'lost') {
    prevState = null;   // what happened in the gap is not replayed as sound
    ui.notify('Reconnected to the shelter server.');
  }
}

/** The answer settles the question on the server; the next snapshot shows it within a second. */
function refreshSoon() { setTimeout(refreshSafely, 50); }

function refreshState() {
  if (settings.source.kind === 'sim') {
    snapshot = scenarioSnapshot(settings.source.name, (performance.now() - simStart) / 1000, Date.now());
  } else if (snapshot && liveStatus === 'ok' && Date.now() - snapshot.at > LIVE_SILENT_MS) {
    setLive('lost');   // still connected, but nothing arrives any more
  }
  if (!snapshot) return;
  // Without a live link the last snapshot is shown as what it is: a picture of that moment,
  // marked stale, not a present that keeps ageing (agents drifting off, countdowns running).
  const lost = settings.source.kind === 'live' && liveStatus === 'lost';
  const shown = lost ? { ...snapshot, limits: { ...snapshot.limits, stale: true, error: 'No connection to the shelter server' } } : snapshot;
  state = derive(shown, { now: lost ? snapshot.at : Date.now(), whatIf: settings.whatIf });
  const events = diffStates(prevState, state);
  // The first state after a (re)connect is not news: do not replay arrivals as sound.
  if (prevState) for (const e of events) audio.event(e);
  pendingEvents.push(...events);
  if (pendingEvents.length > MAX_PENDING_EVENTS) pendingEvents.splice(0, pendingEvents.length - MAX_PENDING_EVENTS);
  prevState = state;
  audio.update(lost ? null : state);   // no alarms for a picture of the past
  ui.update(state, { liveStatus });
}

// ── HUD ─────────────────────────────────────────────────────────────────────
let selection = null;
function select(pick) {
  selection = pick;
  world.setSelection(pick);
  ui.inspect(pick);
}

const ui = createUI({
  root: document.getElementById('hud'),
  actions: {
    setWhatIf(mult) { settings.whatIf = Math.max(0.1, Math.min(10, Number(mult) || 1)); refreshState(); },
    setSource(src) { startSource(src); },
    setMuted(muted) { settings.muted = !!muted; audio.setMuted(settings.muted); if (!settings.muted) audio.unlock(); },
    setLayout(mode) { settings.layout = mode; fit(); },
    select,
    /** Answer (or hand back) an agent's question; the server passes it to the waiting hook. */
    async answerQuestion(body) {
      try {
        const res = await fetch('/api/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (res.ok) { refreshSoon(); return { ok: true }; }
        const why = await res.json().catch(() => null);
        return { ok: false, error: why?.error ?? `The server said ${res.status}.` };
      } catch {
        return { ok: false, error: 'No connection to the shelter server.' };
      }
    },
  },
});

// ── canvas sizing: integer scale, layout chosen from the stage's shape ──────
let scale = 1;
function fit() {
  const availW = stage.clientWidth, availH = stage.clientHeight;
  const want = settings.layout === 'auto' ? (availW < 560 || availW / Math.max(1, availH) < 0.8 ? 'compact' : 'full') : settings.layout;
  if (world.layout !== want) world.setLayout(want);
  const { w, h } = world.size;
  // Fit the width; a tall shelter may scroll vertically inside the stage.
  scale = Math.max(1, Math.floor(Math.min(availW / w, Math.max(availH / h, 1))));
  if (w * scale > availW && scale > 1) scale--;
  canvas.style.width = `${w * scale}px`;
  canvas.style.height = `${h * scale}px`;
  document.documentElement.dataset.layout = want;
}
new ResizeObserver(fit).observe(stage);

function toLogical(ev) {
  const r = canvas.getBoundingClientRect();
  return { x: Math.floor(((ev.clientX - r.left) / r.width) * canvas.width), y: Math.floor(((ev.clientY - r.top) / r.height) * canvas.height) };
}
canvas.addEventListener('click', (ev) => {
  audio.unlock();
  const { x, y } = toLogical(ev);
  select(world.pick(x, y));
});
canvas.addEventListener('mousemove', (ev) => {
  const { x, y } = toLogical(ev);
  canvas.style.cursor = world.pick(x, y) ? 'pointer' : 'default';
});
window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') select(null); });
window.addEventListener('pointerdown', () => audio.unlock(), { once: true });

// ── main loop ───────────────────────────────────────────────────────────────
let fb = new Framebuffer(world.size.w, world.size.h);
let last = performance.now();

// The data runs on a timer, not on animation frames: a hidden tab gets no frames, but its
// alerts, screen-reader announcements and sound must still follow what happens.
function refreshSafely() {
  try { refreshState(); } catch (e) { console.error('[shelter] refresh failed', e); }
}

function frame(nowMs) {
  try {
    const dt = Math.min(0.1, (nowMs - last) / 1000);
    last = nowMs;
    world.update(dt, state, pendingEvents);
    pendingEvents = [];
    const { w, h } = world.size;
    if (fb.w !== w || fb.h !== h) { fb = new Framebuffer(w, h); fit(); }
    world.render(fb);
    presenter.present(fb);
    if (selection) ui.track?.(world.locate(selection), { scale, canvas });
  } catch (e) {
    console.error('[shelter] frame failed', e);   // one bad frame must not stop the shelter
  } finally {
    requestAnimationFrame(frame);
  }
}

startSource(settings.source);
fit();
refreshSafely();
setInterval(refreshSafely, 250);
requestAnimationFrame(frame);

// Handy for debugging from the console.
window.shelter = { world, get state() { return state; }, get snapshot() { return snapshot; }, settings, select };
