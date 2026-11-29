/**
 * Standalone server entry point.
 *
 * S06 will wire the real bootstrap (config, port binding on 127.0.0.1,
 * ready handshake on stdout). For now this only logs a line so the
 * esbuild pipeline and smoke tests are exercised.
 */
import { bootstrap } from './bootstrap';

bootstrap();
