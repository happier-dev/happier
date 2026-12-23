import { vi } from 'vitest';

import { withCodexEngine } from './codex';
import recording from './recordings/codex.json';
import { describeEngine } from './engineContract';

// Isolate only the OS-user startup lock of the Codex client.
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

describeEngine('Codex', withCodexEngine, recording);
