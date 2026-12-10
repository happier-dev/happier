import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tracker = vi.hoisted(() => ({
  active: 0,
  peak: 0,
  calls: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: async (p: Parameters<typeof actual.realpath>[0], opts?: Parameters<typeof actual.realpath>[1]) => {
      tracker.active += 1;
      tracker.peak = Math.max(tracker.peak, tracker.active);
      tracker.calls += 1;
      await delay(15);
      try {
        return await actual.realpath(p, opts as never);
      } finally {
        tracker.active -= 1;
      }
    },
  };
});

import { isApprovalReviewerModelEligible } from './approvalReviewerEligibility';

describe('W69 approvalReviewerEligibility parallel realpath & fail-fast cost contract', () => {
  afterEach(() => {
    tracker.active = 0;
    tracker.peak = 0;
    tracker.calls = 0;
  });

  it('resolves MultiEdit target paths concurrently via realpath and preserves workspace confinement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w69-reviewer-elig-'));
    try {
      const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];
      await Promise.all(files.map((name) => writeFile(join(dir, name), 'export const x = 1;\n')));
      tracker.active = 0;
      tracker.peak = 0;
      tracker.calls = 0;

      const eligible = await isApprovalReviewerModelEligible('MultiEdit', {
        edits: files.map((name) => ({ file_path: name, old_string: '1', new_string: '2' })),
      }, dir);

      expect(eligible).toBe(true);
      // Before fix: root + 4 targets awaited serially (peak === 1).
      // After fix: root + unique targets overlap concurrently (peak >= 4).
      expect(tracker.peak).toBeGreaterThanOrEqual(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails fast with zero realpath syscalls when any MultiEdit path is malformed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w69-reviewer-bad-'));
    try {
      await writeFile(join(dir, 'a.ts'), 'ok\n');
      tracker.active = 0;
      tracker.peak = 0;
      tracker.calls = 0;

      const eligible = await isApprovalReviewerModelEligible('MultiEdit', {
        edits: [
          { file_path: 'a.ts' },
          { file_path: 'b.ts' },
          { file_path: 'bad\0path.ts' },
        ],
      }, dir);

      expect(eligible).toBe(false);
      // Before fix: ran realpath on root, a.ts, b.ts before rejecting bad\0path.ts.
      // After fix: synchronous path validation rejects before any realpath syscall.
      expect(tracker.calls).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
