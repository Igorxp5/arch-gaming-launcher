#!/usr/bin/env node
/**
 * Minimal development runner:
 *  - Angular dev server for the UI (`ng serve`)
 *  - esbuild watch bundle + auto-restart of the server stub
 *
 * U09 will replace this with the Electron shell flow (`npm run dev`
 * launching Electron against a dev or built UI).
 */
import { spawn, spawnSync } from 'node:child_process';
import process from 'node:process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

// Build the server bundle once so `node --watch` below has a file to load.
const initialBuild = spawnSync(npm, ['run', 'build:server'], {
  stdio: 'inherit',
  shell: false,
});
if (initialBuild.status !== 0) {
  process.exit(initialBuild.status ?? 1);
}

const children = [
  spawn(npm, ['run', 'build:server', '--', '--watch'], {
    stdio: 'inherit',
    shell: false,
  }),
  spawn('node', ['--watch', 'dist/server/main.js'], {
    stdio: 'inherit',
    shell: false,
  }),
  spawn(npm, ['run', 'build:ui', '--', '--watch'], {
    stdio: 'inherit',
    shell: false,
  }),
];

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

for (const child of children) {
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      shutdown();
    }
  });
}
