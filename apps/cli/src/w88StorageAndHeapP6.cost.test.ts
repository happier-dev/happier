import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConnectedServiceRefreshCoordinator } from '@/daemon/connectedServices/refresh/ConnectedServiceRefreshCoordinator';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';

describe('W88 Pass 6 CLI Local Storage & V8 Heap Lifecycle Teardown Cost Contracts', () => {
  it('W88-DB-04: persistCheckpointIndexCacheBestEffort skips rewriting identical meta.json when reuseUnchangedCacheIndex is true', async () => {
    const root = mkdtempSync(join(tmpdir(), 'w88-ckpt-meta-'));
    try {
      const gitDir = join(root, '.git');
      mkdirSync(gitDir, { recursive: true });
      const sourceIndexPath = join(gitDir, 'index');
      const cacheIndexPath = join(gitDir, 'happier-checkpoint-index');
      const tempIndexPath = join(gitDir, 'temp-index');
      writeFileSync(sourceIndexPath, 'idx-bytes');
      writeFileSync(cacheIndexPath, 'cached-idx-bytes');
      writeFileSync(tempIndexPath, 'cached-idx-bytes');

      const { currentWorkspaceSource, runWithWorkspaceSource } = await import('@/workspaces/source/workspaceSource');
      const { persistCheckpointIndexCacheBestEffort } = await import('@/scm/checkpoints/gitCheckpointIndexCache');

      const base = currentWorkspaceSource();
      let writeCalls = 0;
      let renameCalls = 0;
      const instrumented = {
        ...base,
        writeFile: async (...args: Parameters<typeof base.writeFile>) => {
          writeCalls += 1;
          return await base.writeFile(...args);
        },
        rename: async (...args: Parameters<typeof base.rename>) => {
          renameCalls += 1;
          return await base.rename(...args);
        },
      };

      const params = {
        repoRoot: root,
        sourceIndexPath,
        tempIndexPath,
        addStartedAtMs: Date.now(),
        anchorRef: 'refs/happier/checkpoints/test',
        anchorCommitSha: 'a'.repeat(40),
        anchorTreeSha: 'b'.repeat(40),
        reuseUnchangedCacheIndex: true,
      };

      await runWithWorkspaceSource(instrumented, async () => {
        // First persist creates happier-checkpoint-index.meta.json
        await persistCheckpointIndexCacheBestEffort(params);
        expect(writeCalls).toBe(1);
        expect(renameCalls).toBe(1);

        // 5 repeat unchanged captures must perform 0 disk writeFile and 0 rename calls
        writeCalls = 0;
        renameCalls = 0;
        for (let i = 0; i < 5; i++) {
          await persistCheckpointIndexCacheBestEffort(params);
        }
        expect(writeCalls).toBe(0);
        expect(renameCalls).toBe(0);

        // Changing anchorCommitSha MUST write the updated metadata
        await persistCheckpointIndexCacheBestEffort({
          ...params,
          anchorCommitSha: 'c'.repeat(40),
        });
        expect(writeCalls).toBe(1);
        expect(renameCalls).toBe(1);
        const persisted = JSON.parse(readFileSync(join(gitDir, 'happier-checkpoint-index.meta.json'), 'utf8'));
        expect(persisted.anchorCommitSha).toBe('c'.repeat(40));
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('W88-HEAP-01: ConnectedServiceRefreshCoordinator prunes lastRefreshedDistributionByKey and settled runtime_auth bridge attempts on target/profile teardown', async () => {


    const registry = new ConnectedServiceRuntimeRegistry();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api: {} as any,
      credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } } as any,
      machineId: 'machine-w88',
      baseDir: tmpdir(),
      activeServerDir: tmpdir(),
      refreshWindowMs: 60_000,
      now: () => 1_000_000,
      runtimeRegistry: registry,
      materializeTarget: async () => ({ rematerializedTargets: [], failedTargets: [] } as any),
    } as any);

    const internal = coordinator as unknown as {
      lastRefreshedDistributionByKey: Map<string, any>;
      bridgeRefreshAttemptByBinding: Map<string, any>;
      scheduledHealthProbeAtByKey: Map<string, any>;
    };

    // Simulate 25 session targets refreshing and then exiting via unregisterPid
    for (let i = 0; i < 25; i++) {
      const pid = 10_000 + i;
      const authority = { pid };
      const target = {
        pid,
        sessionId: `sess-${i}`,
        agentId: 'codex',
        materializationKey: `mat-${i}`,
        boundProfiles: [{ serviceId: 'openai-codex', profileId: `prof-${i}` }],
        connectedServiceSelections: [
          { serviceId: 'openai-codex', profileId: `prof-${i}`, credentialRevision: 'rev-1' },
        ],
      };
      registry.registerTarget({
        pid,
        sessionId: `sess-${i}`,
        agentId: 'codex',
        materializationKey: `mat-${i}`,
        materializedDir: join(tmpdir(), `mat-${i}`),
        boundProfiles: [{ serviceId: 'openai-codex', profileId: `prof-${i}` }],
        connectedServiceSelections: [
          { serviceId: 'openai-codex', profileId: `prof-${i}`, credentialRevision: 'rev-1' },
        ],
      } as any);
      internal.lastRefreshedDistributionByKey.set(`openai-codex:prof-${i}`, {
        rematerializedTargets: [target],
        failedTargets: [],
      });
      internal.bridgeRefreshAttemptByBinding.set(
        JSON.stringify(['runtime_auth', 'openai-codex', `prof-${i}`, `attempt-${i}`]),
        {
          kind: 'runtime_auth',
          refreshAttemptId: `attempt-${i}`,
          expectedCredentialRevision: 'rev-1',
          authority,
          targetBinding: { serviceId: 'openai-codex', profileId: `prof-${i}` },
          targetPid: pid,
          promise: Promise.resolve({ status: 'refreshed' }),
          settlement: 'fulfilled',
        },
      );
      coordinator.unregisterPid(pid);
    }

    // Also test retainScheduledQualifiedHealthAccounts([]) drops removed profile distributions
    internal.scheduledHealthProbeAtByKey.set('qualified:openai-codex:stale-prof', {
      credentialRevision: 'r1',
      configurationRevision: 'c1',
      basis: 'b',
      at: 0,
    });
    internal.lastRefreshedDistributionByKey.set('openai-codex:stale-prof', {
      rematerializedTargets: [],
      failedTargets: [],
    });
    coordinator.retainScheduledQualifiedHealthAccounts([]);

    expect(internal.lastRefreshedDistributionByKey.size).toBe(0);
    expect(internal.bridgeRefreshAttemptByBinding.size).toBe(0);
  });

  it('W88-HEAP-02: startExternalSessionPassiveObservation prunes released & reconcile revision maps on restore and dispose', async () => {
    const { startExternalSessionPassiveObservation } = await import(
      '@/api/session/external/leases/startExternalSessionPassiveObservation'
    );

    const obs = startExternalSessionPassiveObservation({
      machineId: 'machine-w88',
      projection: {
        upsertLink: async () => {},
        releaseLink: async () => {},
        removeLink: async () => {},
      } as any,
      listCurrentLinks: async () => [],
      isRestoreEnabled: () => true,
      subscribeRestoreEnabled: () => () => {},
      subscribeRuntimeReload: () => () => {},
      pauseFollowPolicy: async () => {},
      disableFollowPolicy: async () => {},
      releaseFollowSession: async () => {},
      startPaused: false,
    });
    await obs.ready;

    // Release 50 historical sessions, then pause+resume to advance generation and run a clean restore
    for (let i = 0; i < 50; i++) {
      await obs.releaseSession(`hist-session-${i}`);
    }
    await obs.pause();
    await obs.resume();

    const diag = (obs as unknown as {
      getRetainedStateCountsForTests?: () => Readonly<{
        releasedAtGenerationCount: number;
        sessionReconcileRevisionCount: number;
      }>;
    }).getRetainedStateCountsForTests;

    expect(typeof diag).toBe('function');
    // After a clean restore on a newer generation with 0 active policies, stale historical entries must be pruned
    expect(diag!().releasedAtGenerationCount).toBe(0);
    expect(diag!().sessionReconcileRevisionCount).toBe(0);

    // Release more entries and verify dispose() clears everything
    for (let i = 0; i < 20; i++) {
      await obs.releaseSession(`pre-dispose-${i}`);
    }
    await obs.dispose();
    expect(diag!().releasedAtGenerationCount).toBe(0);
    expect(diag!().sessionReconcileRevisionCount).toBe(0);
  });

  it('W88-HEAP-03: spawnVoiceInferenceWorkerChannel detaches stdout/stdin listeners and clears dataListeners on child exit', async () => {
    const fakeChildren: Array<EventEmitter & { pid: number; stdin: EventEmitter & { destroyed: boolean; end: () => void; write: () => boolean }; stdout: EventEmitter; kill: () => boolean }> = [];
    const spawnMock = vi.fn(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: 42424,
        stdin: Object.assign(new EventEmitter(), { destroyed: false, end: vi.fn(), write: vi.fn(() => true) }),
        stdout: new EventEmitter(),
        stderr: null,
        kill: vi.fn(() => true),
      });
      fakeChildren.push(child);
      return child;
    });

    vi.resetModules();
    vi.doMock('@/utils/spawnHappyCLI', () => ({ spawnHappyCLI: spawnMock }));

    try {
      const mod1 = await import('@/daemon/inference/worker/spawnWorkerChannel');
      const ch1 = mod1.spawnVoiceInferenceWorkerChannel();
      const child1 = fakeChildren[0]!;
      const listener1 = vi.fn();
      ch1.onData(listener1);
      expect(child1.stdout.listenerCount('data')).toBe(1);
      expect(child1.stdin.listenerCount('error')).toBe(1);

      // Simulate worker exit
      child1.emit('exit', 0, null);
      await ch1.waitForTermination();
      await Promise.resolve();
      expect(child1.stdout.listenerCount('data')).toBe(0);
      expect(child1.stdin.listenerCount('error')).toBe(0);

      // Emitting data after termination must NOT invoke retained listener
      child1.stdout.emit('data', Buffer.from('stale'));
      expect(listener1).not.toHaveBeenCalled();


    } finally {
      vi.doUnmock('@/utils/spawnHappyCLI');
      vi.resetModules();
    }
  });
});
