import { describe, expect, it, vi } from 'vitest';

import { createSessionCustomMcpClientPool } from './sessionCustomMcpClientPool';

describe('sessionCustomMcpClientPool lazy connections (CM-B1)', () => {
  it('does not resolve a lazy connection until get() and disposes immediately if aborted mid-resolve', async () => {
    let releaseResolve!: () => void;
    const resolveEntered = new Promise<void>(resolve => { releaseResolve = resolve; });
    let finishResolve!: () => void;
    const allowFinish = new Promise<void>(resolve => { finishResolve = resolve; });
    const disposeSpy = vi.fn(async () => undefined);
    const resolveSpy = vi.fn(async () => {
      releaseResolve();
      await allowFinish;
      return {
        kind: 'stdio' as const,
        config: { command: 'fixture-tool', args: [] },
        dispose: disposeSpy,
      };
    });

    const pool = createSessionCustomMcpClientPool({ processEnv: {} });
    expect(resolveSpy).toHaveBeenCalledTimes(0);

    const pending = pool.get('lazy-1', { kind: 'lazy', resolve: resolveSpy });
    await resolveEntered;
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // Abort pool while resolve() is still in-flight; once resolve() finishes,
    // its dispose() handle must still be invoked so temp files / OAuth leases never leak.
    const disposePromise = pool.dispose(new Error('session_closed'));
    finishResolve();
    await expect(pending).rejects.toThrow('session_closed');
    await disposePromise;
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });
});
