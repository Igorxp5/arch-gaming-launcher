/**
 * Launcher environment forwarding for the server child process (U09).
 *
 * The Electron shell is a supervisor: it forwards only the documented
 * launcher env vars to the server child and never invents new ones. These are
 * the variables the server reads for configuration (see
 * `src/server/bootstrap.ts` and `config/launcher.yaml.example`):
 *
 *   GAMELAUNCHER_CONFIG  path to launcher.yaml
 *   GAMELAUNCHER_GAMES   path to the games.yaml catalog
 *   GAMELAUNCHER_DRY_RUN force dry-run (no spawn / no poweroff)
 *
 * Extracted from `main.js` so the allow-list is directly unit-testable without
 * importing the Electron entry point.
 */
import process from 'node:process';

/** Launcher env vars forwarded to the server child (never invented here). */
export const FORWARDED_ENV = Object.freeze([
  'GAMELAUNCHER_CONFIG',
  'GAMELAUNCHER_GAMES',
  'GAMELAUNCHER_DRY_RUN',
]);

/**
 * Pick the forwarded launcher vars that are set in `env` (defaults to the
 * current process environment). Unset variables are omitted entirely rather
 * than forwarded as empty strings.
 */
export function forwardedEnv(env = process.env) {
  /** @type {Record<string, string>} */
  const picked = {};
  for (const key of FORWARDED_ENV) {
    const value = env[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}
