import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  statCallsByPath: new Map<string, number>(),
  inFlightStat: 0,
  maxInFlightStat: 0,
  statDelayMs: 0,
  reset() {
    this.statCallsByPath.clear();
    this.inFlightStat = 0;
    this.maxInFlightStat = 0;
    this.statDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const key = String(args[0]);
      fsStats.statCallsByPath.set(key, (fsStats.statCallsByPath.get(key) ?? 0) + 1);
      fsStats.inFlightStat += 1;
      if (fsStats.inFlightStat > fsStats.maxInFlightStat) {
        fsStats.maxInFlightStat = fsStats.inFlightStat;
      }
      try {
        if (fsStats.statDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.statDelayMs));
        }
        return await actual.stat(...args);
      } finally {
        fsStats.inFlightStat -= 1;
      }
    },
  };
});

import { DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG } from '@/transfers/targets/resolveSessionMediaTransferTarget';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';

import { checkSessionMediaBudgets } from './budget';
import { garbageCollectUncommittedSessionMedia } from './garbageCollect';

const tempDirs: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('session media budgets and uncommitted GC cost contracts', () => {
  it('checks session and workspace budgets without double-walking session directories and stats files concurrently', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-media-budget-cost-'));
    tempDirs.push(workingDirectory);

    const session1Dir = join(workingDirectory, '.happier', 'uploads', 'messages', 'session-1');
    const session2Dir = join(workingDirectory, '.happier', 'uploads', 'messages', 'session-2');
    await mkdir(session1Dir, { recursive: true });
    await mkdir(session2Dir, { recursive: true });

    const payload = Buffer.alloc(100, 1);
    const session1Files: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const f1 = join(session1Dir, `a-${i}.bin`);
      const f2 = join(session2Dir, `b-${i}.bin`);
      session1Files.push(f1);
      await writeFile(f1, payload);
      await writeFile(f2, payload);
    }

    fsStats.reset();
    fsStats.statDelayMs = 10;

    // Total session-1 = 1200 bytes; total workspace = 2400 bytes.
    const okResult = await checkSessionMediaBudgets({
      workingDirectory,
      config: DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG,
      sessionId: 'session-1',
      additionalBytes: 50,
      sessionBudgetMaxBytes: 1_500,
      workspaceBudgetMaxBytes: 2_500,
    });
    expect(okResult).toBeNull();

    // Every session-1 file must be stat'd exactly once (not walked again during the workspace budget pass).
    for (const filePath of session1Files) {
      expect(fsStats.statCallsByPath.get(filePath)).toBe(1);
    }
    // Directory stat walks must run with bounded concurrency rather than strictly 1-by-1.
    expect(fsStats.maxInFlightStat).toBeGreaterThanOrEqual(4);

    // Precedence & accuracy checks: workspace exceeded when session-1 + session-2 + additionalBytes > budget.
    fsStats.reset();
    const workspaceExceeded = await checkSessionMediaBudgets({
      workingDirectory,
      config: DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG,
      sessionId: 'session-1',
      additionalBytes: 200,
      sessionBudgetMaxBytes: 1_500,
      workspaceBudgetMaxBytes: 2_500,
    });
    expect(workspaceExceeded?.code).toBe('session_media_workspace_budget_exceeded');

    // Session budget failure wins over workspace budget failure.
    fsStats.reset();
    const sessionExceeded = await checkSessionMediaBudgets({
      workingDirectory,
      config: DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG,
      sessionId: 'session-1',
      additionalBytes: 400,
      sessionBudgetMaxBytes: 1_500,
      workspaceBudgetMaxBytes: 2_500,
    });
    expect(sessionExceeded?.code).toBe('session_media_session_budget_exceeded');
  });

  it('garbage-collects uncommitted session media files with bounded concurrency', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-media-uncommitted-gc-'));
    tempDirs.push(workingDirectory);

    const relPaths: string[] = [];
    const dir = join(workingDirectory, '.happier', 'uploads', 'generated', 'session-gc');
    await mkdir(dir, { recursive: true });
    for (let i = 0; i < 12; i += 1) {
      const rel = `.happier/uploads/generated/session-gc/item-${i}.bin`;
      relPaths.push(rel);
      await writeFile(join(workingDirectory, rel), Buffer.alloc(64, 2));
    }

    let inFlightLstat = 0;
    let maxInFlightLstat = 0;
    let inFlightRm = 0;
    let maxInFlightRm = 0;

    const observedSource: WorkspaceSource = {
      ...localWorkspaceSource,
      lstat: async (path) => {
        inFlightLstat += 1;
        if (inFlightLstat > maxInFlightLstat) maxInFlightLstat = inFlightLstat;
        try {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return await localWorkspaceSource.lstat(path);
        } finally {
          inFlightLstat -= 1;
        }
      },
      rm: async (path, options) => {
        inFlightRm += 1;
        if (inFlightRm > maxInFlightRm) maxInFlightRm = inFlightRm;
        try {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return await localWorkspaceSource.rm(path, options);
        } finally {
          inFlightRm -= 1;
        }
      },
    };

    const result = await runWithWorkspaceSource(observedSource, () =>
      garbageCollectUncommittedSessionMedia({
        workingDirectory,
        candidateWorkspaceRelativePaths: relPaths,
        reason: 'failed_durable_write',
      }),
    );

    expect(result).toEqual({ deletedFiles: 12, deletedBytes: 12 * 64 });
    expect(maxInFlightLstat).toBeGreaterThanOrEqual(4);
    expect(maxInFlightRm).toBeGreaterThanOrEqual(4);
  });
});
