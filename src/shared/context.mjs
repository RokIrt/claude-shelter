// An agent's context and what it does to its temper. Pure, isomorphic, no I/O.
//
// How much context is too much depends on the model: on its context window, the most tokens
// it takes in one request. The current models have a 1M window, older ones 200k. Claude Code
// does not fill a 1M window: by default it compacts a conversation at 400k (the "auto"
// auto-compact window), because a long context costs more on every request and answers get
// worse as it grows. On a 200k window it uses the whole window. That default is the agent's
// context limit here. Like every other limit in the shelter it escalates in three steps: at
// WARN_PCT and CRITICAL_PCT of the limit and once it is exceeded, which only an agent whose
// auto-compact window was raised can do.
import { CONTEXT_WINDOW_1M, CONTEXT_WINDOW_200K, CONTEXT_LIMIT_1M, WARN_PCT, CRITICAL_PCT } from './contract.mjs';

/** The word for each anger stage. */
export const ANGER_WORD = Object.freeze(['calm', 'angry', 'furious', 'raging']);

// The first version of each family that runs with the 1M window in Claude Code unasked.
// Earlier ones have 200k (Opus 4.6 and Sonnet 4.6 reach 1M only as their "[1m]" variant).
const WINDOW_1M_SINCE = { opus: [4, 7], sonnet: [5, 0], haiku: [5, 5] };
// 'claude-opus-4-8', 'Opus 4.8', 'claude-sonnet-5', 'claude-haiku-4-5-20251001' (a date is no version)
const FAMILY = /(opus|sonnet|haiku)(?:[-_ .]?(\d{1,2})(?!\d)(?:[-_.](\d{1,2})(?!\d))?)?/;
// 'claude-3-5-sonnet-20241022': the oldest ids carry the version before the family
const VERSION_BEFORE = /(\d{1,2})(?:[-_.](\d{1,2}))?[-_ ]$/;

/**
 * Context window of a model, in tokens: CONTEXT_WINDOW_1M or CONTEXT_WINDOW_200K.
 * @param {string} model raw model id or alias ('claude-fable-5-2', 'opus[1m]')
 * @param {number|null} [context] what the agent holds now: more than 200k proves the large
 *   window whatever the name says (a "[1m]" variant, which the transcript does not record)
 */
export function contextWindowOf(model, context) {
  const id = String(model ?? '').toLowerCase();
  if (context > CONTEXT_WINDOW_200K || id.includes('[1m]')) return CONTEXT_WINDOW_1M;
  const m = FAMILY.exec(id);
  // Fable, Mythos, and names nobody knows: Claude Code assumes 1M for those as well.
  if (!m) return CONTEXT_WINDOW_1M;
  let major = m[2], minor = m[3];
  if (major == null) {
    const before = VERSION_BEFORE.exec(id.slice(0, m.index));
    if (!before) return CONTEXT_WINDOW_1M;   // a bare alias ('opus') is the current model
    [, major, minor] = before;
  }
  const [sinceMajor, sinceMinor] = WINDOW_1M_SINCE[m[1]];
  const large = Number(major) > sinceMajor || (Number(major) === sinceMajor && Number(minor ?? 0) >= sinceMinor);
  return large ? CONTEXT_WINDOW_1M : CONTEXT_WINDOW_200K;
}

/**
 * Context limit of an agent on that model, in tokens: what its context should stay within.
 * CONTEXT_LIMIT_1M (400k) on a 1M window, the whole window on a 200k one.
 */
export function contextLimitOf(model, context) {
  return Math.min(contextWindowOf(model, context), CONTEXT_LIMIT_1M);
}

/** How full a context is, in percent of its limit (can pass 100); null when it is not known. */
export function contextPct(context, limit) {
  return Number.isFinite(context) && context >= 0 && limit > 0 ? (100 * context) / limit : null;
}

/**
 * Anger stage of an agent holding `context` tokens against its limit: 0 calm, 1 angry
 * (WARN_PCT of the limit), 2 furious (CRITICAL_PCT), 3 raging (over the limit). 0 when it is
 * not known.
 */
export function angerStage(context, limit) {
  const pct = contextPct(context, limit);
  if (pct == null || pct < WARN_PCT) return 0;
  return pct < CRITICAL_PCT ? 1 : pct <= 100 ? 2 : 3;
}
