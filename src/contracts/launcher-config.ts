/**
 * Zod schema for `config/launcher.yaml` (runtime configuration).
 *
 * The server (S06) loads the YAML file and validates the parsed object with
 * `parseLauncherConfig`. Precedence (documented in `docs/ARCHITECTURE.md`):
 * environment variables override the file, which overrides these defaults.
 * A missing file means defaults; a malformed file is a clear startup error.
 *
 * Every object here is `.strict()`: unknown keys are rejected so typos fail
 * loudly at startup instead of silently doing nothing.
 */
import { z } from 'zod';
import { deviceMatchRulesSchema } from './device-rules';
import { fail, formatIssues, ok, type ParseResult } from './result';

/** Current `launcher.yaml` schema version. Bump on breaking changes. */
export const LAUNCHER_CONFIG_VERSION = 1;

export const LOGGING_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LoggingLevel = (typeof LOGGING_LEVELS)[number];

export const launcherServerConfigSchema = z.strictObject({
  /** TCP port for the WebSocket server (binds to 127.0.0.1). 0 = ephemeral. */
  port: z
    .number()
    .int()
    .min(0)
    .max(65535)
    .default(0)
    .describe('0 or omitted binds an ephemeral port (env: GAMELAUNCHER_PORT)'),
  /** When true, never spawn real games or run real poweroff (env: GAMELAUNCHER_DRY_RUN). */
  dryRun: z.boolean().default(false),
});
export type LauncherServerConfig = z.infer<typeof launcherServerConfigSchema>;

export const launcherLoggingConfigSchema = z.strictObject({
  level: z.enum(LOGGING_LEVELS).default('info'),
});
export type LauncherLoggingConfig = z.infer<typeof launcherLoggingConfigSchema>;

export const launcherControllerConfigSchema = z.strictObject({
  /** Devices matching any deny rule are fully ignored. */
  deny: deviceMatchRulesSchema.default([]),
  /** When non-empty, devices matching no allow rule are fully ignored. */
  allow: deviceMatchRulesSchema.default([]),
});
export type LauncherControllerConfig = z.infer<typeof launcherControllerConfigSchema>;

/** Authoritative schema for the parsed `config/launcher.yaml` object. */
export const launcherConfigSchema = z.strictObject({
  version: z.literal(LAUNCHER_CONFIG_VERSION, {
    error: `version must be ${LAUNCHER_CONFIG_VERSION}`,
  }),
  server: launcherServerConfigSchema.default({ port: 0, dryRun: false }),
  logging: launcherLoggingConfigSchema.default({ level: 'info' }),
  controller: launcherControllerConfigSchema.default({ deny: [], allow: [] }),
});

export type LauncherConfig = z.infer<typeof launcherConfigSchema>;

/** Built-in defaults: valid config when `launcher.yaml` is missing. */
export const DEFAULT_LAUNCHER_CONFIG: LauncherConfig = {
  version: LAUNCHER_CONFIG_VERSION,
  server: { port: 0, dryRun: false },
  logging: { level: 'info' },
  controller: { deny: [], allow: [] },
};

/**
 * Validate a parsed YAML object against the launcher schema.
 * Never throws; failures carry flattened, human-readable issues.
 */
export function parseLauncherConfig(input: unknown): ParseResult<LauncherConfig> {
  const parsed = launcherConfigSchema.safeParse(input);
  if (parsed.success) {
    return ok(parsed.data);
  }
  const issues = formatIssues(parsed.error);
  return fail('INVALID_PAYLOAD', 'invalid launcher.yaml configuration', issues);
}
