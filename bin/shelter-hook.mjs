#!/usr/bin/env node
// Install or remove the hook that lets agents' questions be answered in the shelter.
//   node bin/shelter-hook.mjs install | uninstall      (npm run hook:install / hook:uninstall)
// It edits Claude Code's user settings (~/.claude/settings.json, or $CLAUDE_CONFIG_DIR),
// adding or removing only its own entry, and keeps a backup of the file it changed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeConfigDir } from '../src/collector/config.mjs';
import { installHook, uninstallHook } from '../src/collector/hook-install.mjs';

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configDir = claudeConfigDir();
const what = process.argv[2];

try {
  if (what === 'install') {
    const r = installHook({ configDir, projectRoot });
    console.log(r.changed ? `Installed the question hook in ${r.file}` : `The question hook is already installed in ${r.file}`);
    if (r.backup) console.log(`Previous settings saved as ${r.backup}`);
    console.log('New Claude Code sessions pick it up; restart the ones already running.');
  } else if (what === 'uninstall') {
    const r = uninstallHook({ configDir });
    console.log(r.changed ? `Removed the question hook from ${r.file}` : `The question hook is not installed in ${r.file}`);
    if (r.backup) console.log(`Previous settings saved as ${r.backup}`);
  } else {
    console.error('Usage: node bin/shelter-hook.mjs install | uninstall');
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`shelter-hook: ${e.message}`);
  process.exitCode = 1;
}
