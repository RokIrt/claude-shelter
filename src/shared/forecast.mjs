// Burn-rate estimation and allowance forecasting. Pure, isomorphic, no I/O.
import { WARN_PCT, CRITICAL_PCT, EXHAUSTED_PCT } from './contract.mjs';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

/**
 * How far back the burn rate looks. A session window is short, so only the last hour
 * matters; weekly windows average over a day so one busy hour does not predict doom.
 */
export const LOOKBACK_MS = Object.freeze({ session: 60 * MIN, weekly: 24 * HOUR, model: 24 * HOUR });

/** How long each allowance window lasts: it began this long before its reset, at 0 %. */
export const WINDOW_MS = Object.freeze({ session: 5 * HOUR, weekly: 7 * DAY, model: 7 * DAY });

/** A forecast becomes an "approaching" warning when exhaustion is this close. */
export const NEAR_MS = Object.freeze({ session: 45 * MIN, weekly: 12 * HOUR, model: 12 * HOUR });

/**
 * Least history a rate is estimated from. A whole-percent tick over a few minutes says
 * something about a 5-hour session, nothing about a week.
 */
export const MIN_SPAN_MS = Object.freeze({ session: 10 * MIN, weekly: 3 * HOUR, model: 3 * HOUR });

/**
 * Estimate the burn rate of one allowance window, in percent per hour: the usage gained
 * across the lookback divided by the time it took. That is the true average however the
 * usage was spread (a workday and a quiet night average out); a fitted slope is not.
 *
 * Readings form a step function: a reading holds until the next one, so the last reading
 * before the lookback gives the level at its start (compacted history keeps only the ends
 * of a flat stretch, see collector/samples.mjs).
 * @param {{at:number, percent:number}[]} samples readings from the CURRENT window only
 *   (the caller drops readings from before the last reset); any order.
 * @param {number} now epoch ms
 * @param {{scope?:'session'|'weekly'|'model', lookbackMs?:number, minSpanMs?:number, windowStartMs?:number}} [opts]
 *   windowStartMs: when the allowance window began (its reset minus WINDOW_MS), at 0 %
 * @returns {number|null} percent per hour (>= 0), or null when there is not enough history
 *   (the readings cover less than minSpanMs, by default MIN_SPAN_MS of the scope).
 */
export function estimateRate(samples, now, opts = {}) {
  if (!Array.isArray(samples) || !samples.length) return null;
  const scope = opts.scope ?? 'weekly';
  const lookback = opts.lookbackMs ?? LOOKBACK_MS[scope] ?? LOOKBACK_MS.weekly;
  const minSpan = opts.minSpanMs ?? MIN_SPAN_MS[scope] ?? MIN_SPAN_MS.weekly;
  const start = now - lookback;
  const pts = samples
    .filter((s) => s && Number.isFinite(s.at) && Number.isFinite(s.percent) && s.at <= now)
    .sort((a, b) => a.at - b.at);
  if (!pts.length) return null;
  let i = pts.findIndex((p) => p.at > start);
  if (i < 0) i = pts.length;
  const last = pts[pts.length - 1];
  if (last === pts[i - 1]) return null;    // nothing inside the lookback
  let first;
  const w = opts.windowStartMs;
  if (i > 0) {
    first = { at: start, percent: pts[i - 1].percent };
  } else if (Number.isFinite(w) && w < pts[0].at) {
    // No reading from the start of the lookback (history began later, e.g. the shelter was
    // not running). The window began at 0 % at w: inside the lookback that is the level
    // there; before it, the level at the lookback's start lies on the line from (w, 0) to the
    // first reading. Without this a busy first hour would be taken for the whole day.
    first = w >= start ? { at: w, percent: 0 } : { at: start, percent: (pts[0].percent * (start - w)) / (pts[0].at - w) };
  } else {
    first = pts[0];
  }
  if (last.at - first.at < minSpan) return null;
  // Spread over the time up to now: usage that ended a while ago counts as a lower rate.
  const rate = ((last.percent - first.percent) / (now - first.at)) * HOUR;
  return Math.max(0, Math.round(rate * 1000) / 1000);
}

/** 'in 2 hours' style durations: '45 seconds', '25 minutes', '2 hours', '3 days'. */
export function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return 'unknown';
  ms = Math.max(0, ms);
  const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (ms < 90_000) return ms < 45_000 ? plural(Math.max(1, Math.round(ms / 1000)), 'second') : '1 minute';
  if (ms < 90 * MIN) return plural(Math.round(ms / MIN), 'minute');
  if (ms < 36 * HOUR) return plural(Math.round(ms / HOUR), 'hour');
  return plural(Math.round(ms / DAY), 'day');
}

/** Compact countdown: '2d 4h', '1h 20m', '12m 05s', '45s'. */
export function formatCountdown(ms) {
  if (ms == null || !Number.isFinite(ms)) return '--';
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${pad(m)}m`;
  if (m > 0) return `${m}m ${pad(s)}s`;
  return `${s}s`;
}

/** Compact token counts: 950, 12.3k, 4.1M, 2.0B. */
export function formatTokens(n) {
  if (n == null || !Number.isFinite(n)) return '--';
  const a = Math.abs(n);
  if (a < 1000) return String(Math.round(n));
  if (a < 1e6) return (n / 1e3).toFixed(a < 1e4 ? 1 : 0) + 'k';
  if (a < 1e9) return (n / 1e6).toFixed(a < 1e7 ? 1 : 0) + 'M';
  return (n / 1e9).toFixed(1) + 'B';
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * Project one allowance row forward.
 * @param {import('./contract.mjs').LimitRow} row
 * @param {number} now
 * @param {number} whatIf usage-rate multiplier (1 = actual)
 * @param {boolean} stale
 * @returns {import('./contract.mjs').LimitView}
 */
export function projectLimit(row, now, whatIf = 1, stale = false) {
  const percent = Number(row.percent) || 0;
  const resetsAt = Number.isFinite(row.resetsAt) ? row.resetsAt : null;
  const resetInMs = resetsAt == null ? null : Math.max(0, resetsAt - now);
  const rate = row.ratePctPerHour == null ? null : Math.max(0, row.ratePctPerHour * whatIf);
  const exhausted = percent >= EXHAUSTED_PCT;

  let exhaustInMs = null, survives = null, shortfallMs = null;
  if (exhausted) {
    exhaustInMs = 0; survives = false; shortfallMs = resetInMs;
  } else if (rate != null) {
    if (rate <= 0) {
      survives = true;
    } else {
      exhaustInMs = ((EXHAUSTED_PCT - percent) / rate) * HOUR;
      if (resetInMs != null) {
        survives = exhaustInMs >= resetInMs;
        shortfallMs = survives ? null : resetInMs - exhaustInMs;
      }
    }
  }

  const near = NEAR_MS[row.scope] ?? NEAR_MS.model;
  let level = exhausted ? 'exhausted' : percent >= CRITICAL_PCT ? 'critical' : percent >= WARN_PCT ? 'warn' : 'ok';
  if (!exhausted && survives === false && exhaustInMs != null) {
    if (exhaustInMs <= near / 4 && level !== 'critical') level = 'critical';
    else if (exhaustInMs <= near && level === 'ok') level = 'warn';
  }

  const view = {
    id: row.id, scope: row.scope, modelKey: row.modelKey ?? null, label: row.label,
    percent, resetsAt, resetInMs, ratePctPerHour: rate,
    exhaustInMs, survives, shortfallMs, spareAtResetPct: null, level, forecast: '', stale: !!stale,
  };
  if (survives === true && resetInMs != null && rate != null) {
    view.spareAtResetPct = Math.max(0, Math.round(100 - Math.min(100, percent + (rate * resetInMs) / HOUR)));
  }
  view.forecast = forecastSentence(view);
  return view;
}

function subject(v) {
  if (v.scope === 'model') return `${v.label.replace(/\s*weekly$/i, '')} machine`;
  if (v.scope === 'session') return 'Switchboard';
  return 'Central power';
}

/** One concrete sentence about where this allowance is heading. */
export function forecastSentence(v) {
  const who = subject(v);
  const reset = v.resetInMs == null ? '' : ` Reset in ${formatDuration(v.resetInMs)}.`;
  if (v.level === 'exhausted') {
    if (v.scope === 'model') return `${who} is down: allowance used up.${reset}`;
    if (v.scope === 'session') return `Switchboard tripped: session allowance used up.${reset}`;
    return `Reactor meltdown: weekly allowance used up.${reset}`;
  }
  if (v.ratePctPerHour == null) return 'Not enough history to forecast yet.';
  if (v.ratePctPerHour <= 0) return `${who} is holding steady: no recent usage.`;
  if (v.survives === false) {
    if (v.scope === 'model') return `${who} projected to overheat in ${formatDuration(v.exhaustInMs)}`;
    if (v.scope === 'session') return `Switchboard projected to trip in ${formatDuration(v.exhaustInMs)}`;
    return `Central power will run out ${formatDuration(v.shortfallMs)} before reset`;
  }
  if (v.survives === true && v.resetInMs != null) {
    const spare = v.spareAtResetPct ?? Math.max(0, Math.round(100 - Math.min(100, v.percent + (v.ratePctPerHour * v.resetInMs) / HOUR)));
    if (v.scope === 'model') return `${who} should reach its reset with about ${spare}% to spare`;
    if (v.scope === 'session') return `Session power should last until reset, with about ${spare}% to spare`;
    return `Central power should reach the weekly reset with about ${spare}% to spare`;
  }
  return `${who} would last about ${formatDuration(v.exhaustInMs)} at this rate`;
}

/**
 * Heat 0..1 of an allowance: from how full it is, raised when the forecast says it
 * will run out before its reset (so a what-if preview visibly changes heat).
 * @param {import('./contract.mjs').LimitView} v
 */
export function heatOf(v) {
  if (!v) return 0;
  if (v.level === 'exhausted') return 1;
  const p = clamp01((v.percent - 45) / 55);
  const pctHeat = p * p * (3 - 2 * p);
  let fcHeat = 0;
  if (v.survives === false && v.exhaustInMs != null) {
    // Far-off trouble is only a little warmth; it climbs as exhaustion comes within reach.
    const near = NEAR_MS[v.scope] ?? NEAR_MS.model;
    const closeness = clamp01(1 - v.exhaustInMs / (4 * near));
    fcHeat = closeness > 0 ? 0.3 + 0.65 * closeness : 0.12;
  }
  const floor = v.level === 'critical' ? 0.82 : v.level === 'warn' ? 0.62 : 0;
  return clamp01(Math.max(pctHeat, fcHeat, floor));
}

/** Smoke at which stage 2 (a steady column) and stage 3 (billowing) begin. */
export const SMOKE_COLUMN = 0.4, SMOKE_BILLOW = 0.7;

/**
 * Smoke 0..1 of an allowance that is projected to be used up before its reset. It starts as
 * a wisp while the end is still far off and escalates with the allowance's level: each level
 * is a band of smoke (ok: a wisp, warn: a column, critical: billowing), and inside its band
 * the smoke grows as the end comes nearer or the allowance fills, whichever is further along.
 * 0 when it reaches the reset, when nothing is known, and when it is already used up (fire).
 * Follows the what-if multiplier like every forecast.
 * @param {import('./contract.mjs').LimitView|null} v
 */
export function smokeOf(v) {
  if (!v || v.level === 'exhausted' || v.survives !== false || v.exhaustInMs == null) return 0;
  const near = NEAR_MS[v.scope] ?? NEAR_MS.model;
  //                                      band            exhaustion from .. to   percent from .. to
  const [lo, hi, t0, t1, p0, p1] = v.level === 'critical' ? [SMOKE_BILLOW, 1, near / 4, 0, CRITICAL_PCT, EXHAUSTED_PCT]
    : v.level === 'warn' ? [SMOKE_COLUMN, SMOKE_BILLOW, near, near / 4, WARN_PCT, CRITICAL_PCT]
    : [0.15, SMOKE_COLUMN, 4 * near, near, 50, WARN_PCT];
  const byTime = clamp01((t0 - v.exhaustInMs) / (t0 - t1));
  const byFill = clamp01((v.percent - p0) / (p1 - p0));
  return Math.round((lo + (hi - lo) * Math.max(byTime, byFill)) * 1000) / 1000;
}

/** Smoke as a stage: 0 none, 1 a wisp, 2 a steady column, 3 billowing. */
export function smokeStage(smoke) {
  return !(smoke > 0) ? 0 : smoke < SMOKE_COLUMN ? 1 : smoke < SMOKE_BILLOW ? 2 : 3;
}
