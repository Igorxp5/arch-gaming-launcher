#!/usr/bin/env node
/**
 * Development runner for the Electron shell (U09).
 *
 *   npm run dev                     build server + UI, launch the kiosk shell
 *   npm run dev -- --windowed       extra args after `--` go to Electron
 *   GAMELAUNCHER_WINDOWED=1 npm run dev   no fullscreen/kiosk (desktop dev)
 *   GAMELAUNCHER_DRY_RUN=1 npm run dev    the server never spawns real games
 *   GAMELAUNCHER_CONFIG=... npm run dev   point at another launcher.yaml
 *
 * The Electron main process (`src/shell/main.js`) spawns the server child and
 * reads its ready handshake; this script only builds and supervises Electron.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const extraArgs = process.argv.slice(2);

// Fresh bundles: the shell loads dist/ui/browser and dist/server/main.js.
for (const script of ['build:ui', 'build:server']) {
  const result = spawnSync(npm, ['run', script], { cwd: repoRoot, stdio: 'inherit' });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// The `electron` package exports the path to its binary.
let electronBin;
try {
  electronBin = require('electron');
} catch {
  console.error('electron is not installed — run `npm install` first.');
  process.exit(1);
}

const child = spawn(electronBin, [path.join(repoRoot, 'src', 'shell', 'main.js'), ...extraArgs], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: process.env,
});

const forward = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));

child.on('exit', (code, signal) => {
  if (signal !== null) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
