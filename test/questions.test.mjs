// Answering an agent's question from the shelter: the desk that holds open questions,
// the HTTP endpoints for the hook and the page, the hook script and its installer.
//   node --test test/questions.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { QuestionDesk } from '../src/collector/questions.mjs';
import { createApp } from '../src/collector/http.mjs';
import { installHook, uninstallHook, HOOK_FILE } from '../src/collector/hook-install.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const T0 = Date.UTC(2026, 11, 2, 10, 0, 0);
const INPUT = {
  questions: [
    { question: 'Which colour do you prefer?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cool' }] },
    { question: 'Which  toppings?\n', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Ham' }, { label: 'Olives' }] },
  ],
};
const ASK = { sessionId: 'sess-1', toolUseId: 'toolu_1', input: INPUT };

function deskAt(t, opts = {}) {
  const clock = { t: T0 };
  const desk = new QuestionDesk({ now: () => clock.t, waitMs: 60_000, ...opts });
  t.after(() => desk.close());
  return { desk, clock };
}

// ───────────────────────────── the desk ─────────────────────────────

test('desk: a question waits for an answer given in the shelter', async (t) => {
  const { desk } = deskAt(t);
  const asked = desk.ask(ASK);
  assert.ok(asked, 'accepted');
  const [open] = desk.pending();
  assert.equal(open.sessionId, 'sess-1');
  assert.equal(open.question.id, 'toolu_1');
  assert.equal(open.question.answerable, true);
  assert.equal(open.question.expiresAt, T0 + 60_000);
  assert.equal(open.question.items[1].question, 'Which toppings?', 'shown normalised');
  assert.deepEqual(desk.forSession('sess-1'), open.question);

  const res = desk.answer('toolu_1', [{ labels: ['Blue'] }, { labels: ['Cheese', 'Olives'], text: 'extra basil' }]);
  assert.deepEqual(res, { ok: true });
  // the hook gets the original question texts as keys, as Claude Code expects them
  assert.deepEqual(await asked.done, { answers: { 'Which colour do you prefer?': 'Blue', 'Which  toppings?\n': 'Cheese, Olives, extra basil' } });
  assert.deepEqual(desk.pending(), [], 'answered: no longer open');
  assert.deepEqual(desk.answer('toolu_1', [{ labels: ['Red'] }, { labels: ['Ham'] }]).error, 'unknown', 'only once');
});

test('desk: answers are checked against the options', (t) => {
  const { desk } = deskAt(t);
  desk.ask(ASK);
  const bad = (answers) => desk.answer('toolu_1', answers);
  assert.equal(bad([{ labels: ['Green'] }, { labels: ['Ham'] }]).error, 'invalid', 'not an option');
  assert.equal(bad([{ labels: ['Red', 'Blue'] }, { labels: ['Ham'] }]).error, 'invalid', 'one only, unless multi-select');
  assert.equal(bad([{ labels: ['Red'] }]).error, 'invalid', 'every question needs an answer');
  assert.equal(bad([{ labels: [] }, { labels: ['Ham'] }]).error, 'invalid', 'an empty answer');
  assert.equal(bad([{ labels: ['Red'] }, { labels: ['Ham'] }, { labels: ['x'] }]).error, 'invalid', 'too many');
  assert.equal(bad('nope').error, 'invalid');
  assert.equal(bad([{ labels: ['Red'] }, { text: 'x'.repeat(2001) }]).error, 'invalid', 'free text is bounded');
  assert.equal(desk.pending().length, 1, 'still open after bad answers');
  assert.deepEqual(bad([{ text: '  Purple  ' }, { labels: ['Ham'] }]), { ok: true }, 'free text alone is an answer');
});

test('desk: released, timed out, replaced or closed questions go back to the terminal (null)', async (t) => {
  const { desk } = deskAt(t, { waitMs: 30 });
  const a = desk.ask(ASK);
  assert.equal(desk.release('toolu_1'), true);
  assert.equal(await a.done, null, 'released: answer it in the terminal');
  assert.equal(desk.release('toolu_1'), false);

  const b = desk.ask({ ...ASK, toolUseId: 'toolu_2' });
  assert.equal(await b.done, null, 'timed out');
  assert.deepEqual(desk.pending(), []);

  const { desk: d2 } = deskAt(t);
  const c = d2.ask({ ...ASK, toolUseId: 'toolu_3' });
  const d = d2.ask({ ...ASK, toolUseId: 'toolu_4' });
  assert.equal(await c.done, null, 'a newer question of the same session replaces it');
  assert.deepEqual(d2.pending().map((p) => p.question.id), ['toolu_4']);
  d2.cancel('toolu_4');
  assert.equal(await d.done, null, 'the hook went away');

  const e = d2.ask({ ...ASK, toolUseId: 'toolu_5' });
  d2.close();
  assert.equal(await e.done, null, 'shutdown');
});

test('desk: what is not a usable question is refused', (t) => {
  const { desk } = deskAt(t);
  assert.equal(desk.ask({ ...ASK, input: { questions: [] } }), null);
  assert.equal(desk.ask({ ...ASK, sessionId: '../x' }), null);
  assert.equal(desk.ask({ ...ASK, toolUseId: '' }), null);
  assert.equal(desk.ask(null), null);
  assert.deepEqual(desk.pending(), []);
});

// ───────────────────────────── HTTP ─────────────────────────────

function request(port, urlPath, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, path: urlPath, method, agent: false,
      headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-length': data.length } : {}), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function server(t, { desk = new QuestionDesk({ waitMs: 5000 }) } = {}) {
  t.after(() => desk.close());
  const a = createApp({ projectRoot: ROOT, getSnapshot: () => ({ v: 1 }), desk });
  const port = await a.listen(0);
  t.after(() => a.close());
  return { port, desk, origin: `http://127.0.0.1:${port}` };
}

const HOOK_HEADERS = { 'content-type': 'application/json', 'x-shelter-hook': '1' };
const hookBody = { session_id: 'sess-1', tool_use_id: 'toolu_h1', tool_input: INPUT };

test('http: the hook asks, the page answers, the hook gets the answer', async (t) => {
  const { port, desk, origin } = await server(t);
  const waiting = request(port, '/api/hook/ask', { headers: HOOK_HEADERS, body: hookBody });
  for (let i = 0; i < 50 && !desk.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(desk.pending()[0]?.question.id, 'toolu_h1', 'the question is open while the hook waits');

  const page = { 'content-type': 'application/json', origin };
  const wrong = await request(port, '/api/answer', { headers: page, body: { id: 'toolu_h1', answers: [{ labels: ['Green'] }, { labels: ['Ham'] }] } });
  assert.equal(wrong.status, 400);
  const ok = await request(port, '/api/answer', { headers: page, body: { id: 'toolu_h1', answers: [{ labels: ['Red'] }, { labels: ['Ham'] }] } });
  assert.deepEqual([ok.status, ok.json], [200, { ok: true }]);
  const res = await waiting;
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { answers: { 'Which colour do you prefer?': 'Red', 'Which  toppings?\n': 'Ham' } });
  assert.equal((await request(port, '/api/answer', { headers: page, body: { id: 'toolu_h1', answers: [{ labels: ['Red'] }, { labels: ['Ham'] }] } })).status, 404, 'gone once answered');
});

test('http: "answer in the terminal" releases the hook', async (t) => {
  const { port, desk, origin } = await server(t);
  const waiting = request(port, '/api/hook/ask', { headers: HOOK_HEADERS, body: hookBody });
  for (let i = 0; i < 50 && !desk.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  const rel = await request(port, '/api/answer', { headers: { 'content-type': 'application/json', origin }, body: { id: 'toolu_h1', release: true } });
  assert.equal(rel.status, 200);
  assert.deepEqual((await waiting).json, { release: true });
});

test('http: a hook that hangs up withdraws its question', async (t) => {
  const { port, desk } = await server(t);
  const req = http.request({ host: '127.0.0.1', port, path: '/api/hook/ask', method: 'POST', agent: false, headers: { host: `127.0.0.1:${port}`, ...HOOK_HEADERS } });
  req.on('error', () => {});
  req.end(JSON.stringify(hookBody));
  for (let i = 0; i < 50 && !desk.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(desk.pending().length, 1);
  req.destroy();
  for (let i = 0; i < 50 && desk.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(desk.pending(), []);
});

test('http: only this page may answer, and only a local non-browser client may ask', async (t) => {
  const { port, origin } = await server(t);
  const page = { 'content-type': 'application/json', origin };
  const body = { id: 'toolu_x', release: true };
  // answering
  assert.equal((await request(port, '/api/answer', { headers: { 'content-type': 'application/json' }, body })).status, 403, 'no Origin: not our page');
  assert.equal((await request(port, '/api/answer', { headers: { ...page, origin: 'https://evil.example' }, body })).status, 403, 'another site');
  assert.equal((await request(port, '/api/answer', { headers: { ...page, 'content-type': 'text/plain' }, body })).status, 415, 'a form post cannot pass for JSON');
  assert.equal((await request(port, '/api/answer', { headers: page, body: 'x'.repeat(70_000) })).status, 413);
  assert.equal((await request(port, '/api/answer', { headers: page, body: '{not json' })).status, 400);
  assert.equal((await request(port, '/api/answer', { headers: { ...page, host: 'evil.example' }, body })).status, 403, 'DNS rebinding');
  assert.equal((await request(port, '/api/answer', { method: 'GET', headers: { origin } })).status, 405);
  assert.equal((await request(port, '/api/answer', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status, 403, 'no preflight is ever granted');
  // asking
  assert.equal((await request(port, '/api/hook/ask', { headers: { ...HOOK_HEADERS, origin }, body: hookBody })).status, 403, 'a browser cannot pose as the hook');
  assert.equal((await request(port, '/api/hook/ask', { headers: { 'content-type': 'application/json' }, body: hookBody })).status, 403, 'the hook says who it is');
  const junk = await request(port, '/api/hook/ask', { headers: HOOK_HEADERS, body: { session_id: 's', tool_use_id: 't', tool_input: { questions: [] } } });
  assert.deepEqual([junk.status, junk.json], [200, { release: true }], 'nothing to show: straight back to the terminal');
  // the read-only API is unchanged
  assert.equal((await request(port, '/api/snapshot', { method: 'POST', headers: page, body: {} })).status, 405);
});

test('http: without a desk (a simulation) there is nothing to answer', async (t) => {
  const a = createApp({ projectRoot: ROOT, getSnapshot: () => ({ v: 1 }) });
  const port = await a.listen(0);
  t.after(() => a.close());
  const res = await request(port, '/api/hook/ask', { headers: HOOK_HEADERS, body: hookBody });
  assert.deepEqual([res.status, res.json], [200, { release: true }]);
  assert.equal((await request(port, '/api/answer', { headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: { id: 'x', release: true } })).status, 404);
});

// ───────────────────────────── the hook script ─────────────────────────────

/** Run hooks/ask-in-shelter.mjs with a hook event on stdin. */
function runHook(event, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, HOOK_FILE)], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const started = Date.now();
    child.on('close', (code) => resolve({ code, out, err, ms: Date.now() - started }));
    child.stdin.end(JSON.stringify(event));
  });
}
const EVENT = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', session_id: 'sess-1', tool_use_id: 'toolu_k1', tool_input: INPUT };

test('hook: an answer from the shelter becomes the tool input Claude Code expects', async (t) => {
  const { port, desk, origin } = await server(t);
  const hook = runHook(EVENT, { SHELTER_PORT: String(port) });
  for (let i = 0; i < 300 && !desk.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(desk.pending()[0]?.question.id, 'toolu_k1');
  await request(port, '/api/answer', { headers: { 'content-type': 'application/json', origin }, body: { id: 'toolu_k1', answers: [{ labels: ['Blue'] }, { labels: ['Cheese', 'Ham'] }] } });
  const res = await hook;
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(JSON.parse(res.out), {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'allow',
      updatedInput: { ...INPUT, answers: { 'Which colour do you prefer?': 'Blue', 'Which  toppings?\n': 'Cheese, Ham' } },
    },
  });
});

test('hook: without a shelter, or when released, it steps aside at once (the terminal asks)', async (t) => {
  // nothing listens on this port
  const free = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const none = await runHook(EVENT, { SHELTER_PORT: String(free) });
  assert.deepEqual([none.code, none.out], [0, ''], none.err);
  assert.ok(none.ms < 3000, `stepped aside in ${none.ms} ms`);

  const { port, desk, origin } = await server(t);
  const hook = runHook(EVENT, { SHELTER_PORT: String(port) });
  for (let i = 0; i < 300 && !desk.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  await request(port, '/api/answer', { headers: { 'content-type': 'application/json', origin }, body: { id: 'toolu_k1', release: true } });
  const released = await hook;
  assert.deepEqual([released.code, released.out], [0, ''], released.err);

  // any other tool, or junk on stdin: not its business
  assert.deepEqual((await runHook({ ...EVENT, tool_name: 'Bash' }, { SHELTER_PORT: String(port) })).out, '');
  const junk = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, HOOK_FILE)], { env: { ...process.env, SHELTER_PORT: String(port) } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end('not json');
  });
  assert.deepEqual(junk, { code: 0, out: '' });
});

// ───────────────────────────── installing the hook ─────────────────────────────

test('install: adds the hook to Claude Code settings once, keeps everything else, and can take it out again', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelter-hook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };
  fs.writeFileSync(file, JSON.stringify({ model: 'opus', hooks: { PreToolUse: [mine], Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }, null, 2));

  const first = installHook({ configDir: dir, projectRoot: ROOT });
  assert.equal(first.changed, true);
  assert.ok(fs.existsSync(first.backup), 'the previous settings are kept as a backup');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.model, 'opus');
  assert.deepEqual(s.hooks.Stop, [{ hooks: [{ type: 'command', command: 'say done' }] }]);
  assert.equal(s.hooks.PreToolUse.length, 2);
  assert.deepEqual(s.hooks.PreToolUse[0], mine, 'other hooks untouched');
  const ours = s.hooks.PreToolUse[1];
  assert.equal(ours.matcher, 'AskUserQuestion');
  assert.equal(ours.hooks[0].type, 'command');
  assert.ok(ours.hooks[0].command.includes(path.join(ROOT, HOOK_FILE)), ours.hooks[0].command);
  assert.ok(ours.hooks[0].timeout >= 90, 'longer than the shelter waits');

  assert.equal(installHook({ configDir: dir, projectRoot: ROOT }).changed, false, 'a second install changes nothing');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PreToolUse.length, 2);

  const out = uninstallHook({ configDir: dir });
  assert.equal(out.changed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PreToolUse, [mine]);
  assert.equal(uninstallHook({ configDir: dir }).changed, false);
});

test('install: a missing settings file is created; a broken one is left alone', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelter-hook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(installHook({ configDir: dir, projectRoot: ROOT }).changed, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).hooks.PreToolUse[0].matcher, 'AskUserQuestion');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{ broken');
  assert.throws(() => installHook({ configDir: dir, projectRoot: ROOT }), /not valid JSON/);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{ broken');
});
