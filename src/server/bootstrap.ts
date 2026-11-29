/**
 * Server composition root (S06).
 *
 * `bootstrap()` is the ONLY place where the server track decides *which*
 * implementations run: it loads `config/launcher.yaml`, builds the logger,
 * bus and router, instantiates the services and the WebSocket transport,
 * registers the four contract actions and starts listening. `main.ts` is a
 * thin standalone entry around it; the Electron shell (U09) may call
 * `bootstrap()` in-process instead of spawning.
 *
 * ## Configuration precedence
 *
 * `GAMELAUNCHER_PORT` / `GAMELAUNCHER_DRY_RUN` / `GAMELAUNCHER_CONFIG`
 * override `config/launcher.yaml` (path from `GAMELAUNCHER_CONFIG`), which
 * overrides `DEFAULT_LAUNCHER_CONFIG`. A missing file means defaults; a
 * malformed one throws {@link LauncherConfigError} (startup error with the
 * file path and the readable issues) before any socket is opened.
 *
 * ## Test seams
 *
 * EVERY adapter is overridable through {@link BootstrapOptions}: the process
 * runner, the power-executor factory (so tests can spy that the real one is
 * never constructed), the controller source and the games catalog path. The
 * games repository is loaded lazily per `bootstrap()` call, never at import
 * time, so tests can point it at fixtures.
 *
 * ## Dry-run safety (AGENTS.md §8)
 *
 * When `server.dryRun` (config or file) OR `GAMELAUNCHER_DRY_RUN` (env) is
 * active, the real OS adapters are never even constructed: the power
 * executor becomes `createDryRunPowerExecutor()` and the process runner
 * becomes {@link createDryRunProcessRunner} — a no-op fake whose dummy
 * process never exits on its own but resolves its `exited` promise when
 * `kill()` is called, so `stopRunningGame()` and shutdown can never hang on
 * it. The controller source is injectable either way.
 */
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { parse as parseYaml } from 'yaml';

import {
  DEFAULT_LAUNCHER_CONFIG,
  parseLauncherConfig,
  type LauncherConfig,
} from '../contracts/launcher-config';
import { isDryRunEnabled, createDryRunPowerExecutor, createLinuxPowerExecutor } from './adapters/linux/power-executor';
import { LinuxControllerSource } from './adapters/linux/controller-source';
import { createLinuxProcessRunner } from './adapters/linux/process-runner';
import { EventBus } from './bus';
import { createGameMenuWatcher } from './services/game-menu';
import { GameSessionService, type ProcessExitInfo, type ProcessRunner, type RunningProcess } from './services/game-session';
import { ControllerService, type ControllerSource } from './services/controller-service';
import { DEFAULT_GAMES_CONFIG_PATH, loadGamesRepository, type FrozenGameLaunch } from './services/games-repository';
import { PowerService, DRY_RUN_ENV_VAR, type PowerExecutor, type PowerScheduler } from './services/power-service';
import { createConsoleLogger, NOOP_LOGGER, type Logger } from './transport/logger';
import { ActionRouter } from './transport/router';
import { createWsTransport } from './transport/ws-server';

/** Default `launcher.yaml` location, relative to the server's working directory. */
export const DEFAULT_LAUNCHER_CONFIG_PATH = 'config/launcher.yaml';

/** Env var overriding the `launcher.yaml` path. */
export const CONFIG_PATH_ENV_VAR = 'GAMELAUNCHER_CONFIG';
/** Env var overriding the `games.yaml` catalog path. */
export const GAMES_PATH_ENV_VAR = 'GAMELAUNCHER_GAMES';
/** Env var overriding `server.port`. */
export const PORT_ENV_VAR = 'GAMELAUNCHER_PORT';
/** Env var overriding `server.dryRun` (see `isDryRunEnabled`). */
export { DRY_RUN_ENV_VAR };

/**
 * A launcher configuration that cannot be read or validated. Carries the
 * offending file path and the readable issues so the entry point can print a
 * clear startup error.
 */
export class LauncherConfigError extends Error {
  readonly configPath: string;
  readonly issues: readonly string[];

  constructor(message: string, configPath: string, issues: readonly string[] = []) {
    super(`${message} (${configPath})${issues.length > 0 ? `\n  - ${issues.join('\n  - ')}` : ''}`);
    this.name = 'LauncherConfigError';
    this.configPath = configPath;
    this.issues = issues;
  }
}

export interface LoadLauncherConfigOptions {
  /** Environment to read overrides from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Base directory for relative default paths. Defaults to `process.cwd()`. */
  cwd?: string;
}

/**
 * Load, validate and merge the launcher configuration.
 *
 * Missing file → defaults; malformed file → {@link LauncherConfigError}.
 * Then the environment overrides apply: `GAMELAUNCHER_PORT` (must be an
 * integer 0–65535, otherwise a startup error) and `GAMELAUNCHER_DRY_RUN`
 * (active per {@link isDryRunEnabled} semantics: any value except empty or
 * `0`).
 */
export function loadLauncherConfig(options: LoadLauncherConfigOptions = {}): LauncherConfig {
  const env = options.env ?? process.env;
  const envPath = env[CONFIG_PATH_ENV_VAR];
  const configPath = resolvePath(
    options.cwd ?? process.cwd(),
    typeof envPath === 'string' && envPath.length > 0 ? envPath : DEFAULT_LAUNCHER_CONFIG_PATH,
  );

  const base = cloneConfig(DEFAULT_LAUNCHER_CONFIG);

  let text: string;
  try {
    text = readFileSync(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // A missing launcher.yaml simply means defaults (before env overrides).
      return applyEnvOverrides(base, env, configPath);
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new LauncherConfigError(`could not read launcher.yaml: ${reason}`, configPath);
  }

  let document: unknown;
  try {
    document = parseYaml(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LauncherConfigError(`launcher.yaml is not valid YAML: ${reason}`, configPath);
  }
  const parsed = parseLauncherConfig(document);
  if (!parsed.ok) {
    throw new LauncherConfigError(parsed.message, configPath, parsed.issues);
  }
  return applyEnvOverrides(parsed.value, env, configPath);
}

function cloneConfig(config: LauncherConfig): LauncherConfig {
  return {
    ...config,
    server: { ...config.server },
    logging: { ...config.logging },
    controller: { deny: [...config.controller.deny], allow: [...config.controller.allow] },
  };
}

/**
 * Resolve the `games.yaml` catalog path. Mirrors the `launcher.yaml` path
 * logic: an explicit `explicit` path (used by tests) wins; otherwise the
 * `GAMELAUNCHER_GAMES` env var, when set to a non-empty value, overrides the
 * default `config/games.yaml`. Relative paths resolve against `cwd`
 * (default `process.cwd()`); absolute paths are used as-is.
 */
export function resolveGamesConfigPath(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  cwd: string = process.cwd(),
): string {
  const envPath = env[GAMES_PATH_ENV_VAR];
  const candidate =
    explicit ??
    (typeof envPath === 'string' && envPath.length > 0 ? envPath : DEFAULT_GAMES_CONFIG_PATH);
  return resolvePath(cwd, candidate);
}

function applyEnvOverrides(config: LauncherConfig, env: NodeJS.ProcessEnv, configPath: string): LauncherConfig {
  const result = cloneConfig(config);

  const portEnv = env[PORT_ENV_VAR];
  if (portEnv !== undefined && portEnv.trim() !== '') {
    const port = Number(portEnv.trim());
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new LauncherConfigError(
        `${PORT_ENV_VAR}="${portEnv}" is not a valid port (expected an integer 0-65535)`,
        configPath,
        [`${PORT_ENV_VAR}="${portEnv}" is not a valid port (expected an integer 0-65535)`],
      );
    }
    result.server.port = port;
  }

  // `isDryRunEnabled` semantics: the variable is active when set to any
  // value other than empty or `0`. When unset, the file value stands.
  if (env[DRY_RUN_ENV_VAR] !== undefined) {
    result.server.dryRun = isDryRunEnabled(env);
  }
  return result;
}

/**
 * Dry-run process runner: never spawns anything. The returned dummy process
 * has no pid and its `exited` promise NEVER resolves on its own — it resolves
 * only when `kill()` is called (with `signal: null`). That keeps a dry-run
 * "game" alive for the UI until stopped, while `GameSessionService.stopRunningGame()`
 * (and therefore SIGTERM shutdown) can never hang on it.
 */
export function createDryRunProcessRunner(logger?: Logger): ProcessRunner {
  const log = logger ?? NOOP_LOGGER;
  return {
    run(_launch: FrozenGameLaunch): Promise<RunningProcess> {
      log.warn('dry-run: game process NOT spawned (dummy process returned)');
      let resolveExit: (exit: ProcessExitInfo) => void = () => {};
      const exited = new Promise<ProcessExitInfo>((resolve) => {
        resolveExit = resolve;
      });
      let killed = false;
      const kill = async (): Promise<void> => {
        if (killed) return;
        killed = true;
        log.warn('dry-run: dummy game process "killed" (no OS process existed)');
        resolveExit({ exitCode: null, signal: null });
      };
      return Promise.resolve({ pid: null, exited, kill });
    },
  };
}

/** Factory seam for the power executor; the default wires the Linux adapter. */
export type PowerExecutorFactory = (logger: Logger) => PowerExecutor;

export interface BootstrapOptions {
  /** Pre-loaded configuration. Defaults to `loadLauncherConfig()`. */
  config?: LauncherConfig;
  /** Environment for config overrides and dry-run detection. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Logger. Defaults to a console logger at `logging.level`. */
  logger?: Logger;
  /** Games catalog path. Defaults to `GAMELAUNCHER_GAMES`, then `config/games.yaml` (tests point at fixtures). */
  gamesConfigPath?: string;
  /** Process-runner override. Defaults to the Linux adapter (or the dry-run fake). */
  processRunner?: ProcessRunner;
  /** Power-executor factory. Defaults to the Linux adapter factory. */
  powerExecutorFactory?: PowerExecutorFactory;
  /** Power scheduler seam (tests). Passed through to `PowerService`. */
  powerSchedule?: PowerScheduler;
  /** Power-off delay in ms (tests). Passed through to `PowerService`. */
  powerDelayMs?: number;
  /** Controller source override. Defaults to `LinuxControllerSource`. */
  controllerSource?: ControllerSource;
}

/** Handle returned by {@link bootstrap}. */
export interface LauncherHandle {
  /** Bound TCP port of the WebSocket server (always on {@link WS_BIND_HOST}). */
  readonly port: number;
  /** Bound address, or `null` after {@link LauncherHandle.stop}. */
  readonly address: { host: string; port: number } | null;
  /** Absolute assets directory from the games catalog (for the ready line). */
  readonly assetsDir: string;
  /** The effective, merged configuration this instance runs with. */
  readonly config: LauncherConfig;
  /**
   * Graceful shutdown: stop the controller source, stop a running game
   * (emitting `game_closed`), close the transport (all clients), then clear
   * the bus. Leaves no open handles. Idempotent.
   */
  stop(): Promise<void>;
}

/**
 * Compose and start the server. Resolves once the transport is listening.
 * Rejects with {@link LauncherConfigError} / `GamesConfigError` on bad
 * configuration, or the bind error if the port cannot be used — in every
 * failure case nothing is left listening.
 */
export async function bootstrap(options: BootstrapOptions = {}): Promise<LauncherHandle> {
  const env = options.env ?? process.env;
  const config = options.config ?? loadLauncherConfig({ env });
  const logger = options.logger ?? createConsoleLogger(config.logging.level);
  const dryRun = config.server.dryRun || isDryRunEnabled(env);
  if (dryRun) {
    logger.warn(
      `dry-run mode active (server.dryRun or ${DRY_RUN_ENV_VAR}): no game is ever spawned and power-off is a no-op`,
    );
  }

  const bus = new EventBus({
    onListenerError: (event, error) => logger.error(`bus listener failed for '${event}'`, error),
  });
  const router = new ActionRouter({ logger });

  // Lazily loaded per run: tests can point this at fixture catalogs, the
  // GAMELAUNCHER_GAMES env var overrides the default path.
  const games = loadGamesRepository(resolveGamesConfigPath(options.gamesConfigPath, env));

  const runner: ProcessRunner =
    options.processRunner ??
    (dryRun
      ? createDryRunProcessRunner(logger)
      : createLinuxProcessRunner({ logger, env }));
  const session = new GameSessionService({ games, runner, bus, logger });

  // In dry-run the factory is bypassed entirely: the real power executor is
  // never constructed (tests assert this with a spy factory).
  const executor: PowerExecutor = dryRun
    ? createDryRunPowerExecutor(logger)
    : (options.powerExecutorFactory ?? ((log) => createLinuxPowerExecutor({ logger: log, env })))(logger);
  const power = new PowerService({
    executor,
    delayMs: options.powerDelayMs,
    schedule: options.powerSchedule,
    logger,
  });

  // The four contract actions (docs/PROTOCOL.md).
  router.register('list_games', () => games.listGamesResult(session.runningGameId));
  router.register('open_game', session.openGame);
  router.register('close_game', session.closeGame);
  router.register('shutdown', power.shutdown);

  // A Menu press while a game runs asks the UI to offer the close-game dialog
  // (docs/PROTOCOL.md §`game_menu_requested`). It listens on the bus, so it is
  // attached before the controller source can emit anything.
  const menuWatcher = createGameMenuWatcher({
    bus,
    runningGameId: () => session.runningGameId,
    logger,
  });

  const source: ControllerSource =
    options.controllerSource ?? new LinuxControllerSource({ logger });
  const controller = new ControllerService({ bus, source, rules: config.controller, logger });
  await controller.start();

  const transport = createWsTransport({
    port: config.server.port,
    router,
    bus,
    logger,
    // Replay already-enumerated controllers to clients that connect after
    // startup (the controller source starts before the transport listens).
    connectedControllersProvider: () => controller.connectedControllers(),
  });
  let port: number;
  try {
    port = await transport.start();
  } catch (error) {
    // Nothing is listening, but the controller source is already attached:
    // tear it down so a failed bootstrap leaves no open handles behind.
    await controller.stop().catch(() => {});
    menuWatcher.stop();
    bus.clear();
    throw error;
  }

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    logger.info('launcher shutting down');
    menuWatcher.stop();
    await controller.stop().catch((error: unknown) => logger.error('controller stop failed', error));
    await session.stopRunningGame().catch((error: unknown) => logger.error('game stop failed', error));
    await transport.close().catch((error: unknown) => logger.error('transport close failed', error));
    bus.clear();
    logger.info('launcher stopped');
  };

  return {
    port,
    get address(): { host: string; port: number } | null {
      return transport.address;
    },
    assetsDir: games.assetsDir,
    config,
    stop,
  };
}
