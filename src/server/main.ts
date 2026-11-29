/**
 * Standalone server entry point (S06).
 *
 * Startup contract (consumed by the Electron shell, U09):
 *
 * 1. The shell spawns `node dist/server/main.js` (or calls `bootstrap()`
 *    directly) with the optional env vars `GAMELAUNCHER_CONFIG`,
 *    `GAMELAUNCHER_GAMES`, `GAMELAUNCHER_PORT` and `GAMELAUNCHER_DRY_RUN` (see
 *    `config/launcher.yaml.example`).
 * 2. At the default logging level the transport logs noise to stdout, so the
 *    handshake is NOT necessarily the first line: consumers must scan stdout
 *    for the ready-prefix line (exactly one appears) — this is what the
 *    shell's `ReadyLineScanner` and the boot tests do:
 *
 *       GAMELAUNCHER_READY {"port":<n>,"assetsDir":"<abs path>"}
 *
 *    a fixed prefix, one space, then a single-line JSON object with the bound
 *    port (127.0.0.1) and the absolute assets directory.
 * 3. On startup failure (bad `launcher.yaml` / `games.yaml`, port in use) a
 *    human-readable message goes to stderr and the process exits 1 — the
 *    ready line never appears.
 * 4. `SIGTERM`/`SIGINT` triggers a graceful stop (controller source, running
 *    game, transport, bus) and exit 0; a second signal force-exits. The
 *    signal handlers are installed BEFORE the ready line is ever written,
 *    so a consumer that acts on the ready line immediately can never race
 *    the handler installation: if the ready line was observed, graceful
 *    signal handling is already armed.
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
 * Bootstrap the real composition, install the signal handlers and print the
 * ready line. Resolves with the running handle.
 *
 * ORDERING IS LOAD-BEARING: handlers go in BEFORE the ready line. Consumers
 * (the U09 shell, tests) react to the ready line right away; writing the
 * line first would let a SIGTERM/SIGINT land in the gap before the handlers
 * exist, and the default signal action would kill the process (exit code
 * null, not 0).
 */
export async function runStandaloneServer(): Promise<LauncherHandle> {
  const handle = await bootstrap();
  installSignalHandlers(handle);
  process.stdout.write(`${formatReadyLine(handle.port, handle.assetsDir)}\n`);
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
