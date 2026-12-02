// An agent's open question to the user (the AskUserQuestion tool). Pure, isomorphic.
//
// The text comes from a transcript, or from whatever server sent the snapshot, so it is
// never trusted: everything is checked, flattened to one line and clipped here, and the
// same function accepts its own output (derive() runs it again on every snapshot).

/** AskUserQuestion allows 1-4 questions with 2-4 options; the header is meant to be short. */
export const QUESTION_LIMITS = Object.freeze({ items: 4, options: 6, question: 300, header: 16, label: 60, description: 160 });

/** One line, at most `max` characters, or null when empty. */
function line(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

function item(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const question = line(raw.question, QUESTION_LIMITS.question);
  if (!question) return null;
  const options = [];
  for (const o of Array.isArray(raw.options) ? raw.options : []) {
    const label = o && typeof o === 'object' ? line(o.label, QUESTION_LIMITS.label) : null;
    if (!label) continue;
    options.push({ label, description: line(o.description, QUESTION_LIMITS.description) });
    if (options.length >= QUESTION_LIMITS.options) break;
  }
  return { header: line(raw.header, QUESTION_LIMITS.header), question, multiSelect: raw.multiSelect === true, options };
}

/**
 * @typedef {{header:string|null, question:string, multiSelect:boolean,
 *            options:{label:string, description:string|null}[]}} QuestionItem
 * @typedef {{id:string, at:number|null, items:QuestionItem[], answerable?:true, expiresAt?:number}} Question
 *   answerable: handed over by the shelter's hook, so it can be answered in the shelter until expiresAt
 */

/**
 * A question from AskUserQuestion's input ({questions:[...]}), or from a Question already
 * normalised ({items:[...]}).
 * @param {unknown} input
 * @param {string} id   the tool_use id that asked it
 * @param {number|null} at  when it was asked (epoch ms)
 * @returns {Question|null} null when there is no usable question in it
 */
export function normalizeQuestion(input, id, at) {
  if (!input || typeof input !== 'object' || typeof id !== 'string' || !id) return null;
  const list = Array.isArray(input.questions) ? input.questions : Array.isArray(input.items) ? input.items : [];
  const items = [];
  for (const raw of list) {
    const it = item(raw);
    if (it) items.push(it);
    if (items.length >= QUESTION_LIMITS.items) break;
  }
  if (!items.length) return null;
  const out = { id, at: Number.isFinite(at) ? at : null, items };
  // Asked through the shelter's hook: it can be answered by clicking, until expiresAt.
  if (input.answerable === true) out.answerable = true;
  if (input.answerable === true && Number.isFinite(input.expiresAt)) out.expiresAt = input.expiresAt;
  return out;
}
