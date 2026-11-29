/**
 * Unit tests for the logging seam (S07 coverage: the console logger was only
 * ever constructed with NOOP overrides in other suites).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createConsoleLogger, NOOP_LOGGER, type LogLevel } from '../../../src/server/transport/logger';

const spies = () => ({
  debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
  info: vi.spyOn(console, 'info').mockImplementation(() => {}),
  warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
  error: vi.spyOn(console, 'error').mockImplementation(() => {}),
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createConsoleLogger', () => {
  it('defaults to info: debug is dropped, everything else logs', () => {
    const consoleSpies = spies();
    const logger = createConsoleLogger();

    logger.debug('hidden');
    logger.info('shown-info', { a: 1 });
    logger.warn('shown-warn');
    logger.error('shown-error', new Error('boom'));

    expect(consoleSpies.debug).not.toHaveBeenCalled();
    expect(consoleSpies.info).toHaveBeenCalledWith('shown-info', { a: 1 });
    expect(consoleSpies.warn).toHaveBeenCalledWith('shown-warn');
    expect(consoleSpies.error).toHaveBeenCalledWith('shown-error', expect.any(Error));
  });

  it('debug level enables everything', () => {
    const consoleSpies = spies();
    const logger = createConsoleLogger('debug');
    for (const level of ['debug', 'info', 'warn', 'error'] as LogLevel[]) {
      logger[level](`at-${level}`);
    }
    expect(consoleSpies.debug).toHaveBeenCalledWith('at-debug');
    expect(consoleSpies.info).toHaveBeenCalledWith('at-info');
    expect(consoleSpies.warn).toHaveBeenCalledWith('at-warn');
    expect(consoleSpies.error).toHaveBeenCalledWith('at-error');
  });

  it('error level silences debug, info and warn', () => {
    const consoleSpies = spies();
    const logger = createConsoleLogger('error');
    logger.debug('x');
    logger.info('x');
    logger.warn('x');
    logger.error('only-me');
    expect(consoleSpies.debug).not.toHaveBeenCalled();
    expect(consoleSpies.info).not.toHaveBeenCalled();
    expect(consoleSpies.warn).not.toHaveBeenCalled();
    expect(consoleSpies.error).toHaveBeenCalledTimes(1);
  });
});

describe('NOOP_LOGGER', () => {
  it('accepts every level without touching the console', () => {
    const consoleSpies = spies();
    NOOP_LOGGER.debug('a');
    NOOP_LOGGER.info('b', {});
    NOOP_LOGGER.warn('c', {});
    NOOP_LOGGER.error('d', {});
    expect(consoleSpies.debug).not.toHaveBeenCalled();
    expect(consoleSpies.info).not.toHaveBeenCalled();
    expect(consoleSpies.warn).not.toHaveBeenCalled();
    expect(consoleSpies.error).not.toHaveBeenCalled();
  });
});
