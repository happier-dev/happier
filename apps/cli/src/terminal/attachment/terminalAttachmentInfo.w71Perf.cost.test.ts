import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fsTracker = vi.hoisted(() => ({
  enabled: false,
  inFlight: 0,
  maxInFlight: 0,
  release: undefined as undefined | (() => void),
  gate: undefined as undefined | Promise<void>,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      if (fsTracker.enabled && String(args[0]).endsWith('.json')) {
        fsTracker.inFlight += 1;
        fsTracker.maxInFlight = Math.max(fsTracker.maxInFlight, fsTracker.inFlight);
        if (fsTracker.inFlight >= 4) fsTracker.release?.();
        await Promise.race([
          fsTracker.gate ?? Promise.resolve(),
          new Promise((r) => setTimeout(r, 30)),
        ]);
        fsTracker.inFlight -= 1;
      }
      return actual.readFile(...args);
    }),
  };
});

import {
  observePublishedTerminalHostAttachments,
  writeTerminalHostAttachmentInfo,
} from './terminalAttachmentInfo';

const dirs: string[] = [];
afterEach(async () => {
  fsTracker.enabled = false;
  fsTracker.inFlight = 0;
  fsTracker.maxInFlight = 0;
  fsTracker.release = undefined;
  fsTracker.gate = undefined;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('W71 terminalAttachmentInfo reconcile concurrency cost contract', () => {
  it('reconciles multiple terminal attachment JSON files concurrently instead of sequentially', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-term-w71-'));
    dirs.push(dir);
    for (let i = 0; i < 6; i += 1) {
      await writeTerminalHostAttachmentInfo({
        happyHomeDir: dir,
        sessionId: `sess-${i}`,
        handle: {
          kind: 'zellij',
          sessionName: `happier-sess-${i}`,
          paneId: `terminal_${i}`,
          socketDir: '/tmp/happier-zellij',
          expectedCommandFragments: ['claude'],
          attachMetadata: {
            attachStrategy: 'terminal_host',
            topology: 'exclusive',
            locality: 'same_machine',
            liveProbe: 'required',
          },
        },
      });
    }

    fsTracker.gate = new Promise<void>((resolve) => { fsTracker.release = resolve; });
    fsTracker.enabled = true;

    const controller = new AbortController();
    try {
      const lookup = observePublishedTerminalHostAttachments({ happyHomeDir: dir, signal: controller.signal });
      const info = await lookup('sess-0');
      expect(info?.sessionId).toBe('sess-0');
      expect(fsTracker.maxInFlight).toBeGreaterThanOrEqual(4);
    } finally {
      controller.abort();
    }
  });
});
