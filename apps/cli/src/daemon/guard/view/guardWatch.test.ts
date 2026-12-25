import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MachineGuardViewV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { localServiceProcfsFixture } from '../../local/services/inventory/platform/censusFixture.testkit';
import { createManagedActivityInventory, type LiveWorkItemV1 } from '../../lifecycle/managedActivity';
import { createProcessOwnershipRuntime } from '../../processes/ownership/processOwnershipRuntime';
import { createLeftBehindPass } from '../../processes/leftBehind/leftBehindPass';
import { createMachineResourcesPolicyRuntime } from '../../resources/machineResourcesPolicy';
import { createMachineResourceSummary } from '../../resources/machineResourceSummary';
import { createKeepAwake } from '@/integrations/keepAwake';
import { createMachineVitalsSampler } from '../../vitals/createMachineVitalsSampler';
import { createLinuxMachineVitalsReader } from '../../vitals/readers/linux';
import { createLinuxVitalsFixture } from '../../vitals/readers/linux.testkit';
import { createMinuteHistoryStore } from '../../vitals/history/minuteHistoryStore';
import { createActivityLog } from '../activityLog';
import { evaluateSessionEligibility } from '../sessionEligibility';
import { planGuard, projectGuardLadderV1, type GuardFacts, type GuardTarget } from '../guardPlanner';
import { createGuardRuntime } from '../guardRuntime';
import { createGuardStatePublication } from '../guardStatePublication';
import type { TrackedSession } from '../../types';
import { createGuardWatch } from './guardWatch';
import { createIdleTerminalPolicyFixture } from '../idleTerminalPolicy.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => { runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
  runtimeOptions: { pluginIds: ['happier.agent.codex'] } }); });
afterAll(async () => { await runtime?.dispose(); });

const epoch = Date.UTC(2026, 9, 10);
const target = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
const requester = { serverId: 'home', accountId: 'alice', isCustodian: false };
const attribution = { ...target, accountId: 'alice' };

describe('Guard requester view and parked watch', () => {
  let directory: string;
  const cleanup: Array<() => Promise<void> | void> = [];
  beforeEach(async () => {
    vi.useFakeTimers(); vi.setSystemTime(epoch);
    directory = await mkdtemp(join(tmpdir(), 'happier-guard-watch-'));
  });
  afterEach(async () => {
    for (const dispose of cleanup.splice(0).reverse()) await dispose();
    vi.useRealTimers(); await rm(directory, { recursive: true, force: true });
  });

  async function setup(otherAccount = 'bob', workState: 'settled' | 'active' = 'settled', withProjectServices = false, withTerminals = false, failBrowser = false,
    monitoringIntervalMs = 60_000) {
    let metadata: Record<string, unknown> = { resourcesPolicyV1: { v: 1, monitoring: { mode: 'always', intervalMs: monitoringIntervalMs } } };
    let metadataVersion = 2;
    const policy = createMachineResourcesPolicyRuntime({ port: {
      read: async () => ({ status: 'ready', metadata, metadataVersion }),
      // Genuine Machine metadata transport boundary; policy normalization/CAS remain real.
      compareAndSwap: async request => {
        if (request.expectedMetadataVersion !== metadataVersion) return { status: 'conflict', metadata, metadataVersion };
        metadata = request.metadata; metadataVersion++;
        return { status: 'applied', metadata, metadataVersion };
      },
    } }); await policy.reload(); cleanup.push(() => policy.stop());
    const os = await createLinuxVitalsFixture(); cleanup.push(os.cleanup);
    const readers = createLinuxMachineVitalsReader({ root: os.root });
    const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'history'), nowMs: Date.now });
    const sampler = createMachineVitalsSampler({ readers, historyStore, nowMs: Date.now, monotonicMs: Date.now,
      readPolicy: () => { const current = policy.read(); return current.status === 'ready' ? current.policy : null; } });
    await sampler.start(); cleanup.push(() => sampler.stop());
    const summary = createMachineResourceSummary({ sampler, readNearlyFull: () => null, nowMs: Date.now,
      onError: error => { throw error; } }); cleanup.push(() => summary.stop());
    const tracked = [1001, 1002, 1003].map((pid, index): TrackedSession => ({ trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: `s${index}` }));
    const browserOwner = {};
    const projects = [{ id: 'own-project', workspace: { rootPath: '/own-project' }, attribution },
      { id: 'other-project', workspace: { rootPath: '/other-project' }, attribution: { ...attribution, accountId: 'bob' } }];
    let heldActivityReply: Readonly<{ entered(): void; waiting: Promise<void> }> | undefined;
    const inventory = createManagedActivityInventory({ now: Date.now, producers: [{
      // Genuine Session activity transport boundary; inventory admission/coalescing remains real.
      read: async () => {
        const held = heldActivityReply; heldActivityReply = undefined;
        if (held) { held.entered(); await held.waiting; }
        return { coverage: 'complete', items: tracked.map((session, index): LiveWorkItemV1 => ({
        category: 'session', ownerRef: session, state: workState, settledAt: epoch - 120_000,
        attribution: index === 0 ? attribution : index === 1 ? { ...attribution, accountId: otherAccount }
          : { ...attribution, installationId: 'foreign-installation' },
        })) };
      }, subscribe: () => () => {},
    }] }); cleanup.push(() => inventory.dispose());
    let nativeReads = 0;
    let rootReads = 0;
    let heldNativeRead: Readonly<{ entered(): void; waiting: Promise<void> }> | undefined;
    let guardName = 'systemd-oomd';
    let memoryPages = 1;
    const procfs = localServiceProcfsFixture([...tracked.map(item => ({ pid: item.pid })), { pid: 1004 }, { pid: 1005 },
      ...(withProjectServices ? [{ pid: 1006 }, { pid: 1007 }] : [])]);
    const readProcFileSync = (path: string) => {
      if (path === '/proc/self/auxv') {
        const value = Buffer.alloc(32); value.writeBigUInt64LE(6n, 0); value.writeBigUInt64LE(4096n, 8); return value;
      }
      const result = procfs.readFileSync(path);
      if (path === '/proc/1005/stat') return String(result).replace('(node)', `(${guardName})`);
      if (/\/proc\/100[1-467]\/stat$/u.test(path)) return String(result).replace(/4096 1$/u, `4096 ${memoryPages}`);
      return result;
    };
    const ownership = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', platform: 'linux',
      censusDependencies: { platform: 'linux', linuxBoundary: { ...procfs,
        readdir: async path => {
          const held = heldNativeRead; heldNativeRead = undefined;
          if (held) { held.entered(); await held.waiting; }
          nativeReads++; return procfs.readdir(path);
        },
        readFile: async path => readProcFileSync(path),
        readFileSync: path => readProcFileSync(path),
      } },
      listRoots: snapshot => { rootReads++; return snapshot.rows.filter(row => row.pid >= 1001 && row.pid <= 1004
        || withProjectServices && row.pid >= 1006 && row.pid <= 1007).map(row => ({
        pid: row.pid, start: row.start, live: true, ownerCreatedAtMs: epoch - 120_000,
        stop: async () => {},
        owner: row.pid >= 1006 ? { kind: 'service' as const, serviceId: `project-service-${row.pid}` }
          : row.pid === 1004 ? { kind: 'browser_sidecar' as const }
          : { kind: 'session' as const, sessionId: `s${row.pid - 1001}` },
      })); },
    });
    const activityLog = await createActivityLog({ activeServerDir: directory, nowMs: Date.now,
      resourceSummary: summary });
    for (const [id, who] of [['own', attribution], ['other', { ...attribution, accountId: otherAccount }],
      ['foreign', { ...attribution, installationId: 'foreign-installation' }]] as const) {
      await activityLog.append({ v: 1, id, at: epoch, kind: 'stopped_session', rule: 'idle_sessions', outcome: 'done',
        subject: { kind: 'session', sessionId: id, title: id }, attribution: who });
    }
    const readFacts = async (owners: GuardFacts['ownership']): Promise<GuardFacts> => {
      const facts = await inventory.read();
      const targets: GuardTarget[] = owners.status !== 'ok' ? [] : await Promise.all(owners.roots.map(async (root): Promise<GuardTarget> => {
        if (root.owner.kind === 'service') {
          const project = projects[root.pid - 1006]!;
          return { kind: 'service', root, ownerRef: project, label: `private-${project.id}-service`,
            scope: 'project', workspacePath: project.workspace.rootPath, workspaceIdle: true,
            attribution: project.attribution, listeners: [{ establishedConnections: 0 }],
            wayBack: [{ label: 'start_again', actionId: 'localServices.launcher.start', input: {
              machineId: 'machine', serviceId: root.owner.serviceId,
            } }] };
        }
        if (root.owner.kind === 'browser_sidecar') return { kind: 'browser', root, ownerRef: browserOwner,
          label: 'private-browser', idle: true, settledAt: epoch - 120_000,
          wayBack: [{ label: 'reopen', actionId: 'browser.view.open', input: { machineId: 'machine' } }] };
        const session = tracked.find(item => item.pid === root.pid)!;
        return { kind: 'session', root, tracked: session, label: `private-${session.happySessionId}`,
          eligibility: (await evaluateSessionEligibility({ tracked: session, inventory: facts, draft: { status: 'absent' }, resume: {
            sessionId: session.happySessionId!, rawSession: { machineId: 'machine', path: '/project' },
            metadata: { runtimeDescriptorV1: { v: 1 as const, agentId: 'codex', agent: { backendMode: 'appServer' } }, machineId: 'machine', path: '/project', flavor: 'codex', codexSessionId: `native-${session.happySessionId}` },
          } })) };
      }));
      return { ownership: owners, inventory: facts, targets };
    };
    const changes = new Set<() => void>();
    const waitingForPark = new Set<() => void>();
    let onSubscribe: (() => void) | undefined;
    let reachedStop!: () => void;
    const stopEntered = new Promise<void>(resolve => { reachedStop = resolve; });
    const sessionState = createGuardRuntime({ vitals: sampler, readPolicy: () => {
      const current = policy.read(); if (current.status !== 'ready') throw new Error('Policy unavailable');
      return current.policy.guard;
    }, subscribePolicy: policy.subscribe, subscribe: () => () => {},
      readFacts: async () => readFacts(await ownership.readOwners({ freshness: 'fresh' })),
      // Real owner logic runs until its genuine process-stop boundary; cancellation releases it.
      stop: async (candidate, signal) => candidate.kind === 'browser' && failBrowser
        ? { status: 'failed', reason: 'browser_still_running' } : new Promise(resolve => {
        reachedStop(); signal.addEventListener('abort', () => resolve({ status: 'failed', reason: 'cancelled' }), { once: true });
      }), notice: async () => true,
      activity: activityLog, notifyEpisode: async () => {}, nowMs: Date.now, onError: error => { throw error; },
    });
    const keepAwake = createKeepAwake({ platform: 'linux', exists: () => false }); await keepAwake.update();
    cleanup.push(() => keepAwake.release());
    const publication = createGuardStatePublication({ sampler, summary, keepAwake, episodeOwner: sessionState,
      ceilingCapability: { status: 'unavailable', reason: 'no_user_manager' } }); cleanup.push(() => publication.stop());
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: ownership }); cleanup.push(() => leftBehind.dispose());
    const terminalFixture = withTerminals ? await createIdleTerminalPolicyFixture(cleanup) : undefined;
    if (terminalFixture) for (const [terminalKey, requesterAccountId, installationId] of [
      ['own-private-terminal', 'alice', 'installation'], ['other-private-terminal', 'bob', 'installation'],
      ['old-private-terminal', 'alice', 'old-installation'],
    ]) await terminalFixture.terminals.ensure({ terminalKey: terminalKey!, cwd: '/project',
      custody: { ...target, requesterAccountId: requesterAccountId!, installationId: installationId!, kind: 'machine', rootPath: '/project' } });
    const view = createGuardWatch({ policy, sampler, ownership, readFacts, readState: publication.read, readTarget: () => target,
      ...(terminalFixture ? { terminalState: terminalFixture.owner.terminalState } : {}),
      activityLog, sessionState, readLeftBehind: () => ({ count: leftBehind.confirmed().length, footprintBytes: 0 }),
      platform: 'linux', nowMs: Date.now, subscribe: listener => {
        changes.add(listener); onSubscribe?.();
        for (const ready of waitingForPark) ready(); waitingForPark.clear();
        return () => { changes.delete(listener); };
      } });
    cleanup.push(() => view.dispose());
    return { view, sampler, policy, ownership, readFacts, activityLog, inventory, sessionState, tracked,
      holdActivityReply: () => {
        let release!: () => void;
        let entered!: () => void;
        const waiting = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { entered = resolve; });
        heldActivityReply = { entered, waiting }; cleanup.push(release);
        return { entered: started, release };
      },
      holdNativeRead: () => {
        let release!: () => void;
        let entered!: () => void;
        const waiting = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { entered = resolve; });
        heldNativeRead = { entered, waiting }; cleanup.push(release);
        return { entered: started, release };
      },
      nativeReads: () => nativeReads, rootReads: () => rootReads, setGuardName: (name: string) => { guardName = name; },
      setMemory: (pages: number) => { memoryPages = pages; }, listeners: () => changes.size,
      notifyWorkChange: () => { for (const listener of changes) listener(); },
      refreshUnrelatedMetadata: async () => {
        metadata = { ...metadata, idleWatchFixture: ++metadataVersion };
        await policy.reload();
      },
      onSubscribe: (callback: () => void) => { onSubscribe = callback; },
      parked: () => changes.size ? Promise.resolve() : new Promise<void>(resolve => { waitingForPark.add(resolve); }),
      enableMemory: async () => {
        const current = policy.read(); if (current.status !== 'ready') throw new Error('Policy unavailable');
        await policy.set({ expectedRevision: current.revision, patch: { guard: {
          memoryGuard: { enabled: true, sustainMs: 60_000 }, ...(failBrowser ? { idleSessions: { warnBeforeMs: 0 } } : {}),
        } } });
        await os.put('/proc/zoneinfo', 'Node 0, zone Normal\n pages free 0\n min 10\n low 20\n high 30\n');
        await os.put('/proc/pressure/memory', 'some avg10=1.00 avg60=1.00 avg300=1.00 total=1\nfull avg10=1.00 avg60=1.00 avg300=1.00 total=1\n');
        // The memory rule acts on a stall only with real scarcity (≤ 10 % of total available).
        await os.put('/proc/meminfo', 'MemTotal: 100000 kB\nMemAvailable: 5000 kB\nMemFree: 1000 kB\nCached: 10000 kB\nSReclaimable: 1000 kB\nShmem: 1000 kB\nSlab: 2000 kB\nKernelStack: 100 kB\nPageTables: 100 kB\nSwapTotal: 10000 kB\nSwapFree: 8000 kB\n');
      },
      runMemory: () => {
        const controller = new AbortController(); const running = sessionState.run(controller.signal);
        cleanup.push(async () => { controller.abort(); await running; });
        return stopEntered;
      },
    };
  }

  it('runs one full census for concurrent passive Guard consumers per observation and none without demand', async () => {
    const h = await setup();
    const consumers = 8;
    const before = h.nativeReads();
    const rootsBefore = h.rootReads();
    for (let tick = 0; tick < 4; tick++) {
      const results = await Promise.all(Array.from({ length: consumers }, (_, index) => index % 2
        ? h.view.watch({ machineId: 'machine' }, requester)
        : h.view.readView(requester)));
      for (const result of results) {
        const view = 'changed' in result ? result.changed ? result.view : undefined : result;
        expect(view?.idle.map(row => row.sessionRef)).toEqual(['s0']);
        expect(JSON.stringify(view)).not.toContain('private-s1');
      }
      expect(h.nativeReads() - before).toBe(tick + 1);
      expect(h.rootReads() - rootsBefore).toBe(tick + 1);
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(h.nativeReads() - before).toBe(4);
    expect(h.rootReads() - rootsBefore).toBe(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.nativeReads() - before).toBe(4);
    h.setMemory(2);
    const current = await h.view.readView(requester);
    expect(current.ladder.summary.candidatesBytes).toBe(8192);
    expect(h.nativeReads() - before).toBe(5);
  });

  it('keeps an effect-time fresh census independent of concurrent passive Guard readers', async () => {
    const h = await setup();
    const held = h.holdNativeRead();
    const before = h.nativeReads();
    const preview = h.view.readView(requester);
    await held.entered;
    try {
      const fresh = await h.ownership.readOwners({ freshness: 'fresh' });
      expect(fresh.status).toBe('ok');
      expect(h.nativeReads() - before).toBe(1);
    } finally { held.release(); }
    expect((await preview).idle.map(row => row.sessionRef)).toEqual(['s0']);
    expect(h.nativeReads() - before).toBe(2);
  });

  it('returns the real planner preview while disclosing only exactly attributed private rows', async () => {
    const h = await setup();
    const custodian = await h.view.readView({ ...requester, isCustodian: true });
    const full = planGuard({ ...await h.readFacts(await h.ownership.readOwners({ freshness: 'fresh' })),
      memoryUsage: { inUseBytes: custodian.ladder.summary.inUseBytes, notHappiersBytes: custodian.ladder.summary.notHappiersBytes },
      policy: custodian.policy.memoryGuard, now: epoch });
    expect(custodian.ladder).toEqual(projectGuardLadderV1(full.ladder));
    const own = await h.view.readView(requester);
    expect(MachineGuardViewV1Schema.safeParse(own).success).toBe(true);
    expect(own.ladder.steps.flatMap(step => step.candidates).map(row => row.label)).toEqual(['private-s0']);
    expect(own.idle.map(row => row.sessionRef)).toEqual(['s0']);
    expect(own.recentActivity.map(row => row.id)).toEqual(['own']);
    expect(own.recentActivityOthers).toBe(2);
    expect(own.otherMemoryGuards).toEqual(['systemd-oomd']);
    expect(own.ladder.summary.candidatesBytes).toBe(4096);
    expect(own.ladder.summary.candidatesBytes).toBeLessThan(custodian.ladder.summary.candidatesBytes);
    expect(own.ladder.summary.notHappiersBytes).toBe(custodian.ladder.summary.notHappiersBytes);
    expect(own.othersWorkCount).toBe(3);
    expect(own.leftBehind.footprintBytes).toBeNull();
    expect(JSON.stringify(own)).not.toContain('private-browser');
    expect(JSON.stringify(own)).not.toContain('private-s1');
    await expect(h.view.readView({ ...requester, serverId: 'another-home' })).rejects.toMatchObject({ reason: 'wrong_target' });
    h.policy.stop();
    await expect(h.view.readView(requester)).rejects.toMatchObject({ name: 'GuardViewUnavailableError', reason: 'policy_unavailable' });
  });

  it('projects the declared Agent of an idle Session even with stale legacy flavor', async () => {
    const h = await setup();
    h.tracked[0]!.happySessionMetadataFromLocalWebhook = {
      path: '/project',
      host: 'fixture-machine',
      homeDir: '/home/fixture',
      happyHomeDir: '/home/fixture/.happier',
      happyLibDir: '/fixture/happier',
      happyToolsDir: '/fixture/happier/tools',
      flavor: 'codex',
      runtimeDescriptorV1: { v: 1, agentId: 'acme.agent/codex', agent: {} },
    };

    const own = await h.view.readView(requester);
    expect(own.idle).toMatchObject([{ sessionRef: 's0', agentId: 'acme.agent/codex' }]);
  });

  it('projects actual PTY private preview rows only for the exact requester, retaining aggregate others counts', async () => {
    const h = await setup('bob', 'settled', false, true);
    const full = await h.view.readView({ ...requester, isCustodian: true });
    expect(full.idleTerminals).toHaveLength(3);
    const own = await h.view.readView(requester);
    expect(MachineGuardViewV1Schema.safeParse(own).success).toBe(true);
    expect(own.idleTerminals?.map(row => row.terminalKey)).toEqual(['own-private-terminal']);
    expect(own.othersWorkCount).toBe(5);
    expect(JSON.stringify(own)).not.toContain('other-private-terminal');
    expect(JSON.stringify(own)).not.toContain('old-private-terminal');
    expect(own.idleTerminals?.[0]).not.toHaveProperty('attribution');
  });

  it('shares the subscribed read across requesters and releases it on abort and dispose', async () => {
    const h = await setup();
    const reads = vi.spyOn(h.activityLog, 'list'); // Count real full view materializations.
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    if (!first.changed) throw new Error('Expected baseline');
    const controller = new AbortController();
    const guest = h.view.watch({ machineId: 'machine', since: first.since }, requester, controller.signal);
    await h.parked();
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
    const owner = h.view.watch({ machineId: 'machine', since: first.since }, { ...requester, isCustodian: true }, controller.signal);
    // A finite read stays fresh even while observation is active.
    const finite = await h.view.readView(requester);
    expect(finite.idle.map(row => row.sessionRef)).toEqual(['s0']);
    const active = await h.view.watch({ machineId: 'machine' }, { ...requester, isCustodian: true });
    expect(active.changed && active.view.idle.length).toBe(3);
    await expect(h.view.watch({ machineId: 'machine', since: first.since }, { ...requester, serverId: 'elsewhere' }))
      .rejects.toMatchObject({ reason: 'wrong_target' });
    await expect(h.view.watch({ machineId: 'elsewhere', since: first.since }, requester))
      .rejects.toMatchObject({ reason: 'wrong_target' });
    expect(reads).toHaveBeenCalledTimes(2);
    await h.activityLog.append({ v: 1, id: 'owner-private', at: epoch, kind: 'housekeeping', rule: 'housekeeping', outcome: 'done',
      attribution: { ...attribution, accountId: 'bob' } });
    const [guestResult, ownerResult] = await Promise.all([guest, owner]);
    expect(guestResult).toMatchObject({ changed: true });
    expect(ownerResult).toMatchObject({ changed: true });
    if (!guestResult.changed || !ownerResult.changed) throw new Error('Expected publication');
    expect(guestResult.view.recentActivity.map(row => row.id)).not.toContain('owner-private');
    expect(guestResult.view.idle.map(row => row.sessionRef)).toEqual(['s0']);
    expect(ownerResult.view.recentActivity.map(row => row.id)).toContain('owner-private');
    expect(ownerResult.view.idle).toHaveLength(3);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(h.listeners()).toBe(0);
    const resumed = h.view.watch({ machineId: 'machine', since: guestResult.since }, requester, controller.signal);
    await h.parked();
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(3));
    controller.abort();
    expect(await resumed).toEqual({ changed: false });
    expect(h.listeners()).toBe(0);
    const disposed = h.view.watch({ machineId: 'machine', since: guestResult.since }, requester);
    await h.parked();
    h.view.dispose();
    expect(await disposed).toEqual({ changed: false });
    expect(h.listeners()).toBe(0);
    const afterDispose = reads.mock.calls.length;
    await h.activityLog.append({ v: 1, id: 'after-dispose', at: epoch, kind: 'housekeeping', rule: 'housekeeping', outcome: 'done', attribution });
    expect(reads).toHaveBeenCalledTimes(afterDispose);
  });

  it('keeps identical observations parked and wakes on a changed displayed policy', async () => {
    const h = await setup();
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    if (!first.changed) throw new Error('Expected initial view');
    const controller = new AbortController();
    let publications = 0;
    const pending = h.view.watch({ machineId: 'machine', since: first.since }, requester, controller.signal)
      .then(answer => { if (answer.changed) publications++; return answer; });
    await h.parked();
    for (let index = 0; index < 5; index++) {
      await vi.advanceTimersByTimeAsync(15_000);
      await h.sampler.start();
    }
    expect(publications).toBe(0);
    await h.enableMemory();
    const changed = await pending;
    expect(publications).toBe(1);
    expect(changed).toMatchObject({ changed: true, view: { policy: { memoryGuard: { enabled: true } } } });
    controller.abort();
  });

  it('returns zero times in five visible idle minutes with interim RSS and metadata churn', async () => {
    const h = await setup('bob', 'settled', false, false, false, 2_000);
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    if (!first.changed) throw new Error('Expected initial view');
    const controller = new AbortController();
    const releaseOverview = h.sampler.demandOverview();
    const replies: Array<typeof first> = [];
    const watching = (async () => {
      let since = first.since;
      while (!controller.signal.aborted) {
        const answer = await h.view.watch({ machineId: 'machine', since }, requester, controller.signal);
        if (!answer.changed) return;
        replies.push(answer);
        since = answer.since;
      }
    })();
    const drain = async () => {
      await h.sampler.start();
      for (let run = 0; run < 4; run++) await h.activityLog.list({ range: 'today' });
    };
    try {
      await h.parked();
      for (let sample = 1; sample <= 150; sample++) {
        // The selected 2 s clock only supplies a summary every eighth sample.
        // Keep that observation stable while exercising the other producer signals.
        h.setMemory(sample % 8 === 0 ? 1 : 2 + sample % 2);
        await vi.advanceTimersByTimeAsync(2_000);
        await h.refreshUnrelatedMetadata();
        h.notifyWorkChange();
        await drain();
      }
      expect(replies).toHaveLength(0);

      await h.enableMemory();
      await drain();
      expect(replies).toHaveLength(1);
      expect(replies[0]?.view.policy.memoryGuard.enabled).toBe(true);
    } finally {
      controller.abort();
      releaseOverview();
      await watching;
    }
  });

  it('refreshes parked previews at the summary cadence and releases observations on cancellation', async () => {
    const h = await setup('bob', 'settled', false, false, false, 15_000);
    h.setGuardName('earlyoom');
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    expect(first.changed).toBe(true);
    if (!first.changed) throw new Error('Expected initial view');
    await vi.advanceTimersByTimeAsync(1_000);
    const controller = new AbortController();
    const pending = h.view.watch({ machineId: 'machine', since: first.since }, requester, controller.signal);
    // Only parked observations hold the sampler's canonical summary demand.
    await h.parked();
    expect(h.listeners()).toBe(1);
    // Subscription now precedes capture; wait for its shared read before changing the OS fixture.
    await h.view.watch({ machineId: 'machine' }, requester);
    h.setGuardName('systemd-oomd');
    h.setMemory(2);
    await vi.advanceTimersByTimeAsync(15_000); await h.sampler.start();
    expect(h.sampler.latest()?.intervalMs).toBe(15_000);
    const changed = await pending;
    expect(changed.changed).toBe(true);
    if (!changed.changed) throw new Error('Expected changed preview');
    expect(changed.since).toBeGreaterThan(first.since);
    expect(changed.view.ladder.summary.candidatesBytes).toBeGreaterThan(first.view.ladder.summary.candidatesBytes);
    expect(changed.view.otherMemoryGuards).toEqual(['earlyoom']);
    const waiting = h.view.watch({ machineId: 'machine', since: changed.since }, requester, controller.signal);
    await h.parked();
    controller.abort();
    await expect(waiting).resolves.toEqual({ changed: false });
    expect(h.listeners()).toBe(0);
    const reads = h.nativeReads();
    // The sampler reads real files while the clock is faked: let this read settle before the next is due.
    await vi.advanceTimersByTimeAsync(15_000); await h.sampler.start();
    expect(h.nativeReads()).toBe(reads);
    // The last visible read keeps its summary stamp; reads after the watch left are minute-cadence.
    await vi.advanceTimersByTimeAsync(30_000); await h.sampler.start();
    expect(h.sampler.latest()?.intervalMs).toBe(60_000);
  });

  it('keeps a parked ladder on summary observations while Overview consumes selected live samples', async () => {
    const h = await setup('bob', 'settled', false, false, false, 2_000);
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    if (!first.changed) throw new Error('Expected initial view');
    const release = h.sampler.demandOverview();
    const controller = new AbortController();
    let settled = false;
    const pending = h.view.watch({ machineId: 'machine', since: first.since }, requester, controller.signal)
      .then(result => { settled = true; return result; });
    const drain = async () => {
      await h.sampler.start();
      for (let read = 0; read < 4; read++) {
        await h.activityLog.list({ range: 'today' });
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      }
    };
    try {
      await h.parked();
      await vi.advanceTimersByTimeAsync(0); await drain();
      const reads = h.nativeReads();
      h.setMemory(2);
      for (let sample = 0; sample < 7; sample++) { await vi.advanceTimersByTimeAsync(2_000); await drain(); }
      expect(h.sampler.latest()?.intervalMs).toBe(2_000);
      expect(h.nativeReads()).toBe(reads);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000); await drain();
      const changed = await pending;
      expect(changed.changed).toBe(true);
      if (!changed.changed) throw new Error('Expected summary preview');
      expect(changed.view.ladder.summary.candidatesBytes).toBeGreaterThan(first.view.ladder.summary.candidatesBytes);
    } finally { controller.abort(); release(); await pending; }
  });

  it.each(['request', 'dispose'] as const)('releases initial readers on %s cancellation without cancelling the shared native producer', async mode => {
    const h = await setup();
    const native = h.holdNativeRead();
    const controller = new AbortController();
    const outcomes: string[] = [];
    const reader = h.view.readView(requester, controller.signal).then(() => { outcomes.push('read_completed'); }, error => {
      expect(error).toMatchObject({ name: 'GuardViewUnavailableError', reason: mode === 'dispose' ? 'stopped' : 'cancelled' });
      outcomes.push('read_cancelled');
    });
    const watcher = h.view.watch({ machineId: 'machine' }, requester, controller.signal).then(result => {
      expect(result).toEqual({ changed: false }); outcomes.push('watch_cancelled');
    });
    try {
      await native.entered;
      const reads = h.nativeReads();
      if (mode === 'dispose') h.view.dispose(); else controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect([...outcomes].sort()).toEqual(['read_cancelled', 'watch_cancelled']);
      expect(h.nativeReads()).toBe(reads);
    } finally {
      native.release(); await Promise.all([reader, watcher]);
    }
    expect((await h.ownership.readOwners({ freshness: 'fresh' })).status).toBe('ok');
    if (mode === 'request') expect((await h.view.readView(requester)).idle.map(row => row.sessionRef)).toEqual(['s0']);
  });

  it('releases a disposed reader while a shared Session activity reply remains independently readable', async () => {
    const h = await setup();
    const transport = h.holdActivityReply();
    let outcome = 'pending';
    const reader = h.view.readView(requester).then(() => { outcome = 'completed'; }, error => {
      expect(error).toMatchObject({ name: 'GuardViewUnavailableError', reason: 'stopped' }); outcome = 'stopped';
    });
    await transport.entered;
    let inventoryCompleted = false;
    const independent = h.inventory.read().then(result => { inventoryCompleted = true; return result; });
    try {
      h.view.dispose();
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe('stopped');
      expect(inventoryCompleted).toBe(false);
    } finally {
      transport.release(); await reader;
    }
    expect((await independent).coverage).toBe('complete');
    expect(inventoryCompleted).toBe(true);
  });

  it('uses machine in-use memory and canonical owned census bytes, not excluded targets or summed foreign RSS', async () => {
    const h = await setup();
    const view = await h.view.readView({ ...requester, isCustodian: true });
    const memory = h.sampler.latest()?.memory;
    if (!memory?.reported) throw new Error('Fixture memory unavailable');
    expect(view.ladder.summary.inUseBytes).toBe(memory.totalBytes - memory.availableBytes);
    expect(view.ladder.summary.notHappiersBytes).toBe(memory.totalBytes - memory.availableBytes - 4 * 4096);
    expect(view.ladder.summary.candidatesBytes).toBeGreaterThan(0);
    h.setMemory(1_000_000);
    const shared = await h.view.readView({ ...requester, isCustodian: true });
    expect(shared.ladder.summary.inUseBytes).toBe(memory.totalBytes - memory.availableBytes);
    expect(shared.ladder.summary.notHappiersBytes).toBe(0);
  });

  it('withholds foreign work bytes while reporting only other-work counts to a recipient', async () => {
    const h = await setup('carol', 'active');
    const custodian = await h.view.readView({ ...requester, isCustodian: true });
    expect(custodian.ladder.summary.candidatesBytes).toBeGreaterThan(0);
    expect(custodian.ladder.summary.workingBytes).toBeGreaterThan(0);
    expect(custodian.ladder.summary.inUseBytes).toBeGreaterThan(0);
    const bob = await h.view.readView({ ...requester, accountId: 'bob' });
    expect(bob.ladder.steps.map(step => step.freesAboutBytes)).toEqual([0, 0, 0]);
    expect(bob.ladder.summary).toMatchObject({ candidatesBytes: 0, inUseBytes: custodian.ladder.summary.inUseBytes, workingBytes: 0,
      workingSessions: 0, leftAloneSessions: 0 });
    expect(bob.othersWorkCount).toBe(4);
    expect(custodian.othersWorkCount).toBe(0);
    expect(bob.leftBehind).toEqual({ count: custodian.leftBehind.count, footprintBytes: null });
    expect(bob.ladder.steps.flatMap(step => step.candidates)).toEqual([]);
    expect(bob.ladder.excluded).toEqual([]);
    expect(JSON.stringify(bob)).not.toContain('private-');
  });

  it('uses captured Project attribution for private service rows and the runtime connection history for preview', async () => {
    const h = await setup('bob', 'settled', true);
    await h.enableMemory();
    const first = await h.view.readView({ ...requester, isCustodian: true });
    expect(first.ladder.steps[1]?.candidates).toEqual([]);
    const ownFirst = await h.view.readView(requester);
    expect(ownFirst.ladder.excluded.find(row => row.kind === 'service'))
      .toMatchObject({ label: 'private-own-project-service', reason: 'connections_unknown' });
    await vi.advanceTimersByTimeAsync(60_000); await h.sampler.start();
    const custodian = await h.view.readView({ ...requester, isCustodian: true });
    expect(custodian.ladder.steps[1]?.candidates.map(row => row.label)).toEqual([
      'private-own-project-service', 'private-other-project-service',
    ]);
    const own = await h.view.readView(requester);
    expect(own.ladder.steps[1]?.candidates.map(row => row.label)).toEqual(['private-own-project-service']);
    expect(own.ladder.steps[1]?.freesAboutBytes).toBe(4096);
    expect(own.ladder.summary.candidatesBytes).toBe(8192);
    expect(own.othersWorkCount).toBe(4);
    expect(JSON.stringify(own)).not.toContain('private-other-project-service');
    expect(JSON.stringify(own)).not.toContain('project-service-1007');
  });

  it('closes the read-subscribe gap and wakes for Activity without another sampling timer', async () => {
    const h = await setup();
    h.onSubscribe(() => { h.tracked[0]!.happySessionId = 'new-session'; });
    const gap = await h.view.watch({ machineId: 'machine', since: 0 }, requester);
    expect(gap.changed).toBe(true);
    if (!gap.changed) throw new Error('Expected gap-closing view');
    expect(gap.view.idle.map(row => row.sessionRef)).toEqual(['new-session']);
    const pending = h.view.watch({ machineId: 'machine', since: gap.since }, requester);
    await h.parked();
    await h.activityLog.append({ v: 1, id: 'new', at: epoch, kind: 'housekeeping', rule: 'housekeeping', outcome: 'done', attribution });
    const changed = await pending;
    expect(changed.changed).toBe(true);
    if (!changed.changed) throw new Error('Expected Activity view');
    expect(changed.view.recentActivity.map(row => row.id)).toContain('new');
    expect(h.listeners()).toBe(0);
  });

  it('wakes parked Activity readers when undoing yesterday leaves Today unchanged', async () => {
    const h = await setup();
    await h.activityLog.append({ v: 1, id: 'yesterday', at: epoch - 60_000, kind: 'stopped_session',
      rule: 'idle_sessions', outcome: 'done', attribution,
      wayBack: [{ label: 'resume', actionId: 'session.open', input: { sessionId: 'yesterday' } }] });
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    if (!first.changed) throw new Error('Expected initial view');
    const controller = new AbortController();
    let answer: Awaited<ReturnType<typeof h.view.watch>> | undefined;
    const pending = h.view.watch({ machineId: 'machine', since: first.since }, requester, controller.signal)
      .then(value => { answer = value; });
    try {
      await h.parked();
      await h.activityLog.markUndone({ id: 'undo-yesterday', ref: 'yesterday', at: epoch, attribution });
      expect((await h.activityLog.list({ range: '7d' })).entries.find(row => row.id === 'yesterday'))
        .toMatchObject({ undoneAt: epoch });
      await vi.waitFor(() => expect(answer?.changed).toBe(true));
      if (!answer?.changed) throw new Error('Expected Activity invalidation');
      expect(answer.since).toBeGreaterThan(first.since);
      expect(answer.view.recentActivity).toEqual(first.view.recentActivity);
      const reads = h.nativeReads();
      await h.activityLog.append({ v: 1, id: 'earlier-day-append', at: epoch - 120_000, kind: 'housekeeping',
        rule: 'housekeeping', outcome: 'done', attribution });
      expect(h.nativeReads()).toBe(reads);
      const next = await h.view.watch({ machineId: 'machine', since: answer.since }, requester);
      expect(next.changed).toBe(true);
      if (!next.changed) throw new Error('Expected journal change between watches');
      expect(next.since).toBeGreaterThan(answer.since);
      expect(next.view.recentActivity).toEqual(first.view.recentActivity);
    } finally { controller.abort(); await pending; }
  });

  it('projects the actual acting episode onto its current rung without selecting another candidate', async () => {
    const h = await setup();
    await h.enableMemory();
    await vi.advanceTimersByTimeAsync(60_000); await h.sampler.start();
    await h.runMemory();
    const view = await h.view.readView({ ...requester, isCustodian: true });
    expect(view.state.episode).toMatchObject({ state: 'acting', step: 1 });
    expect(view.ladder.steps[0]?.status).toBe('run');
    expect(view.ladder.steps[0]?.candidates[0]?.label).toBe('private-browser');
    expect(view.ladder.steps.slice(1).some(step => step.status === 'done')).toBe(false);
  });

  it('projects memory warnings through the same recipient-visible Session rows while idle stopping is disabled', async () => {
    const h = await setup('bob', 'settled', false, false, true);
    await h.enableMemory();
    const current = h.policy.read();
    if (current.status !== 'ready') throw new Error('Policy unavailable');
    await h.policy.set({ expectedRevision: current.revision, patch: { guard: { idleSessions: { enabled: false, warnBeforeMs: 30_000 } } } });
    await vi.advanceTimersByTimeAsync(60_000); await h.sampler.start();
    void h.runMemory();
    await vi.waitFor(() => expect(h.sessionState.readSessionWarning('s0')).toBeDefined());
    const warning = h.sessionState.readSessionWarning('s0');
    const own = await h.view.readView(requester);
    expect(own.policy.idleSessions.enabled).toBe(false);
    expect(own.idle).toContainEqual(expect.objectContaining({ sessionRef: 's0', status: 'stops_at', stopAt: warning?.stopAt }));
    expect((await h.view.readView({ ...requester, accountId: 'bob' })).idle.map(row => row.sessionRef)).toEqual(['s1']);
    expect((await h.view.readView({ ...requester, isCustodian: true })).idle)
      .toContainEqual(expect.objectContaining({ sessionRef: 's0', status: 'stops_at', stopAt: warning?.stopAt }));
    expect(h.sessionState.readSessionWarning('s0')).toEqual(warning);
  });

  it('excludes a failed still-present browser from the executable preview and shows the next session', async () => {
    const h = await setup('bob', 'settled', false, false, true);
    await h.enableMemory();
    await vi.advanceTimersByTimeAsync(60_000); await h.sampler.start();
    await h.runMemory();
    const view = await h.view.readView({ ...requester, isCustodian: true });
    expect(view.state.episode).toMatchObject({ state: 'acting', step: 3 });
    expect(view.ladder.steps[0]?.candidates).toEqual([]);
    expect(view.ladder.excluded).toContainEqual(expect.objectContaining({ label: 'private-browser', reason: 'stop_failed' }));
    expect(view.ladder.steps[2]?.status).toBe('run');
    expect(view.ladder.steps[2]?.candidates[0]?.label).toBe('private-s0');
    expect(view.recentActivity).toContainEqual(expect.objectContaining({ kind: 'stop_failed', note: 'browser_still_running' }));
  });

  it('reuses the observed snapshot across baseline-to-watch and 1->0->1 wake-to-repark without redundant reads', async () => {
    const h = await setup();
    const reads = vi.spyOn(h.activityLog, 'list');
    const nativeBefore = h.nativeReads();

    // (a) Baseline followed immediately by watch(since): 1 read instead of 2.
    const first = await h.view.watch({ machineId: 'machine' }, requester);
    expect(first.changed).toBe(true);
    if (!first.changed) throw new Error('Expected baseline');
    expect(reads).toHaveBeenCalledTimes(1);
    expect(h.nativeReads() - nativeBefore).toBe(1);

    const controller = new AbortController();
    const parked = h.view.watch({ machineId: 'machine', since: first.since }, requester, controller.signal);
    await h.parked();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(h.nativeReads() - nativeBefore).toBe(1);

    // Trigger one real change so the single watcher wakes (1 -> 0).
    await h.activityLog.append({
      v: 1, id: 'wake-once', at: epoch, kind: 'housekeeping', rule: 'housekeeping', outcome: 'done', attribution,
    });
    const woken = await parked;
    expect(woken.changed).toBe(true);
    if (!woken.changed) throw new Error('Expected woken publication');
    expect(woken.view.recentActivity.map(row => row.id)).toContain('wake-once');
    expect(reads).toHaveBeenCalledTimes(2);
    expect(h.nativeReads() - nativeBefore).toBe(2);
    expect(h.listeners()).toBe(0);

    // (b) Immediate re-park (0 -> 1) at the returned revision: 0 extra reads.
    const reparked = h.view.watch({ machineId: 'machine', since: woken.since }, requester, controller.signal);
    await h.parked();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(h.nativeReads() - nativeBefore).toBe(2);

    controller.abort();
    expect(await reparked).toEqual({ changed: false });
    expect(h.listeners()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.nativeReads() - nativeBefore).toBe(2);
  });
});
