// An agent's context and what it does to its temper. Pure, isomorphic, no I/O.
//
// Every agent has the same context limit, CONTEXT_LIMIT_TOKENS, whatever window its model
// could hold: past it a conversation is slow, costly and overdue for compacting. Like every
// other limit in the shelter it escalates in three steps, at WARN_PCT and CRITICAL_PCT of
// the limit and once it is exceeded.
import { CONTEXT_LIMIT_TOKENS, WARN_PCT, CRITICAL_PCT } from './contract.mjs';

/** The word for each anger stage. */
export const ANGER_WORD = Object.freeze(['calm', 'angry', 'furious', 'raging']);

/** How full a context is, in percent of the limit (can pass 100); null when it is not known. */
export function contextPct(context) {
  return Number.isFinite(context) && context >= 0 ? (100 * context) / CONTEXT_LIMIT_TOKENS : null;
}

/**
 * Anger stage of an agent holding `context` tokens: 0 calm, 1 angry (WARN_PCT of the limit,
 * 80k), 2 furious (CRITICAL_PCT, 92k), 3 raging (over the limit). 0 when it is not known.
 */
export function angerStage(context) {
  const pct = contextPct(context);
  if (pct == null || pct < WARN_PCT) return 0;
  return pct < CRITICAL_PCT ? 1 : pct <= 100 ? 2 : 3;
}
