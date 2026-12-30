import { emptyVitalsHistoryStore as historyStore } from '@/daemon/vitals/history/emptyVitalsHistoryStore.testkit';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProcessCensusInput, ProcessCensusSnapshot } from '@/processes/census/processCensus';
import { resolveProcessOwnerRequester } from '../ownership/resolveProcessOwnerRequester';
import { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import { createLeftBehindPass } from '../leftBehind/leftBehindPass';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMachineProcessesView } from './createMachineProcessesView';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServiceInventoryRoutes } from '@/daemon/local/services/inventory/routes';
import { MACHINE_WATCH_WINDOW_MS } from '@happier-dev/protocol/rpc/machineWatchWindow';
import { MachineProcessesCheckResultV1Schema, MachineProcessesGetResultV1Schema, MachineProcessesWatchResultV1Schema, type MachineProcessesWatchResultV1, MachineProcessesScopedWatchResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { spawnSupervisedPluginProcess } from '@/plugins/runtime/exec/processSupervisor';
import { spawn } from 'node:child_process';
import { createManagedChildProcess } from '@/subprocess/supervision/managedChildProcess';
import { once } from 'node:events';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { writeDaemonState, clearDaemonStateForTestTeardown } from '@/persistence';
import { configuration } from '@/configuration';
import { createTerminalProcessRegistry } from '@/daemon/local/services/inventory/terminalRegistry';
import { listHappierProcessRoots } from '../roots/listHappierProcessRoots';
import { formatProcessOwnerTag, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { invalidateProcessLaunchDiscovery, PROCESS_LAUNCH_NOTIFICATION_PATH, ProcessLaunchNotificationResultSchema } from '@/processes/launchNotification';
import { createProcessCustodySamplingInvoker } from '@/subprocess/supervision/processCustody';
import { decodeHelperCensus } from '@/processes/census/decodeHelperCensus';
import { createGuardLeftBehindFixture, guardLeftBehindOwner } from '../../guard/actuators/leftBehind.testkit';
import type { RpcHandlerContext, RpcHandlerMap } from '@/api/rpc/types';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { registerDaemonProcessesRpcHandlers } from '@/rpc/handlers/daemonProcesses';
import { createSessionProcessSummaryAgentFixture } from './sessionProcessSummaryAgent.testkit';

// Native census and vitals I/O are system boundaries; the sampler and every domain owner are real.
const boundary = vi.hoisted(() => ({ read: vi.fn<(input: ProcessCensusInput) => Promise<ProcessCensusSnapshot>>() }));
vi.mock('@/processes/census/processCensus', async importOriginal => ({
    ...await importOriginal<typeof import('@/processes/census/processCensus')>(), readProcessCensus: boundary.read,
}));
afterEach(() => { vi.useRealTimers(); boundary.read.mockReset(); });

it('preserves the sole Processes viewer sampling cadence across reply re-arms', async () => {
    vi.useFakeTimers();
    const openedAt = 1_000;
    vi.setSystemTime(openedAt);
    const intervalMs = 2_000;
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing', intervalMs } });
    const starts: number[] = [];
    boundary.read.mockImplementation(async ({ pids }) => ({
        status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [{ pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' },
            name: 'daemon', memory: { bytes: pids ? 20 + starts.length : 20, kind: 'rss' }, cpuTimeUs: null }],
    }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => policy, historyStore, monotonicMs: () => Date.now(), readers: {
        async read(input) {
            starts.push(input.sampledAt);
            return { state: 'reporting', host: { logicalCores: 2, memoryTotalBytes: 2_000, bootedAt: 0 },
                sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs,
                    cpu: { reported: false, reason: 'unavailable' }, memory: { reported: false, reason: 'unavailable' },
                    disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
                minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null } };
        },
    } });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'owner' }) });
    const requester = { accountId: 'owner', custodianAccountId: 'owner' };
    const request = { machineId: 'machine', scope: 'happier' as const, view: 'tree' as const };
    const cancellation = new AbortController();
    let pending: Promise<void> | undefined;
    const readings: (number | null | undefined)[] = [];
    try {
        await sampler.start();
        const initial = await view.watch(request, requester);
        if (!initial.changed) throw new Error('Expected the discovery snapshot before parking');
        // The discovery reply must precede the first parked observation in wall time.
        await vi.advanceTimersByTimeAsync(1);
        const firstParkAt = Date.now();
        let since = initial.answer.capturedAtMs;
        let settled = true;
        const arm = () => {
            settled = false;
            pending = view.watch({ ...request, since }, requester, cancellation.signal).then(reply => {
                if (!reply.changed) return;
                since = reply.answer.capturedAtMs;
                readings.push(reply.answer.owners[0]?.members[0]?.memoryBytes ?? undefined);
                settled = true;
            });
        };
        for (let attempt = 0; attempt < 5; attempt++) {
            if (settled) arm();
            await vi.advanceTimersByTimeAsync(20);
        }
        expect(starts).toEqual([firstParkAt]);
        expect(readings).toEqual([21]);
        if (settled) arm();
        await vi.advanceTimersByTimeAsync(intervalMs - 100);
        expect(starts).toEqual([firstParkAt, firstParkAt + intervalMs]);
        expect(readings).toEqual([21, 22]);
        arm();
        cancellation.abort();
        await pending;
        await vi.advanceTimersByTimeAsync(intervalMs * 2);
        expect(starts).toHaveLength(2);
    } finally {
        cancellation.abort();
        await pending;
        view.dispose();
        pass.dispose();
        await sampler.stop();
    }
});

it.each(['off', 'unavailable'] as const)('publishes external exits and starts on broad re-arm with vitals %s', async mode => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    let externalPids = [42];
    const nativeRead = async ({ pids }: ProcessCensusInput): Promise<ProcessCensusSnapshot> => ({
        status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [100, ...externalPids].filter(pid => !pids || pids.includes(pid)).map(pid => ({
            pid, ppid: 1, start: { startTimeMs: pid }, principal: { kind: 'uid', value: '1000' },
            name: pid === 100 ? 'daemon' : 'external', memory: { bytes: pid, kind: 'rss' }, cpuTimeUs: null,
        })),
    });
    boundary.read.mockImplementation(nativeRead);
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({
        readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: mode === 'off' ? 'off' : 'while_viewing' } }),
        historyStore, readers: { read: async () => ({ state: 'unavailable', reason: 'reader_failed' }) },
    });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => true, requesterForOwner: () => ({ accountId: 'owner' }) });
    const requester = { accountId: 'owner', custodianAccountId: 'owner' };
    const request = { machineId: 'machine', scope: 'all' as const, view: 'tree' as const };
    const pidsIn = (result: MachineProcessesWatchResultV1) =>
        result.changed ? result.answer.notHappier?.flatMap(group => group.members.map(member => member.pid)) : undefined;
    const rearm = async (since: number) => {
        await vi.advanceTimersByTimeAsync(Math.max(0, since + MACHINE_WATCH_WINDOW_MS - Date.now()));
        const cancellation = new AbortController();
        const pending = view.watch({ ...request, since }, requester, cancellation.signal);
        await vi.advanceTimersByTimeAsync(0);
        cancellation.abort();
        return await pending;
    };
    try {
        await sampler.start();
        const initial = await view.watch(request, requester);
        expect(pidsIn(initial)).toEqual([42]);
        if (!initial.changed) throw new Error('Expected the discovery snapshot');
        if (mode === 'unavailable') {
            const cancellation = new AbortController();
            const parked = view.watch({ ...request, since: initial.answer.capturedAtMs }, requester, cancellation.signal);
            await vi.advanceTimersByTimeAsync(0);
            await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
            cancellation.abort();
            expect(await parked).toEqual({ changed: false });
            expect(sampler.state()).toMatchObject({ state: 'unavailable' });
        }
        externalPids = [];
        const afterExit = await rearm(initial.answer.capturedAtMs);
        expect(pidsIn(afterExit)).toEqual([]);
        if (!afterExit.changed) throw new Error('Expected the external exit');
        externalPids = [43];
        const afterStart = await rearm(afterExit.answer.capturedAtMs);
        expect(pidsIn(afterStart)).toEqual([43]);
        expect(boundary.read.mock.calls.filter(([input]) => !input.pids)).toHaveLength(3);
        if (mode === 'unavailable' && afterStart.changed) {
            expect(await rearm(afterStart.answer.capturedAtMs)).toEqual({ changed: false });
        }
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});

it('keeps the previous process answer parked through repeated unavailable metric reads', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing' } });
    const intervalMs = policy.monitoring.intervalMs;
    let metricsAvailable = false;
    let metricReads = 0;
    boundary.read.mockImplementation(async ({ pids }) => {
        if (pids) {
            metricReads++;
            if (!metricsAvailable) return { status: 'unavailable', reason: 'read_failed' };
        }
        return { status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [{ pid: 100, ppid: 1,
            start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' }, name: 'daemon',
            memory: { bytes: pids ? 30 : 20, kind: 'rss' }, cpuTimeUs: null }] };
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => policy, readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore, monotonicMs: () => Date.now() });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'owner' }) });
    const requester = { accountId: 'owner', custodianAccountId: 'owner' };
    const request = { machineId: 'machine', scope: 'happier' as const, view: 'tree' as const };
    const cancellation = new AbortController();
    let watch: Promise<void> | undefined;
    try {
        await sampler.start();
        const initial = await view.watch(request, requester);
        expect(initial.changed && initial.answer.owners[0].members[0].memoryBytes).toBe(20);
        const answers: Extract<MachineProcessesWatchResultV1, { changed: true }>[] = [];
        watch = (async () => {
            let since = initial.changed ? initial.answer.capturedAtMs : 0;
            // Re-arm at the cursor the mounted client holds. Stop after two replies
            // so a regression reports duplicate traffic without spinning the test.
            while (answers.length < 2) {
                const reply = await view.watch({ ...request, since }, requester, cancellation.signal);
                if (!reply.changed) return;
                answers.push(reply);
                since = reply.answer.capturedAtMs;
            }
        })();
        await vi.advanceTimersByTimeAsync(intervalMs * 2);
        expect(answers).toHaveLength(0);
        expect(metricReads).toBe(3);

        metricsAvailable = true;
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect(answers).toHaveLength(1);
        expect(answers[0].answer.owners[0].members[0].memoryBytes).toBe(30);
    } finally {
        cancellation.abort(); await watch;
        view.dispose(); pass.dispose(); await sampler.stop();
    }
});

it('checks left-behind display facts from the authorized row without disclosing foreign or reused identities', async () => {
    const native = createGuardLeftBehindFixture();
    const pass = createLeftBehindPass({ processOwnershipRuntime: native.ownership });
    const sampler = createMachineVitalsSampler({ readers: { read: async () => { throw new Error('No vitals demand'); } },
        historyStore });
    const view = createMachineProcessesView({ processOwnershipRuntime: native.ownership, leftBehind: pass,
        machineVitals: sampler, platform: 'darwin', selfPid: process.pid,
        allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'owner' }) });
    try {
        await pass.firstPass();
        native.advance(60_000);
        await pass.readConfirmed();
        const refs = pass.confirmed().map(item => item.ref);
        expect(refs).toHaveLength(2);
        const result = await view.check({ machineId: 'machine', refs }, { accountId: 'owner', custodianAccountId: 'owner' });
        expect(MachineProcessesCheckResultV1Schema.parse(result).checks).toMatchObject(refs.map(ref => ({ ref,
            present: true, identityEqual: true, level: 'left_behind', owner: guardLeftBehindOwner,
            row: { ref, name: 'watcher', command: 'watcher', level: 'left_behind' } })));
        expect(MachineProcessesGetResultV1Schema.parse(await view.get({ machineId: 'machine', ref: refs[0]! },
            { accountId: 'owner', custodianAccountId: 'owner' })).row).toMatchObject({ name: 'watcher', command: 'watcher' });
        // The kill confirmation shows why it's this owner's from the check itself.
        const single = MachineProcessesCheckResultV1Schema.parse(await view.check({ machineId: 'machine', refs: [refs[0]!] },
            { accountId: 'owner', custodianAccountId: 'owner' })).checks[0]!;
        expect(single.row).toMatchObject({ evidence: expect.arrayContaining([expect.objectContaining({ state: 'met' })]) });
        expect((await view.check({ machineId: 'machine', refs }, { accountId: 'foreign', custodianAccountId: 'owner' })).checks)
            .toEqual(refs.map(ref => ({ ref, present: false, identityEqual: false })));
        const child = native.rows.get(300)!;
        native.rows.set(300, { ...child, start: { startTimeMs: child.start.startTimeMs + 1 } });
        expect((await view.check({ machineId: 'machine', refs: [refs[0]!] }, { accountId: 'owner', custodianAccountId: 'owner' })).checks[0])
            .not.toHaveProperty('row');
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});
it('does not let an older metrics read erase newly discovered ownership', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const row = (pid: number) => ({ pid, ppid: pid === 100 ? 1 : 100, start: { startTimeMs: pid === 100 ? 100 : 1000 + pid },
        principal: { kind: 'uid' as const, value: '1000' }, name: 'fixture', memory: { bytes: 20, kind: 'rss' as const }, cpuTimeUs: null });
    let discovered = false;
    let releaseMetrics: (() => void) | undefined;
    boundary.read.mockImplementation(async input => {
        if (input.pids) {
            await new Promise<void>(resolve => { releaseMetrics = resolve; });
            // The older observation positively retires the original child.
            return { status: 'ok', capturedAtMs: 3000, logicalCpus: 2, rows: [row(100)] };
        }
        return { status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [row(100), row(discovered ? 21 : 20)] };
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore, monotonicMs: () => Date.now() });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const request = { machineId: 'm', scope: 'happier' as const, view: 'tree' as const };
    const cancellation = new AbortController();
    await sampler.start();
    const initial = await view.watch(request, requester);
    const parked = view.watch({ ...request, since: initial.changed ? initial.answer.capturedAtMs : 0 }, requester, cancellation.signal);
    try {
        await vi.advanceTimersByTimeAsync(2000);
        expect(releaseMetrics).toBeTypeOf('function');
        discovered = true;
        const newer = await view.watch(request, requester);
        expect(newer.changed && newer.answer.owners.flatMap(owner => owner.members).map(item => item.pid)).toContain(21);
        releaseMetrics?.();
        const answer = await parked;
        expect(answer.changed && answer.answer.owners.flatMap(owner => owner.members).map(item => item.pid)).toContain(21);
    } finally {
        releaseMetrics?.(); cancellation.abort(); await parked; view.dispose(); pass.dispose(); await sampler.stop();
    }
});
it('shares one demanded Overview process stream across viewers without enumerating on metric-only samples', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    let nativeEnumerations = 0;
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc',
        censusDependencies: { platform: 'darwin', selfPid: 100, helperExecutablePath: '/fixture/helper',
            execFile: async (_file, args) => {
                if (!args.some(arg => arg.startsWith('--pids='))) nativeEnumerations++;
                return { stdout: JSON.stringify({ v: 1, capturedAtMs: Date.now(), logicalCpus: 2,
                    rows: Array.from({ length: 1001 }, (_, index) => ({ pid: 100 + index, ppid: index ? 100 : 1,
                        start: { startTimeMs: 100 + index }, principal: { kind: 'uid', value: '1000' }, name: 'fixture',
                        memory: { bytes: 20, kind: 'rss' }, cpuTimeUs: Date.now() * 100 })) }) };
            } },
        listRoots: () => [{ owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true }],
    });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore, monotonicMs: () => Date.now() });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const request = { machineId: 'm', scope: 'happier' as const, view: 'owners' as const };
    const controller = new AbortController();
    let releaseOverview: (() => void) | undefined;
    try {
        await sampler.start();
        releaseOverview = sampler.demandOverview();
        let answers = await Promise.all(Array.from({ length: 8 }, () => view.watch(request, requester)));
        expect(nativeEnumerations).toBe(1);
        for (let period = 0; period < 20; period++) {
            const pending = answers.map(answer => view.watch({ ...request,
                since: answer.changed ? answer.answer.capturedAtMs : Date.now() }, requester, controller.signal));
            await vi.advanceTimersByTimeAsync(period === 0 ? 4000 : 2000);
            answers = await Promise.all(pending);
            expect(answers.every(answer => answer.changed && answer.answer.totals.happier.processCount === 1001)).toBe(true);
            expect(answers.every(answer => answer.changed && answer.answer.history === undefined)).toBe(true);
        }
        // One discovery on open, then the approved 25 s ownership backstop.
        // Eight viewers and twenty real sample periods do not multiply discovery.
        expect(nativeEnumerations).toBe(2);
    } finally {
        controller.abort(); releaseOverview?.(); view.dispose(); pass.dispose(); await sampler.stop();
    }
});
it.each(['session', 'happier', 'all'] as const)('handles a macOS foreign UID refusal in the %s metric watch', async mode => {
    vi.useFakeTimers(); vi.setSystemTime(2000);
    const principal = { kind: 'uid' as const, value: '501' };
    const descendant = { pid: 42, ppid: 20, start: { startTimeMs: 1000, native: 'darwin-proc:42:1:400' },
        principal, name: 'tool', memory: { bytes: 100, kind: 'rss' as const }, cpuTimeUs: null };
    const metricReads: { pids: number[]; fullInventory: boolean }[] = [];
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc',
        censusDependencies: { platform: 'darwin', selfPid: 100, helperExecutablePath: '/fixture/helper',
            execFile: async (_file, args) => {
                const pids = args.find(arg => arg.startsWith('--pids='))?.slice('--pids='.length).split(',').map(Number);
                // Discovery sees the same-user child. It changes UID before libproc reads its metrics.
                const fullInventory = args.includes('--allow-inventory-fallback=true');
                if (pids) metricReads.push({ pids: [...pids].sort((a, b) => a - b), fullInventory });
                const rows = [
                    { ...descendant, pid: 100, ppid: 1, start: { startTimeMs: 100 }, name: 'daemon' },
                    { ...descendant, pid: 20, ppid: 100, start: { startTimeMs: 200 }, name: 'agent',
                        memory: { bytes: pids ? 11 : 10, kind: 'rss' } },
                    ...(!pids ? [descendant] : fullInventory ? [
                        { ...descendant, principal: { kind: 'uid', value: '0' }, memory: null },
                    ] : []),
                ];
                const partial = pids && args.includes('--scope=all') ? [{ pid: 42, missing: fullInventory
                    ? ['memory', 'cpuTimeUs'] : ['start', 'principal', 'memory', 'cpuTimeUs'] }] : [];
                return { stdout: JSON.stringify({ v: 1, capturedAtMs: Date.now(), logicalCpus: 2, rows, partial }) };
            } },
        listRoots: () => [
            { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
            { owner: { kind: 'session', sessionId: 's' }, pid: 20, start: { startTimeMs: 200 }, ownerCreatedAtMs: 200, live: true },
        ],
    });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore, monotonicMs: Date.now });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => true, requesterForOwner: () => ({ accountId: 'a' }) });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const detail = { kind: 'detail' as const, machineId: 'm', serverId: 'home', sessionId: 's' };
    const machine = { machineId: 'm', scope: mode === 'all' ? 'all' as const : 'happier' as const, view: 'tree' as const };
    const controller = new AbortController();
    try {
        await sampler.start();
        const opening = mode === 'session' ? await view.watchScoped(detail, requester) : await view.watch(machine, requester);
        if (!opening.changed) throw new Error('Expected initial custody');
        const listed = 'kind' in opening.answer
            ? opening.answer.kind === 'detail' && opening.answer.state === 'live' && opening.answer.sessionOwner?.members
            : opening.answer.owners.flatMap(owner => owner.members);
        const initialMember = listed && listed.find(row => row.pid === 42);
        expect(initialMember).toMatchObject({ name: 'tool', level: 'proven' });
        const parked = 'cursor' in opening
            ? view.watchScoped({ ...detail, cursor: opening.cursor }, requester, controller.signal)
            : view.watch({ ...machine, since: opening.answer.capturedAtMs }, requester, controller.signal);
        let updated: Awaited<typeof parked> | undefined;
        void parked.then(answer => { updated = answer; });
        await vi.advanceTimersByTimeAsync(2000);
        expect(metricReads).toEqual([{ pids: [20, 42, 100], fullInventory: mode === 'all' }]);
        if (!updated?.changed) throw new Error('Expected the partial metric observation');
        const members = 'kind' in updated.answer
            ? updated.answer.kind === 'detail' && updated.answer.state === 'live' && updated.answer.sessionOwner?.members
            : updated.answer.owners.flatMap(owner => owner.members);
        expect(members && members.find(row => row.pid === 42)).toMatchObject({
            ref: initialMember && initialMember.ref, name: 'tool', level: 'unknown',
            memoryBytes: mode === 'session' ? { state: 'missing' } : null,
        });
    } finally { controller.abort(); view.dispose(); pass.dispose(); await sampler.stop(); }
});

it('keeps finite and watched Session summaries independent of requester display names', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const members = Array.from({ length: 30 }, (_, index) => {
        const pid = 101 + index;
        return { pid, owner: { kind: 'session' as const, sessionId: `s${index}` },
            requesterWorkAttributionV1: { ...authority, accountId: `member${index}` },
            start: { startTimeMs: pid }, ownerCreatedAtMs: pid, live: true };
    });
    const principal = { kind: 'uid' as const, value: '1000' };
    boundary.read.mockImplementation(async () => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [{ pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal, name: 'daemon', memory: null, cpuTimeUs: null },
            ...members.map(({ pid, start }) => ({ pid, ppid: 100, start, principal, name: 'agent',
                memory: { bytes: pid, kind: 'rss' as const }, cpuTimeUs: null }))],
    }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true, owner: { kind: 'happier' } }, ...members,
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1,
        monitoring: { mode: 'while_viewing', intervalMs: 2000 },
    }), historyStore, readers: { read: async () => { throw new Error('Cold summary needs only its census'); } } });
    const readRequesterIdentities = vi.fn(async (accountIds: readonly string[]) => new Map(accountIds.map(accountId =>
        [accountId, { accountId, displayName: 'Member name' }])));
    const custodian = { accountId: 'custodian', custodianAccountId: 'custodian' };
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, readRequesterIdentities,
        requesterForOwner: (owner, roots) => resolveProcessOwnerRequester(owner, roots, { target: authority, custodianAccountId: custodian.accountId }),
    });
    const viewport = async (start: number) => {
        const selected = members.slice(start, start + 20);
        const sessionIds = selected.map(member => member.owner.sessionId);
        const watched = await view.watchScoped({ ...authority, kind: 'summary', sessionIds }, custodian);
        expect(watched).toMatchObject({ changed: true, answer: { kind: 'summary',
            sessions: selected.map(member => ({ sessionId: member.owner.sessionId, result: { state: 'live',
                total: { processCount: 1, memoryBytes: { state: 'known', value: member.pid } } } })),
        } });
    };
    try {
        await sampler.start();
        expect(await view.listSessionSummary({ ...authority, view: 'session-summary', sessionId: 's0' }, custodian)).toMatchObject({
            kind: 'session-summary', sessionId: 's0', result: { state: 'live',
                total: { processCount: 1, memoryBytes: { state: 'known', value: 101 } } },
        });
        expect.soft(readRequesterIdentities).not.toHaveBeenCalled();
        await viewport(0);
        await viewport(10);
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
        await viewport(10);
        expect.soft(readRequesterIdentities).not.toHaveBeenCalled();
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});
it('answers a Session in the shared process that has no process of its own, and only for its person', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const host = { pid: 101, start: { startTimeMs: 101 }, ownerCreatedAtMs: 101, live: true };
    const roots = ['mine', 'theirs', 'also-theirs'].map(sessionId => ({ ...host, hostedSession: true as const, owner: { kind: 'session' as const, sessionId },
        requesterWorkAttributionV1: { ...authority, accountId: sessionId === 'mine' ? 'owner' : 'guest' } }));
    const principal = { kind: 'uid' as const, value: '1000' };
    boundary.read.mockImplementation(async () => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [100, 101].map(pid => ({ pid, ppid: pid === 100 ? 1 : 100, start: { startTimeMs: pid }, principal, name: 'happier',
            memory: { bytes: pid, kind: 'rss' as const }, cpuTimeUs: null })) }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true, owner: { kind: 'happier' } }, ...roots ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1,
        monitoring: { mode: 'off', intervalMs: 2000 },
    }), historyStore, readers: { read: async () => { throw new Error('Monitoring Off must not sample'); } } });
    const granted = new Map([['guest', { accountId: 'guest', displayName: 'Ben' }]]);
    const readRequesterIdentities = vi.fn(async (ids: readonly string[]) =>
        new Map([...granted].filter(([id]) => ids.includes(id))));
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, readRequesterIdentities,
        requesterForOwner: (owner, source) => resolveProcessOwnerRequester(owner, source, { target: authority, custodianAccountId: 'owner' }) });
    const read = async (accountId: string, sessionId: string) => {
        const result = MachineProcessesScopedWatchResultV1Schema.parse(await view.watchScoped(
            { ...authority, kind: 'detail', sessionId }, { accountId, custodianAccountId: 'owner' }));
        if (!result.changed) throw new Error('Expected an answer');
        return result.answer;
    };
    try {
        await sampler.start();
        for (const [accountId, sessionId] of [['owner', 'mine'], ['guest', 'theirs']] as const) {
            expect.soft(await read(accountId, sessionId)).toMatchObject({ state: 'live', total: { state: 'empty' }, associatedOwners: [],
                sessionOwner: { owner: { kind: 'session', sessionId }, hostedSession: true, members: [],
                    root: { ref: expect.any(String), level: 'proven' } } });
        }
        const opened = await Promise.all(['theirs', 'also-theirs'].map(sessionId => read('owner', sessionId)));
        for (const answer of opened) {
            expect.soft(answer).toMatchObject({ state: 'live', sessionOwner: {
                hostedSession: true, members: [], requester: { accountId: 'guest', displayName: 'Ben' },
            } });
        }
        expect.soft(await read('another-guest', 'theirs')).toMatchObject({ state: 'empty' });
        expect.soft(readRequesterIdentities.mock.calls).toEqual([[['guest']]]);
        granted.clear();
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
        expect.soft(await read('owner', 'theirs')).toMatchObject({ state: 'live', sessionOwner: {
            requester: { accountId: 'guest', displayName: '' },
        } });
        expect.soft(readRequesterIdentities.mock.calls).toEqual([[['guest']], [['guest']]]);
        expect(await read('guest', 'mine')).toMatchObject({ state: 'empty' });
        expect(await read('owner', 'ended')).toMatchObject({ state: 'empty' });
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});
it('reads Machine grants once per discovery for a custodian broad watch across changed ticks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const member = { pid: 101, owner: { kind: 'session' as const, sessionId: 'member-session' },
        requesterWorkAttributionV1: { ...authority, accountId: 'member' },
        start: { startTimeMs: 101 }, ownerCreatedAtMs: 101, live: true };
    const principal = { kind: 'uid' as const, value: '1000' };
    let memberBytes = 100;
    boundary.read.mockImplementation(async ({ pids }) => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [{ pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal, name: 'daemon', memory: null, cpuTimeUs: null },
            { pid: member.pid, ppid: 100, start: member.start, principal, name: 'agent',
                memory: { bytes: memberBytes, kind: 'rss' as const }, cpuTimeUs: null }].filter(row => !pids || pids.includes(row.pid)),
    }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true, owner: { kind: 'happier' } }, member,
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore });
    // The existing Home boundary returns the complete grant list on every read.
    const readRequesterIdentities = vi.fn(async () => new Map([['member', { accountId: 'member', displayName: 'Member name' }]]));
    const custodian = { accountId: 'custodian', custodianAccountId: 'custodian' };
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, readRequesterIdentities,
        requesterForOwner: (owner, roots) => resolveProcessOwnerRequester(owner, roots, { target: authority, custodianAccountId: custodian.accountId }),
    });
    const request = { machineId: 'm', scope: 'happier' as const, view: 'tree' as const };
    try {
        await sampler.start();
        const initial = await view.watch(request, custodian);
        expect(initial.changed).toBe(true);
        expect(JSON.stringify(initial)).toContain('Member name');
        expect(readRequesterIdentities).toHaveBeenCalledTimes(1);
        for (const bytes of [200, 300]) {
            memberBytes = bytes;
            const pending = view.watch({ ...request, since: Date.now() }, custodian);
            await vi.advanceTimersByTimeAsync(2000);
            const answer = await pending;
            expect(answer.changed).toBe(true);
            expect(JSON.stringify(answer)).toContain('Member name');
        }
        expect(readRequesterIdentities).toHaveBeenCalledTimes(1);
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});
it('names a member granted between two finite reads when no watch is open', async () => {
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const member = { pid: 101, owner: { kind: 'session' as const, sessionId: 'member-session' },
        requesterWorkAttributionV1: { ...authority, accountId: 'member' },
        start: { startTimeMs: 101 }, ownerCreatedAtMs: 101, live: true };
    const principal = { kind: 'uid' as const, value: '1000' };
    boundary.read.mockImplementation(async () => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [{ pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal, name: 'daemon', memory: null, cpuTimeUs: null },
            { pid: member.pid, ppid: 100, start: member.start, principal, name: 'agent', memory: { bytes: 100, kind: 'rss' as const }, cpuTimeUs: null }],
    }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true, owner: { kind: 'happier' } }, member,
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ historyStore, readers: { read: async () => { throw new Error('A finite read must not sample'); } } });
    // Home's grant list before and after the custodian shares the Machine; the member's process already runs.
    const granted = new Map<string, { accountId: string; displayName: string }>();
    const custodian = { accountId: 'custodian', custodianAccountId: 'custodian' };
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, readRequesterIdentities: async () => new Map(granted),
        requesterForOwner: (owner, roots) => resolveProcessOwnerRequester(owner, roots, { target: authority, custodianAccountId: custodian.accountId }),
    });
    try {
        const memberWork = async () => (await view.list({ machineId: 'm' }, custodian)).owners.find(row => row.owner.kind === 'session');
        expect(await memberWork()).toMatchObject({ requester: { accountId: 'member', displayName: '' }, members: [{ pid: 101 }] });
        granted.set('member', { accountId: 'member', displayName: 'Member name' });
        expect(await memberWork()).toMatchObject({ requester: { accountId: 'member', displayName: 'Member name' }, members: [{ pid: 101 }] });
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});
it('answers a finite Session summary with no watch from its own census and monitoring mode', async () => {
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const members = [['member', 101], ['later', 102]] as const;
    const roots = members.map(([accountId, pid]) => ({ pid, owner: { kind: 'session' as const, sessionId: `${accountId}-session` },
        requesterWorkAttributionV1: { ...authority, accountId }, start: { startTimeMs: pid }, ownerCreatedAtMs: pid, live: true }));
    const principal = { kind: 'uid' as const, value: '1000' };
    boundary.read.mockImplementation(async () => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
        rows: [{ pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal, name: 'daemon', memory: null, cpuTimeUs: null },
            ...roots.map(root => ({ pid: root.pid, ppid: 100, start: root.start, principal, name: 'agent',
                memory: { bytes: root.pid, kind: 'rss' as const }, cpuTimeUs: null }))],
    }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true, owner: { kind: 'happier' } }, ...roots,
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    let monitoring: 'off' | 'while_viewing' = 'off';
    const sampler = createMachineVitalsSampler({ historyStore, readers: { read: async () => { throw new Error('A finite read must not sample'); } },
        readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: monitoring } }) });
    // Home's grant list names only the first member; the second has no access any more.
    const granted = new Map([['member', { accountId: 'member', displayName: 'Member name' }]]);
    const custodian = { accountId: 'custodian', custodianAccountId: 'custodian' };
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, readRequesterIdentities: async () => new Map(granted),
        requesterForOwner: (owner, roots) => resolveProcessOwnerRequester(owner, roots, { target: authority, custodianAccountId: custodian.accountId }),
    });
    const summary = async (sessionId: string) => (await view.listSessionSummary({ machineId: 'm', serverId: 'home', view: 'session-summary', sessionId }, custodian)).result;
    try {
        expect(await summary('member-session')).toMatchObject({ state: 'unavailable', reason: 'monitoring_off' });
        // Turning monitoring back on shows at the next read; nothing holds the earlier Off.
        monitoring = 'while_viewing';
        expect.soft(await summary('member-session')).toMatchObject({ state: 'live', total: { processCount: 1, memoryBytes: { state: 'known', value: 101 } } });
        // A person without access now still shows by their work.
        expect.soft(await summary('later-session')).toMatchObject({ state: 'live', total: { processCount: 1, memoryBytes: { state: 'known', value: 102 } } });
    } finally { view.dispose(); pass.dispose(); await sampler.stop(); }
});

it('projects no process rows while an unchanged watch parks and projects each changed row once', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const processCount = 1501;
    const snapshot = () => ({ v: 1, capturedAtMs: Date.now(), logicalCpus: 2,
        rows: Array.from({ length: processCount }, (_, index) => ({ pid: 100 + index, ppid: index ? 100 : 1,
            start: { startTimeMs: 100 + index }, principal: { kind: 'uid', value: '1000' }, name: 'fixture',
            memory: { bytes: 20, kind: 'rss' }, cpuTimeUs: null })) });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc',
        // Native helper execution is the OS boundary; keep census decoding and
        // ownership resolution real for this scale-shaped projection contract.
        censusDependencies: { platform: 'darwin', selfPid: 100, helperExecutablePath: '/fixture/helper',
            execFile: async () => ({ stdout: JSON.stringify(snapshot()), stderr: '' }) },
        listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore });
    // This fixture has one owner. A projected answer resolves that owner once
    // and a parked watch has no attribution work until it has an answer.
    let requesterReads = 0;
    const readRequesterIdentities = vi.fn(async () =>
        new Map<string, { accountId: string; displayName: string }>());
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false,
        readRequesterIdentities,
        requesterForOwner: () => { requesterReads++; return { accountId: 'a' }; } });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const request = { machineId: 'm', scope: 'happier' as const, view: 'tree' as const };
    const cancellation = new AbortController();
    let pending: Promise<MachineProcessesWatchResultV1> | undefined;
    try {
        await sampler.start();
        const initial = await view.watch(request, requester);
        expect(initial.changed && initial.answer.totals.happier.processCount).toBe(processCount);
        expect(requesterReads).toBe(1);
        requesterReads = 0;
        pending = view.watch({ ...request, since: Date.now() }, requester, cancellation.signal);
        await vi.advanceTimersByTimeAsync(0);
        expect(requesterReads).toBe(0);
        await vi.advanceTimersByTimeAsync(2000);
        const answer = await pending;
        expect(answer.changed && answer.answer.totals.happier.processCount).toBe(processCount);
        expect(requesterReads).toBe(1);
        expect(MachineProcessesWatchResultV1Schema.safeParse(answer).success).toBe(true);
        requesterReads = 0;
        pending = view.watch({ ...request, since: Date.now() }, requester, cancellation.signal);
        await vi.advanceTimersByTimeAsync(0);
        cancellation.abort();
        expect(await pending).toEqual({ changed: false });
        expect(requesterReads).toBe(0);
        expect(readRequesterIdentities).toHaveBeenCalledTimes(0);
    } finally {
        cancellation.abort(); await pending;
        view.dispose(); pass.dispose(); await sampler.stop();
    }
});
it('keeps scoped admissions and known CPU across ticks, drill-in and Back, and publishes typed read failures', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(1000);
    const intervalMs = 2000;
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const member = { ...authority, accountId: 'member' };
    const foreign = { ...authority, accountId: 'other' };
    let discoveryUnavailable = true;
    let failing = false;
    let monitoring: 'off' | 'while_viewing' = 'while_viewing';
    let monitoringChanged: (() => void) | undefined;
    let newProcess = false;
    let sessionMemory = 120;
    let sessionCpuTimeUs = 0;
    let summaryOnlyMemory = 220;
    let foreignMemory = 300;
    const selectedPids: number[][] = [];
    const uid = { kind: 'uid' as const, value: '1000' };
    boundary.read.mockImplementation(async ({ pids }) => {
        if (pids) {
            selectedPids.push([...pids].sort((a, b) => a - b));
            if (failing) return { status: 'unavailable', reason: 'helper_missing' };
        } else if (discoveryUnavailable) return { status: 'unavailable', reason: 'helper_missing' };
        const native = [[100, 1, 25], [20, 100, sessionMemory], [22, 100, summaryOnlyMemory], [31, 100, 30], [32, 100, foreignMemory],
            [33, 100, foreignMemory], [34, 100, 40], [35, 100, 50], [36, 100, 60], ...(newProcess ? [[21, 20, 10]] : [])];
        const rows = native.filter(([pid]) => !pids || pids.includes(pid)).map(([pid, ppid, bytes]) => ({
            pid, ppid, start: { startTimeMs: pid }, name: `fixture-${pid}`, principal: uid,
            memory: pid === 21 ? null : { bytes, kind: 'rss' }, cpuTimeUs: pids ? (pid === 20 ? sessionCpuTimeUs : 0) : null,
        }));
        return decodeHelperCensus(JSON.stringify({ v: 1, capturedAtMs: Date.now(), logicalCpus: 2, rows }), 100);
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true, owner: { kind: 'happier' } },
        { pid: 20, start: { startTimeMs: 20 }, ownerCreatedAtMs: 20, live: true,
            owner: { kind: 'session', sessionId: 's' }, requesterWorkAttributionV1: member },
        { pid: 22, start: { startTimeMs: 22 }, ownerCreatedAtMs: 22, live: true,
            owner: { kind: 'session', sessionId: 'summary-only' }, requesterWorkAttributionV1: member },
        { pid: 31, start: { startTimeMs: 31 }, ownerCreatedAtMs: 31, live: true,
            owner: { kind: 'terminal', terminalId: 'linked', sessionId: 's' }, requesterWorkAttributionV1: member },
        { pid: 32, start: { startTimeMs: 32 }, ownerCreatedAtMs: 32, live: true,
            owner: { kind: 'terminal', terminalId: 'foreign-terminal', sessionId: 's' }, requesterWorkAttributionV1: foreign },
        { pid: 33, start: { startTimeMs: 33 }, ownerCreatedAtMs: 33, live: true,
            owner: { kind: 'run', runId: 'foreign-run', sessionId: 's' }, requesterWorkAttributionV1: foreign },
        { pid: 34, start: { startTimeMs: 34 }, ownerCreatedAtMs: 34, live: true,
            owner: { kind: 'container', serverId: 'home', machineId: 'm', environmentId: 'env', serviceId: 'service', containerId: 'c'.repeat(64),
                composeProject: 'project', composeService: 'service' },
            requesterWorkAttributionV1: member },
        { pid: 35, start: { startTimeMs: 35 }, ownerCreatedAtMs: 35, live: true,
            owner: { kind: 'run', runId: 'linked-run', sessionId: 's' }, requesterWorkAttributionV1: member },
        { pid: 36, start: { startTimeMs: 36 }, ownerCreatedAtMs: 36, live: true,
            owner: { kind: 'service', serviceId: 'linked-service', sessionId: 's' }, requesterWorkAttributionV1: member },
    ] });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1,
        monitoring: { mode: monitoring, intervalMs } }), subscribeMonitoring(listener) {
        monitoringChanged = listener;
        return () => { monitoringChanged = undefined; };
    }, monotonicMs: Date.now, readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: true, busyPct: 0 },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore });
    const grants = vi.fn(async () => new Map([['member', { accountId: 'member', displayName: 'Display member' }]]));
    const environments = vi.fn(async () => true);
    const readCeiling = vi.fn(() => undefined);
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, readRequesterIdentities: grants, readCeiling,
        requesterForOwner: (owner, roots) => resolveProcessOwnerRequester(owner, roots, { target: authority, custodianAccountId: 'custodian' }),
    });
    const request = { kind: 'detail' as const, machineId: 'm', serverId: 'home', sessionId: 's' };
    const custodian = { accountId: 'custodian', custodianAccountId: 'custodian', canReadEnvironment: environments };
    const requester = { ...custodian, accountId: 'member' };
    const cancellation = new AbortController();
    const watch = async (viewer: typeof requester, cursor?: string, selection?: { ref: string; historySince?: number }) => {
        const result = await view.watchScoped({ ...request, cursor, process: selection }, viewer, cancellation.signal);
        if (!result.changed || result.answer.kind !== 'detail') throw new Error('Expected a new detail answer');
        expect(MachineProcessesScopedWatchResultV1Schema.safeParse(result).success).toBe(true);
        return { cursor: result.cursor, answer: result.answer };
    };
    const censuses = () => boundary.read.mock.calls.filter(([input]) => !input.pids).length;
    try {
        await sampler.start();
        const bystander = { ...custodian, accountId: 'bystander' };
        expect((await watch(bystander)).answer).toMatchObject({ state: 'unavailable', reason: 'helper_missing' });
        discoveryUnavailable = false;
        const empty = await watch(bystander);
        expect(empty.answer).toMatchObject({ state: 'empty' });
        const emptyController = new AbortController();
        const emptyPark = view.watchScoped({ ...request, cursor: empty.cursor }, bystander, emptyController.signal);
        const emptyCensuses = censuses();
        try {
            await vi.advanceTimersByTimeAsync(intervalMs * 2);
            expect(censuses()).toBe(emptyCensuses);
            expect(selectedPids).toEqual([]);
        } finally { emptyController.abort(); }
        expect(await emptyPark).toEqual({ changed: false });

        readCeiling.mockClear();
        let current = await watch(custodian);
        expect.soft(readCeiling, 'the first detail answer reads its ceiling once, after admission').toHaveBeenCalledTimes(1);
        expect(grants).toHaveBeenCalledTimes(1);
        expect(current.answer).toMatchObject({ sessionOwner: { requester: { displayName: 'Display member' },
            members: [{ pid: 20, cpuPercent: { state: 'warming' } }] } });
        const openedCensuses = censuses();
        for (const memory of [121, 122, 123]) {
            sessionMemory = memory;
            const pending = watch(custodian, current.cursor);
            await vi.advanceTimersByTimeAsync(intervalMs);
            current = await pending;
            expect(current.answer).toMatchObject({ total: { memoryBytes: { value: memory } } });
        }
        expect(grants).toHaveBeenCalledTimes(1);
        expect(environments).not.toHaveBeenCalled();
        expect(current.answer).toMatchObject({ total: { cpuPercent: { state: 'known', value: 0 } } });
        if (current.answer.state !== 'live' || !current.answer.sessionOwner) throw new Error('Expected scoped owner');
        const ref = current.answer.sessionOwner.members[0].ref;
        const drill = await watch(custodian, undefined, { ref });
        expect(drill.answer).toMatchObject({ process: { row: { ref, cpuPercent: { state: 'known', value: 0 } } } });
        const back = await watch(custodian);
        expect(back.cursor).toBe(current.cursor);
        expect(back.answer).toMatchObject({ total: { cpuPercent: { state: 'known', value: 0 } } });
        expect(censuses()).toBe(openedCensuses);

        const summaryRequest = { kind: 'summary' as const, serverId: request.serverId, machineId: request.machineId, sessionIds: ['s'] };
        const summary = await view.watchScoped(summaryRequest, custodian, cancellation.signal);
        if (!summary.changed) throw new Error('Expected the initial summary');
        const readsBeforeSummary = selectedPids.length;
        readCeiling.mockClear();
        sessionMemory = 124;
        sessionCpuTimeUs = 1_000_000;
        const summaryPark = view.watchScoped({ ...summaryRequest, cursor: summary.cursor }, custodian, cancellation.signal);
        await vi.advanceTimersByTimeAsync(intervalMs);
        const summaryAnswer = await summaryPark;
        expect(summaryAnswer).toMatchObject({ changed: true, answer: { kind: 'summary', sessions: [{ sessionId: 's', result: {
            state: 'live', total: { processCount: 1, memoryBytes: { value: 124 } },
        } }] } });
        expect.soft(selectedPids.slice(readsBeforeSummary)).toEqual([[20, 100]]);
        expect.soft(readCeiling).toHaveBeenCalledTimes(0);
        // A broad read behind the latest sample returns immediately without starting demand.
        const historyAt = async (sampledAt: number, detailToken?: string) => {
            const reply = await view.watch({ machineId: request.machineId, scope: 'happier', view: 'tree',
                since: sampledAt - 1, historySince: sampledAt - 1, detailToken }, custodian, cancellation.signal);
            if (!reply.changed) throw new Error('Expected the held sample');
            return reply.answer;
        };
        const summaryReading = summaryAnswer.changed && summaryAnswer.answer.kind === 'summary' && summaryAnswer.answer.sessions[0].result;
        if (!summaryReading || summaryReading.state !== 'live') throw new Error('Expected the held Session summary');
        expect(summaryReading.total.cpuPercent.state).toBe('known');
        if (summaryReading.total.cpuPercent.state === 'known') expect(summaryReading.total.cpuPercent.value).toBeGreaterThan(0);
        const heldAfterSummary = await historyAt(summaryReading.observedAtMs, ref);
        expect.soft(heldAfterSummary.history?.[ref], 'summary-only process appends').toEqual([]);
        expect.soft(heldAfterSummary.history?.['session:s'], 'summary-only aggregate appends').toEqual([]);

        const overlappingSummary = { ...summaryRequest, sessionIds: ['s', 'summary-only'] };
        const summaryBeforeOverlap = await view.watchScoped(overlappingSummary, custodian, cancellation.signal);
        if (!summaryBeforeOverlap.changed) throw new Error('Expected both Session summaries');
        const detailBeforeOverlap = await watch(custodian, undefined, { ref });
        const beforeOverlap = summaryReading.observedAtMs;
        const readsBeforeOverlap = selectedPids.length;
        sessionMemory = 125;
        summaryOnlyMemory = 221;
        const summaryOverlap = view.watchScoped({ ...overlappingSummary, cursor: summaryBeforeOverlap.cursor }, custodian, cancellation.signal);
        const detailOverlap = watch(custodian, detailBeforeOverlap.cursor, { ref, historySince: beforeOverlap });
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect.soft(selectedPids.slice(readsBeforeOverlap)).toEqual([[20, 22, 31, 32, 33, 35, 36, 100]]);
        expect(await summaryOverlap).toMatchObject({ answer: { sessions: expect.arrayContaining([
            { sessionId: 's', result: expect.objectContaining({ total: expect.objectContaining({
                cpuPercent: expect.objectContaining({ state: 'known', value: 0 }), memoryBytes: expect.objectContaining({ value: 125 }),
            }) }) },
            { sessionId: 'summary-only', result: expect.objectContaining({ total: expect.objectContaining({
                memoryBytes: expect.objectContaining({ value: 221 }),
            }) }) },
        ]) } });
        const detailReading = (await detailOverlap).answer;
        if (detailReading.state !== 'live') throw new Error('Expected the overlapping detail');
        const overlapAt = detailReading.observedAtMs;
        const overlapPoint = { capturedAtMs: overlapAt, memoryBytes: 125, cpuPercent: 0 };
        expect(detailReading).toMatchObject({ process: { history: [overlapPoint] } });
        const heldAfterOverlap = await historyAt(overlapAt);
        expect(heldAfterOverlap.history?.['session:s']).toEqual([overlapPoint]);
        expect.soft(heldAfterOverlap.history?.['session:summary-only'], 'aggregate appends outside overlapping detail').toBeUndefined();
        const summaryOnlyOwner = heldAfterOverlap.owners.find(owner => owner.rowId === 'session:summary-only');
        if (!summaryOnlyOwner?.root) throw new Error('Expected the summary-only Session root');
        expect.soft((await historyAt(overlapAt, summaryOnlyOwner.root.ref)).history?.[summaryOnlyOwner.root.ref],
            'process appends outside overlapping detail').toBeUndefined();
        const detailArm = await watch(custodian);
        readCeiling.mockClear();
        const samplesBeforeArm = selectedPids.length;
        const armController = new AbortController();
        const armed = view.watchScoped({ ...request, cursor: detailArm.cursor }, custodian, armController.signal);
        try {
            await vi.advanceTimersByTimeAsync(0);
            // The held answer is projected once, with up to one more per new metrics publication.
            expect.soft(readCeiling.mock.calls.length).toBeGreaterThanOrEqual(1);
            expect.soft(readCeiling.mock.calls.length).toBeLessThanOrEqual(1 + selectedPids.length - samplesBeforeArm);
        } finally { armController.abort(); }
        expect(await armed).toEqual({ changed: false });

        const beforeFailure = await watch(custodian);
        failing = true;
        const failure = watch(custodian, beforeFailure.cursor);
        await vi.advanceTimersByTimeAsync(intervalMs);
        const unavailable = await failure;
        expect(unavailable.answer).toEqual({ kind: 'detail', sessionId: 's', platform: 'darwin', evidenceModel: 'tree_and_marker',
            state: 'unavailable', reason: 'helper_missing' });
        failing = false; sessionMemory = 333;
        const recovery = watch(custodian, unavailable.cursor);
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect((await recovery).answer).toMatchObject({ total: { memoryBytes: { value: 333 } } });

        current = await watch(requester);
        expect(current.answer).toMatchObject({ total: { processCount: 1, memoryBytes: { value: 333 } },
            sessionOwner: { members: [{ pid: 20 }] }, associatedOwners: expect.arrayContaining([
                expect.objectContaining({ owner: { kind: 'terminal', terminalId: 'linked', sessionId: 's' }, members: [expect.objectContaining({ pid: 31 })] }),
                expect.objectContaining({ owner: { kind: 'run', runId: 'linked-run', sessionId: 's' }, members: [expect.objectContaining({ pid: 35 })] }),
                expect.objectContaining({ owner: { kind: 'service', serviceId: 'linked-service', sessionId: 's' }, members: [expect.objectContaining({ pid: 36 })] }),
            ]) });
        if (current.answer.state !== 'live') throw new Error('Expected the member’s scoped answer');
        expect(current.answer.associatedOwners).toHaveLength(3);
        expect(JSON.stringify(current.answer)).not.toContain('foreign');
        // Opening linked work answers with that process, while the Session keeps its own total.
        const linked = current.answer.associatedOwners.find(({ owner }) => owner.kind === 'terminal');
        if (!linked?.root) throw new Error('Expected the linked Terminal to name its root process');
        const openedLinked = await watch(requester, undefined, { ref: linked.root.ref });
        expect(openedLinked.answer).toMatchObject({ state: 'live', total: { processCount: 1 }, process: { row: { pid: 31, ref: linked.root.ref } } });
        const firstMemberRead = selectedPids.length;
        const baseline = watch(requester, current.cursor);
        await vi.advanceTimersByTimeAsync(intervalMs);
        current = await baseline;
        expect(selectedPids.slice(firstMemberRead)).toEqual([[20, 31, 35, 36, 100]]);
        const privatePark = view.watchScoped({ ...request, cursor: current.cursor }, requester, cancellation.signal);
        let published = false;
        void privatePark.then(value => { published = value.changed; });
        // Let the re-arm settle first, then compare full steady intervals.
        await vi.advanceTimersByTimeAsync(0);
        const readsBeforeChange = selectedPids.length;
        foreignMemory = 900;
        await vi.advanceTimersByTimeAsync(intervalMs * 2);
        expect(selectedPids.slice(readsBeforeChange)).toEqual([[20, 31, 35, 36, 100], [20, 31, 35, 36, 100]]);
        expect(published).toBe(false);
        newProcess = true;
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
        expect(censuses()).toBe(openedCensuses + 1);
        expect(published).toBe(true);
        const discovered = await privatePark;
        expect(discovered).toMatchObject({ answer: { total: { processCount: 2 }, sessionOwner: { members: [
            { pid: 20, cpuPercent: { state: 'known', value: 0 } }, { pid: 21, cpuPercent: { state: 'warming' } },
        ] } } });
        if (!discovered.changed || discovered.answer.kind !== 'detail' || discovered.answer.state !== 'live') {
            throw new Error('Expected the refreshed Session detail');
        }
        // Keep the native observation unchanged while the Action and the pane read it.
        expect(discovered.answer.total).toEqual({ state: 'measured', processCount: 2,
            cpuPercent: { state: 'known', value: 0, warmingCount: 1, missingCount: 0 },
            memoryBytes: { state: 'known', value: 333, missingCount: 1 } });
        expect(discovered.answer.associatedOwners).toHaveLength(3);
        const handlers: RpcHandlerMap = new Map();
        registerDaemonProcessesRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
            view, target: () => ({ ...authority, custodianAccountId: 'custodian' }),
        });
        const list = handlers.get('machines.processes.list');
        if (!list) throw new Error('Missing Processes list receiver');
        const input = { machineId: 'm', serverId: 'home', sessionId: 's', view: 'session-summary' };
        const machineAdmission = { machineId: 'm', installationId: 'installation', custodianAccountId: 'custodian',
            actorAccountId: 'member', role: 'use' as const, encryptionMode: 'plain' as const };
        const expectedSummary = { kind: 'session-summary', sessionId: 's', result: { state: 'live',
            observedAtMs: discovered.answer.observedAtMs, total: discovered.answer.total } };
        const agent = createSessionProcessSummaryAgentFixture({ view, target: { ...authority, custodianAccountId: 'custodian' } });
        try {
            expect(await agent.execute('member', 's', { ...input, view: 'owners' })).toMatchObject({ ok: true, result: {
                owners: expect.arrayContaining([expect.objectContaining({ owner: { kind: 'terminal', terminalId: 'linked', sessionId: 's' } })]),
            } });
            expect(await agent.execute('member', 's', input)).toMatchObject({ ok: true, result: expectedSummary });
            expect(await agent.execute('outsider', 'outsider-session', input)).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
            expect(agent.receivedAccounts).toEqual(['member', 'member']);
        } finally { await agent.close(); }
        expect(await list(input, { signal: cancellation.signal,
            machineAdmission: { ...machineAdmission, actorAccountId: 'custodian', role: 'manage' } })).toEqual(expectedSummary);
        // The next due tick can complete the new process's CPU baseline when
        // the cursor is re-armed. Settle that reading before testing Off.
        const warmed = watch(requester, discovered.cursor);
        await vi.advanceTimersByTimeAsync(intervalMs);
        const beforeOff = await warmed;
        expect(beforeOff.answer).toMatchObject({ total: { cpuPercent: { state: 'known', warmingCount: 0 } } });
        const off = watch(requester, beforeOff.cursor);
        let repliedBeforeOff = false;
        void off.then(() => { repliedBeforeOff = true; });
        await vi.advanceTimersByTimeAsync(0);
        expect(repliedBeforeOff).toBe(false);
        monitoring = 'off';
        monitoringChanged?.();
        const unavailableWhileOff = await off;
        expect(unavailableWhileOff.answer).toMatchObject({ state: 'unavailable', reason: 'monitoring_off', canChangeMonitoring: false });
        const waitWhileOff = watch(requester, unavailableWhileOff.cursor);
        const readsWhileOff = selectedPids.length;
        await vi.advanceTimersByTimeAsync(intervalMs * 2);
        expect(selectedPids).toHaveLength(readsWhileOff);
        monitoring = 'while_viewing';
        monitoringChanged?.();
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect((await waitWhileOff).answer).toMatchObject({ state: 'live', total: { processCount: 2 } });
        expect(selectedPids.length).toBeGreaterThan(readsWhileOff);
    } finally { cancellation.abort(); view.dispose(); leftBehind.dispose(); await sampler.stop(); }
});

function createScopedDiscoveryFixture() {
    const intervalMs = 2_000;
    const authority = { serverId: 'home', machineId: 'm', installationId: 'installation' };
    const scope = '123456789abc';
    const makeSession = (pid: number, happySessionId: string, accountId: string) => ({
        pid, happySessionId, processStartTimeMs: pid, ownerCreatedAtMs: pid,
        requesterWorkAttributionV1: { ...authority, accountId },
    });
    let tracked = makeSession(101, 'first', 'member-a');
    let native: { pid: number; ppid: number; sessionMarker?: string }[] = [{ pid: 101, ppid: 100 }];
    let cpuTimeUs = 0;
    let discoveries = 0;
    let discoveryUnavailable = false;
    const selected: number[][] = [];
    boundary.read.mockImplementation(async ({ pids }) => {
        if (pids) selected.push([...pids].sort((a, b) => a - b));
        else {
            discoveries++;
            if (discoveryUnavailable) return { status: 'unavailable', reason: 'helper_missing' };
        }
        return { status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2,
            rows: [{ pid: 100, ppid: 1 }, ...native].filter(row => !pids || pids.includes(row.pid))
                .map(row => ({ pid: row.pid, ppid: row.ppid, start: { startTimeMs: row.pid }, name: 'fixture',
                    principal: { kind: 'uid' as const, value: '1000' }, memory: { bytes: row.pid, kind: 'rss' as const },
                    cpuTimeUs: pids && row.pid !== 100 ? cpuTimeUs : null,
                    ...('sessionMarker' in row ? { ownerTag: `v1.${scope}.session.${row.sessionMarker}` } : {}),
                })) };
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: scope,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, selfPid: 100, platform: 'darwin',
            daemonScopeKey: scope, trackedSessions: [tracked] }),
    });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1,
        monitoring: { mode: 'while_viewing', intervalMs } }), monotonicMs: Date.now, readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2_000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: true, busyPct: 0 },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false,
        requesterForOwner: (owner, roots) => resolveProcessOwnerRequester(owner, roots, { target: authority, custodianAccountId: 'custodian' }),
    });
    return { selected, intervalMs, sampler, view, authority, makeSession,
        discoveries: () => discoveries,
        setDiscoveryUnavailable(unavailable: boolean) { discoveryUnavailable = unavailable; },
        setTracked(session: typeof tracked) { tracked = session; },
        setNative(rows: typeof native) { native = rows; },
        setCpu(cpu: number) { cpuTimeUs = cpu; },
        async stop() { view.dispose(); leftBehind.dispose(); await sampler.stop(); },
    };
}

it.each(['scoped', 'inventory'] as const)('ends the %s Processes watch when its view closes', async kind => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const fixture = createScopedDiscoveryFixture();
    const { sampler, view, authority, selected, discoveries } = fixture;
    const handlers: RpcHandlerMap = new Map();
    registerDaemonProcessesRpcHandlers({
        registerHandler: (method, handler) => { handlers.set(method, handler); },
    }, { view, target: () => ({ ...authority, custodianAccountId: 'custodian' }) });
    const admission: RpcHandlerContext = {
        signal: new AbortController().signal,
        machineAdmission: { ...authority, custodianAccountId: 'custodian', actorAccountId: 'member-a',
            role: 'use', encryptionMode: 'plain' },
    };
    const handler = handlers.get(kind === 'scoped' ? RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1 : RPC_METHODS.DAEMON_PROCESSES_WATCH);
    if (!handler) throw new Error('Expected the registered Processes watch');
    const target = { serverId: authority.serverId, machineId: authority.machineId };
    const request = kind === 'scoped' ? { ...target, kind: 'summary', sessionIds: ['first'] }
        : { ...target, scope: 'happier', view: 'tree' };
    const pending = new AbortController();
    try {
        await sampler.start();
        const schema = kind === 'scoped' ? MachineProcessesScopedWatchResultV1Schema : MachineProcessesWatchResultV1Schema;
        let rearmableReplies = 0;
        const watch = async (input: unknown, context: RpcHandlerContext) => {
            const reply = schema.parse(await handler(input, context));
            if (!reply.changed) rearmableReplies++;
            return reply;
        };
        const position = await watch(request, admission);
        if (!position.changed) throw new Error('Expected the initial Processes reply');
        const next = { ...request, ...('cursor' in position ? { cursor: position.cursor } : { since: position.answer.capturedAtMs }) };
        let settled = false;
        const parked = watch(next, { ...admission, signal: pending.signal }).finally(() => { settled = true; });
        const outcome = parked.catch(error => error);
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(false);

        view.dispose();
        const readsAtClose = [discoveries(), selected.length];
        const [parkedOutcome, lateOutcome] = await Promise.all([outcome, watch(next, admission).catch(error => error)]);
        expect(rearmableReplies).toBe(0);
        const terminal = { rpcErrorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        expect(parkedOutcome).toMatchObject(terminal);
        expect(lateOutcome).toMatchObject(terminal);
        await vi.advanceTimersByTimeAsync(fixture.intervalMs);
        expect([discoveries(), selected.length]).toEqual(readsAtClose);
    } finally { pending.abort(); await fixture.stop(); }
});

it('recovers a cold ownership failure on the same scoped watch after an equal failure', async () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const fixture = createScopedDiscoveryFixture();
    const { sampler, view, authority, intervalMs, selected } = fixture;
    const requester = { accountId: 'member-a', custodianAccountId: 'custodian' };
    const request = { ...authority, kind: 'summary' as const, sessionIds: ['first'] };
    const controller = new AbortController();
    fixture.setDiscoveryUnavailable(true);
    try {
        await sampler.start();
        const opened = await view.watchScoped(request, requester);
        expect(opened).toMatchObject({ changed: true, answer: { sessions: [{ sessionId: 'first',
            result: { state: 'unavailable', reason: 'helper_missing' } }] } });
        if (!opened.changed) throw new Error('Expected the cold failure cursor');
        expect(fixture.discoveries()).toBe(1);
        const parked = view.watchScoped({ ...request, cursor: opened.cursor }, requester, controller.signal);
        const published: Awaited<typeof parked>[] = [];
        void parked.then(answer => { published.push(answer); });
        await vi.advanceTimersByTimeAsync(intervalMs * 2);
        expect(sampler.state()).toMatchObject({ state: 'reporting' });
        expect(fixture.discoveries()).toBe(1);
        expect(selected).toEqual([]);
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
        expect(fixture.discoveries()).toBe(2);
        expect(published).toEqual([]);
        expect(selected).toEqual([]);

        fixture.setDiscoveryUnavailable(false);
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS + intervalMs);
        expect(fixture.discoveries()).toBe(3);
        expect(published).toEqual([expect.objectContaining({ changed: true, answer: { kind: 'summary',
            sessions: [{ sessionId: 'first', result: expect.objectContaining({ state: 'live',
                total: expect.objectContaining({ processCount: 1, memoryBytes: expect.objectContaining({ value: 101, state: 'known' }) }) }) }],
        } })]);
        expect(selected).toEqual([[100, 101]]);
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS + intervalMs);
        expect(fixture.discoveries()).toBe(3);
        expect(selected).toEqual([[100, 101]]);
    } finally { controller.abort(); await fixture.stop(); }
});

it('retires scoped metrics when discovery reassigns the same native birth to a different Session and requester', async () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const fixture = createScopedDiscoveryFixture();
    const { sampler, view, authority, intervalMs } = fixture;
    const first = { accountId: 'member-a', custodianAccountId: 'custodian' };
    const second = { accountId: 'member-b', custodianAccountId: 'custodian' };
    const request = { ...authority, kind: 'detail' as const, sessionId: 'first' };
    const controller = new AbortController();
    try {
        await sampler.start();
        const opened = await view.watchScoped(request, first);
        if (!opened.changed || opened.answer.kind !== 'detail' || opened.answer.state !== 'live'
            || !opened.answer.sessionOwner?.root) throw new Error('Expected the original requester’s live Session root');
        const { ref } = opened.answer.sessionOwner.root;
        const selected = { ...request, process: { ref } };
        const before = await view.watchScoped(selected, first);
        if (!before.changed) throw new Error('Expected a selection cursor');
        const warming = view.watchScoped({ ...selected, cursor: before.cursor }, first, controller.signal);
        await vi.advanceTimersByTimeAsync(0);
        const warmed = await warming;
        if (!warmed.changed) throw new Error('Expected the first history sample');
        fixture.setCpu(200_000);
        const history = view.watchScoped({ ...selected, cursor: warmed.cursor }, first, controller.signal);
        await vi.advanceTimersByTimeAsync(intervalMs);
        const measured = await history;
        expect(measured).toMatchObject({ answer: { process: { row: { pid: 101, ref, cpuPercent: { state: 'known', value: 5 } },
            history: expect.arrayContaining([expect.objectContaining({ cpuPercent: 5 })]) } } });
        if (!measured.changed) throw new Error('Expected the old live cursor');
        const oldPark = view.watchScoped({ ...selected, cursor: measured.cursor }, first, controller.signal);
        await vi.advanceTimersByTimeAsync(0);
        // Reconcile the current runner under its new Session ownership. The census
        // still returns the exact same PID and birth through the real roots resolver.
        fixture.setTracked(fixture.makeSession(101, 'second', second.accountId));
        const finite = await view.get({ machineId: authority.machineId, ref }, second);
        expect.soft(finite).toMatchObject({ row: { pid: 101, ref }, owner: { kind: 'session', sessionId: 'second' } });
        expect.soft(finite.row?.cpuPercent).toBeUndefined();
        expect.soft(finite.history).toBeUndefined();
        invalidateProcessLaunchDiscovery();
        await vi.advanceTimersByTimeAsync(0);
        expect(await oldPark).toMatchObject({ answer: { state: 'empty' } });
        const requestNew = { ...selected, sessionId: 'second' };
        expect(await view.watchScoped(requestNew, first)).toMatchObject({ answer: { state: 'empty' } });
        const reopened = await view.watchScoped(requestNew, second);
        expect.soft(reopened).toMatchObject({ answer: { state: 'live', process: { row: { pid: 101, ref, cpuPercent: { state: 'warming' } } } } });
        if (!reopened.changed || reopened.answer.kind !== 'detail' || reopened.answer.state !== 'live')
            throw new Error('Expected the incoming requester’s live row');
        expect.soft(reopened.answer.process?.history).toBeUndefined();
        fixture.setCpu(400_000);
        const next = view.watchScoped({ ...requestNew, cursor: reopened.cursor }, second, controller.signal);
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect(await next).toMatchObject({ answer: { process: { row: { ref, cpuPercent: { state: 'warming' } },
            history: [expect.objectContaining({ memoryBytes: 101 })] } } });
    } finally { controller.abort(); await fixture.stop(); }
});

it.each([false, true])('rediscovers detached Session work after the last PID exits with concurrent Vitals=%s', async withVitals => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const fixture = createScopedDiscoveryFixture();
    const { sampler, view, authority, intervalMs, selected } = fixture;
    const requester = { accountId: 'member-a', custodianAccountId: 'custodian' };
    const request = { ...authority, kind: 'summary' as const, sessionIds: ['first'] };
    const controller = new AbortController();
    const endVitals = withVitals ? sampler.demand('summary') : undefined;
    try {
        await sampler.start();
        const opened = await view.watchScoped(request, requester);
        if (!opened.changed) throw new Error('Expected the live summary');
        expect(opened).toMatchObject({ answer: { sessions: [{ result: { state: 'live', total: { processCount: 1 } } }] } });
        const exiting = view.watchScoped({ ...request, cursor: opened.cursor }, requester, controller.signal);
        await vi.advanceTimersByTimeAsync(0);
        fixture.setNative([]);
        await vi.advanceTimersByTimeAsync(intervalMs);
        const empty = await exiting;
        expect(empty).toMatchObject({ answer: { sessions: [{ result: { state: 'empty' } }] } });
        if (!empty.changed) throw new Error('Expected the exit publication');
        const readsAfterExit = selected.length;
        const beforeDetached = fixture.discoveries();
        const awaitingDetached = view.watchScoped({ ...request, cursor: empty.cursor }, requester, controller.signal);
        let result: Awaited<typeof awaitingDetached> | undefined;
        void awaitingDetached.then(value => { result = value; });
        await vi.advanceTimersByTimeAsync(intervalMs * 2);
        expect(selected).toHaveLength(readsAfterExit);
        expect(fixture.discoveries()).toBe(beforeDetached);
        // Detached lifetime is discovered from native evidence. It has no launch
        // notification and the detached worker has no parent chain to its Session.
        fixture.setTracked(fixture.makeSession(102, 'first', requester.accountId));
        fixture.setNative([{ pid: 102, ppid: 100 }, { pid: 103, ppid: 1, sessionMarker: 'first' }]);
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
        expect.soft(fixture.discoveries()).toBe(beforeDetached + 1);
        expect.soft(result).toMatchObject({ changed: true, answer: { sessions: [{ result: { state: 'live',
            total: { processCount: 2, memoryBytes: { value: 205 } } } }] } });
        expect.soft(selected.slice(readsAfterExit)).toEqual([[100, 102, 103]]);
        const afterRelease = { discoveries: fixture.discoveries(), samples: selected.length };
        controller.abort();
        await awaitingDetached;
        await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS + intervalMs);
        expect({ discoveries: fixture.discoveries(), samples: selected.length }).toEqual(afterRelease);
    } finally { controller.abort(); endVitals?.(); await fixture.stop(); }
});

it.each(['reused', 'exited', 'unreadable', 'resources_unreadable', 'principal_unreadable', 'principal_null', 'principal_changed', 'external_principal_changed', 'external_self_principal_null'] as const)('reconciles a %s PID through the recipient watch projection', async observation => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    let reused = false;
    const external = observation === 'external_principal_changed' || observation === 'external_self_principal_null';
    const cpu = () => reused && observation === 'external_self_principal_null' ? Date.now() * 1000 : null;
    const principalObservation = observation === 'principal_unreadable' || observation === 'principal_null' || observation === 'principal_changed' || external;
    boundary.read.mockImplementation(async () => {
        const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = { status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [
        { pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal: reused && observation === 'external_self_principal_null' ? null : { kind: 'uid', value: '1000' }, name: 'daemon', memory: { bytes: 20, kind: 'rss' }, cpuTimeUs: cpu() },
        { pid: 20, ppid: 1, start: { startTimeMs: 200 }, principal: { kind: 'uid', value: '1000' }, name: 'agent', memory: { bytes: 10, kind: 'rss' }, cpuTimeUs: cpu() },
        ...(!reused || observation === 'reused' || observation === 'resources_unreadable' || principalObservation ? [{ pid: 42, ppid: external || reused && observation === 'reused' ? 1 : 20,
            start: { startTimeMs: reused && observation === 'reused' ? 2000 : 400, native: reused && observation === 'reused' ? 'gen2' : 'gen1' },
            principal: reused && principalObservation ? observation === 'external_self_principal_null' ? { kind: 'uid' as const, value: '1000' }
                : observation === 'principal_changed' || external ? { kind: 'uid' as const, value: '1001' } : null
                : { kind: 'uid' as const, value: '1000' }, name: reused && observation === 'reused' ? 'unrelated' : 'tool',
            memory: reused && observation === 'resources_unreadable' ? null : { bytes: reused ? 999 : 100, kind: 'rss' as const }, cpuTimeUs: cpu() },
        ] : []),
    ], ...(reused && (observation === 'unreadable' || observation === 'resources_unreadable' || observation === 'principal_unreadable')
        ? { partial: [{ pid: 42, missing: observation === 'unreadable' ? ['start'] : observation === 'principal_unreadable' ? ['principal'] : ['memory', 'cpuTimeUs'] }] } : {}) };
        return decodeHelperCensus(JSON.stringify({ v: 1, capturedAtMs: snapshot.capturedAtMs,
            logicalCpus: snapshot.logicalCpus, rows: snapshot.rows, partial: snapshot.partial }), 100);
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
        { owner: { kind: 'session', sessionId: 'old-owner' }, pid: 20, start: { startTimeMs: 200 }, ownerCreatedAtMs: 200, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, memoryTotalBytes: 2000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: true, busyPct: null },
            memory: { reported: true, totalBytes: 2000, availableBytes: 900, usedBytes: 1100, pressure: { level: 'calm', source: 'events' } },
            disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore, monotonicMs: () => Date.now() });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => external,
        requesterForOwner: owner => ({ accountId: owner.kind === 'session' ? 'guest' : 'custodian', displayName: 'Fixture identity' }) });
    const requester = { accountId: external ? 'custodian' : 'guest', custodianAccountId: 'custodian' };
    const request = { machineId: 'm', scope: external ? 'all' as const : 'happier' as const, view: 'tree' as const };
    const cancellation = new AbortController();
    try {
        await sampler.start();
        const initial = await view.watch(request, requester);
        expect(initial.changed && initial.answer.totals.happier.memoryBytes).toBe(external ? 30 : 110);
        const discoveredMember = initial.changed ? initial.answer.owners[0].members.find(row => row.pid === 42) : undefined;
        if (!external) expect(discoveredMember).toMatchObject({ level: 'proven', memoryBytes: 100 });
        const detail = { machineId: 'm', kind: 'detail' as const, sessionId: 'old-owner' };
        if (!external) {
            const opening = await view.watchScoped(detail, requester);
            expect(opening).toMatchObject({ answer: { sessionOwner: { members: [
                { pid: 20, cpuPercent: { state: 'warming' } }, { pid: 42, cpuPercent: { state: 'warming' } },
            ] } } });
        }
        const firstPending = view.watch({ ...request, since: Date.now() }, requester, cancellation.signal);
        await vi.advanceTimersByTimeAsync(2000);
        const first = await firstPending;
        expect(first.changed && first.answer.history?.['session:old-owner']?.at(-1)?.memoryBytes).toBe(external ? 10 : 110);
        reused = true;
        let measured: MachineProcessesWatchResultV1 | undefined;
        const secondPending = view.watch({ ...request, since: Date.now() }, requester, cancellation.signal)
            .then(answer => { measured = answer; return answer; });
        await vi.advanceTimersByTimeAsync(2000);
        expect(measured?.changed).toBe(true);
        const second = await secondPending;
        expect(second.changed).toBe(true);
        if (!second.changed) throw new Error('Expected measured watch answer');
        if (external) {
            expect(initial.changed && initial.answer.notHappier?.flatMap(group => group.members).map(row => row.pid)).toEqual([42]);
            expect(second.answer.notHappier).toEqual([]);
            expect(second.answer.unverifiableCount).toBe(1);
            expect(JSON.stringify(second.answer)).not.toContain('999');
            return;
        }
        const unreadable = observation === 'unreadable' || observation === 'resources_unreadable';
        const retained = unreadable || principalObservation;
        expect(second.answer.owners[0].members.map(row => row.pid)).toEqual(retained ? [20, 42] : [20]);
        expect(second.answer.totals.happier).toMatchObject({ processCount: retained ? 2 : 1, memoryBytes: retained ? null : 10 });
        if (retained) expect(second.answer.owners[0].members.find(row => row.pid === 42))
            .toMatchObject({ ref: discoveredMember?.ref,
                level: observation === 'resources_unreadable' ? 'proven' : 'unknown', memoryBytes: null });
        expect(second.answer.history?.['session:old-owner']?.at(-1)?.memoryBytes).toBe(retained ? null : 10);
        expect(second.answer.history?.['session:old-owner']?.[0].memoryBytes).toBe(110);
        expect(Object.keys(second.answer.history ?? {})).toEqual(['session:old-owner']);
        expect(second.answer.othersWork).toEqual({ count: 1 });
        expect(MachineProcessesWatchResultV1Schema.safeParse(second).success).toBe(true);
        if (observation === 'unreadable' || principalObservation) {
            const ref = second.answer.owners[0].members.find(row => row.pid === 42)!.ref;
            // One that can't be read is there without being known as the same process: never "already gone".
            const identityUnreadable = observation === 'unreadable' || observation === 'principal_unreadable';
            const check = await view.check({ machineId: 'm', refs: [ref] }, requester);
            expect(MachineProcessesCheckResultV1Schema.parse(check).checks).toEqual([
                identityUnreadable
                    ? { ref, present: true, identityEqual: false, reasonCode: 'ownership_unavailable' }
                    : { ref, present: false, identityEqual: false },
            ]);
        }
        if (observation === 'unreadable' || observation === 'exited' || observation === 'reused') {
            // Ask the scoped route about the same retained custody after a targeted change.
            const handlers: RpcHandlerMap = new Map();
            registerDaemonProcessesRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
                view, target: () => ({ serverId: 'home', machineId: 'm', installationId: 'installed', custodianAccountId: 'custodian' }),
            });
            const scopedWatch = handlers.get('daemon.processes.watchScoped.v1');
            if (!scopedWatch) throw new Error('The receiving Processes route does not provide scoped detail');
            const answer = await scopedWatch({ kind: 'detail', machineId: 'm', serverId: 'home', sessionId: 'old-owner' }, {
                signal: cancellation.signal,
                machineAdmission: { machineId: 'm', installationId: 'installed', custodianAccountId: 'custodian',
                    actorAccountId: 'guest', role: 'use', encryptionMode: 'plain' },
            });
            expect(MachineProcessesScopedWatchResultV1Schema.safeParse(answer).success).toBe(true);
            expect(answer).toMatchObject({ changed: true, answer: { kind: 'detail', state: 'live',
                total: { processCount: observation === 'unreadable' ? 2 : 1,
                    memoryBytes: { state: 'known', value: 10, missingCount: observation === 'unreadable' ? 1 : 0 } },
                sessionOwner: { members: observation === 'unreadable'
                    ? [{ pid: 20 }, { ref: discoveredMember?.ref, level: 'unknown' }]
                    : [{ pid: 20 }] },
            } });
        }
        if (retained) {
            reused = false;
            const recoveredPending = view.watch({ ...request, since: Date.now() }, requester, cancellation.signal);
            await vi.advanceTimersByTimeAsync(2000);
            const recovered = await recoveredPending;
            expect(recovered.changed && recovered.answer.owners[0].members.find(row => row.pid === 42))
                .toMatchObject({ level: 'proven', memoryBytes: 100 });
            expect(recovered.changed && recovered.answer.totals.happier.memoryBytes).toBe(110);
        }
    } finally {
        cancellation.abort(); view.dispose(); pass.dispose(); await sampler.stop();
    }
});
it.each(['plugin supervisor', 'managed child'])('discovers a real %s launch before either sampling cadence and stops discovery when disposed', async launchOwner => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); vi.setSystemTime(1000);
    let childPid: number | undefined;
    boundary.read.mockImplementation(async () => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [
        { pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' }, name: 'daemon',
            memory: { bytes: 20, kind: 'rss' }, cpuTimeUs: 0 },
        ...(childPid === undefined ? [] : [{ pid: childPid, ppid: 100, start: { startTimeMs: 1000 },
            principal: { kind: 'uid' as const, value: '1000' }, name: 'tool', memory: { bytes: 30, kind: 'rss' as const }, cpuTimeUs: 0 }]),
    ] }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async () => { throw new Error('No sampler tick expected'); } },
        historyStore });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'm',
        stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 's' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'private-spawn-fixture' });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture control port');
    await mkdir(dirname(configuration.daemonStateFile), { recursive: true });
    writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'fixture',
        controlToken: 'private-spawn-fixture' });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const initial = await view.watch({ machineId: 'm', scope: 'happier', view: 'tree' }, requester);
    const cancellation = new AbortController();
    let answer: MachineProcessesWatchResultV1 | undefined;
    const parked = view.watch({ machineId: 'm', scope: 'happier', view: 'tree', since: initial.changed ? initial.answer.capturedAtMs : 0 },
        requester, cancellation.signal).then(value => { answer = value; });
    await vi.advanceTimersByTimeAsync(1);
    const readsBeforeRejectedNotification = boundary.read.mock.calls.length;
    expect((await app.inject({ method: 'POST', url: PROCESS_LAUNCH_NOTIFICATION_PATH, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: PROCESS_LAUNCH_NOTIFICATION_PATH,
        headers: { 'x-happier-daemon-token': 'private-spawn-fixture' }, payload: { pid: 123 } })).statusCode).toBe(400);
    // Native sampling uses its real cli-common exec boundary, outside managed
    // workload launch. Sampling itself must not invalidate the demanded view.
    if (process.platform !== 'linux') {
        const nativeSample = await createProcessCustodySamplingInvoker()({ command: 'process-census', sampledAt: Date.now(),
            args: [`--caller-pid=${process.pid}`, `--pids=${process.pid}`, '--identity-only=true'] });
        expect(nativeSample.state).toBe('ready');
        await vi.advanceTimersByTimeAsync(0);
    }
    expect(boundary.read.mock.calls.length).toBe(readsBeforeRejectedNotification);
    const launched = launchOwner === 'plugin supervisor'
        ? spawnSupervisedPluginProcess({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: process.env })
        : (() => {
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: process.env, stdio: 'pipe' });
            const managed = createManagedChildProcess(child);
            return { child, handle: { wait: managed.waitForTermination } };
        })();
    childPid = launched.child.pid;
    try {
        await once(launched.child, 'spawn');
        await vi.waitFor(() => expect(answer?.changed).toBe(true));
        expect(Date.now()).toBeLessThan(2000);
        expect(answer?.changed && answer.answer.owners.flatMap(owner => owner.members).map(row => row.pid)).toContain(childPid);
        expect(MachineProcessesWatchResultV1Schema.safeParse(answer).success).toBe(true);
        const response = await app.inject({ method: 'POST', url: PROCESS_LAUNCH_NOTIFICATION_PATH,
            headers: { 'x-happier-daemon-token': 'private-spawn-fixture' }, payload: {} });
        expect(ProcessLaunchNotificationResultSchema.parse(response.json())).toEqual({ accepted: true });
        const reads = boundary.read.mock.calls.length;
        view.dispose();
        const next = spawnSupervisedPluginProcess({ command: process.execPath, args: ['-e', 'process.exit(0)'], env: process.env });
        await once(next.child, 'spawn');
        await next.handle.wait();
        await vi.advanceTimersByTimeAsync(1);
        expect(boundary.read.mock.calls.length).toBe(reads);
    } finally {
        cancellation.abort(); await parked;
        view.dispose(); pass.dispose();
        launched.child.kill('SIGKILL');
        await launched.handle.wait();
        vi.useRealTimers(); await sampler.stop();
        await app.close(); await clearDaemonStateForTestTeardown();
    }
});
it('drains roots registered during a census and discovers idle registrations on re-arm even in the same millisecond', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const terminalRegistry = createTerminalProcessRegistry();
    const home = '/process-discovery-fixture';
    let pids: number[] = [];
    let releaseRead: (() => void) | undefined;
    let pauseNextRead = false;
    boundary.read.mockImplementation(async () => {
        const snapshot: ProcessCensusSnapshot = { status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [
            { pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' }, name: 'daemon', memory: null, cpuTimeUs: 0 },
            ...pids.map(pid => ({ pid, ppid: 100, start: { startTimeMs: 900 }, principal: { kind: 'uid' as const, value: '1000' },
                name: 'shell', memory: { bytes: 30, kind: 'rss' as const }, cpuTimeUs: 0,
                ownerTag: formatProcessOwnerTag({ happierHomeDir: home, platform: 'darwin', owner: { kind: 'terminal', terminalId: `t${pid}` } }) })),
        ] };
        if (pauseNextRead) {
            pauseNextRead = false;
            await new Promise<void>(resolve => { releaseRead = resolve; });
        }
        return snapshot;
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: resolveProcessOwnerScopeKey(home, 'darwin'),
        listRoots: snapshot => listHappierProcessRoots({ snapshot, selfPid: 100, platform: 'darwin', happierHomeDir: home, terminalRegistry }) });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async () => { throw new Error('No sampler tick expected'); } },
        historyStore });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const initial = await view.watch({ machineId: 'm', scope: 'happier', view: 'tree' }, requester);
    const cancellation = new AbortController();
    const parked = view.watch({ machineId: 'm', scope: 'happier', view: 'tree', since: initial.changed ? initial.answer.capturedAtMs : 0 }, requester, cancellation.signal);
    try {
        await vi.advanceTimersByTimeAsync(0);
        pids = [20]; pauseNextRead = true;
        terminalRegistry.registerTerminalProcesses({ terminalKey: 't20', terminalId: 't20', workspacePath: '/repo', pids: [20] });
        expect(releaseRead).toBeTypeOf('function');
        pids = [20, 30];
        terminalRegistry.registerTerminalProcesses({ terminalKey: 't30', terminalId: 't30', workspacePath: '/repo', pids: [30] });
        releaseRead?.();
        const answer = await parked;
        expect(answer.changed && answer.answer.owners.filter(owner => owner.owner.kind === 'terminal').flatMap(owner => owner.members.map(row => row.pid))).toEqual([20, 30]);
        expect(MachineProcessesWatchResultV1Schema.safeParse(answer).success).toBe(true);
        expect(Date.now()).toBe(1000);
        const reads = boundary.read.mock.calls.length;
        pids.push(40);
        terminalRegistry.registerTerminalProcesses({ terminalKey: 't40', terminalId: 't40', workspacePath: '/repo', pids: [40] });
        await vi.advanceTimersByTimeAsync(0);
        expect(boundary.read.mock.calls.length).toBe(reads);
        const rearmed = await view.watch({ machineId: 'm', scope: 'happier', view: 'tree', since: answer.changed ? answer.answer.capturedAtMs : 0 }, requester);
        expect(rearmed.changed && rearmed.answer.owners.flatMap(owner => owner.members.map(row => row.pid))).toContain(40);
    } finally {
        releaseRead?.(); cancellation.abort(); await parked;
        view.dispose(); pass.dispose(); vi.useRealTimers(); await sampler.stop();
    }
});
it('shares discovery across concurrent watch opens so a stale capture cannot overwrite a launch discovered by the other reader', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const terminalRegistry = createTerminalProcessRegistry();
    const home = '/concurrent-process-discovery-fixture';
    let launched = false;
    let releaseRead: (() => void) | undefined;
    let pause = true;
    boundary.read.mockImplementation(async () => {
        const snapshot: ProcessCensusSnapshot = { status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [
            { pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' }, name: 'daemon', memory: null, cpuTimeUs: 0 },
            ...(launched ? [{ pid: 20, ppid: 100, start: { startTimeMs: 900 }, principal: { kind: 'uid' as const, value: '1000' },
                name: 'shell', memory: { bytes: 30, kind: 'rss' as const }, cpuTimeUs: 0,
                ownerTag: formatProcessOwnerTag({ happierHomeDir: home, platform: 'darwin', owner: { kind: 'terminal', terminalId: 't20' } }) }] : []),
        ] };
        if (pause) { pause = false; await new Promise<void>(resolve => { releaseRead = resolve; }); }
        return snapshot;
    });
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: resolveProcessOwnerScopeKey(home, 'darwin'),
        listRoots: snapshot => listHappierProcessRoots({ snapshot, selfPid: 100, platform: 'darwin', happierHomeDir: home, terminalRegistry }) });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readers: { read: async () => { throw new Error('No sampler tick expected'); } },
        historyStore });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const request = { machineId: 'm', scope: 'happier' as const, view: 'tree' as const };
    const first = view.watch(request, requester);
    await vi.advanceTimersByTimeAsync(0);
    launched = true;
    terminalRegistry.registerTerminalProcesses({ terminalKey: 't20', terminalId: 't20', workspacePath: '/repo', pids: [20] });
    const second = view.watch(request, requester);
    try {
        await vi.advanceTimersByTimeAsync(0);
        releaseRead?.();
        for (const answer of await Promise.all([first, second])) {
            expect(answer.changed && answer.answer.owners.flatMap(owner => owner.members.map(row => row.pid))).toContain(20);
        }
    } finally {
        releaseRead?.(); view.dispose(); await Promise.all([first, second]);
        pass.dispose(); vi.useRealTimers(); await sampler.stop();
    }
});
it.each([6000, MACHINE_WATCH_WINDOW_MS + 1000, 31_000])('samples only while watched, warming CPU after a %i ms re-arm gap', async rearmGapMs => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    let name = 'daemon';
    let cpuReported = true;
    boundary.read.mockImplementation(async input => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [
        { pid: 100, ppid: 1, start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' }, name,
            memory: { bytes: input.pids ? 30 : 20, kind: 'rss' }, cpuTimeUs: cpuReported ? Date.now() * 100 : null },
    ] }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'darwin', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const directory = await mkdtemp(join(tmpdir(), 'processes-watch-'));
    const sampler = createMachineVitalsSampler({ readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 2, effectiveCores: 0.5, memoryTotalBytes: 1000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: true, busyPct: null },
            memory: { reported: true, totalBytes: 1000, availableBytes: 900, usedBytes: 100, pressure: { level: 'calm', source: 'events' } },
            disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore: await createMinuteHistoryStore({ directory }), monotonicMs: () => Date.now() });
    await sampler.start();
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'm', generatedAt: 1000, refreshState: 'idle', diagnostics: [], entries: [{
        id: 'listener', machineId: 'm', address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' }, port: 5173, protocol: 'tcp',
        detectedAt: 1000, lastSeenAt: 1000, state: 'listening', source: 'detected', labels: [], confidence: 'high',
        processOwnershipConfidence: 'high', workspaceAssociationConfidence: 'high', diagnostics: [],
        provenance: { process: { pid: 100, processStartTimeMs: 100, lineagePids: [100], command: 'daemon', redacted: true } },
    }] });
    const localServiceRoutes = createLocalServiceInventoryRoutes({ registry });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler, localServiceRoutes,
        platform: 'darwin', selfPid: 100, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a', displayName: 'A' }) });
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const initial = await view.list({ machineId: 'm' }, requester);
    const standalone = await view.get({ machineId: 'm', ref: initial.owners[0].members[0].ref }, requester);
    expect(standalone.row).toMatchObject({ ports: [{ port: 5173, inventoryEntryId: 'listener' }] });
    expect(localServiceRoutes.watcherCount()).toBe(0);
    name = 'fresh native name';
    const firstWatch = await view.watch({ machineId: 'm', scope: 'happier', view: 'tree' }, requester);
    expect(firstWatch.changed && firstWatch.answer.owners[0].members[0].name).toBe(name);
    const fullCensusCount = () => boundary.read.mock.calls.filter(([input]) => input.pids === undefined).length;
    const fullCensusesBeforeIdleIntervals = fullCensusCount();
    const controller = new AbortController();
    const watched = view.watch({ machineId: 'm', scope: 'happier', view: 'tree',
        since: firstWatch.changed ? firstWatch.answer.capturedAtMs : initial.capturedAtMs }, requester, controller.signal);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(4000);
    const answer = await watched;
    expect(answer.changed).toBe(true);
    expect(answer.changed && answer.answer.owners[0].members[0].cpuPercent).toBe(20);
    expect(answer.changed && answer.answer.owners[0].totals.cpuPercent).toBe(20);
    expect(localServiceRoutes.watcherCount()).toBe(0);
    const ref = initial.owners[0].members[0].ref;
    const rearmed = view.watch({ machineId: 'm', scope: 'happier', view: 'tree', since: Date.now(), detailToken: ref }, requester);
    await vi.advanceTimersByTimeAsync(2000);
    const second = await rearmed;
    expect(second.changed && second.answer.owners[0].members[0].cpuPercent).toBe(20);
    expect(second.changed && second.answer.owners[0].members[0].memoryBytes).toBe(30);
    expect(second.changed && second.answer.history?.[ref]).toHaveLength(3);
    // TA-20-6 permits the retained observation to yield an honest average on
    // the first returning tick. After the shared watch window expires, the
    // view has discarded its observations and must collect a new pair.
    const expired = rearmGapMs > MACHINE_WATCH_WINDOW_MS;
    const readsBeforeGap = boundary.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(rearmGapMs);
    expect(boundary.read.mock.calls.length).toBe(readsBeforeGap);
    const rearmedAt = Date.now();
    // The client holds the second answer's series: the third carries only what is newer than it.
    const heldHistory = second.changed ? Object.values(second.answer.history ?? {}).flat() : [];
    const historySince = Math.max(...heldHistory.map(sample => sample.capturedAtMs));
    const thirdWatch = view.watch({ machineId: 'm', scope: 'happier', view: 'tree', historySince,
        since: second.changed ? second.answer.capturedAtMs : 0 }, requester);
    await vi.advanceTimersByTimeAsync(4000);
    const third = await thirdWatch;
    expect(third.changed).toBe(true);
    expect(MachineProcessesWatchResultV1Schema.safeParse(third).success).toBe(true);
    expect(third.changed && third.answer.owners[0].members[0].cpuPercent).toBe(20);
    expect(third.changed && third.answer.owners[0].totals.cpuPercent).toBe(20);
    expect(third.changed && third.answer.capturedAtMs).toBe(rearmedAt + (expired ? 2000 : 0));
    expect(fullCensusCount()).toBe(fullCensusesBeforeIdleIntervals + (expired ? 1 : 0));
    expect(boundary.read.mock.calls.some(([input]) => input.pids !== undefined
        && input.fields?.includes('memory') && input.fields.includes('cpuTimeUs'))).toBe(true);
    const reads = boundary.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4000);
    expect(boundary.read.mock.calls.length).toBe(reads);
    const history = (await view.get({ machineId: 'm', ref }, requester)).history;
    expect(history).toEqual(expired ? [
        { capturedAtMs: rearmedAt, memoryBytes: 30 },
        { capturedAtMs: rearmedAt + 2000, memoryBytes: 30, cpuPercent: 20 },
    ] : [
        { capturedAtMs: 3000, memoryBytes: 30 },
        { capturedAtMs: 5000, memoryBytes: 30, cpuPercent: 20 },
        { capturedAtMs: 7000, memoryBytes: 30, cpuPercent: 20 },
        { capturedAtMs: 9000, memoryBytes: null, cpuPercent: null },
        { capturedAtMs: rearmedAt, memoryBytes: 30, cpuPercent: 20 },
    ]);
    const newerThanHeld = history!.filter(sample => sample.capturedAtMs > historySince);
    // Per-arrival cost follows what is new, not the retained window.
    expect(newerThanHeld).toHaveLength(2);
    expect(third.changed && third.answer.history?.[third.answer.owners[0].rowId]).toEqual(expired
        ? [{ capturedAtMs: historySince + 2000, memoryBytes: null, cpuPercent: null }, ...newerThanHeld] : newerThanHeld);
    await vi.advanceTimersByTimeAsync(MACHINE_WATCH_WINDOW_MS);
    expect((await view.get({ machineId: 'm', ref }, requester)).history).toBeUndefined();
    cpuReported = false;
    const refreshed = await view.watch({ machineId: 'm', scope: 'happier', view: 'tree' }, requester);
    const memoryOnly = view.watch({ machineId: 'm', scope: 'happier', view: 'tree',
        since: refreshed.changed ? refreshed.answer.capturedAtMs : Date.now() }, requester);
    await vi.advanceTimersByTimeAsync(2000);
    const memoryAnswer = await memoryOnly;
    expect(memoryAnswer.changed && memoryAnswer.answer.owners[0].members[0]).toMatchObject({ memoryBytes: 30 });
    expect(memoryAnswer.changed && memoryAnswer.answer.owners[0].members[0].cpuPercent).toBeUndefined();
    const cancellation = new AbortController();
    // Cancel the pending operation before pumping an overdue sampling timer;
    // an answer that completes first legitimately wins the cancellation race.
    const parked = view.watch({ machineId: 'm', scope: 'happier', view: 'tree',
        since: memoryAnswer.changed ? memoryAnswer.answer.capturedAtMs : Date.now() }, requester, cancellation.signal);
    cancellation.abort();
    expect(await parked).toEqual({ changed: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(localServiceRoutes.watcherCount()).toBe(0);
    view.dispose(); pass.dispose(); await sampler.stop(); await rm(directory, { recursive: true, force: true });
});
