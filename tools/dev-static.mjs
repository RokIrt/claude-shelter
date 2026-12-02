// Tiny static file server for development (no telemetry): serves public/ at / and
// src/ at /src/. The app falls back to the built-in simulation when /api is missing.
//   node tools/dev-static.mjs [port]     (default 4790, 0 = any free port; loopback only)
//
// It shares the real server's path resolution and Host check (src/collector/http.mjs), so it
// serves exactly the same files: nothing outside public/ and src/, nothing hidden.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOPBACK, isLocalHost, resolveStatic } from '../src/collector/http.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const wanted = Number(process.argv[2] ?? 4790);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = createServer(async (req, res) => {
  const plain = (status, msg) => res.writeHead(status, { 'Content-Type': 'text/plain' }).end(msg);
  if (!isLocalHost(req.headers.host, server.address().port)) return plain(403, 'forbidden');
  const file = resolveStatic(root, (req.url ?? '/').split(/[?#]/, 1)[0]);
  if (!file) return plain(404, 'not found');
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    plain(404, 'not found');
  }
});
server.listen(wanted, LOOPBACK, () => console.log(`dev server: http://${LOOPBACK}:${server.address().port}/  (simulation only; use ?sim=tour)`));
