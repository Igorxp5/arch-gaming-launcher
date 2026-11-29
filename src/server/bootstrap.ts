/**
 * Server bootstrap placeholder.
 *
 * F01 only needs a bootable entry so the build pipeline is exercised.
 * S06 (server composition) will replace this with the real composition root:
 * config loading, adapter/service injection, bus and WebSocket transport.
 */

export const SERVER_STUB_MESSAGE = 'arch-gaming-launcher server stub ready';

export function bootstrap(): void {
  console.log(SERVER_STUB_MESSAGE);
}
