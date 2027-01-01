import * as childProcess from 'node:child_process';
import * as fs from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPiExternalSessionsContribution } from '../../../../../packages/plugins/pi/src/agent/externalSessions/contribution';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { resolveExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { RawSessionListRow } from '@/session/transport/http/sessionsHttp';
import { createProcessCustodyFixture } from '@/testkit/processCustodyFixture';
import { MachineStoragePolicyV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { createBrowserRecordingDaemonService } from '@/daemon/browser/recording/service';
import { createBrowserRecordingSessionMediaWriter } from '../../daemon/recording/sessionMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { createDeferred } from '@/testkit/async/deferred';
import { createLogRetentionOwner, storageLogRoots } from '@/utils/logs/logRetention';
import { createTrashStore, resolveTrashOsUserId } from '../trash/trashStore';
import { createStorageMaintenance } from './storageMaintenance';
import { createStorageService } from '../storageService';
import { createLocalHistoryService } from '../agentSessions/localHistoryService';
import type { LocalHistorySource } from '../agentSessions/inventory';
import type { StorageOperationActor } from '../storageService';
import { readStoragePathIdentity, removeStoragePath } from '../trash/removeStoragePath';
import { createDaemonStorageVitalsBindings } from '@/daemon/resources/createDaemonStorageVitalsBindings';
import { createMachineResourceSummary } from '@/daemon/resources/machineResourceSummary';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import { createLinuxMachineVitalsReader } from '@/daemon/vitals/readers/linux';
import { createLinuxVitalsFixture } from '@/daemon/vitals/readers/linux.testkit';
import { HappierStorageSummaryV1Schema, TrashEntryV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { MachineVitalsSampleV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { createMachineResourcesPolicyRuntime } from '@/daemon/resources/machineResourcesPolicy';
import { createStoragePolicyFixture } from '../storagePolicy.testkit';

const tagIndex = vi.hoisted(() => ({ available: true, requests: [] as (readonly string[])[],
  linked: new Map<string, RawSessionListRow>() }));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => {
  const actual = await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>();
  return { ...actual, lookupSessionsByTags: async ({ tags }: { tags: readonly string[] }) => {
    if (!tagIndex.available) return { state: 'unavailable' as const };
    tagIndex.requests.push(tags);
    const matches = tags.flatMap(tag => {
      const session = tagIndex.linked.get(tag);
      return session ? [{ session, identity: { sessionId: session.id, externalIdentityTag: tag, tagMatched: true } }] : [];
    });
    return { state: 'available' as const, tags, sessions: matches.map(match => match.session),
      externalIdentities: matches.map(match => match.identity) };
  } };
});
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
  fetchAccountEncryptionCurrentnessFromServer: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, updatedAt: 1 }),
}));

// The Node timer module is the external clock boundary; use Vitest's same fake clock.
const clockBoundary = vi.hoisted(() => ({ onArm: undefined as ((delay?: number) => void) | undefined }));
vi.mock('node:timers', () => ({ setTimeout: (callback: () => void, delay?: number) => {
  const timer = globalThis.setTimeout(callback, delay); clockBoundary.onArm?.(delay); return timer;
},
  clearTimeout: (handle: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(handle) }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rm: vi.fn(actual.rm), readdir: vi.fn(actual.readdir), lstat: vi.fn(actual.lstat) };
});
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});


const day = 86_400_000;
let disposeNative: (() => Promise<void>) | undefined;
let scratch: string;
let serial = 0;
const size = { allocatedBytes: 0, freesBytes: 0, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false };

async function fixture(withRecording = false, readIdle?: () => boolean | Promise<boolean>,
    runAgentSessionCleanup?: (periods: Readonly<Record<string, { olderThanDays: number }>>, beforeEffect: () => Promise<void>) => Promise<number>) {
  const home = join(scratch, `home-${serial++}`); await fs.mkdir(home);
  const logDir = join(home, 'logs'); await fs.mkdir(logDir);
  let policy = MachineStoragePolicyV1Schema.parse({});
  const resourcesPolicy = await createStoragePolicyFixture(policy);
  const readPolicy = () => { const snapshot = resourcesPolicy.read(); return snapshot.status === 'ready' ? snapshot.policy.storage : undefined; };
  let idle = false; let power = false;
  const policyListeners = new Set<() => void>(); const idleListeners = new Set<() => void>(); const volumeListeners = new Set<() => void>();
  const subscribe = (listeners: Set<() => void>) => (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const errors: unknown[] = []; const automatic: unknown[] = [];
  let trashVolumeRefreshes = 0;
  const activityLog = await createActivityLog({ activeServerDir: home, resourceSummary: { reportAutomaticAction: value => automatic.push(value) } });
  const store = createTrashStore({ happyHomeDir: home, osUserId: await resolveTrashOsUserId(), target: { machineId: 'machine' },
    refreshVolumes: async () => { trashVolumeRefreshes++; },
    readVolumes: () => [{ id: 'fixture', mount: scratch }], activityLog, attributionFor: accountId => ({ serverId: 'home', machineId: 'machine', installationId: 'install', accountId }),
    classifyRestorePath: async () => null, readEmptyAfterDays: () => policy.trashEmptyAfterDays });
  const source = join(home, 'capture.webm');
  const bytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86, 0x81, 0x01]), Buffer.alloc(4096, 7)]);
  const recordings = createBrowserRecordingDaemonService({ captureAdapters: withRecording ? [{ captureKind: 'streamFrameCapture',
    start: async () => ({ status: 'started' }),
    stop: async () => ({ durationMs: 2_000, byteSize: bytes.length, frameCount: 24, fps: 12, mimeType: 'video/webm', source: { kind: 'local-file', path: source, fileNameHint: 'capture.webm' } }),
    discard: async () => {},
  }] : [], mediaWriter: createBrowserRecordingSessionMediaWriter({ workingDirectory: home,
    pathAllowanceRegistry: createTransferPathAllowanceRegistry(), resolveSessionMediaTarget: recording => ({ sessionId: 'recording-session', messageLocalId: recording.recordingId }) }) });
  let scans = 0;
  let logPasses = 0;
  const logs = createLogRetentionOwner({ happyHomeDir: home, currentLogPaths: () => { logPasses++; return [join(logDir, 'current.log')]; },
    env: { HAPPIER_CRASHED_SESSION_LOG_KEEP_COUNT: '1' }, onError: error => errors.push(error) });
  const maintenance = createStorageMaintenance({ readPolicy, subscribePolicy: listener => resourcesPolicy.subscribeKey('storage', listener), subscribeVolumes: subscribe(volumeListeners),
    isIdle: () => readIdle ? readIdle() : idle, subscribeIdle: subscribe(idleListeners), isOnPower: () => power, subscribePower: subscribe(idleListeners),
    getTrashStore: async () => store, logs, recordings, runAgentSessionCleanup, runScheduledScan: async () => { scans++; return true; }, activityLog,
    actorAccountId: 'custodian', onError: error => errors.push(error) });
  async function writeLog(name: string, ageDays: number, dir = logDir) {
    await fs.mkdir(dir, { recursive: true }); const path = join(dir, name); await fs.writeFile(path, Buffer.alloc(4096, 7));
    const at = new Date(Date.now() - ageDays * day); await fs.utimes(path, at, at); return path;
  }
  return { home, logDir, store, logs, activityLog, maintenance, recordings, errors, automatic, writeLog,
    resourcesPolicy, readPolicy, isIdle: () => readIdle ? readIdle() : idle, isOnPower: () => power,
    subscribePolicy: subscribe(policyListeners), subscribeIdle: subscribe(idleListeners), subscribeVolumes: subscribe(volumeListeners),
    async writeRecording(expiresAtMs: number) {
      await fs.writeFile(source, bytes);
      expect((await recordings.startRecording({ browserRecordingEnabled: true, recordingId: 'recording', browserSessionId: 'browser', viewId: 'view', profileId: 'profile',
        targetKind: 'streamedBrowser', adapterKind: 'streamedBrowserSurface', renderEngineKind: 'streamedSurface', captureKind: 'streamFrameCapture', fidelity: 'streamFrame',
        navigationGeneration: 1, mimeType: 'video/webm', retentionClass: 'preSend',
        captureSource: { kind: 'machineLiveStream', streamFamily: 'browser.streamed', sourceId: 'stream', targetMachineId: 'machine' },
        recordingCapabilities: { enabled: true, attachmentsEnabled: true, available: true, supportedCaptureKinds: ['streamFrameCapture'], supportedMimeTypes: ['video/webm'],
          supportedAdapterKinds: ['streamedBrowserSurface'], maxFps: 12, audioSupported: false, cursorOverlaySupported: true,
          actionTimelineChaptersSupported: true, supportedRetentionClasses: ['preSend'], disabledReasons: [], policyDeniedReasons: [] } })).status).toBe('started');
      expect((await recordings.stopRecording({ recordingId: 'recording', stoppedAtMs: Date.now() + 2_000, navigationGenerationEnd: 2, expiresAtMs })).status).toBe('finalized');
      await fs.unlink(source); return recordings.listStorageRecordings()[0].path;
    },
    async setPolicy(patch: Partial<typeof policy>) { policy = { ...policy, ...patch }; await resourcesPolicy.setStorage(policy); for (const listener of policyListeners) listener(); },
    setIdlePower(nextIdle: boolean, nextPower: boolean) { idle = nextIdle; power = nextPower; for (const listener of idleListeners) listener(); },
    get logPasses() { return logPasses; }, get scans() { return scans; }, get trashVolumeRefreshes() { return trashVolumeRefreshes; } };
}

describe('one due-time storage maintenance owner with real retained files', () => {
  beforeAll(async () => {
    // Worktree discovery walks ancestors. Keep the fixture out of Linux TMPDIRs
    // that can sit inside a host checkout (including /tmp on the nl4 worker).
    const tempParent = process.platform === 'linux' ? '/var/tmp' : tmpdir();
    scratch = await fs.realpath(await fs.mkdtemp(join(tempParent, 'happier-maintenance-')));
    disposeNative = await createProcessCustodyFixture();
  });
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(new Date('2026-10-11T09:00:00Z')); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  afterAll(async () => { await disposeNative?.(); await fs.rm(scratch, { recursive: true, force: true }); });

  it.each([
    { ageDays: 0, expected: 3 },
    { ageDays: 8, expected: 4 },
  ])('reuses the retention walk and volume refresh for expiry selection with a $ageDays-day-old Trash entry', async ({ ageDays, expected }) => {
    const f = await fixture();
    const at = Date.now(); vi.setSystemTime(at - ageDays * day);
    const path = join(f.home, 'retired');
    await fs.writeFile(path, 'disposable test file');
    const retired = await (await f.store.prepare({ path, title: 'Retired', batchId: 'maintenance', size,
      movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
    vi.setSystemTime(at);
    const root = join(f.home, 'trash');
    const trashWalks = () => vi.mocked(fs.readdir).mock.calls.filter(([path]) => path === root).length;
    try {
      const before = trashWalks();
      const volumesBefore = f.trashVolumeRefreshes;
      await f.maintenance.start();
      const passes = { walks: trashWalks() - before, volumeRefreshes: f.trashVolumeRefreshes - volumesBefore };
      expect(f.errors).toEqual([]);
      expect((await f.store.list()).map(entry => entry.entryId)).toEqual(ageDays === 0 ? [retired.entryId] : []);
      // Reconcile, refresh retention, empty when due, observe the final contents.
      expect(passes).toEqual({ walks: expected, volumeRefreshes: expected });
    } finally { f.maintenance.stop(); }
  });

  it('includes an already-due entry whose prepared move commits during the retention walk', async () => {
    const f = await fixture();
    const at = Date.now(); vi.setSystemTime(at - 8 * day);
    const path = join(f.home, 'late-commit');
    await fs.writeFile(path, 'disposable test file');
    const prepared = await f.store.prepare({ path, title: 'Late commit', batchId: 'maintenance', size,
      movedBy: { accountId: 'custodian', kind: 'person' } });
    vi.setSystemTime(at);
    const root = join(f.home, 'trash');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let walks = 0;
    let commit: ReturnType<typeof prepared.commit> | undefined;
    vi.mocked(fs.readdir).mockImplementation(async (...args) => {
      if (args[0] === root) {
        walks++;
        if (walks === 2) commit = prepared.commit();
        // The next observation starts after the queued move commits, like a slow filesystem read.
        if (walks === 3) await commit;
      }
      return actual.readdir(...args);
    });
    try {
      await f.maintenance.start();
      expect(f.errors).toEqual([]);
      expect(await commit).toMatchObject({ entryId: prepared.entry.entryId });
      expect(await f.activityLog.read(`${prepared.entry.entryId}-trash_emptied`)).toMatchObject({ outcome: 'done' });
      expect(await f.store.list()).toEqual([]);
    } finally { vi.mocked(fs.readdir).mockImplementation(actual.readdir); f.maintenance.stop(); }
  });

  it('preserves all native logs at startup even with a previously enabled cleanup policy', async () => {
    const f = await fixture();
    const old = new Date(Date.now() - 40 * day);
    const project = join(f.home, '..', 'agent-history');
    await fs.mkdir(project, { recursive: true });
    const rows = await Promise.all(['due', 'live', 'kept', 'linked', 'linked-hosted'].map(async remoteSessionId => {
      const path = join(project, `${remoteSessionId}.jsonl`);
      await fs.writeFile(path, remoteSessionId);
      await fs.utimes(path, old, old);
      return { path, remoteSessionId, agentId: 'codex', sourceKey: 'fixture', title: remoteSessionId, paths: [path],
        updatedAtMs: old.getTime(), keptAtMs: remoteSessionId === 'kept' ? Date.now() : null, sizeBytes: remoteSessionId.length,
        project, subagentTranscripts: 0, leavesAtMs: null, linkedSessionId: remoteSessionId.startsWith('linked') ? 'external-link' : null,
        annotation: remoteSessionId === 'linked' ? 'linked_without_transcript' as const : 'clear' as const };
    }));
    type Catalog = Parameters<typeof createStorageService>[0]['catalog'];
    const find = async (paths: readonly string[]) => rows.filter(row => paths.includes(row.path) || paths.includes(project));
    const catalog = { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'),
      readProjects: () => ({ status: 'ready' as const, projects: [] }), readInUsePaths: () => ({ reliable: true, paths: [] }),
      readTrackedSessions: () => [{ sessionId: 'running', cwd: f.home, running: true, agentId: 'codex', nativeSessionId: 'live' }],
      agentSessions: {
        roots: async () => [project],
        find,
      },
    } satisfies Catalog;
    function service() {
      return createStorageService({ machineId: 'machine', homeDir: f.home, activityLog: f.activityLog, resourcesPolicy: f.resourcesPolicy,
        readVolumes: () => [{ id: 'fixture', label: 'Fixture', mount: scratch, totalBytes: 1_000_000, availableBytes: 500_000 }],
        catalog, maintenance: { subscribeVolumes: f.subscribeVolumes, isIdle: f.isIdle, subscribeIdle: f.subscribeIdle,
          isOnPower: f.isOnPower, subscribePower: f.subscribeIdle, logs: f.logs, recordings: f.recordings,
          activityLog: f.activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) } });
    }
    await f.setPolicy({ agentSessionCleanup: { codex: { olderThanDays: 30 } } });
    const on = service();
    try {
      await on.initialize();
      expect(f.errors).toEqual([]);
      for (const row of rows) expect(await fs.readFile(row.path, 'utf8')).toBe(row.remoteSessionId);
      expect(await on.trashEntries()).toEqual([]);
    } finally { on.dispose(); }
  });

  it('runs enabled Agent history cleanup once at startup and skips later edges and an off start', async () => {
    const run = vi.fn(async () => 0);
    const off = await fixture(false, undefined, run);
    const on = await fixture(false, undefined, run);
    try {
      await off.maintenance.start();
      expect(run).not.toHaveBeenCalled();
      await on.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 30 } } });
      await on.maintenance.start();
      expect(run).toHaveBeenCalledExactlyOnceWith({ pi: { olderThanDays: 30 } }, expect.any(Function));
      on.setIdlePower(true, true);
      await on.maintenance.requestPass();
      on.setIdlePower(false, false);
      await on.maintenance.requestPass();
      expect(run).toHaveBeenCalledTimes(1);
    } finally { off.maintenance.stop(); on.maintenance.stop(); }
  });

  async function piHistoryFixture() {
    const inUse: string[] = [];
    const f = await fixture();
    const agentDir = join(scratch, `pi-history-${serial++}`);
    const sessions = join(agentDir, 'sessions');
    const directory = join(sessions, '--workspace--');
    await fs.mkdir(directory, { recursive: true });
    const transcript = 'fixture Agent transcript';
    async function write(id: string, ageDays = 70) {
      const old = new Date(Date.now() - ageDays * day);
      const path = join(directory, `${old.toISOString().replaceAll(/[:.]/g, '-')}_${id}.jsonl`);
      await fs.writeFile(path, transcript);
      await fs.utimes(path, old, old);
      return path;
    }
    const externalSource = { kind: 'piAgentDir' as const, agentDir };
    const pi = createPiExternalSessionsContribution({ env: { PI_CODING_AGENT_DIR: agentDir } });
    const nativeHistory = pi.localHistory;
    if (!nativeHistory) throw new Error('Expected Pi local history');
    function invocation(signal?: AbortSignal) {
      return {
        source: externalSource, signal: signal ?? new AbortController().signal,
        exec: createUnavailablePluginServices().exec,
        ripgrep: { run: async () => { throw new Error('Pi metadata does not need ripgrep'); } },
        managedEndpointRead: async () => { throw new Error('Pi metadata does not need a managed endpoint'); },
      };
    }
    let walks = 0;
    const source: LocalHistorySource = { key: { agentId: 'pi', sourceKey: 'fixture' }, storage: 'files', label: 'Pi',
      async listMetadata(signal) {
        walks++;
        const result = await pi.listCandidates({
          ...invocation(signal), logFacts: true, includeTitles: false,
          maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER,
        });
        if (!result.ok || result.value.nextCursor) throw new Error('Fixture Pi inventory was incomplete');
        return result.value.candidates;
      },
      async describe(candidates, signal, includeCompanions) {
        const result = await nativeHistory.describeLogs({ ...invocation(signal), candidates, includeCompanions });
        if (!result.ok) throw new Error(result.message);
        return result.value.logs;
      },
      annotation: { agentId: 'pi', source: externalSource, sourceKeyOwner: { sourceKey: 'fixture', resolveSourceKey: () => 'fixture' },
        credentials: { token: 'fixture', encryption: null }, machineId: 'machine' },
    };
    const target = { machineId: 'machine', agentId: 'pi' };
    const actor: StorageOperationActor = { accountId: 'custodian', custodianAccountId: 'custodian', kind: 'person',
      assertCurrent: async () => {}, assertCurrentAuthority: async () => {} };
    function service(refreshVolumes?: () => Promise<void>) {
      const history = createLocalHistoryService({ machineId: 'machine', activeServerDir: f.home,
        discover: async () => [source], now: Date.now, publishKeptDueAtMs() {},
        readCleanupPeriods: () => f.readPolicy()?.agentSessionCleanup });
      return createStorageService({ machineId: 'machine', homeDir: f.home, activityLog: f.activityLog,
        resourcesPolicy: f.resourcesPolicy, custodianAccountId: actor.accountId, localHistory: async () => history,
        catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'),
          readProjects: () => ({ status: 'ready', projects: [] }), readInUsePaths: () => ({ reliable: true, paths: inUse }) },
        refreshVolumes,
        readVolumes: () => [{ id: 'fixture', label: 'Fixture', mount: scratch, totalBytes: 1_000_000, availableBytes: 500_000 }],
        maintenance: { subscribeVolumes: f.subscribeVolumes, isIdle: f.isIdle, subscribeIdle: f.subscribeIdle,
          isOnPower: f.isOnPower, subscribePower: f.subscribeIdle, logs: f.logs, recordings: f.recordings,
          activityLog: f.activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) } });
    }
    return { f, source, target, actor, write, walks: () => walks, inUse, service };
  }

  it('uses the cleanup link protection for deadlines, Leaving soon and totals across 1,000 Pi logs', async () => {
    const { f, source, service, write } = await piHistoryFixture();
    const [linked, hosted, due] = await Promise.all([write('linked', 40), write('hosted', 39), write('due', 38)]);
    for (let offset = 0; offset < 997; offset += 50) {
      await Promise.all(Array.from({ length: Math.min(50, 997 - offset) }, (_, index) => write(`recent-${offset + index}`, 1)));
    }
    for (const [remoteSessionId, currentStorageState] of [['linked', 'machine_only'], ['hosted', 'hosted']] as const) {
      const tag = resolveExternalSessionIdentityTag({ machineId: 'machine', agentId: 'pi', remoteSessionId }, source.key.sourceKey);
      tagIndex.linked.set(tag, { ...createSessionRecordFixture({
        id: `happier-${remoteSessionId}`, encryptionMode: 'plain', metadata: '{}',
      }), currentStorageState });
    }
    const running = service();
    const status = () => running.localHistoryStatus({ machineId: 'machine', includeTotals: true });
    try {
      const history = await running.localHistory?.();
      if (!history) throw new Error('Expected local history');
      await f.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 30 } } });
      await expect.soft(history.list({ search: 'linked' })).resolves.toMatchObject({
        rows: [{ remoteSessionId: 'linked', linkedSessionId: 'happier-linked', leavesAtMs: null }],
      });
      await expect.soft(history.list({ leavingSoon: true, sort: 'leaving' })).resolves.toMatchObject({
        totalCount: 2, rows: [
          { remoteSessionId: 'hosted', leavesAtMs: Date.now() - 9 * day },
          { remoteSessionId: 'due', leavesAtMs: Date.now() - 8 * day },
        ],
      });
      tagIndex.requests.length = 0;
      await expect.soft(status()).resolves.toMatchObject({ leavingSoonCount: 2, sources: [{ count: 1000, leavingSoonCount: 2 }] });
      expect.soft(tagIndex.requests.map(tags => tags.length)).toEqual([3]);

      await f.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 1 } } });
      tagIndex.requests.length = 0;
      await expect.soft(status()).resolves.toMatchObject({ leavingSoonCount: 999 });
      expect.soft(tagIndex.requests.map(tags => tags.length)).toEqual([200, 200, 200, 200, 200]);

      await f.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 30 } } });
      tagIndex.available = false;
      await expect.soft(status()).resolves.toMatchObject({ leavingSoonCount: 0 });
      await expect.soft(history.list({ leavingSoon: true })).resolves.toMatchObject({ rows: [], totalCount: 0 });
      tagIndex.available = true;
      await running.initialize();
      expect(f.errors).toEqual([]);
      await expect(fs.stat(linked)).resolves.toBeDefined();
      await expect(fs.stat(hosted)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.stat(due)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      running.dispose();
      tagIndex.available = true;
      tagIndex.linked.clear();
      tagIndex.requests.length = 0;
    }
  });

  it('publishes the enabled cleanup deadline and leaving-soon totals before the next start', async () => {
    const { f, service, write } = await piHistoryFixture();
    await write('soon', 27);
    await write('later', 1);
    const running = service();
    try {
      const history = await running.localHistory?.();
      if (!history) throw new Error('Expected local history');
      await expect(history.list({})).resolves.toMatchObject({ rows: [
        { remoteSessionId: 'later', leavesAtMs: null },
        { remoteSessionId: 'soon', leavesAtMs: null },
      ] });
      await f.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 30 } } });
      await expect.soft(running.localHistoryStatus({ machineId: 'machine', includeTotals: true }))
        .resolves.toMatchObject({ leavingSoonCount: 1, sources: [{ leavingSoonCount: 1, canKeep: true }] });
      await expect(history.list({ leavingSoon: true })).resolves.toMatchObject({ rows: [
        { remoteSessionId: 'soon', leavesAtMs: Date.now() + 3 * day, kept: false },
      ] });
    } finally { running.dispose(); }
  });

  it('keeps a Happier-only record on restart and releases it on Let go', async () => {
    const { f, source, service, write } = await piHistoryFixture();
    const path = await write('kept');
    const neighbor = await write('unkept');
    await f.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 30 } } });
    const items = [{ source: source.key, remoteSessionId: 'kept' }];
    let running = service();
    try {
      const history = await running.localHistory?.();
      if (!history) throw new Error('Expected local history');
      await expect.soft(history.keep({ items })).resolves.toEqual({ changed: 1 });
      await expect(history.due()).resolves.toEqual({ rows: [] });
      await expect(fs.stat(path)).resolves.toMatchObject({ mtimeMs: Date.now() - 70 * day });
      running.dispose();
      running = service();
      await running.initialize();
      await expect(fs.stat(neighbor)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.readFile(path, 'utf8')).resolves.toBe('fixture Agent transcript');
      const reopened = await running.localHistory?.();
      if (!reopened) throw new Error('Expected local history');
      await expect(reopened.list({ kept: true })).resolves.toMatchObject({
        rows: [{ remoteSessionId: 'kept', kept: true, leavesAtMs: null }],
      });
      await expect(reopened.letGo({ items })).resolves.toEqual({ changed: 1 });
      running.dispose();
      running = service();
      await running.initialize();
      await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { running.dispose(); }
  });

  it.each(['off', 'longer', 'keep'] as const)('honors %s between real Trash moves', async change => {
    const { f, source, service, write } = await piHistoryFixture();
    const ids = ['a', 'b'];
    const paths = await Promise.all(ids.map(id => write(id)));
    await f.setPolicy({ agentSessionCleanup: { pi: { olderThanDays: 30 } } });
    const running = service();
    const lstat = (await vi.importActual<typeof fs>('node:fs/promises')).lstat;
    let changed = false;
    // The first native rename has happened when Trash verifies the new payload's identity.
    vi.spyOn(fs, 'lstat').mockImplementation((async (...args: Parameters<typeof fs.lstat>) => {
      const stat = await lstat(...args);
      if (!changed && basename(String(args[0])) === 'payload') {
        changed = true;
        if (change === 'keep') {
          const history = await running.localHistory?.();
          if (!history) throw new Error('Expected local history');
          const present = await Promise.all(paths.map(path => fs.access(path).then(() => true, () => false)));
          const remoteSessionId = ids[present.indexOf(true)]!;
          await expect(history.keep({ items: [{ source: source.key, remoteSessionId }] })).resolves.toEqual({ changed: 1 });
        } else {
          await f.setPolicy({ agentSessionCleanup: change === 'off' ? {} : { pi: { olderThanDays: 90 } } });
        }
      }
      return stat;
    }) as typeof fs.lstat);
    try {
      await running.initialize();
      expect(f.errors).toEqual([]);
      expect(changed).toBe(true);
      const entries = await running.trashEntries();
      expect(entries).toHaveLength(1);
      const moved = entries[0]!.originalPath;
      expect(paths).toContain(moved);
      await expect(fs.stat(moved)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.readFile(paths.find(path => path !== moved)!, 'utf8')).resolves.toBe('fixture Agent transcript');
    } finally { running.dispose(); }
  });

  it('previews fixture logs, moves the first batch immediately, and walks once on restart', async () => {
    const { f, target, actor, write, walks, inUse, service: createService } = await piHistoryFixture();
    const first = await write('first');
    const retained = await write('retained');
    inUse.push(retained);
    let volumeRefreshUnavailable = false;
    const service = () => createService(async () => {
      if (volumeRefreshUnavailable) throw Object.assign(new Error('Fixture volume refresh unavailable'), { code: 'EIO' });
    });
    let running = service();
    try {
      await running.initialize();
      const legacy = await running.localHistoryStatus({ machineId: 'machine' });
      expect(legacy.sources[0]).not.toHaveProperty('cleanup');
      const status = await running.localHistoryStatus({ machineId: 'machine', includeCleanupCapabilities: true });
      expect(status.sources[0]).toMatchObject({ bulkRemove: { allowed: true }, cleanup: { allowed: true }, olderThanDays: null });
      expect(walks()).toBe(0);
      tagIndex.available = false;
      await expect(running.localHistoryCleanupPreview({ ...target, olderThanDays: 30 }, { actor }))
        .resolves.toEqual({ count: 0, bytes: 0, annotationsIncomplete: true });
      expect(await fs.readFile(first, 'utf8')).toBe('fixture Agent transcript');
      tagIndex.available = true;
      const preview = await running.localHistoryCleanupPreview({ ...target, olderThanDays: 30 }, { actor });
      expect(preview).toMatchObject({ count: 1, bytes: expect.any(Number) });
      expect(preview.bytes).toBeGreaterThan(0);
      expect(walks()).toBe(2);
      if (!('reviewedBatch' in preview)) throw new Error('Expected a reviewed batch');

      const enable = { ...target, olderThanDays: 30, expectedCurrentDays: null, reviewedBatch: preview.reviewedBatch };
      const saved = join(scratch, `saved-agent-log-${serial++}`);
      await fs.rename(first, saved);
      const replacement = await write('replacement');
      await expect(running.localHistoryCleanupSet(enable, { actor }))
        .rejects.toMatchObject({ code: 'local_history_batch_changed' });
      await expect(fs.stat(replacement)).resolves.toBeDefined();
      await fs.rm(replacement);
      await fs.rename(saved, first);
      const enabled = await running.localHistoryCleanupSet(enable, { actor });
      expect(enabled.applied?.outcomes).toMatchObject([{ status: 'moved' }]);
      await expect(fs.stat(first)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(running.localHistoryCleanupSet({ ...target, olderThanDays: 45, expectedCurrentDays: 30 }, { actor }))
        .resolves.toEqual({ olderThanDays: 45, applied: null });
      expect(walks()).toBe(4);
      running.dispose();
      const next = await write('next');
      running = service();
      await running.initialize();
      expect(f.errors).toEqual([]);
      expect(walks()).toBe(5);
      await expect(fs.stat(next)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fs.readFile(retained, 'utf8')).toBe('fixture Agent transcript');
      expect((await f.activityLog.list({ range: 'today' })).entries)
        .toContainEqual(expect.objectContaining({ kind: 'housekeeping', subject: expect.objectContaining({ agentSessions: 1 }) }));
      await expect(running.localHistoryCleanupSet({ ...target, olderThanDays: null }, { actor }))
        .resolves.toEqual({ olderThanDays: null, applied: null });
      f.setIdlePower(true, true);
      expect(walks()).toBe(5);

      const afterOptOut = await write('after-opt-out');
      const retryPreview = await running.localHistoryCleanupPreview({ ...target, olderThanDays: 30 }, { actor });
      if (!('reviewedBatch' in retryPreview)) throw new Error('Expected a reviewed batch');
      expect(retryPreview.count).toBe(1);
      volumeRefreshUnavailable = true;
      const result = await running.localHistoryCleanupSet({
        ...target, olderThanDays: 30, expectedCurrentDays: null, reviewedBatch: retryPreview.reviewedBatch,
      }, { actor });
      expect(await fs.readFile(afterOptOut, 'utf8')).toBe('fixture Agent transcript');
      const published = await running.localHistoryStatus({ machineId: 'machine', includeCleanupCapabilities: true });
      expect(result).toEqual({ olderThanDays: 30, applied: null, applicationFailure: { errorCode: 'EIO' } });
      expect(published.sources[0]?.olderThanDays).toBe(30);
    } finally { running.dispose(); tagIndex.available = true; }
  });

  it('does no Storage invalidation, catalog, sizing or maintenance work for unrelated policy changes', async () => {
    const f = await fixture();
    const cache = join(f.home, 'cache'); await fs.mkdir(cache); await fs.writeFile(join(cache, 'bytes'), Buffer.alloc(8192));
    const oldLog = await f.writeLog('policy-edge.log', 5);
    const service = createStorageService({ machineId: 'machine', homeDir: f.home, activityLog: f.activityLog,
      resourcesPolicy: f.resourcesPolicy,
      readVolumes: () => [{ id: 'fixture', label: 'Fixture', mount: scratch, totalBytes: 1_000_000, availableBytes: 500_000 }],
      catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'),
        readProjects: () => ({ status: 'ready', projects: [] }) },
      maintenance: { subscribeVolumes: f.subscribeVolumes, isIdle: f.isIdle, subscribeIdle: f.subscribeIdle,
        isOnPower: f.isOnPower, subscribePower: f.subscribeIdle, logs: f.logs, recordings: f.recordings,
        activityLog: f.activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) } });
    let invalidations = 0;
    const off = service.subscribe(() => { invalidations++; });
    const sizingPasses = () => vi.mocked(childProcess.spawn).mock.calls.filter(([, args]) => args?.[0] === 'disk-measure').length;
    const catalogReads = () => vi.mocked(fs.readdir).mock.calls.filter(([path]) => String(path) === cache).length;
    try {
      await service.initialize(); await service.refresh();
      invalidations = 0;
      const before = { catalog: catalogReads(), sizing: sizingPasses(), maintenance: f.logPasses };
      for (const enabled of [true, false, true]) {
        const current = f.resourcesPolicy.read(); expect(current.status).toBe('ready');
        if (current.status !== 'ready') throw new Error('Fixture policy must be ready');
        expect(await f.resourcesPolicy.set({ expectedRevision: current.revision, patch: { alerts: { cpu: { enabled } } } }))
          .toMatchObject({ status: 'applied' });
        await service.initialize();
        await service.categoryList('caches');
      }
      expect.soft(invalidations, 'unrelated policy publications invalidate no Storage observations').toBe(0);
      expect.soft(catalogReads() - before.catalog, 'unrelated policy publications enumerate no catalog paths').toBe(0);
      expect.soft(sizingPasses() - before.sizing, 'unrelated policy publications start no native sizing').toBe(0);
      expect.soft(f.logPasses - before.maintenance, 'unrelated policy publications start no retention passes').toBe(0);

      const beforeStorage = { sizing: sizingPasses(), maintenance: f.logPasses };
      await f.setPolicy({ logRetentionDays: 1 }); await service.initialize();
      expect(f.logPasses - beforeStorage.maintenance).toBe(1);
      await expect(fs.lstat(oldLog)).rejects.toMatchObject({ code: 'ENOENT' });
      await service.refresh();
      expect(sizingPasses() - beforeStorage.sizing, 'measure the pruned log and refresh Storage sizing').toBe(2);
      expect(f.errors).toEqual([]);
    } finally { off(); service.dispose(); f.resourcesPolicy.stop(); f.maintenance.stop(); }
  });

  it('keeps retained bytes untouched before policy hydration and resumes on the policy edge', async () => {
    const f = await fixture();
    await f.setPolicy({ trashEmptyAfterDays: null, logRetentionDays: null });
    const path = join(f.home, 'retained-cache'); await fs.mkdir(path); await fs.writeFile(join(path, 'bytes'), 'retained');
    vi.setSystemTime(Date.now() - 8 * day);
    const entry = await (await f.store.prepare({ path, title: 'Retained', batchId: 'restart', size,
      movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
    vi.setSystemTime(Date.now() + 8 * day);
    const oldLog = await f.writeLog('retained.log', 40);
    let availability: 'ready' | 'unavailable' | 'locked' = 'unavailable';
    let retention: number | null = null;
    const policy = createMachineResourcesPolicyRuntime({ port: {
      read: async () => availability === 'ready' ? { status: 'ready', metadataVersion: 1,
        metadata: { resourcesPolicyV1: { v: 1, storage: { trashEmptyAfterDays: retention, logRetentionDays: retention } } } } : { status: availability },
      compareAndSwap: async () => ({ status: 'unavailable' }),
    } });
    const service = createStorageService({ machineId: 'machine', homeDir: scratch, activityLog: f.activityLog,
      resourcesPolicy: policy,
      readVolumes: () => [{ id: 'fixture', label: 'Fixture', mount: scratch, totalBytes: 1_000_000, availableBytes: 500_000 }],
      catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp') },
      maintenance: { subscribeVolumes: f.subscribeVolumes,
        isIdle: () => true, subscribeIdle: f.subscribeIdle, isOnPower: () => true, subscribePower: f.subscribeIdle,
        logs: f.logs, recordings: f.recordings, activityLog: f.activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) },
    });
    try {
      await service.initialize();
      expect(await f.store.read(entry.entryId)).toMatchObject({ emptiesAt: null });
      await expect(fs.readFile(join(f.home, 'trash', entry.entryId, 'payload', 'bytes'), 'utf8')).resolves.toBe('retained');
      await expect(fs.lstat(oldLog)).resolves.toBeDefined();
      expect(f.logPasses, 'unavailable policy starts no log retention work').toBe(0);
      availability = 'locked'; await policy.reload(); await service.initialize();
      expect(f.logPasses).toBe(0);
      availability = 'ready'; await policy.reload(); await service.initialize();
      expect(await f.store.read(entry.entryId)).toMatchObject({ emptiesAt: null });
      await expect(fs.lstat(oldLog)).resolves.toBeDefined();
      const afterReady = f.logPasses; expect(afterReady).toBeGreaterThan(0);
      retention = 1; await policy.reload(); await service.initialize();
      await expect(fs.lstat(oldLog)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await f.store.list()).toEqual([]);
      expect(f.errors).toEqual([]);
    } finally { service.dispose(); policy.stop(); f.maintenance.stop(); }
  });

  it('refuses policy-dependent reads and cleanup while protected folders are unavailable, then recovers', async () => {
    const f = await fixture();
    const oldLog = await f.writeLog('protected.log', 40);
    const restorePath = join(scratch, 'policy-dependent-restore');
    await fs.writeFile(restorePath, 'restore bytes');
    const retained = await (await f.store.prepare({ path: restorePath, title: 'Restore', batchId: 'policy', size,
      movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
    let availability: 'ready' | 'unavailable' | 'locked' = 'ready';
    const policy = createMachineResourcesPolicyRuntime({ port: {
      read: async () => availability === 'ready' ? { status: 'ready', metadataVersion: 1,
        metadata: { resourcesPolicyV1: { v: 1, storage: { protectedFolders: [{ path: oldLog, addedAt: Date.now() }] } } } } : { status: availability },
      compareAndSwap: async () => ({ status: 'unavailable' }),
    } });
    const actor = { accountId: 'custodian', custodianAccountId: 'custodian', kind: 'person' as const,
      assertCurrent: async () => {}, assertCurrentAuthority: async () => {} };
    const service = createStorageService({ machineId: 'machine', homeDir: scratch, activityLog: f.activityLog,
      resourcesPolicy: policy,
      readVolumes: () => [{ id: 'fixture', label: 'Fixture', mount: scratch, totalBytes: 1_000_000, availableBytes: 500_000 }],
      catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'), readInUsePaths: () => ({ reliable: true, paths: [] }) },
    });
    try {
      await expect(service.trashRestore({ machineId: 'machine', entryIds: [] }, { actor })).resolves.toMatchObject({ outcomes: [] });
      await expect(service.trashEmpty({ machineId: 'machine', entryIds: [] }, { actor })).resolves.toMatchObject({ outcomes: [] });
      await policy.reload();
      await service.refresh();
      const listed = await service.categoryList('logs', { actor });
      const item = listed.items.find(item => item.path === oldLog)!;
      expect(item.verdict).toBe('keep');
      const reviewed = await service.itemsCheck([{ itemId: item.itemId, path: item.path }], { actor });
      expect(reviewed.items).toHaveLength(1);
      for (const status of ['unavailable', 'locked'] as const) {
        availability = status; await policy.reload();
        await expect(service.summary({ actor })).rejects.toMatchObject({ code: 'policy_unavailable' });
        await expect(service.itemsCheck([{ itemId: item.itemId, path: item.path }], { actor })).rejects.toMatchObject({ code: 'policy_unavailable' });
        const items = reviewed.items.map(item => ({ ref: item.ref, expect: item.expect, claimedVerdict: item.verdict }));
        await expect(service.trashMove({ items }, { actor })).rejects.toMatchObject({ code: 'policy_unavailable' });
        await expect(service.deleteNow({ machineId: 'machine', items }, { actor })).rejects.toMatchObject({ code: 'policy_unavailable' });
        await expect(service.trashRestore({ machineId: 'machine', entryIds: [retained.entryId] }, { actor })).resolves.toMatchObject({
          outcomes: [{ entryId: retained.entryId, status: 'failed', reason: { code: 'policy_unavailable' } }],
        });
        await expect(service.trashEmpty({ machineId: 'machine', entryIds: [] }, { actor })).resolves.toMatchObject({ outcomes: [] });
        await expect(service.trashRestore({ machineId: 'machine', entryIds: [] }, { actor })).resolves.toMatchObject({ outcomes: [] });
        await expect(fs.lstat(oldLog)).resolves.toBeDefined();
      }
      await expect(service.trashEmpty({ machineId: 'machine', entryIds: [retained.entryId] }, { actor })).resolves.toMatchObject({
        outcomes: [{ entryId: retained.entryId, status: 'deleted' }],
      });
      availability = 'ready'; await policy.reload();
      expect((await service.categoryList('logs', { actor })).items.find(item => item.path === oldLog)?.verdict).toBe('keep');
    } finally { service.dispose(); policy.stop(); f.maintenance.stop(); }
  });

  it('withdraws maintenance effects when policy becomes unavailable during a retained-file pass', async () => {
    const f = await fixture();
    const first = await f.writeLog('z-first.log', 40);
    const second = await f.writeLog('a-second.log', 40);
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fs.rm).mockImplementation(async (path, options) => {
      await actual.rm(path, options);
      if (path === first) await f.resourcesPolicy.setAvailability('locked');
    });
    try {
      await f.maintenance.start();
      await expect(fs.lstat(first)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.readFile(second)).resolves.toHaveLength(4096);
      expect(f.errors).toContainEqual(expect.objectContaining({ code: 'policy_unavailable' }));
      expect(vi.getTimerCount()).toBe(0);
      await f.resourcesPolicy.setAvailability('ready');
      await f.maintenance.requestPass();
      await expect(fs.lstat(second)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { vi.mocked(fs.rm).mockImplementation(actual.rm); f.maintenance.stop(); }
  });

  it('projects sampler edges into real maintenance and Storage without idle work or no-op Trash invalidation', async () => {
    const f = await fixture();
    const os = await createLinuxVitalsFixture();
    const mountLine = (id: number, mount: string) => `${id} 0 8:${id} / ${mount} rw - ext4 /dev/fixture${id} rw\n`;
    await os.put('/proc/self/mountinfo', mountLine(1, scratch));
    await fs.mkdir(join(os.root, scratch), { recursive: true });
    await os.put('/sys/class/power_supply/AC/type', 'Mains\n');
    await os.put('/sys/class/power_supply/AC/online', '1\n');
    let available = 500;
    let sampled = createDeferred<void>();
    const readers = createLinuxMachineVitalsReader({ root: os.root, dataPath: f.home,
      statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: available, bavail: available, files: 100, ffree: 50 }) });
    const sampler = createMachineVitalsSampler({
      readers,
      historyStore: await createMinuteHistoryStore({ directory: join(f.home, 'vitals') }),
      monotonicMs: () => Date.now(), onTick: () => sampled.resolve(), onError: error => f.errors.push(error),
    });
    await sampler.start();
    const resourceSummary = createMachineResourceSummary({ sampler, readNearlyFull: () => null, onError: error => f.errors.push(error) });
    const activityLog = await createActivityLog({ activeServerDir: f.home, resourceSummary });
    const binding = createDaemonStorageVitalsBindings(readers, sampler);
    const service = createStorageService({ machineId: 'machine', homeDir: f.home, custodianAccountId: 'custodian',
      activityLog, resourcesPolicy: f.resourcesPolicy, ...binding, subscribeChanges: binding.subscribeVolumes,
      catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'),
        readProjects: () => ({ status: 'ready', projects: [] }) } });
    const store = await service.maintenanceTrash();
    const maintenance = createStorageMaintenance({ ...binding, readPolicy: f.readPolicy, subscribePolicy: f.subscribePolicy,
      isIdle: f.isIdle, subscribeIdle: f.subscribeIdle, getTrashStore: async () => store, logs: f.logs,
      recordings: f.recordings, runScheduledScan: async () => {
        await service.scanStart({ machineId: 'machine', target: { folderPath: f.home } }, { actor: { accountId: 'custodian', custodianAccountId: 'custodian',
          kind: 'person', assertCurrent: async () => {}, assertCurrentAuthority: async () => {} } });
        return true;
      }, activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) });
    const releaseDemand = sampler.demand('live');
    let storageWakes = 0;
    const releaseStorage = service.subscribe(() => { storageWakes++; });
    async function tick() {
      sampled = createDeferred<void>();
      await vi.advanceTimersByTimeAsync(2000); await sampled.promise;
    }
    try {
      expect(binding.readVolumes()).toMatchObject([{ availableBytes: available * 4096 }]);
      const oldLog = await f.writeLog('retained.log', 2);
      const path = join(f.home, 'cache-to-retain'); await fs.mkdir(path); await fs.writeFile(join(path, 'bytes'), 'retained');
      const entry = await (await store.prepare({ path, title: 'Retained', batchId: 'sampler', size,
        movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
      await maintenance.start();
      const initial = HappierStorageSummaryV1Schema.parse(await service.refresh());
      const before = f.logPasses;
      storageWakes = 0;
      // requestPass is the existing queue's settlement fence. Subtract its one
      // explicit pass per tick to measure work requested by the ten sampler ticks.
      for (let i = 0; i < 10; i++) { await tick(); await maintenance.requestPass(); }
      expect.soft(f.logPasses - before - 10, 'idle maintenance passes for ten unchanged two-second samples').toBe(0);
      expect.soft(storageWakes, 'unchanged samples and no-op reconciliation must not wake Storage').toBe(0);
      const afterIdle = HappierStorageSummaryV1Schema.parse(await service.summary());
      expect.soft(afterIdle.revision).toBe(initial.revision);
      expect.soft(afterIdle.sizedAt).toBe(initial.sizedAt);
      MachineVitalsSampleV1Schema.parse(sampler.latest());
      storageWakes = 0; await store.reconcile();
      expect.soft(storageWakes, 'a committed Trash entry requires no reconciliation notification').toBe(0);

      available = 400;
      const beforeCapacity = f.logPasses;
      await tick(); await maintenance.requestPass();
      expect.soft(f.logPasses - beforeCapacity - 1, 'capacity changes update Storage without retention work').toBe(0);
      const afterCapacity = HappierStorageSummaryV1Schema.parse(await service.summary());
      expect(afterCapacity.volumes[0].freeBytes).toBe(400 * 4096);
      expect(afterCapacity.sizedAt).toBe(initial.sizedAt);

      const otherVolume = join(scratch, 'returning-volume'); await fs.mkdir(otherVolume);
      await fs.mkdir(join(os.root, otherVolume), { recursive: true });
      await os.put('/proc/self/mountinfo', mountLine(1, scratch) + mountLine(2, otherVolume));
      const beforeVolume = f.logPasses;
      await tick(); await maintenance.requestPass();
      expect(f.logPasses - beforeVolume - 1, 'a newly mounted volume must reach maintenance').toBe(1);
      await service.refresh();
      const afterVolume = HappierStorageSummaryV1Schema.parse(await service.summary());
      expect(afterVolume.volumes).toHaveLength(2);
      expect(afterVolume.sizedAt).toBeGreaterThan(initial.sizedAt);

      const beforePower = f.logPasses;
      await os.put('/sys/class/power_supply/AC/online', '0\n');
      await binding.refreshDemanded(); await maintenance.requestPass();
      expect(f.logPasses - beforePower - 1, 'power changes without scheduled work leave retention idle').toBe(0);

      await f.setPolicy({ logRetentionDays: 1, trashEmptyAfterDays: 1 });
      await maintenance.requestPass();
      await expect(fs.lstat(oldLog)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(TrashEntryV1Schema.parse(await store.read(entry.entryId)).emptiesAt).toBe(entry.movedAt + day);
      releaseDemand(); await sampler.stop();
      await vi.advanceTimersByTimeAsync(entry.movedAt + day - Date.now()); await maintenance.requestPass();
      expect(await store.list()).toEqual([]);
      expect((await activityLog.list({ range: 'today' })).entries.some(row => row.kind === 'housekeeping')).toBe(true);
      expect(f.errors).toEqual([]);
    } finally { releaseStorage(); releaseDemand(); binding.close(); await sampler.stop(); maintenance.stop(); service.dispose(); resourceSummary.stop();
      f.maintenance.stop(); await os.cleanup(); }
  });

  it('finds and restores retained per-volume Trash after a daemon restart with monitoring off', async () => {
    const f = await fixture();
    const os = await createLinuxVitalsFixture();
    const other = join(scratch, 'retained-volume');
    await fs.mkdir(other);
    await fs.mkdir(join(os.root, other), { recursive: true });
    await fs.mkdir(join(os.root, scratch), { recursive: true });
    const mounts = (returned: boolean) => os.put('/proc/self/mountinfo', `1 0 8:1 / ${scratch} rw - ext4 /dev/fixture1 rw\n`
      + (returned ? `2 0 8:2 / ${other} rw - ext4 /dev/fixture2 rw\n` : ''));
    await mounts(true);
    const path = join(other, 'cache');
    await fs.mkdir(path);
    await fs.writeFile(join(path, 'kept'), 'retained');
    let samples = 0;
    const readers = createLinuxMachineVitalsReader({ root: os.root, dataPath: f.home,
      statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 500, bavail: 500, files: 100, ffree: 50 }) });
    const start = async (mode: 'always' | 'off') => {
      const sampler = createMachineVitalsSampler({ readers,
        historyStore: await createMinuteHistoryStore({ directory: join(f.home, 'vitals') }),
        readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode } }), onTick: () => { samples++; },
      });
      const binding = createDaemonStorageVitalsBindings(readers, sampler);
      await sampler.start();
      const service = createStorageService({ machineId: 'machine', homeDir: f.home, custodianAccountId: 'custodian',
        activityLog: f.activityLog, resourcesPolicy: f.resourcesPolicy, ...binding, subscribeChanges: binding.subscribeVolumes,
        catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'),
          readProjects: () => ({ status: 'ready', projects: [] }) } });
      return { store: await service.maintenanceTrash(), service, sampler,
        close: async () => { service.dispose(); binding.close(); await sampler.stop(); } };
    };
    try {
      const original = await start('always');
      const entry = await (await original.store.prepare({ path, title: 'Cache', batchId: 'restart', size,
        movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
      await original.close();
      samples = 0;
      const restarted = await start('off');
      try {
        expect(await restarted.store.list()).toMatchObject([{ entryId: entry.entryId, volumeId: '8:2' }]);
        await mounts(false);
        expect(await restarted.store.list()).toEqual([]);
        await mounts(true);
        expect(await restarted.store.restore({ entryIds: [entry.entryId] }, { actorAccountId: 'custodian' }))
          .toMatchObject({ outcomes: [{ entryId: entry.entryId, status: 'restored' }] });
        expect(await fs.readFile(join(path, 'kept'), 'utf8')).toBe('retained');
        expect(restarted.sampler.latest()).toBeNull();
        expect(samples).toBe(0);
      } finally { await restarted.close(); }
    } finally { f.maintenance.stop(); await os.cleanup(); }
  });

  it('composes due volume scans through fresh idle/power admission, edge resumption and disabling pending work', async () => {
    let idle = true; let scheduled = false; let closeMakesBusy = false;
    let blocked = createDeferred<'blocked' | 'second_native'>();
    let secondComplete = createDeferred<void>();
    let powerChecked = createDeferred<void>();
    let nativeScans = 0;
    const nativeDiagnostics: string[] = [];
    const f = await fixture(false, () => { if (scheduled && !idle) blocked.resolve('blocked'); return idle; });
    const volumes = [join(f.home, 'scan-a'), join(f.home, 'scan-b')];
    for (const volume of volumes) { await fs.mkdir(volume); await fs.writeFile(join(volume, 'bytes'), Buffer.alloc(4096, 7)); }
    f.setIdlePower(true, true); await f.setPolicy({ wholeDiskEnabled: true });
    const service = createStorageService({ machineId: 'machine', homeDir: f.home, custodianAccountId: 'custodian', activityLog: f.activityLog,
      catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'), readProjects: () => ({ status: 'ready', projects: [] }) },
      resourcesPolicy: f.resourcesPolicy,
      readVolumes: () => volumes.map((mount, index) => ({ id: `volume-${index}`, label: `Volume ${index}`, mount, totalBytes: 1_000_000, availableBytes: 500_000 })),
      maintenance: { subscribeVolumes: f.subscribeVolumes, isIdle: f.isIdle, subscribeIdle: f.subscribeIdle,
        isOnPower: () => { const onPower = f.isOnPower(); if (!onPower) powerChecked.resolve(); return onPower; },
        subscribePower: f.subscribeIdle, logs: f.logs, recordings: f.recordings,
        activityLog: f.activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) } });
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const spawn = vi.mocked(childProcess.spawn);
    // Decorate the real native process boundary: its first scheduled close produces
    // a canonical busy edge before the next queued volume is admitted.
    spawn.mockImplementation(((...args: unknown[]) => {
      const child = Reflect.apply(actual.spawn, undefined, args) as ReturnType<typeof childProcess.spawn>;
      child.stderr?.on('data', (bytes: Buffer) => nativeDiagnostics.push(bytes.toString()));
      child.stdout?.on('data', (bytes: Buffer) => nativeDiagnostics.push(bytes.toString()));
      if (scheduled && Array.isArray(args[1]) && args[1].includes('disk-scan')) {
        nativeScans++;
        if (!idle) blocked.resolve('second_native');
        child.once('close', () => {
          if (closeMakesBusy) { closeMakesBusy = false; idle = false; f.setIdlePower(false, true); }
          else secondComplete.resolve();
        });
      }
      return child;
    }) as typeof childProcess.spawn);
    try {
      await service.initialize();
      const scanFor = async (volumeId: string) => (await service.summary()).wholeDisk.scans.find(state =>
        'volumeId' in state.target && state.target.volumeId === volumeId);
      expect((await service.summary()).wholeDisk.scans).toEqual([]);
      const schedule = () => { const due = new Date(Date.now() + 60_000); return { weekday: due.getDay(),
        time: `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`, onlyOnPower: true as const }; };
      const armed = createDeferred<void>(); clockBoundary.onArm = () => armed.resolve();
      await f.setPolicy({ scheduledScan: schedule() }); await armed.promise; clockBoundary.onArm = undefined;
      scheduled = true; closeMakesBusy = true;
      const passRearmed = createDeferred<void>(); clockBoundary.onArm = () => passRearmed.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
      await passRearmed.promise; clockBoundary.onArm = undefined;
      expect(await scanFor('volume-0'), nativeDiagnostics.join('')).toBeDefined();
      expect(await blocked.promise).toBe('blocked');
      expect(await scanFor('volume-1')).toBeUndefined();
      idle = true; f.setIdlePower(true, false);
      // A fresh power decision must still hold the queued second volume.
      await powerChecked.promise;
      expect(await scanFor('volume-1')).toBeUndefined();
      f.setIdlePower(true, true); await secondComplete.promise;
      const after = (await service.summary()).wholeDisk.scans;
      expect(after.find(state => 'volumeId' in state.target && state.target.volumeId === 'volume-1')).toBeDefined();
      // A later due pass is held again, then policy-off retires pending admission.
      secondComplete = createDeferred(); blocked = createDeferred<'blocked' | 'second_native'>(); powerChecked = createDeferred(); idle = true; closeMakesBusy = true;
      // The pass that just scanned still arms next week's date; wait for the new time.
      const rearmed = createDeferred<void>(); clockBoundary.onArm = delay => { if (delay !== undefined && delay <= 60_000) rearmed.resolve(); };
      await f.setPolicy({ scheduledScan: schedule() }); await rearmed.promise; clockBoundary.onArm = undefined;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await blocked.promise).toBe('blocked');
      const scansBeforeDisable = nativeScans;
      await f.setPolicy({ wholeDiskEnabled: false }); idle = true; f.setIdlePower(true, true);
      await new Promise<void>(resolveTurn => setImmediate(resolveTurn));
      expect((await service.summary()).wholeDisk).toEqual({ enabled: false, scans: [] });
      expect(nativeScans).toBe(scansBeforeDisable);
    } finally { clockBoundary.onArm = undefined; service.dispose(); f.maintenance.stop(); spawn.mockImplementation(actual.spawn); }
  });

  it('keeps a due scan pending for unavailable power and mounts while monitoring is off', async () => {
    const f = await fixture();
    const os = await createLinuxVitalsFixture();
    await fs.mkdir(join(os.root, f.home), { recursive: true });
    await os.put('/proc/self/mountinfo', '');
    await os.put('/sys/class/power_supply/AC/type', 'Mains\n');
    const readers = createLinuxMachineVitalsReader({ root: os.root, dataPath: f.home,
      statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 500, bavail: 500, files: 100, ffree: 50 }) });
    const sampler = createMachineVitalsSampler({ readers,
      historyStore: await createMinuteHistoryStore({ directory: join(f.home, 'vitals') }),
      readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }),
    });
    const binding = createDaemonStorageVitalsBindings(readers, sampler);
    f.setIdlePower(true, true);
    const due = new Date(Date.now());
    await f.setPolicy({ wholeDiskEnabled: true, scheduledScan: { weekday: due.getDay(), onlyOnPower: true,
      time: `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}` } });
    const service = createStorageService({ ...binding, subscribeChanges: binding.subscribeVolumes,
      machineId: 'machine', homeDir: f.home, custodianAccountId: 'custodian', activityLog: f.activityLog,
      catalog: { happyHomeDir: f.home, activeServerDir: f.home, tempRoot: join(f.home, 'absent-temp'),
        readProjects: () => ({ status: 'ready', projects: [] }) },
      resourcesPolicy: f.resourcesPolicy, maintenance: { ...binding, isIdle: f.isIdle, subscribeIdle: f.subscribeIdle,
        logs: f.logs, recordings: f.recordings, activityLog: f.activityLog, actorAccountId: 'custodian', onError: error => f.errors.push(error) },
    });
    const waitForPass = async (after: number) => {
      await vi.waitFor(() => expect(f.logPasses).toBeGreaterThan(after));
      await new Promise<void>(resolve => setImmediate(resolve));
    };
    try {
      await sampler.start(); await service.initialize();
      expect((await service.summary()).wholeDisk.scans).toEqual([]);
      let passes = f.logPasses;
      await os.put('/sys/class/power_supply/AC/online', '1\n');
      await binding.refreshDemanded(); await waitForPass(passes);
      expect((await service.summary()).wholeDisk.scans).toEqual([]);
      passes = f.logPasses;
      await os.put('/proc/self/mountinfo', `1 0 8:1 / ${f.home} rw - ext4 /dev/fixture rw\n`);
      await binding.refreshDemanded(); await waitForPass(passes);
      await vi.waitFor(async () => expect((await service.summary()).wholeDisk.scans).toMatchObject([{ target: { volumeId: '8:1' }, status: 'complete' }]));
      expect(sampler.latest()).toBeNull();
      expect(f.errors).toEqual([]);
    } finally { service.dispose(); binding.close(); await sampler.stop(); f.maintenance.stop(); await os.cleanup(); }
  });

  it('never recurses when a reviewed file becomes a directory at the OS removal boundary', async () => {
    const f = await fixture(); const path = join(f.home, 'reviewed-leaf'); await fs.writeFile(path, 'owned source');
    const expectedIdentity = await readStoragePathIdentity(path);
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fs.rm).mockImplementation(async (...args) => {
      if (args[0] === path) {
        await actual.rename(path, join(f.home, 'reviewed-leaf-preserved'));
        await actual.mkdir(path); await actual.writeFile(join(path, 'runtime-data'), 'must survive');
      }
      return actual.rm(...args);
    });
    try {
      await expect(removeStoragePath(path, { allowedRoot: f.home, expectedIdentity })).rejects.toThrow();
      expect(await fs.readFile(join(path, 'runtime-data'), 'utf8')).toBe('must survive');
    } finally { vi.mocked(fs.rm).mockImplementation(actual.rm); f.maintenance.stop(); }
  });

  it.skipIf(process.platform === 'win32')('does not start permission-repair effects after the admitted deletion is refused and maintenance stops', async () => {
    const f = await fixture(); const path = join(f.home, 'permission-retry'); await fs.mkdir(path); await fs.chmod(path, 0o500);
    let running = true;
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fs.rm).mockImplementation(async (...args) => {
      if (args[0] === path) { running = false; throw Object.assign(new Error('OS refused deletion'), { code: 'EACCES' }); }
      return actual.rm(...args);
    });
    try {
      await expect(removeStoragePath(path, { allowedRoot: f.home, expectedIdentity: await readStoragePathIdentity(path), beforeEffect: async () => {
        if (!running) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
      } })).rejects.toMatchObject({ name: 'AbortError' });
      expect((await fs.lstat(path)).mode & 0o777).toBe(0o500);
    } finally { vi.mocked(fs.rm).mockImplementation(actual.rm); await fs.chmod(path, 0o700); f.maintenance.stop(); }
  });

  it('keeps expired logs the person protected and still removes the others', async () => {
    const f = await fixture();
    // Storage saves the resolved folder, so a logs folder moved to another disk is saved under its target.
    const [toolLogs, movedLogs] = storageLogRoots(f.home).slice(1);
    const moved = join(f.home, 'moved-logs'); await fs.mkdir(moved);
    await fs.symlink(moved, movedLogs, process.platform === 'win32' ? 'junction' : 'dir');
    const protectedFolder = join(toolLogs, 'keep');
    const kept = [await f.writeLog('expired.log', 40, protectedFolder), await f.writeLog('expired.log', 40, join(protectedFolder, 'nested')),
      await f.writeLog('expired.log', 40, moved), await f.writeLog('chosen.log', 40)];
    const removed = [await f.writeLog('expired.log', 40, toolLogs), await f.writeLog('expired.log', 40, `${protectedFolder}-not`),
      await f.writeLog('expired.log', 40)];
    await f.setPolicy({ protectedFolders: [protectedFolder, moved, kept[3]].map(path => ({ path, addedAt: Date.now() })) });
    await f.maintenance.start();
    for (const path of removed) await expect(fs.lstat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    for (const path of kept) await expect(fs.lstat(path)).resolves.toBeDefined();
    expect(f.errors).toEqual([]); f.maintenance.stop();
  });

  it('runs cheap startup cleanup while busy, across Accounts, and emits one housekeeping line without a rail signal', async () => {
    const f = await fixture();
    const current = await f.writeLog('current.log', 40);
    const old = await f.writeLog('old.log', 40);
    const crashLog = await f.writeLog('2020-pid-999993.log', 40);
    await fs.mkdir(join(f.logDir, 'session-exit')); await fs.writeFile(join(f.logDir, 'session-exit', 'crash.json'), JSON.stringify({ pid: 999993, code: 1, observedAt: Date.now() }));
    for (const root of storageLogRoots(f.home).slice(1)) await f.writeLog('old.log', 40, root);
    const movedAt = Date.now() - 8 * day; vi.setSystemTime(movedAt);
    for (const accountId of ['alice', 'bob']) {
      const path = join(f.home, `${accountId}-cache`); await fs.mkdir(path); await fs.writeFile(join(path, 'bytes'), Buffer.alloc(4096, 9));
      await (await f.store.prepare({ path, title: 'Cache', batchId: accountId, size, movedBy: { accountId, kind: 'person' } })).commit();
    }
    vi.setSystemTime(movedAt + 8 * day);
    expect((await f.store.empty({}, { actorAccountId: 'mallory', custodianAccountId: 'custodian' })).outcomes.every(row => row.status === 'refused')).toBe(true);
    await f.maintenance.start();
    expect(await f.store.list()).toEqual([]); await expect(fs.lstat(old)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(current)).toHaveLength(4096); expect(await fs.readFile(crashLog)).toHaveLength(4096);
    const housekeeping = (await f.activityLog.list({ range: 'today' })).entries.filter(row => row.kind === 'housekeeping');
    expect(housekeeping).toHaveLength(1); expect(housekeeping[0]).toMatchObject({ subject: { logs: storageLogRoots(f.home).length, trashEntries: 2 }, freedBytes: expect.any(Number) });
    expect(housekeeping[0].freedBytes).toBeGreaterThan(0); expect(f.automatic).toEqual([]);
    await f.maintenance.requestPass(); expect((await f.activityLog.list({ range: 'today' })).entries.filter(row => row.kind === 'housekeeping')).toHaveLength(1);
    expect(f.errors).toEqual([]); f.maintenance.stop(); expect(vi.getTimerCount()).toBe(0);
  });

  it('rearms Trash when its deadline crosses during reconciliation without a change edge', async () => {
    const f = await fixture();
    await f.setPolicy({ trashEmptyAfterDays: 1, logRetentionDays: null });
    const path = join(f.home, 'crossing-deadline');
    await fs.writeFile(path, 'disposable test file');
    const entry = await (await f.store.prepare({ path, title: 'Crossing deadline', batchId: 'maintenance', size,
      movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
    vi.setSystemTime(entry.movedAt + day - 1);
    const entered = createDeferred<void>();
    const resume = createDeferred<void>();
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const readDir = vi.mocked(fs.readdir);
    const implementation = readDir.getMockImplementation() ?? actual.readdir;
    readDir.mockImplementation(async (...args) => {
      if (args[0] === join(f.home, 'trash')) {
        entered.resolve();
        await resume.promise;
      }
      return implementation(...args);
    });
    try {
      const starting = f.maintenance.start();
      await entered.promise;
      vi.setSystemTime(entry.movedAt + day);
      resume.resolve();
      await starting;
      expect(vi.getTimerCount()).toBe(1);
      const emptied = createDeferred<void>();
      const release = f.store.subscribe(() => emptied.resolve());
      try {
        await vi.advanceTimersByTimeAsync(1);
        await emptied.promise;
        expect(await f.store.list()).toEqual([]);
      } finally { release(); }
    } finally { readDir.mockImplementation(implementation); f.maintenance.stop(); }
  });

  it('sets the requested weekly scan time on the selected date across spring-forward', async () => {
    vi.stubEnv('TZ', 'Europe/Amsterdam');
    try {
      const springSunday = Date.parse('2026-03-29T00:00:00Z');
      expect(new Date(springSunday).getTimezoneOffset()).toBe(-60);
      expect(new Date(springSunday + day).getTimezoneOffset()).toBe(-120);
      for (const { now, weekday, due } of [
        { now: springSunday, weekday: 1, due: '2026-03-30T00:30:00Z' },
        { now: springSunday + 3 * 3_600_000, weekday: 0, due: '2026-04-05T00:30:00Z' },
      ]) {
        vi.setSystemTime(now);
        const f = await fixture();
        await f.setPolicy({ logRetentionDays: null, wholeDiskEnabled: true,
          scheduledScan: { weekday, time: '02:30', onlyOnPower: true } });
        const delays: (number | undefined)[] = [];
        clockBoundary.onArm = delay => delays.push(delay);
        try {
          await f.maintenance.start();
          expect.soft(delays).toEqual([Date.parse(due) - now]);
        } finally { clockBoundary.onArm = undefined; f.maintenance.stop(); }
      }
    } finally { vi.unstubAllEnvs(); }
  });

  it('rearms existing Never Trash on a policy edge, then empties at the new deadline', async () => {
    const f = await fixture(); await f.setPolicy({ trashEmptyAfterDays: null, logRetentionDays: null });
    const path = join(f.home, 'retained'); await fs.mkdir(path); await fs.writeFile(join(path, 'bytes'), 'retained');
    const entry = await (await f.store.prepare({ path, title: 'Retained', batchId: 'never', size, movedBy: { accountId: 'other', kind: 'person' } })).commit();
    await f.maintenance.start(); expect(vi.getTimerCount()).toBe(0);
    await f.setPolicy({ trashEmptyAfterDays: 1 }); await f.maintenance.requestPass();
    expect((await f.store.read(entry.entryId))?.emptiesAt).toBe(entry.movedAt + day); expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(day); await f.maintenance.requestPass(); expect(await f.store.list()).toEqual([]);
    f.maintenance.stop();
  });

  it('holds a due scan for idle and on-power edges without polling or delaying cheap file expiry', async () => {
    const f = await fixture(); const at = new Date(Date.now() + 60_000);
    await f.setPolicy({ wholeDiskEnabled: true, scheduledScan: { weekday: at.getDay(), time: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`, onlyOnPower: true }, logRetentionDays: 1 });
    const path = await f.writeLog('due.log', 1 - 60_000 / day);
    await f.maintenance.start(); expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000); await f.maintenance.requestPass();
    await expect(fs.lstat(path)).rejects.toMatchObject({ code: 'ENOENT' }); expect(f.scans).toBe(0); expect(vi.getTimerCount()).toBe(0);
    f.setIdlePower(true, false); await f.maintenance.requestPass(); expect(f.scans).toBe(0);
    f.setIdlePower(true, true); await f.maintenance.requestPass(); expect(f.scans).toBe(1); expect(vi.getTimerCount()).toBe(1);
    f.maintenance.stop();
  });

  it('steps platform-long delays without running a periodic pass', async () => {
    const f = await fixture(); const path = await f.writeLog('future.log', 0); await f.maintenance.start();
    expect(vi.getTimerCount()).toBe(1); await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(vi.getTimerCount()).toBe(1); expect(await fs.readFile(path)).toHaveLength(4096);
    expect((await f.activityLog.list({ range: '30d' })).entries).toEqual([]);
    await vi.advanceTimersByTimeAsync(30 * day - 2_147_483_647); await f.maintenance.requestPass();
    await expect(fs.lstat(path)).rejects.toMatchObject({ code: 'ENOENT' }); f.maintenance.stop();
  });

  it('does not admit a scheduled effect when stopped during the fresh asynchronous activity decision', async () => {
    const entered = createDeferred<void>(); const idle = createDeferred<boolean>();
    const f = await fixture(false, () => { entered.resolve(); return idle.promise; });
    const at = new Date(Date.now()); f.setIdlePower(true, true);
    await f.setPolicy({ logRetentionDays: null, wholeDiskEnabled: true, scheduledScan: { weekday: at.getDay(),
      time: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`, onlyOnPower: true } });
    const starting = f.maintenance.start(); await entered.promise;
    f.maintenance.stop(); idle.resolve(true); await starting;
    expect(f.scans).toBe(0); expect(vi.getTimerCount()).toBe(0);
  });

  it('records already-deleted log bytes after stop without deleting the next file or admitting a scan', async () => {
    const f = await fixture(); const first = await f.writeLog('z-first.log', 40); const second = await f.writeLog('a-second.log', 40);
    const at = new Date(Date.now()); f.setIdlePower(true, true);
    await f.setPolicy({ wholeDiskEnabled: true, scheduledScan: { weekday: at.getDay(),
      time: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`, onlyOnPower: true } });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fs.rm).mockImplementation(async (path, options) => {
      await actual.rm(path, options);
      if (path === first) f.maintenance.stop();
    });
    try {
      await f.maintenance.start();
      await expect(fs.lstat(first)).rejects.toMatchObject({ code: 'ENOENT' }); expect(await fs.readFile(second)).toHaveLength(4096);
      const rows = (await f.activityLog.list({ range: 'today' })).entries.filter(row => row.kind === 'housekeeping');
      expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ subject: { logs: 1, recordings: 0, trashEntries: 0 } });
      expect(rows[0].freedBytes).toBeGreaterThan(0); expect(f.scans).toBe(0); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.mocked(fs.rm).mockImplementation(actual.rm); f.maintenance.stop(); }
  });

  it('rearms from a new actual recording expiry and reports actual freed allocated bytes', async () => {
    const f = await fixture(true); await f.setPolicy({ logRetentionDays: null, trashEmptyAfterDays: null });
    await f.maintenance.start(); expect(vi.getTimerCount()).toBe(0);
    const path = await f.writeRecording(Date.now() + 60_000); await f.maintenance.requestPass();
    expect(vi.getTimerCount()).toBe(1); expect(await fs.readFile(path)).toHaveLength(4104);
    await vi.advanceTimersByTimeAsync(60_000); await f.maintenance.requestPass();
    await expect(fs.lstat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    const line = (await f.activityLog.list({ range: 'today' })).entries.find(row => row.kind === 'housekeeping');
    expect(line).toMatchObject({ subject: { recordings: 1 } }); expect(line?.freedBytes).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0); expect(f.errors).toEqual([]); f.maintenance.stop();
  });

  it('expires eligible files and reports unavailable accounting when disk measurement fails', async () => {
    const f = await fixture(true);
    const now = Date.now();
    const moveToTrash = async (name: string) => {
      const path = join(f.home, name);
      await fs.writeFile(path, 'retained until due');
      return (await f.store.prepare({ path, title: name, batchId: name, size,
        movedBy: { accountId: 'custodian', kind: 'person' } })).commit();
    };
    vi.setSystemTime(now - 8 * day);
    const oldTrash = await moveToTrash('old');
    vi.setSystemTime(now);
    const freshTrash = await moveToTrash('fresh');
    const oldLog = await f.writeLog('expired.log', 40);
    const currentLog = await f.writeLog('current.log', 40);
    const freshLog = await f.writeLog('fresh.log', 1);
    const recording = await f.writeRecording(now - 1);
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const spawn = vi.mocked(childProcess.spawn);
    spawn.mockImplementation(((...args: unknown[]) => {
      if (Array.isArray(args[1]) && args[1][0] === 'disk-measure') throw new Error('test disk measurement unavailable');
      return Reflect.apply(actual.spawn, undefined, args);
    }) as typeof childProcess.spawn);
    try {
      await f.maintenance.start();
      expect(await f.store.list()).toMatchObject([{ entryId: freshTrash.entryId }]);
      expect(await f.activityLog.read(`${oldTrash.entryId}-trash_emptied`)).toMatchObject({ outcome: 'done' });
      for (const path of [oldLog, recording]) await expect(fs.lstat(path)).rejects.toMatchObject({ code: 'ENOENT' });
      for (const path of [currentLog, freshLog]) await expect(fs.lstat(path)).resolves.toBeDefined();
      const line = (await f.activityLog.list({ range: 'today' })).entries.find(row => row.kind === 'housekeeping');
      expect(line).toMatchObject({ subject: { logs: 1, recordings: 1, trashEntries: 1 }, freedBytes: 0 });
      expect(f.errors).toHaveLength(3);
    } finally { spawn.mockImplementation(actual.spawn); f.maintenance.stop(); }
  });

  it('recovers the pass queue after the actual Activity file boundary rejects an append', async () => {
    const f = await fixture(); await f.writeLog('first.log', 40);
    const activity = join(f.home, 'machine-guard'); await fs.rename(activity, `${activity}-saved`); await fs.writeFile(activity, 'blocked');
    await expect(f.maintenance.start()).rejects.toThrow();
    await fs.unlink(activity); await fs.rename(`${activity}-saved`, activity);
    const second = await f.writeLog('second.log', 40);
    await expect(f.maintenance.requestPass()).resolves.toBeUndefined();
    await expect(fs.lstat(second)).rejects.toMatchObject({ code: 'ENOENT' }); f.maintenance.stop();
  });

  it('does not lose a policy edge during the awaited real Trash reconciliation', async () => {
    const f = await fixture(); await f.writeLog('old.log', 40); const future = await f.writeLog('young.log', 2);
    const path = join(f.home, 'pending-receipt'); await fs.mkdir(path); await fs.writeFile(join(path, 'bytes'), 'retained');
    const prepared = await f.store.prepare({ path, title: 'Pending receipt', batchId: 'recovery', size,
      movedBy: { accountId: 'custodian', kind: 'person' } });
    // Fail the real Activity filesystem boundary after retirement commits, so
    // reconciliation has a genuine receipt change to publish during its pass.
    const activity = join(f.home, 'machine-guard'); await fs.rename(activity, `${activity}-saved`); await fs.writeFile(activity, 'blocked');
    await expect(prepared.commit()).resolves.toMatchObject({ entryId: prepared.entry.entryId, reason: { code: 'operation_failed' } });
    await fs.unlink(activity); await fs.rename(`${activity}-saved`, activity);
    let changed = false;
    const release = f.store.subscribe(() => {
      if (!changed) { changed = true; f.setPolicy({ logRetentionDays: 1 }); }
    });
    await f.maintenance.start(); release();
    await expect(fs.lstat(future)).rejects.toMatchObject({ code: 'ENOENT' }); f.maintenance.stop();
  });
});
