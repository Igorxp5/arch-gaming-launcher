import { describe, expect, it, vi } from 'vitest';

import { bootstrap, SERVER_STUB_MESSAGE } from '../../src/server/bootstrap';
import '../../src/server/main';

describe('server stub', () => {
  it('imports cleanly and logs the stub ready line', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      bootstrap();
      expect(log).toHaveBeenCalledWith(SERVER_STUB_MESSAGE);
    } finally {
      log.mockRestore();
    }
  });
});
