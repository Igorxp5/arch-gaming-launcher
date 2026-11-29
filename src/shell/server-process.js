/**
 * `ServerProcess` — the Electron shell's supervisor for the launcher server
 * child process (U09).
 *
 * It owns exactly one thing: keeping `node dist/server/main.js` alive and
 * telling the shell which port it bound. It never talks to the server itself
 * and never touches game/power code — the WS contract stays between the
 * renderer and the server (AGENTS.md §8).
 *
 * Spawn contract (S06, `src/server/main.ts`):
 *  - spawn `node <entry>` with cwd = repo root, env `GAMELAUNCHER_PORT=0`
 *    (ephemeral), optional `GAMELAUNCHER_CONFIG` / `GAMELAUNCHER_DRY_RUN`;
 *    the supervisor also sets `ELECTRON_RUN_AS_NODE=1` so the default
 *    `nodePath` (`process.execPath`, i.e. the Electron binary inside the
 *    shell) runs as a plain Node interpreter;
 *  - the FIRST stdout line is `GAMELAUNCHER_READY {"port":<n>,"assetsDir":…}`;
 *  - startup failure = message on stderr + exit 1, no ready line;
 *  - SIGTERM → graceful stop → exit 0.
 *
 * Supervisor policy:
 *  - the handshake is parsed incrementally (stdout is buffered, noise lines
 *    and interleaved stderr are tolerated, a missing handshake times out);
 *  - an unexpected exit (crash before or after ready) restarts the child
 *    EXACTLY `maxRestarts` times (default 1); the second failure gives up and
 *    emits `failed` so the shell can show a user-visible error;
 *  - `quit()` (clean shutdown) marks the supervisor as quitting, SIGTERMs the
 *    child, awaits its exit and force-kills it after `killGraceMs`;
 *  - every restart that reaches a new handshake emits `ready` again, so the
 *    shell can reload the window with the fresh port.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import process from 'node:process';

/** Exact prefix of the server's ready line (mirrors `src/server/main.ts`). */
export const READY_LINE_PREFIX = 'GAMELAUNCHER_READY ';

/** A ready line carried the prefix but was not a valid handshake. */
export class ReadyLineError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadyLineError';
  }
}

/** The server died (before or after ready) and the supervisor gave up. */
export class ServerSupervisorError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ServerSupervisorError';
  }
}

/**
 * Parse ONE candidate stdout line.
 *
 * @returns {null} when the line is not a ready line (noise), or the validated
 *   `{ port, assetsDir }` handshake.
 * @throws {ReadyLineError} when the line has the ready prefix but the payload
 *   is not valid JSON or the fields are missing/out of range.
 */
export function parseReadyLine(line) {
  if (!line.startsWith(READY_LINE_PREFIX)) return null;
  const payload = line.slice(READY_LINE_PREFIX.length).trim();
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    throw new ReadyLineError(
      `malformed ready line: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ReadyLineError(`ready payload is not a JSON object: ${payload}`);
  }
  const { port, assetsDir } = /** @type {{ port?: unknown, assetsDir?: unknown }} */ (parsed);
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ReadyLineError(`ready payload has no usable port: ${payload}`);
  }
  if (typeof assetsDir !== 'string' || assetsDir.length === 0) {
    throw new ReadyLineError(`ready payload has no assetsDir: ${payload}`);
  }
  return { port, assetsDir };
}

/**
 * Incremental stdout → ready-handshake scanner. Feed raw chunks; it emits
 * events per completed line:
 *  - `{ kind: 'noise', line }`  anything that is not the ready line;
 *  - `{ kind: 'ready', info }`  the handshake (terminal, reported once);
 *  - `{ kind: 'error', error }` a ready-prefixed line that failed to parse.
 *
 * Lines split across chunks are reassembled; a trailing partial line stays in
 * the buffer until its newline arrives.
 */
export class ReadyLineScanner {
  #buffer = '';
  #done = false;
  /** After a malformed handshake nothing more is reported. */
  #muted = false;

  /** Whether a terminal event (ready or error) was already emitted. */
  get done() {
    return this.#done;
  }

  /**
   * @param {string} chunk raw stdout text
   * @returns {Array<{ kind: 'noise', line: string } | { kind: 'ready', info: { port: number, assetsDir: string } } | { kind: 'error', error: Error }>}
   */
  feed(chunk) {
    if (this.#muted) return [];
    const text = String(chunk);
    this.#buffer += text;
    const events = [];

    let newline;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).replace(/\r$/, '');
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line.trim().length === 0) continue;
      if (this.#done) {
        events.push({ kind: 'noise', line });
        continue;
      }
      let info;
      try {
        info = parseReadyLine(line);
      } catch (error) {
        this.#done = true;
        this.#muted = true;
        events.push({ kind: 'error', error: /** @type {Error} */ (error) });
        break;
      }
      if (info !== null) {
        this.#done = true;
        events.push({ kind: 'ready', info });
        break;
      }
      events.push({ kind: 'noise', line });
    }
    return events;
  }
}

/** Logger seam; defaults to a prefixed console logger. */
const CONSOLE_LOGGER = {
  /* eslint-disable no-console */
  info: (message) => console.log(`[shell:server] ${message}`),
  warn: (message) => console.warn(`[shell:server] ${message}`),
  error: (message) => console.error(`[shell:server] ${message}`),
  /* eslint-enable no-console */
};

/**
 * Supervisor for one launcher server child process.
 *
 * Events:
 *  - `ready`   `({ port, assetsDir })` — handshake parsed (fires again after a
 *              successful restart, so the shell can reload with the new port);
 *  - `restart` `({ attempt, reason })` — a restart is about to happen;
 *  - `exit`    `({ code, signal, quitting })` — the child exited;
 *  - `failed`  `({ error })` — the supervisor gave up for good.
 */
export class ServerProcess extends EventEmitter {
  /**
   * @param {{
   *   serverEntry?: string,
   *   cwd?: string,
   *   env?: Record<string, string>,
   *   nodePath?: string,
   *   spawnImpl?: (file: string, args: string[], options: object) => any,
   *   readyTimeoutMs?: number,
   *   killGraceMs?: number,
   *   maxRestarts?: number,
   *   logger?: { info: (m: string) => void, warn: (m: string) => void, error: (m: string) => void },
   * }} [options]
   */
  constructor(options = {}) {
    super();
    this.options = {
      serverEntry: 'dist/server/main.js',
      cwd: process.cwd(),
      env: {},
      nodePath: process.execPath,
      spawnImpl: nodeSpawn,
      readyTimeoutMs: 15_000,
      killGraceMs: 5_000,
      maxRestarts: 1,
      logger: CONSOLE_LOGGER,
      ...options,
    };

    /** @type {any} */
    this.child = null;
    /** @type {{ port: number, assetsDir: string } | null} */
    this.info = null;
    this.quitting = false;
    this.giveUp = false;
    this.restartsUsed = 0;

    /** @type {null | ((info: { port: number, assetsDir: string }) => void)} */
    this.resolveStart = null;
    /** @type {null | ((error: Error) => void)} */
    this.rejectStart = null;
    /** @type {Promise<{ port: number, assetsDir: string }> | null} */
    this.startPromise = null;
  }

  /** Whether a child process is currently running. */
  get running() {
    return this.child !== null;
  }

  /**
   * Spawn the server and resolve once the handshake is parsed.
   *
   * Startup failures consume the restart budget; when it is exhausted the
   * returned promise rejects with a `ServerSupervisorError` and `failed`
   * is emitted. Idempotent: later calls return the same promise.
   *
   * @returns {Promise<{ port: number, assetsDir: string }>}
   */
  start() {
    if (this.startPromise !== null) return this.startPromise;
    this.startPromise = new Promise((resolve, reject) => {
      this.resolveStart = resolve;
      this.rejectStart = reject;
    });
    // Defensive: a caller that never awaits `start()` must not see an
    // unhandled rejection (e.g. quitting before the first handshake).
    this.startPromise.catch(() => {});
    this.#spawnAttempt('initial');
    return this.startPromise;
  }

  /**
   * Clean shutdown: SIGTERM the child, await its exit, force-kill after
   * `killGraceMs`. No restart is ever triggered after `quit()`.
   *
   * @returns {Promise<void>}
   */
  async quit() {
    this.quitting = true;
    const child = this.child;
    if (child === null) return;

    // Arm the exit waiter BEFORE signalling: a fast exit must not be missed.
    let exited = this.#waitForExit(child, this.options.killGraceMs);
    child.kill('SIGTERM');
    if (!(await exited)) {
      this.options.logger.warn(
        `server did not exit within ${this.options.killGraceMs}ms, sending SIGKILL`,
      );
      exited = this.#waitForExit(child, this.options.killGraceMs);
      child.kill('SIGKILL');
      await exited;
    }
  }

  // --- internals --------------------------------------------------------------

  /** @param {string} reason why this attempt is being spawned */
  #spawnAttempt(reason) {
    const { serverEntry, cwd, env, nodePath, spawnImpl, readyTimeoutMs, logger } = this.options;
    logger.info(`spawning server (node ${serverEntry}) — ${reason}`);

    const child = spawnImpl(nodePath, [serverEntry], {
      cwd,
      // ELECTRON_RUN_AS_NODE: inside the shell `process.execPath` IS the
      // Electron binary; with this flag it behaves exactly like `node`.
      // (A real node binary simply ignores the variable.)
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    /** @type {any} */
    const attempt = { child, scanner: new ReadyLineScanner(), readySeen: false, settled: false, timer: null };
    if (readyTimeoutMs > 0) {
      attempt.timer = setTimeout(() => this.#failAttempt(attempt, `no ready handshake within ${readyTimeoutMs}ms`), readyTimeoutMs);
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk) => {
      for (const event of attempt.scanner.feed(chunk)) {
        if (event.kind === 'ready') {
          this.#handleReady(attempt, event.info);
        } else if (event.kind === 'error') {
          this.#failAttempt(attempt, event.error.message, event.error);
        } else {
          logger.info(`stdout: ${event.line}`);
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) {
        if (line.trim().length > 0) logger.error(`stderr: ${line}`);
      }
    });

    child.once('exit', (code, signal) => this.#onExit(attempt, code, signal));
    child.once('error', (error) => {
      this.#failAttempt(attempt, `failed to spawn server: ${error?.message ?? String(error)}`);
    });
  }

  /** @param {any} attempt @param {{ port: number, assetsDir: string }} info */
  #handleReady(attempt, info) {
    if (attempt.settled) return;
    if (attempt.timer !== null) clearTimeout(attempt.timer);
    attempt.readySeen = true;
    this.info = info;
    this.options.logger.info(`server ready on 127.0.0.1:${info.port} (assets ${info.assetsDir})`);
    this.emit('ready', info);
    if (this.resolveStart !== null) {
      const resolve = this.resolveStart;
      this.resolveStart = null;
      this.rejectStart = null;
      resolve(info);
    }
  }

  /**
   * The current attempt failed (timeout, malformed handshake, spawn error).
   * Kills the child and applies the restart policy.
   */
  #failAttempt(attempt, reason, cause) {
    if (attempt.settled) return;
    attempt.settled = true;
    if (attempt.timer !== null) clearTimeout(attempt.timer);
    this.options.logger.error(`server attempt failed: ${reason}`);
    if (this.child === attempt.child) {
      try {
        attempt.child.kill('SIGKILL');
      } catch {
        /* already dead */
      }
    }
    this.#handleFailure(attempt, reason, cause);
  }

  #onExit(attempt, code, signal) {
    this.emit('exit', { code, signal, quitting: this.quitting });
    if (this.child === attempt.child) this.child = null;
    if (attempt.settled) return; // already failed (or ready-then-killed by fail path)
    attempt.settled = true;
    if (attempt.timer !== null) clearTimeout(attempt.timer);

    if (this.quitting) {
      // Clean shutdown: never restart. Release a pending `start()` awaiter.
      this.#rejectStartPending(
        new ServerSupervisorError('the launcher server was stopped before it reported ready'),
      );
      return;
    }

    const reason = `server exited unexpectedly (code ${String(code)}, signal ${String(signal)})${
      attempt.readySeen ? ' after ready' : ' before ready'
    }`;
    this.#handleFailure(attempt, reason);
  }

  /** Restart policy shared by exits and hard failures. */
  #handleFailure(attempt, reason, cause) {
    if (this.quitting || this.giveUp) return;

    if (this.restartsUsed < this.options.maxRestarts) {
      this.restartsUsed += 1;
      this.options.logger.warn(`restarting server (attempt ${this.restartsUsed}): ${reason}`);
      this.emit('restart', { attempt: this.restartsUsed, reason });
      this.#spawnAttempt(`restart ${this.restartsUsed}`);
      return;
    }

    this.giveUp = true;
    const detail = cause !== undefined ? `: ${cause instanceof Error ? cause.message : String(cause)}` : '';
    const error = new ServerSupervisorError(
      `the launcher server could not be kept running (${reason})${detail}`,
    );
    this.options.logger.error(error.message);
    this.emit('failed', { error });
    this.#rejectStartPending(error);
  }

  /** Reject a pending `start()` promise, if one is still open. */
  #rejectStartPending(error) {
    if (this.rejectStart === null) return;
    const reject = this.rejectStart;
    this.resolveStart = null;
    this.rejectStart = null;
    reject(error);
  }

  /**
   * @param {any} child
   * @param {number} timeoutMs
   * @returns {Promise<boolean>} whether the child exited in time
   */
  #waitForExit(child, timeoutMs) {
    return new Promise((resolve) => {
      // The child may already be gone: no exit event will ever fire again.
      if (typeof child.exitCode === 'number' || typeof child.signalCode === 'string') {
        resolve(true);
        return;
      }
      let done = false;
      const finish = (exited) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        child.removeListener('exit', onExit);
        resolve(exited);
      };
      const onExit = () => finish(true);
      child.once('exit', onExit);
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }
}
