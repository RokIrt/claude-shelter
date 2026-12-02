// Developer tools: the static dev server and the headless snapshot.
//   node --test test/tools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Start tools/dev-static.mjs on a free port; resolves with {port, child}. */
function startDevStatic(t) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/dev-static.mjs'), '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      out += d;
      const m = /127\.0\.0\.1:(\d+)/.exec(out);
      if (m && Number(m[1]) > 0) resolve({ port: Number(m[1]), child });
    });
    child.on('exit', (code) => reject(new Error(`dev-static exited with ${code} before listening: ${out}`)));
    setTimeout(() => reject(new Error(`dev-static did not report a port: ${out}`)), 5000);
  });
}

/** A raw GET (the path is sent exactly as given, not normalised). */
function get(port, rawPath, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('dev-static serves the app and src/, and nothing else in the repository', async (t) => {
  const { port, child } = await startDevStatic(t);
  assert.equal((await get(port, '/')).status, 200);
  assert.equal((await get(port, '/src/shared/forecast.mjs')).status, 200);
  for (const p of ['/src/..%2fpackage.json', '/src/..%2f.git%2fHEAD', '/src/..%2fserver.mjs', '/..%2fpackage.json', '/%2e%2e/package.json', '/src/../package.json']) {
    const res = await get(port, p);
    assert.ok(res.status === 404 || res.status === 403, `${p} answered ${res.status}`);
    assert.doesNotMatch(res.body, /"name"|ref:|createServer/, `${p} leaked a file`);
  }
  assert.equal((await get(port, '/', 'evil.example')).status, 403, 'another host name (DNS rebinding) is refused');
  // malformed requests are answered, not fatal
  assert.equal((await get(port, '/%zz')).status, 404);
  assert.equal((await get(port, '//')).status, 404);
  assert.equal(child.exitCode, null, 'the server is still running');
  assert.equal((await get(port, '/')).status, 200);
});

test('tools/snap.mjs works from a path with a space and a non-ASCII letter', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelter tools-š-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, 'repo copy');
  fs.symlinkSync(ROOT, link, 'dir');
  const out = path.join(dir, 'frame.png');
  const res = spawnSync(process.execPath, [path.join(link, 'tools/snap.mjs'), 'calm', '5', 'compact', out, '1', '1'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /frame\.png/, 'snap reports what it wrote');
  assert.ok(fs.statSync(out).size > 100, 'the PNG was written');
});
