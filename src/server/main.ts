/**
 * Standalone server entry point (S06).
 *
 * Startup contract (consumed by the Electron shell, U09):
 *
 * 1. The shell spawns `node dist/server/main.js` (or calls `bootstrap()`
 *    directly) with the optional env vars `GAMELAUNCHER_CONFIG`,
 *    `GAMELAUNCHER_PORT` and `GAMELAUNCHER_DRY_RUN` (see
 *    `config/launcher.yaml.example`).
 * 2. On success the FIRST line this process ever writes to stdout is exactly:
 *
 *       GAMELAUNCHER_READY {"port":<n>,"assetsDir":"<abs path>"}
 *
 *    a fixed prefix, one space, then a single-line JSON object with the bound
 *    port (127.0.0.1) and the absolute assets directory.
 * 3. On startup failure (bad `launcher.yaml` / `games.yaml`, port in use) a
 *    human-readable message goes to stderr and the process exits 1 — the
 *    ready line never appears.
 * 4. `SIGTERM`/`SIGINT` triggers a graceful stop (controller source, running
 *    game, transport, bus) and exit 0; a second signal force-exits.
 *
 * The module only self-starts when it is the entry point (`import.meta.main`),
 * so tests and the Electron main process can import its helpers safely.
 */
import { bootstrap, type LauncherHandle } from './bootstrap';

/** Exact prefix of the ready line written to stdout. */
export const READY_LINE_PREFIX = 'GAMELAUNCHER_READY ';

/**
 * The complete single ready line: prefix + one space + one-line JSON
 * `{ "port": <bound port>, "assetsDir": "<absolute path>" }`.
 */
export function formatReadyLine(port: number, assetsDir: string): string {
  return `${READY_LINE_PREFIX}${JSON.stringify({ port, assetsDir })}`;
}

/**
 * Bootstrap the real composition, print the ready line and install the
 * signal handlers. Resolves with the running handle.
 */
export async function runStandaloneServer(): Promise<LauncherHandle> {
  const handle = await bootstrap();
  process.stdout.write(`${formatReadyLine(handle.port, handle.assetsDir)}\n`);
  installSignalHandlers(handle);
  return handle;
}

/** SIGTERM/SIGINT → graceful `stop()` → exit 0. Second signal → force-exit. */
function installSignalHandlers(handle: LauncherHandle): void {
  let stopping = false;
  const onSignal = (): void => {
    if (stopping) {
      // Second signal: do not wait for the graceful stop any longer.
      process.exit(0);
      return;
    }
    stopping = true;
    handle.stop().then(
      () => process.exit(0),
      () => process.exit(0),
    );
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
}

if (import.meta.main) {
  void runStandaloneServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`arch-gaming-launcher failed to start: ${message}\n`);
    process.exit(1);
  });
}
