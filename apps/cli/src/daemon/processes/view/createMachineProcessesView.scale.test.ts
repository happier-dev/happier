import { emptyVitalsHistoryStore as historyStore } from '@/daemon/vitals/history/emptyVitalsHistoryStore.testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import { listHappierProcessRoots } from '../roots/listHappierProcessRoots';
import { createLeftBehindPass } from '../leftBehind/leftBehindPass';
import { createMachineProcessesView } from './createMachineProcessesView';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createLocalServicesDaemonRuntime } from '@/daemon/local/services/runtime';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServiceInventoryRoutes } from '@/daemon/local/services/inventory/routes';
import { createLocalServiceEndpointEnricher } from '@/daemon/local/services/inventory/endpoint';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

afterEach(() => vi.useRealTimers());

it('returns existing Session ports while a one-off read refreshes a newly listening child', async () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const pids = Array.from({ length: 10_000 }, (_, offset) => offset + 100);
    const scope = '123456789abc';
    const auxv = Buffer.alloc(32);
    auxv.writeBigUInt64LE(6n); auxv.writeBigUInt64LE(4096n, 8);
    let executableReads = 0;
    // Genuine OS boundary: all census parsing, attribution and projection remain real.
    const ownership = createProcessOwnershipRuntime({ selfPid: 100, platform: 'linux', daemonScopeKey: scope,
        censusDependencies: { platform: 'linux', selfPid: 100, logicalCpus: 48, linuxBoundary: {
            readdir: async () => pids.map(String),
            readlink: async path => {
                if (path.endsWith('/exe')) { executableReads++; return '/usr/bin/node'; }
                return '/private/work';
            },
            readFile: async path => {
                if (path.endsWith('/auxv')) return auxv;
                const pid = Number(path.split('/')[2]);
                if (path.endsWith('/status')) return `Uid:\t${pid < 104 || pid % 5 !== 0 ? 1000 : 2000}\n`;
                if (path.endsWith('/stat')) {
                    const fields = ['S', String(pid === 101 ? 100 : pid === 102 || pid === 103 ? 101 : 1), String(pid), String(pid),
                        '0', '-1', ...Array<string>(5).fill('0'), '12', '8', ...Array<string>(6).fill('0'), String(pid), '4096', '3'];
                    return `${pid} (node) ${fields.join(' ')}`;
                }
                if (path.endsWith('/cgroup')) return '0::/user.slice\n';
                if (path.endsWith('/cmdline')) return 'node\0worker.js\0--token\0private-token\0';
                if (path.endsWith('/environ')) return pid >= 101 && pid <= 103 ? `HAPPIER_PROCESS_OWNER=v1.${scope}.session.s\0` : '';
                throw new Error(`Unexpected procfs path ${path}`);
            },
        } },
        listRoots: snapshot => listHappierProcessRoots({ snapshot, selfPid: 100, platform: 'linux', bootTimeMs: 0,
            daemonScopeKey: scope, trackedSessions: [{ pid: 101, happySessionId: 's', processStartTimeMs: 1010 }] }),
    });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: ownership });
    const sampler = createMachineVitalsSampler({ readers: { read: async () => { throw new Error('No vitals demand'); } },
        // Persistent history is a system boundary; this list must never request it.
        historyStore });
    let probeStarted = false;
    let releaseProbe!: () => void;
    const pendingHttp = new Promise<void>(resolve => { releaseProbe = resolve; });
    const refreshIntervalMs = 10_000;
    let listening = [102];
    const services = createLocalServicesDaemonRuntime({ machineId: 'm', startLoop: false, refreshIntervalMs, inventoryEnabled: () => true,
        scan: async () => ({ listeners: listening.map(pid => ({ address: '127.0.0.1', port: 5071 + pid, protocol: 'tcp', pid })),
            processes: new Map(listening.map(pid => [pid, { pid, command: 'node worker.js', processStartTimeMs: pid * 10 }])),
            workspaces: [], diagnostics: [] }),
        endpointEnricher: createLocalServiceEndpointEnricher({ now: Date.now, probe: async ({ port }) => {
            if (port === 5174) { probeStarted = true; await pendingHttp; }
            return true;
        } }),
        pageTitleEnricher: { fetchTitle: async () => null },
    });
    await services.inventoryRoutes.getSnapshot();
    expect(services.inventoryRegistry.getSnapshot().entries.map(entry => entry.port)).toEqual([5173]);
    vi.setSystemTime(Date.now() + refreshIntervalMs);
    listening = [102, 103];
    const view = createMachineProcessesView({ processOwnershipRuntime: ownership, leftBehind, machineVitals: sampler,
        localServiceRoutes: services.inventoryRoutes, platform: 'linux', selfPid: 100, bootTimeMs: 0,
        allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const started = performance.now();
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    try {
        const request = { machineId: 'm', sessionId: 's' };
        const firstRead = view.list(request, requester);
        let firstAnswer: Awaited<typeof firstRead> | undefined;
        void firstRead.then(answer => { firstAnswer = answer; });
        await vi.advanceTimersByTimeAsync(0);
        expect(probeStarted).toBe(true);
        expect(firstAnswer?.state).toBe('live');
        console.info(JSON.stringify({ phase: 'scale_list', processCount: pids.length, ms: performance.now() - started }));
        const rows = firstAnswer?.owners.flatMap(owner => owner.members);
        expect(rows?.map(row => row.pid).sort()).toEqual([101, 102, 103]);
        expect(rows?.find(row => row.pid === 102)?.ports?.map(binding => binding.port)).toEqual([5173]);
        const secondChild = rows?.find(row => row.pid === 103);
        expect(secondChild?.ports).toBeUndefined();
        expect(JSON.stringify(firstAnswer)).not.toContain('private-token');
        expect(firstAnswer?.notHappier).toBeUndefined();
        // Linux app grouping consumes cgroup/name, never executable paths.
        expect(executableReads).toBe(0);
        const ref = secondChild!.ref;
        const firstGet = view.get({ machineId: 'm', ref }, requester);
        let getAnswer: Awaited<typeof firstGet> | undefined;
        void firstGet.then(answer => { getAnswer = answer; });
        await vi.advanceTimersByTimeAsync(0);
        expect(getAnswer?.row?.ref).toBe(ref);
        expect(getAnswer?.row?.ports).toBeUndefined();
        releaseProbe();
        await vi.advanceTimersByTimeAsync(0);
        const nextAnswer = await view.list(request, requester);
        expect(nextAnswer.owners.flatMap(owner => owner.members).find(row => row.ref === ref)
            ?.ports?.map(binding => binding.port)).toEqual([5174]);
        expect((await view.get({ machineId: 'm', ref }, requester)).row?.ports?.map(binding => binding.port)).toEqual([5174]);
        expect((await view.check({ machineId: 'm', refs: [ref] }, requester)).checks)
            .toMatchObject([{ ref, present: true, identityEqual: true, level: 'proven' }]);
    } finally {
        releaseProbe();
        view.dispose(); leftBehind.dispose(); await services.stop();
    }
});

it('keeps summary-only history and port work at zero and shares one selected read with overlapping detail on a 10,000-process host', async () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const intervalMs = 2000;
    const scope = '123456789abc';
    const pids = Array.from({ length: 10_000 }, (_, offset) => offset + 100);
    const auxv = Buffer.alloc(32);
    auxv.writeBigUInt64LE(6n); auxv.writeBigUInt64LE(4096n, 8);
    let enumerations = 0;
    let visits = 0;
    let countVisits = false;
    let rss = 3;
    const targetedReads: number[] = [];
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'linux', daemonScopeKey: scope,
        censusDependencies: { platform: 'linux', selfPid: 100, logicalCpus: 4, linuxBoundary: {
            readdir: async () => { enumerations++; return pids.map(String); },
            readlink: async () => '/work',
            readFile: async path => {
                if (path.endsWith('/auxv')) return auxv;
                const pid = Number(path.split('/')[2]);
                if (path.endsWith('/status')) return 'Uid:\t1000\n';
                if (path.endsWith('/stat')) {
                    if (countVisits) targetedReads.push(pid);
                    const fields = ['S', String(pid === 101 ? 100 : pid === 102 ? 101 : 1), String(pid), String(pid),
                        '0', '-1', ...Array<string>(5).fill('0'), '12', '8', ...Array<string>(6).fill('0'), String(pid), '4096', String(rss)];
                    return `${pid} (node) ${fields.join(' ')}`;
                }
                if (path.endsWith('/cgroup')) return '0::/user.slice\n';
                if (path.endsWith('/cmdline')) return 'node\0worker.js\0';
                if (path.endsWith('/environ')) return pid === 101 || pid === 102 ? `HAPPIER_PROCESS_OWNER=v1.${scope}.session.s\0` : '';
                throw new Error(`Unexpected procfs path ${path}`);
            },
        } },
        listRoots: snapshot => {
            // Measure visits to rows produced by the real discovery reader,
            // starting after ownership resolution and the initial snapshot.
            if (snapshot.status === 'ok') for (const row of snapshot.rows) {
                const pid = row.pid;
                if (pid > 102) Object.defineProperty(row, 'pid', { get() { if (countVisits) visits++; return pid; } });
            }
            return listHappierProcessRoots({ snapshot, selfPid: 100, platform: 'linux', bootTimeMs: 0,
                daemonScopeKey: scope, trackedSessions: [{ pid: 101, happySessionId: 's', processStartTimeMs: 1010 }] });
        },
    });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const sampler = createMachineVitalsSampler({ readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1,
        monitoring: { mode: 'while_viewing', intervalMs } }), monotonicMs: Date.now, readers: { read: async input => ({ state: 'reporting',
        host: { logicalCores: 4, memoryTotalBytes: 200_000, bootedAt: 0 },
        sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: true, busyPct: 0 },
            memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
            network: { reported: false, reason: 'unavailable' } },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
    }) }, historyStore });
    let portReads = 0;
    const localServiceRoutes = createLocalServiceInventoryRoutes({ registry: createLocalServiceInventoryRegistry(),
        ensureFreshSnapshot: async () => { portReads++; },
    });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind, machineVitals: sampler, localServiceRoutes,
        platform: 'linux', selfPid: 100, bootTimeMs: 0, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'a' }) });
    const controller = new AbortController();
    const request = { kind: 'summary' as const, machineId: 'm', sessionIds: ['s'] };
    const requester = { accountId: 'a', custodianAccountId: 'a' };
    const sortedPids = () => targetedReads.splice(0).sort((a, b) => a - b);
    try {
        await sampler.start();
        const initial = await view.watchScoped(request, requester, controller.signal);
        if (!initial.changed) throw new Error('Expected initial summary');
        expect(initial.answer).toMatchObject({ sessions: [{ result: { total: { processCount: 2, cpuPercent: { reason: 'warming' } } } }] });
        const discoveryCount = enumerations;
        countVisits = true;
        const warming = view.watchScoped({ ...request, cursor: initial.cursor }, requester, controller.signal);
        let measured: Awaited<typeof warming> | undefined;
        void warming.then(result => { measured = result; });
        await vi.advanceTimersByTimeAsync(0);
        expect(measured).toBeUndefined();
        expect(sortedPids()).toEqual([100, 101, 102]);
        await vi.advanceTimersByTimeAsync(intervalMs);
        const known = await warming;
        expect(known).toMatchObject({ answer: { sessions: [{ result: { total: { cpuPercent: { state: 'known', value: 0 } } } }] } });
        if (!known.changed) throw new Error('Expected the settled summary');
        expect(sortedPids()).toEqual([100, 101, 102]);
        const summary = view.watchScoped({ ...request, cursor: known.cursor }, requester, controller.signal);
        let settled = false;
        void summary.then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect(settled).toBe(false);
        expect(sortedPids()).toEqual([100, 101, 102]);
        expect(visits).toBe(0);
        expect(portReads).toBe(0);
        expect(localServiceRoutes.watcherCount()).toBe(0);

        const detail = { kind: 'detail' as const, machineId: 'm', sessionId: 's' };
        const root = await view.watchScoped(detail, requester, controller.signal);
        if (!root.changed || root.answer.kind !== 'detail' || root.answer.state !== 'live'
            || !root.answer.sessionOwner?.root) throw new Error('Expected the Session root for selection');
        const { ref } = root.answer.sessionOwner.root;
        const selected = { ...detail, process: { ref } };
        const opened = await view.watchScoped(selected, requester, controller.signal);
        if (!opened.changed || opened.answer.kind !== 'detail' || opened.answer.state !== 'live')
            throw new Error('Expected the selected Process Detail');
        // If summary ticks appended history, the selected row would expose that prefix here.
        expect(opened.answer.process?.history).toBeUndefined();
        const overlap = view.watchScoped({ ...selected, cursor: opened.cursor }, requester, controller.signal);
        await vi.advanceTimersByTimeAsync(0);
        expect(localServiceRoutes.watcherCount()).toBe(1);
        rss = 4;
        await vi.advanceTimersByTimeAsync(intervalMs);
        expect(await summary).toMatchObject({ answer: { sessions: [{ result: { total: { memoryBytes: { state: 'known', value: 32768 } } } }] } });
        expect(await overlap).toMatchObject({ answer: { process: { row: { ref },
            history: [expect.objectContaining({ memoryBytes: 16_384, cpuPercent: 0 })] } } });
        expect(sortedPids()).toEqual([100, 101, 102]);
        expect(visits).toBe(0);
        expect(enumerations).toBe(discoveryCount);
        expect(localServiceRoutes.watcherCount()).toBe(0);
    } finally { controller.abort(); view.dispose(); leftBehind.dispose(); await sampler.stop(); }
});
