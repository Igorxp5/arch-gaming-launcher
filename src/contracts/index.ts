/**
 * `src/contracts` — the single authoritative wire contract.
 *
 * Shared by `src/server` and `src/ui` (the only module either side may
 * import from the other's world). Nothing here may import from server, ui
 * or shell. `docs/PROTOCOL.md` documents these names; a contract test keeps
 * them in sync.
 */
export * from './errors';
export * from './result';
export * from './view-models';
export * from './actions';
export * from './events';
export * from './envelopes';
export * from './assets';
export * from './device-rules';
export * from './launcher-config';
