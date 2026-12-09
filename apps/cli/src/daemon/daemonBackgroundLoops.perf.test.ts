import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { JsonValue } from '@happier-dev/plugin-sdk';

import type { DaemonState } from '@/api/types';
import type { ProcessCensusRow } from '@/processes/census/processCensus';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDeferred } from '@/testkit/async/deferred';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createHappierLinuxScopeName } from '@/daemon/platform/linux/systemdUserResourceGovernor';
import { createManagedActivityInventory, type LiveWorkInventoryV1 } from '@/daemon/lifecycle/managedActivity';
import { createProviderAccountSettingsController } from '@/daemon/lifecycle/providerAccountSettings';
import { notifyProviderAccountSettingsMaterialization } from '@/daemon/lifecycle/providerAccountSettingsMaterializations';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { listDaemonStatusesForAllKnownServers } from '@/daemon/multiDaemon';
import { createLeftBehindPass } from '@/daemon/processes/leftBehind/leftBehindPass';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { resolveProcessOwnership } from '@/daemon/processes/ownership/resolveProcessOwnership';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { waitForVisibleConsoleSessionWebhook } from '@/daemon/sessions/visibleConsoleSpawnWaiter';
import {
  withConfiguredDaemonTestHome,
  writeDaemonSettingsFixture,
  writeDaemonStateFixture,
} from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '@/daemon/types';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';

const TEST_SCOPE = '123456789abc';
const TEST_PRINCIPAL = { kind: 'uid', value: '1000' } as const;

afterEach(() => {
  // Restore spies before uninstalling fake timers so a spy over a fake timer
  // never restores the uninstalled fake timer back onto globalThis.
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetActiveAccountSettingsSnapshotForTests();
});

describe('daemon background runtime cost contracts (W26-H)', () => {
  it('coalesces 50 ended left-behind owners onto one confirmation timer and one fresh census', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);

    const ownerCount = 50;
    let censusReads = 0;
    const roots: HappierProcessRoot[] = Array.from({ length: ownerCount }, (_, index) => ({
      owner: { kind: 'session' as const, sessionId: `ended-session-${index}` },
      pid: 2_000 + index,
      start: { startTimeMs: 200 },
      ownerCreatedAtMs: 200,
      live: false,
      endedAtMs: 900,
    }));

    const buildRows = (): readonly ProcessCensusRow[] => [
      {
        pid: process.pid,
        ppid: 1,
        pgid: process.pid,
        start: { startTimeMs: 100, native: `darwin-proc:${process.pid}:0:100` },
        principal: TEST_PRINCIPAL,
        name: 'happier',
        argv: ['happier'],
        memory: null,
        cpuTimeUs: null,
      },
      ...Array.from({ length: ownerCount }, (_, index) => ({
        pid: 3_000 + index,
        ppid: 1,
        pgid: 3_000 + index,
        start: { startTimeMs: 300, native: `darwin-proc:${3_000 + index}:0:300` },
        principal: TEST_PRINCIPAL,
        name: 'orphan-worker',
        argv: ['orphan-worker'],
        ownerTag: `v1.${TEST_SCOPE}.session.ended-session-${index}`,
        memory: null,
        cpuTimeUs: null,
      })),
    ];

    const extraRoot: HappierProcessRoot = {
      owner: { kind: 'session', sessionId: 'staggered-session' },
      pid: 2_999,
      start: { startTimeMs: 200 },
      ownerCreatedAtMs: 200,
      live: false,
      endedAtMs: 30_900,
    };
    let includeExtra = false;

    const processOwnershipRuntime = createProcessOwnershipRuntime({
      selfPid: process.pid,
      platform: 'darwin',
      daemonScopeKey: TEST_SCOPE,
      censusDependencies: {
        platform: 'darwin',
        selfPid: process.pid,
        now: Date.now,
        execFile: async () => {
          censusReads += 1;
          const rows = includeExtra
            ? [
                ...buildRows(),
                {
                  pid: 3_999,
                  ppid: 1,
                  pgid: 3_999,
                  start: { startTimeMs: 300, native: 'darwin-proc:3999:0:300' },
                  principal: TEST_PRINCIPAL,
                  name: 'staggered-worker',
                  argv: ['staggered-worker'],
                  ownerTag: `v1.${TEST_SCOPE}.session.staggered-session`,
                  memory: null,
                  cpuTimeUs: null,
                },
              ]
            : buildRows();
          return {
            stdout: JSON.stringify({
              v: 1,
              capturedAtMs: Date.now(),
              logicalCpus: 4,
              rows,
            }),
            stderr: '',
          };
        },
        helperExecutablePath: '/fake/process-custody',
      },
      listRoots: () => (includeExtra ? [...roots, extraRoot] : roots),
    });

    const pass = createLeftBehindPass({ processOwnershipRuntime });
    try {
      await pass.firstPass();
      expect(censusReads).toBe(1);
      expect(pass.confirmed()).toEqual([]);
      // One shared earliest-deadline timer serves all 50 ended owners (never 50 per-owner timers).
      const timersWhilePending = vi.getTimerCount();
      expect(timersWhilePending).toBeLessThanOrEqual(2);

      await vi.advanceTimersByTimeAsync(30_000);
      includeExtra = true;
      await pass.firstPass(extraRoot.owner);
      expect(vi.getTimerCount()).toBe(timersWhilePending);
      expect(censusReads).toBe(2);

      // At t = 61_000, all 50 original owners confirm in ONE single census (not 50), keeping 1 timer for the staggered owner.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(censusReads).toBe(3);
      expect(pass.confirmed()).toHaveLength(ownerCount);
      expect(vi.getTimerCount()).toBe(timersWhilePending);

      // At t = 91_000, the staggered owner confirms and the pass releases its timer (0 timers left on the pass).
      await vi.advanceTimersByTimeAsync(30_000);
      expect(censusReads).toBe(4);
      expect(pass.confirmed()).toHaveLength(ownerCount + 1);
      expect(vi.getTimerCount()).toBe(timersWhilePending - 1);

      // Settled idle period issues 0 additional censuses.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(censusReads).toBe(4);
    } finally {
      pass.dispose();
    }
  });

  it('indexes session and ended roots once in resolveProcessOwnership instead of scanning all roots per process row', () => {
    const liveCount = 50;
    const endedCount = 50;
    let containmentReads = 0;
    let liveReads = 0;

    const instrumentRoot = (base: HappierProcessRoot): HappierProcessRoot => {
      const { containment, live } = base;
      const copy: HappierProcessRoot = { ...base };
      Object.defineProperty(copy, 'containment', {
        enumerable: true,
        get() {
          containmentReads += 1;
          return containment;
        },
      });
      Object.defineProperty(copy, 'live', {
        enumerable: true,
        get() {
          liveReads += 1;
          return live;
        },
      });
      return copy;
    };

    const daemonRoot = instrumentRoot({
      owner: { kind: 'happier' },
      pid: 10,
      start: { startTimeMs: 100 },
      live: true,
      ownerCreatedAtMs: 100,
      ownerCreatedStartTimeMs: 100,
    });
    const liveRoots = Array.from({ length: liveCount }, (_, index) => {
      const unit = createHappierLinuxScopeName(`v1.${TEST_SCOPE}.session.live-${index}`)!;
      return instrumentRoot({
        owner: { kind: 'session', sessionId: `live-${index}` },
        pid: 100 + index,
        start: { startTimeMs: 1_000 + index },
        live: true,
        ownerCreatedAtMs: 1_000 + index,
        ownerCreatedStartTimeMs: 1_000 + index,
        workspacePath: `/workspaces/repo-${index}`,
        containment: { kind: 'linux_unit', prefix: `/user.slice/${unit}` },
      });
    });
    const endedRoots = Array.from({ length: endedCount }, (_, index) =>
      instrumentRoot({
        owner: { kind: 'session', sessionId: `ended-${index}` },
        pid: 5_000 + index,
        start: { startTimeMs: 2_000 + index },
        live: false,
        endedAtMs: 9_000,
        ownerCreatedAtMs: 2_000 + index,
        ownerCreatedStartTimeMs: 2_000 + index,
        workspacePath: `/workspaces/ended-${index}`,
      }),
    );
    const roots = [daemonRoot, ...liveRoots, ...endedRoots];

    const rows: ProcessCensusRow[] = [
      {
        pid: 10,
        ppid: 1,
        start: { startTimeMs: 100 },
        principal: TEST_PRINCIPAL,
        name: 'happier',
        cgroup: '/user.slice/daemon.scope',
        memory: null,
        cpuTimeUs: null,
      },
      ...Array.from({ length: liveCount }, (_, index) => {
        const unit = createHappierLinuxScopeName(`v1.${TEST_SCOPE}.session.live-${index}`)!;
        return {
          pid: 100 + index,
          ppid: 10,
          start: { startTimeMs: 1_000 + index },
          principal: TEST_PRINCIPAL,
          name: 'session-runner',
          cgroup: `/user.slice/${unit}`,
          memory: null,
          cpuTimeUs: null,
        };
      }),
      ...Array.from({ length: endedCount }, (_, index) => ({
        pid: 5_000 + index,
        ppid: 1,
        start: { startTimeMs: 2_000 + index },
        principal: TEST_PRINCIPAL,
        name: 'leftover-child',
        cgroup: '/user.slice/other.scope',
        memory: null,
        cpuTimeUs: null,
      })),
      ...Array.from({ length: 400 }, (_, index) => ({
        pid: 10_000 + index,
        ppid: 1,
        start: { startTimeMs: 3_000 + index },
        principal: TEST_PRINCIPAL,
        name: 'unrelated-host-proc',
        cgroup: '/user.slice/unrelated.scope',
        memory: null,
        cpuTimeUs: null,
      })),
    ];

    containmentReads = 0;
    liveReads = 0;
    const resolved = resolveProcessOwnership({
      snapshot: { status: 'ok', capturedAtMs: 10_000, logicalCpus: 4, rows },
      roots,
      daemonPrincipal: TEST_PRINCIPAL,
      daemonScopeKey: TEST_SCOPE,
      platform: 'linux',
    });

    const byPid = new Map(resolved.map((item) => [item.pid, item]));
    expect(byPid.get(100)?.level).toBe('proven');
    expect(byPid.get(100)?.owner).toEqual({ kind: 'session', sessionId: 'live-0' });
    expect(byPid.get(5_000)?.level).toBe('left_behind');
    expect(byPid.get(5_000)?.owner).toEqual({ kind: 'session', sessionId: 'ended-0' });
    expect(byPid.get(10_000)?.level).toBe('not_happier');

    // Root indexing must be O(roots), never O(rows * roots).
    expect(containmentReads).toBeLessThanOrEqual(roots.length * 2);
    expect(liveReads).toBeLessThanOrEqual(roots.length * 4);
  });

  it('reuses unchanged session live-work item identity and avoids JSON.stringify across 50 active sessions', async () => {
    const sessionCount = 50;
    const sessions: TrackedSession[] = Array.from({ length: sessionCount }, (_, index) => ({
      trackingKey: legacyPidSessionTrackingKey(1_000 + index),
      pid: 1_000 + index,
      startedBy: 'daemon',
      happySessionId: `session-${index}`,
      requesterWorkAttributionV1: {
        serverId: 'home-1',
        accountId: 'acct-1',
        machineId: 'machine-1',
        installationId: 'install-1',
      },
      happySessionMetadataFromLocalWebhook: createTestMetadata({
        path: `/agent/repo-${index}`,
        host: 'host',
        machineId: 'machine-1',
        sessionWorkspaceLocationV1: {
          v: 1,
          machineId: 'machine-1',
          agentPath: `/agent/repo-${index}`,
          machinePath: `/repos/project-${index}`,
        },
      }),
    }));

    const settled = {
      session: 'settled',
      input: 'settled',
      agents: 'settled',
      attention: 'settled',
      settledAt: 100,
    } as const;
    const busy = {
      session: 'active',
      input: 'settled',
      agents: 'settled',
      attention: 'settled',
    } as const;

    let readActivityCalls = 0;
    const source = createSessionLiveWorkProducer({
      readSessions: () => sessions,
      readActivity: async () => {
        readActivityCalls += 1;
        return settled;
      },
    });
    const inventory = createManagedActivityInventory({ producers: [source] });
    const snapshots: LiveWorkInventoryV1[] = [];
    const decisions: string[] = [];
    const unsubscribeFacts = inventory.subscribeFacts((facts) => {
      snapshots.push(facts);
    });
    const unsubscribeDecisions = inventory.subscribe((decision) => {
      decisions.push(decision.kind);
    });

    try {
      const initialDecision = await inventory.readDecision();
      expect(initialDecision.kind).toBe('idle');
      expect(readActivityCalls).toBe(sessionCount);
      expect(snapshots).toHaveLength(1);
      const lastSession = sessions[sessionCount - 1]!;
      const baselineItems = snapshots[0]!.items;
      const unchangedBaseline = baselineItems.filter((item) => item.ownerRef !== lastSession);
      expect(unchangedBaseline.length).toBe((sessionCount - 1) * 4);

      readActivityCalls = 0;
      let activityStringifyCalls = 0;
      const originalStringify = JSON.stringify;
      vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, replacer?: unknown, space?: unknown) => {
        if (value && typeof value === 'object' && ('kind' in value || 'accountId' in value)) {
          activityStringifyCalls += 1;
        }
        return originalStringify(value, replacer as never, space as never);
      }) as typeof JSON.stringify);

      for (let step = 1; step <= 25; step += 1) {
        source.notifySessionChanged(`session-${sessionCount - 1}`, {
          runnerPid: 1_000 + sessionCount - 1,
          revision: step,
          activity: step % 2 === 1 ? busy : settled,
        });
        await inventory.read('changed');
      }

      expect(readActivityCalls).toBe(0);
      expect(activityStringifyCalls).toBe(0);
      expect(decisions.at(-1)).toBe('busy');

      const latestItems = snapshots.at(-1)!.items;
      const unchangedLatest = latestItems.filter((item) => item.ownerRef !== lastSession);
      expect(unchangedLatest).toHaveLength(unchangedBaseline.length);
      for (let i = 0; i < unchangedBaseline.length; i += 1) {
        expect(unchangedLatest[i]).toBe(unchangedBaseline[i]);
      }
    } finally {
      unsubscribeFacts();
      unsubscribeDecisions();
      inventory.dispose();
    }
  });

  it('coalesces 20 overlapping provider account settings triggers into one in-flight plus one trailing refresh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'provider-settings-coalesce-'));
    const native = join(root, 'native');
    const materializationBaseDir = join(root, 'materialized');
    await mkdir(native, { recursive: true });
    await writeFile(join(native, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 7 }));

    let policyDays = 30;
    let recordReads = 0;
    const firstReadStarted = createDeferred<void>();
    const releaseFirstRead = createDeferred<void>();
    const errors: unknown[] = [];

    const runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: {
        pluginIds: ['happier.agent.claude'],
        accountSettingsRecordAdapter: {
          bindOperation: async () => ({
            readRecord: async () => {
              recordReads += 1;
              if (recordReads === 1) {
                firstReadStarted.resolve();
                await releaseFirstRead.promise;
              }
              return {
                status: 'present',
                revision: recordReads,
                values: { claudeSessionRetentionV1: { mode: 'days', days: policyDays } as JsonValue },
              };
            },
            writeRecord: async () => {
              throw new Error('Policy application must not rewrite Account intent');
            },
          }),
          watchRecord: () => () => {},
        },
      },
    });

    setActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey: 'coalesce-account',
      settings: accountSettingsParse({}),
      rawSettings: {},
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
    });

    let state: DaemonState = { status: 'running', startedAt: 101 };
    let daemonStateUpdateCalls = 0;
    const controller = createProviderAccountSettingsController({
      scopeKey: 'coalesce-account',
      processEnv: { CLAUDE_CONFIG_DIR: native },
      materializationBaseDir,
      activeServerDir: root,
      apiMachine: {
        updateDaemonState: async (handler) => {
          daemonStateUpdateCalls += 1;
          const next = handler(state);
          if (next !== state) {
            state = next;
            return 'published';
          }
          return 'unchanged';
        },
      },
      onError: (error) => {
        errors.push(error);
      },
    });

    try {
      const firstRefresh = controller.refresh();
      await firstReadStarted.promise;

      // Update policy and fire 20 overlapping materialization/refresh triggers while refresh #1 is in flight.
      policyDays = 365;
      const overlapping: Promise<void>[] = [];
      for (let i = 0; i < 10; i += 1) {
        overlapping.push(controller.refresh());
        overlapping.push(notifyProviderAccountSettingsMaterialization({ activeServerDir: root }));
      }

      releaseFirstRead.resolve();
      await Promise.all([firstRefresh, ...overlapping]);

      expect(errors).toEqual([]);
      // 1 in-flight refresh + 1 coalesced trailing refresh (never 21 serial refreshes).
      // (`recordReads` also includes 1 initial read from binding the plugin settings watch.)
      expect(daemonStateUpdateCalls).toBe(2);
      expect(recordReads).toBeLessThanOrEqual(3);
      expect(JSON.parse(await readFile(join(native, 'settings.json'), 'utf8'))).toEqual({
        cleanupPeriodDays: 365,
      });
    } finally {
      await controller.stop();
      await runtime.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('shares one interval timer across 50 visible-console sessions and stops when sessions are untracked', async () => {
    vi.useFakeTimers();

    const sessionCount = 50;
    const alivePids = new Set(Array.from({ length: sessionCount }, (_, index) => 20_000 + index));
    vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
      if (!alivePids.has(pid)) {
        const err = new Error('ESRCH') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      }
      return true;
    }) as typeof process.kill);

    const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
    const spawnAwaiterByKey = new Map<SessionTrackingKey, (session: TrackedSession) => void>();
    const spawnResultResolverByKey = new Map<SessionTrackingKey, (result: SpawnSessionResult) => void>();
    const spawnWebhookTimeoutByKey = new Map<SessionTrackingKey, ReturnType<typeof setTimeout>>();
    const exitedPids: number[] = [];

    const completions: Promise<SpawnSessionResult>[] = [];
    for (let index = 0; index < sessionCount; index += 1) {
      const pid = 20_000 + index;
      const trackingKey = legacyPidSessionTrackingKey(pid);
      const tracked: TrackedSession = {
        trackingKey,
        pid,
        startedBy: 'daemon',
        happySessionId: `visible-${index}`,
      };
      trackedSessionsByKey.set(trackingKey, tracked);
      completions.push(
        waitForVisibleConsoleSessionWebhook({
          trackingKey,
          pid,
          pollMs: 100,
          spawnAwaiterByKey,
          spawnResultResolverByKey,
          spawnWebhookTimeoutByKey,
          trackedSessionsByKey,
          onChildExited: (exitedPid) => {
            exitedPids.push(exitedPid);
            trackedSessionsByKey.delete(legacyPidSessionTrackingKey(exitedPid));
          },
        }),
      );
      spawnAwaiterByKey.get(trackingKey)?.(tracked);
    }

    const results = await Promise.all(completions);
    expect(results.every((result) => result.type === 'success')).toBe(true);
    // All 50 settled visible-console sessions share ONE poller interval (never 50 per-session intervals).
    expect(vi.getTimerCount()).toBe(1);

    alivePids.delete(20_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(exitedPids).toEqual([20_000]);
    expect(vi.getTimerCount()).toBe(1);

    // Even if PIDs are recycled by the OS after untracking, the shared timer retires to 0 when no tracked sessions remain.
    trackedSessionsByKey.clear();
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('probes daemon statuses across 6 configured server profiles concurrently while preserving order', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-multi-daemon-perf-' }, async ({ homeDir }) => {
      const serverIds = ['srv-1', 'srv-2', 'srv-3', 'srv-4', 'srv-5', 'srv-6'] as const;
      await writeDaemonSettingsFixture(homeDir, {
        servers: Object.fromEntries(
          serverIds.map((id, index) => [
            id,
            {
              id,
              name: `Server ${index + 1}`,
              serverUrl: `https://${id}.example.test`,
              webappUrl: `https://app.${id}.example.test`,
              createdAt: 0,
              updatedAt: 0,
              lastUsedAt: 0,
            },
          ]),
        ),
      });

      for (let index = 0; index < serverIds.length; index += 1) {
        await writeDaemonStateFixture(homeDir, serverIds[index]!, {
          pid: process.pid,
          httpPort: 48_100 + index,
          controlToken: `token-${index}`,
        });
      }

      let inFlight = 0;
      let maxInFlight = 0;
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
        inFlight -= 1;
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      try {
        const statuses = await listDaemonStatusesForAllKnownServers();
        const matched = statuses.filter((entry) => (serverIds as readonly string[]).includes(entry.serverId));
        expect(matched.map((entry) => entry.serverId)).toEqual([...serverIds]);
        expect(matched.every((entry) => entry.daemon.running)).toBe(true);
        // All 6 server probes dispatch concurrently in one wave rather than serially.
        expect(maxInFlight).toBeGreaterThanOrEqual(serverIds.length);
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });
});
