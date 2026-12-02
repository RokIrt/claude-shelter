#!/usr/bin/env node
// Claude Code PreToolUse hook (matcher AskUserQuestion): hands the question to the Token
// Shelter so it can be answered by clicking its speech bubble, and passes the answer back.
//
// It never stands in the way: when the shelter is not running, does not take the question,
// is told "answer in the terminal", or does not hear back in time, the hook prints nothing
// and exits 0, and Claude Code asks in the terminal as usual.
//
// Install / remove: npm run hook:install / npm run hook:uninstall (see README).
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, loadConfig, parsePort } from '../src/collector/config.mjs';
import { LOOPBACK } from '../src/collector/http.mjs';

/** Never wait longer than this for the shelter (the hook's own timeout is longer). */
const GIVE_UP_MS = 100_000;

const stepAside = () => process.exit(0);

function portOf() {
  const env = parsePort(process.env.SHELTER_PORT);
  if (env) return env;
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  try {
    return loadConfig(root, () => {}).port ?? DEFAULT_PORT;
  } catch {
    return DEFAULT_PORT;
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { raw += d; });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(''));
  });
}

function ask(port, body) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: LOOPBACK, port, path: '/api/hook/ask', method: 'POST',
      headers: { host: `${LOOPBACK}:${port}`, 'content-type': 'application/json', 'content-length': data.length, 'x-shelter-hook': '1' },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        try {
          resolve(res.statusCode === 200 ? JSON.parse(text) : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.setTimeout(GIVE_UP_MS, () => req.destroy());
    req.on('error', () => resolve(null));   // not running, refused, gave up: the terminal asks
    req.end(data);
  });
}

const raw = await readStdin();
let event;
try {
  event = JSON.parse(raw);
} catch {
  stepAside();
}
if (event?.tool_name !== 'AskUserQuestion' || !event.tool_input) stepAside();

const reply = await ask(portOf(), { session_id: event.session_id, tool_use_id: event.tool_use_id, tool_input: event.tool_input });
const answers = reply?.answers;
if (!answers || typeof answers !== 'object' || !Object.keys(answers).length) stepAside();

process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'allow',
    // AskUserQuestion takes its answers in its input; the rest of the input stays as it was.
    updatedInput: { ...event.tool_input, answers },
  },
}));
