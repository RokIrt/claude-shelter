// The question desk: questions agents ask the user (AskUserQuestion), handed over by the
// shelter's hook (hooks/ask-in-shelter.mjs) while Claude Code waits, so they can be answered
// by clicking in the shelter. Node only, no I/O.
//
// A question is open until it is answered here, released ("answer in the terminal"),
// replaced by a newer question of the same session, withdrawn by its hook, or until
// waitMs passes. Every way out but an answer resolves with null, and the hook then steps
// aside so Claude Code asks in the terminal as usual: nothing is ever lost by waiting here.
import { normalizeQuestion } from '../shared/question.mjs';
import { isSafeId } from './sessions.mjs';

/** How long the shelter holds a question before handing it back to the terminal. */
export const DEFAULT_WAIT_MS = 60_000;
/** Longest free-text answer accepted ("Other"). */
export const MAX_TEXT = 2000;

/**
 * @typedef {{answers: Object<string,string>}} Answer   question text (as asked) -> answer
 */

export class QuestionDesk {
  /** @param {{now?:()=>number, waitMs?:number}} [opts] */
  constructor({ now = Date.now, waitMs = DEFAULT_WAIT_MS } = {}) {
    this.now = now;
    this.waitMs = waitMs;
    /** @type {Map<string, {sessionId:string, question:object, texts:string[], resolve:Function, timer:any}>} */
    this.open = new Map();   // tool_use id -> open question
  }

  /**
   * A hook hands over a question.
   * @param {{sessionId:string, toolUseId:string, input:object}} ask
   * @returns {{question:object, done:Promise<Answer|null>}|null} null when there is nothing
   *   usable to show (the hook steps aside at once)
   */
  ask(ask) {
    if (!ask || !isSafeId(ask.sessionId) || typeof ask.toolUseId !== 'string' || !ask.toolUseId || ask.toolUseId.length > 200) return null;
    // Keep each shown question next to the exact text it was asked with: Claude Code
    // matches answers to questions by that text.
    const items = [], texts = [];
    for (const raw of Array.isArray(ask.input?.questions) ? ask.input.questions : []) {
      const q = normalizeQuestion({ questions: [raw] }, ask.toolUseId, null);
      if (!q) continue;
      items.push(q.items[0]);
      texts.push(raw.question);
      if (items.length >= 4) break;
    }
    if (!items.length) return null;

    // One open question per session: a newer one means the older was dealt with elsewhere.
    for (const [id, o] of this.open) if (o.sessionId === ask.sessionId) this.#settle(id, null);
    this.#settle(ask.toolUseId, null);

    const at = this.now();
    const question = { id: ask.toolUseId, at, items, answerable: true, expiresAt: at + this.waitMs };
    let resolve;
    const done = new Promise((r) => { resolve = r; });
    // close() clears it on shutdown, so it never keeps a stopping process alive.
    const timer = setTimeout(() => this.#settle(ask.toolUseId, null), this.waitMs);
    this.open.set(ask.toolUseId, { sessionId: ask.sessionId, question, texts, resolve, timer });
    return { question, done };
  }

  /** Open questions, oldest first: [{sessionId, question}]. */
  pending() {
    return [...this.open.values()].map((o) => ({ sessionId: o.sessionId, question: o.question }));
  }

  /** The open question of a session, or null. */
  forSession(sessionId) {
    for (const o of this.open.values()) if (o.sessionId === sessionId) return o.question;
    return null;
  }

  /**
   * Answer from the shelter: one entry per question, in order, each {labels?:string[], text?:string}.
   * labels must be options of that question (one, unless it is multi-select); text is a
   * free answer of its own ("Other"). Multiple parts are joined with ", " as Claude Code does.
   * @returns {{ok:true}|{error:'unknown'|'invalid', message:string}}
   */
  answer(id, answers) {
    const o = this.open.get(id);
    if (!o) return { error: 'unknown', message: 'That question is no longer open.' };
    const items = o.question.items;
    if (!Array.isArray(answers) || answers.length !== items.length) return { error: 'invalid', message: 'Answer every question.' };
    const out = {};
    for (let i = 0; i < items.length; i++) {
      const it = items[i], a = answers[i];
      if (!a || typeof a !== 'object') return { error: 'invalid', message: 'Malformed answer.' };
      const labels = Array.isArray(a.labels) ? a.labels : [];
      const text = typeof a.text === 'string' ? a.text.replace(/\s+/g, ' ').trim() : '';
      if (text.length > MAX_TEXT) return { error: 'invalid', message: 'That answer is too long.' };
      if (labels.some((l) => typeof l !== 'string' || !it.options.some((opt) => opt.label === l))) {
        return { error: 'invalid', message: `Not an option of "${it.header ?? it.question}".` };
      }
      if (new Set(labels).size !== labels.length || (!it.multiSelect && labels.length + (text ? 1 : 0) > 1)) {
        return { error: 'invalid', message: `Pick one answer for "${it.header ?? it.question}".` };
      }
      const parts = [...labels, ...(text ? [text] : [])];
      if (!parts.length) return { error: 'invalid', message: `"${it.header ?? it.question}" has no answer yet.` };
      out[o.texts[i]] = parts.join(', ');
    }
    this.#settle(id, { answers: out });
    return { ok: true };
  }

  /** "Answer in the terminal": hand the question back now. */
  release(id) { return this.#settle(id, null); }

  /** Its hook went away (Claude Code stopped waiting): forget it. */
  cancel(id) { this.#settle(id, null); }

  /** Shutdown: every open question goes back to its terminal. */
  close() { for (const id of [...this.open.keys()]) this.#settle(id, null); }

  #settle(id, result) {
    const o = this.open.get(id);
    if (!o) return false;
    this.open.delete(id);
    clearTimeout(o.timer);
    o.resolve(result);
    return true;
  }
}
