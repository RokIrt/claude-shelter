// Wording for the HUD: turns LimitViews and statuses into short, concrete labels.
import { formatCountdown, formatDuration, formatTokens, smokeStage, smokeOf } from '/src/shared/forecast.mjs';
import { ANGER_WORD } from '/src/shared/context.mjs';
import { CONTEXT_WINDOW_200K } from '/src/shared/contract.mjs';

export { formatCountdown, formatDuration, formatTokens, smokeStage, smokeOf };

export const pct = (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : '--');

/** 'x1.5', 'x0.25', 'x2' */
export function multLabel(m) {
  const r = Math.round(m * 100) / 100;
  return `x${String(r)}`;
}

/** Tone names used by the stylesheet: good | warn | bad | dim | info. */
export const LEVEL_TONE = { ok: 'good', warn: 'warn', critical: 'crit', exhausted: 'bad' };

/** The word shown beside a bar, so the level never rests on colour alone. */
export function levelWord(limit) {
  if (!limit) return '--';
  if (limit.level === 'exhausted') return limit.scope === 'model' ? 'FIRE' : limit.scope === 'session' ? 'TRIPPED' : 'MELTDOWN';
  return { ok: 'OK', warn: 'WARN', critical: 'CRIT' }[limit.level] ?? String(limit.level).toUpperCase();
}

/** 'Session', 'Weekly', 'Fable' */
export function shortLabel(limit) {
  if (limit.scope === 'session') return 'Session';
  if (limit.scope === 'weekly') return 'Weekly';
  return limit.label.replace(/\s*weekly$/i, '');
}

/** What the allowance stands for in the shelter. */
export function metaphor(limit) {
  return limit.scope === 'session' ? 'switchboard' : limit.scope === 'weekly' ? 'reactor' : 'machine';
}

/**
 * The projection line of a meter: main text, an optional extra that is dropped when
 * the meter is narrow, and a tone.
 */
export function forecastShort(limit) {
  if (limit.level === 'exhausted') return { main: 'USED UP', extra: '', tone: 'bad' };
  if (limit.ratePctPerHour == null) return { main: 'NO FORECAST YET', short: 'NO FCST', extra: '', tone: 'dim' };
  if (limit.survives === true) return { main: 'REACHES RESET', short: '✓ LASTS', extra: '', tone: 'good' };
  if (limit.survives === false && limit.exhaustInMs != null) {
    return {
      main: `OUT IN ${formatCountdown(limit.exhaustInMs)}`,
      short: `OUT ${formatCountdown(limit.exhaustInMs)}`,
      extra: limit.shortfallMs != null ? `${formatCountdown(limit.shortfallMs)} SHORT` : '',
      tone: limit.level === 'ok' ? 'warn' : 'bad',
    };
  }
  if (limit.exhaustInMs != null) return { main: `LASTS ${formatCountdown(limit.exhaustInMs)}`, extra: '', tone: 'dim' };
  return { main: 'STEADY', extra: '', tone: 'good' };
}

/** Full-sentence projection for the inspector. */
export function exhaustText(limit) {
  if (limit.level === 'exhausted') return 'Allowance used up';
  if (limit.ratePctPerHour == null) return 'Unknown: not enough history yet';
  if (limit.survives === true) return 'Not before the reset';
  if (limit.exhaustInMs == null) return 'Not burning right now';
  const when = `in ${formatDuration(limit.exhaustInMs)}`;
  if (limit.survives === false && limit.shortfallMs != null) return `${when}, ${formatDuration(limit.shortfallMs)} before the reset`;
  return `${when} at this rate`;
}

/** Does it reach the reset? */
export function reachesText(limit) {
  if (limit.level === 'exhausted') return limit.resetInMs != null ? `No: already out, ${formatDuration(limit.resetInMs)} to go` : 'No: already out';
  if (limit.survives === true) return 'Yes';
  if (limit.survives === false) return limit.shortfallMs != null ? `No: ${formatDuration(limit.shortfallMs)} short` : 'No';
  return limit.resetInMs == null ? 'No reset time reported' : 'Unknown yet';
}

export function resetText(limit, now) {
  if (limit.resetInMs == null) return 'not reported';
  const at = limit.resetsAt != null ? clockLabel(limit.resetsAt, now) : '';
  return at ? `${formatCountdown(limit.resetInMs)} (${at})` : formatCountdown(limit.resetInMs);
}

/** 'Thu 14:05' or just '14:05' when it is today. */
export function clockLabel(at, now) {
  try {
    const d = new Date(at), n = new Date(now);
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === n.toDateString()) return hm;
    return `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
  } catch { return ''; }
}

export function burnText(limit, whatIf) {
  if (limit.ratePctPerHour == null) return 'not enough history yet';
  const r = limit.ratePctPerHour;
  const txt = `${r >= 10 ? r.toFixed(0) : r >= 1 ? r.toFixed(1) : r.toFixed(2)} %/h`;
  return whatIf !== 1 ? `${txt} (preview ${multLabel(whatIf)})` : txt;
}

export const perMin = (n) => `${formatTokens(n)}/min`;

/**
 * Smoke in words, by stage (forecast.smokeStage); null when there is none.
 * @param {string} [what] whose allowance it is about: 'its allowance', 'the session allowance'
 */
export function smokeText(smoke, what = 'its allowance') {
  return [null,
    `A wisp: ${what} is projected to run out before the reset`,
    `Smoking: ${what} will run out well before the reset`,
    `Billowing: ${what} is about to run out`,
  ][smokeStage(smoke)];
}

/** Tone of a smoke or anger stage (1..3). */
export const STAGE_TONE = [undefined, 'warn', 'warn', 'bad'];

/** 'angry' | 'furious' | 'raging' for a resident whose context is too full, else its mood. */
export const moodWord = (r) => (r.mood === 'angry' ? ANGER_WORD[r.angerStage] ?? 'angry' : r.mood);

/** '372k of the 400k limit (93%)', with the temper it has put the agent in. */
export function contextText(r) {
  if (r.context == null) return 'not known yet';
  const full = `${formatTokens(r.context)} of the ${formatTokens(r.contextLimit)} limit (${pct((100 * r.context) / r.contextLimit)})`;
  return r.mood === 'angry' ? `${full} · ${ANGER_WORD[r.angerStage] ?? 'angry'}` : full;
}

/** A window size without the needless decimal: '1M', '200k'. */
const windowSize = (n) => formatTokens(n).replace('.0', '');

/** Where an agent's context limit comes from: the window of its model. */
export function contextLimitText(r) {
  const limit = formatTokens(r.contextLimit), window = windowSize(r.contextWindow);
  return r.contextWindow > CONTEXT_WINDOW_200K
    ? `${limit} of its ${window} window: where Claude Code compacts by default`
    : `${limit}: the whole window of its model`;
}

/** Why a resident is in a temper, for the inspector's note; null when it is calm. */
export function temperNote(r) {
  if (!(r.angerStage > 0)) return null;
  const limit = `its ${formatTokens(r.contextLimit)} limit`;
  if (r.angerStage === 1) return `${r.name} is angry: its context is getting close to ${limit}.`;
  if (r.angerStage === 2) return `${r.name} is furious: its context is almost at ${limit}. Compacting or clearing it would calm it down.`;
  return `${r.name} is raging: its context is over ${limit}. Compact or clear it.`;
}

/** Group digits: 12345 -> '12,345'. */
export function num(n) {
  if (n == null || !Number.isFinite(n)) return '--';
  try { return Math.round(n).toLocaleString('en-US'); } catch { return String(Math.round(n)); }
}

/** Elapsed time that visibly ticks: '45s', '12m 05s', '1h 20m'. */
export const elapsed = (ms) => formatCountdown(Math.max(0, ms));
