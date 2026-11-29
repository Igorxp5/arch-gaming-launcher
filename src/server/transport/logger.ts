/**
 * Minimal logging seam for the server transport.
 *
 * Transport code must never crash on bad input, but it must not fail silently
 * either: every dropped or rejected message is logged. Tests inject a fake
 * logger; `createConsoleLogger` is what the composition root (S06) wires in.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Structured-ish logger; `meta` is whatever the caller wants attached. */
export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

/** A logger that discards everything. */
export const NOOP_LOGGER: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** Console logger that drops everything below `level`. */
export function createConsoleLogger(level: LogLevel = 'info'): Logger {
  const enabled = (candidate: LogLevel): boolean => LEVEL_RANK[candidate] >= LEVEL_RANK[level];
  const log = (candidate: LogLevel, method: 'debug' | 'info' | 'warn' | 'error') => {
    return (message: string, meta?: unknown): void => {
      if (!enabled(candidate)) return;
      console[method](message, ...(meta === undefined ? [] : [meta]));
    };
  };
  return {
    debug: log('debug', 'debug'),
    info: log('info', 'info'),
    warn: log('warn', 'warn'),
    error: log('error', 'error'),
  };
}
