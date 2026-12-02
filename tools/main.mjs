// Helpers shared by the developer tools. Node only.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Was this module started as `node <file>` (rather than imported)? Compares real paths, so
 * a path with spaces, non-ASCII letters or a symlink in it still counts.
 * @param {string} metaUrl the caller's import.meta.url
 */
export function isMain(metaUrl) {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

/** A file path relative to the caller's module, e.g. outPath('../out/x.png', import.meta.url). */
export const outPath = (rel, metaUrl) => fileURLToPath(new URL(rel, metaUrl));
