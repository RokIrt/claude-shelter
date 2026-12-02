// Put the shelter's AskUserQuestion hook into Claude Code's user settings, or take it out.
// Node only. Everything else in the settings file is left exactly as it was, and the file
// is backed up before it is changed.
import fs from 'node:fs';
import path from 'node:path';

/** The hook script, relative to the project root. */
export const HOOK_FILE = 'hooks/ask-in-shelter.mjs';
const MARK = 'ask-in-shelter.mjs';
/** Claude Code's timeout for the hook, in seconds: longer than the shelter ever waits. */
export const HOOK_TIMEOUT_SEC = 120;

const isOurs = (entry) => Array.isArray(entry?.hooks) && entry.hooks.some((h) => typeof h?.command === 'string' && h.command.includes(MARK));

function read(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { settings: {}, existed: false };
    throw e;
  }
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}); not touching it`);
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error(`${file} is not a settings object; not touching it`);
  return { settings, existed: true };
}

function write(file, settings, existed) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup = null;
  if (existed) {
    backup = `${file}.shelter-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return backup;
}

/**
 * @param {{configDir:string, projectRoot:string}} opts
 * @returns {{changed:boolean, file:string, backup:string|null, command:string}}
 */
export function installHook({ configDir, projectRoot }) {
  const file = path.join(configDir, 'settings.json');
  const script = path.join(projectRoot, HOOK_FILE);
  const command = `node ${JSON.stringify(script)}`;
  const { settings, existed } = read(file);
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : (settings.hooks = {});
  const list = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : (hooks.PreToolUse = []);
  const entry = { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SEC }] };
  const at = list.findIndex(isOurs);
  if (at >= 0 && JSON.stringify(list[at]) === JSON.stringify(entry)) return { changed: false, file, backup: null, command };
  if (at >= 0) list[at] = entry;   // moved checkout or older version: point it here
  else list.push(entry);
  return { changed: true, file, backup: write(file, settings, existed), command };
}

/**
 * @param {{configDir:string}} opts
 * @returns {{changed:boolean, file:string, backup:string|null}}
 */
export function uninstallHook({ configDir }) {
  const file = path.join(configDir, 'settings.json');
  const { settings, existed } = read(file);
  const list = settings.hooks?.PreToolUse;
  if (!existed || !Array.isArray(list) || !list.some(isOurs)) return { changed: false, file, backup: null };
  settings.hooks.PreToolUse = list.filter((e) => !isOurs(e));
  if (!settings.hooks.PreToolUse.length) delete settings.hooks.PreToolUse;
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  return { changed: true, file, backup: write(file, settings, existed) };
}
