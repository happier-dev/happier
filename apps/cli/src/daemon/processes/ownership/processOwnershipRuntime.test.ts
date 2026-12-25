import { emptyVitalsHistoryStore as historyStore } from '@/daemon/vitals/history/emptyVitalsHistoryStore.testkit';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localServiceProcfsFixture } from '@/daemon/local/services/inventory/platform/censusFixture.testkit';
import { listHappierProcessRoots } from '../roots/listHappierProcessRoots';
import { createProcessOwnershipRuntime } from './processOwnershipRuntime';
import { createProcessActionExecutor } from '../actions/processActionExecutor';
import { createMachineProcessesView } from '../view/createMachineProcessesView';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createLeftBehindPass } from '../leftBehind/leftBehindPass';

describe('processOwnershipRuntime root observation boundary', () => {
    it('keeps genuinely unreadable or unsupported cgroups unknown without weakening an ordinary live parent proof', async () => {
        const id = 'd'.repeat(64);
        for (const unavailable of ['denied', 'unsupported-layout'] as const) {
            const procfs = localServiceProcfsFixture([{ pid: 20 }, { pid: 30 }, { pid: 31, ppid: 30 }]);
            const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', platform: 'linux',
                censusDependencies: { platform: 'linux', linuxBoundary: { ...procfs, readFileSync: path => {
                    if (/^\/proc\/(20|31)\/cgroup$/u.test(path)) {
                        if (unavailable === 'denied') throw Object.assign(new Error('procfs denied'), { code: 'EACCES' });
                        return `11:memory:/docker/${id}\n10:cpu,cpuacct:/docker/${id}\n`;
                    }
                    return procfs.readFileSync(path);
                } } },
                listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', trackedSessions: [{ pid: 30,
                    happySessionId: 'ordinary-session', processStartTimeMs: snapshot.rows.find(row => row.pid === 30)!.start.startTimeMs }],
                    nativeContainers: [{ pid: 20, owner: { kind: 'container', serverId: 'home', machineId: 'machine', serviceId: 'production/web',
                        containerId: id, composeProject: 'production', composeService: 'web', environmentId: 'environment' } }] }) });
            const read = await runtime.readOwners({ freshness: 'fresh' });
            expect(read.status).toBe('ok');
            if (read.status !== 'ok') throw new Error('Expected a readable process identity census');
            expect(read.snapshot.partial?.find(row => row.pid === 20)?.missing).toContain('cgroup');
            expect(read.rows.find(row => row.pid === 20)).toMatchObject({ owner: null, level: 'unknown' });
            expect(read.rows.find(row => row.pid === 31)).toMatchObject({ owner: { kind: 'session', sessionId: 'ordinary-session' }, level: 'proven' });
        }
    });
    it('keeps every living process with its owner when others end in the middle of the read', async () => {
        const procfs = localServiceProcfsFixture([{ pid: 30 }, { pid: 31, ppid: 30 }, { pid: 32, ppid: 30 },
            { pid: 33, ppid: 32 }, { pid: 40 }, { pid: 41, ppid: 40 }]);
        const gone = (path: string) => { throw Object.assign(new Error(`Absent process ${path}`), { code: 'ENOENT' }); };
        const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', platform: 'linux',
            censusDependencies: { platform: 'linux', linuxBoundary: { ...procfs, readFileSync: path => {
                // 32 ends after the directory was listed. 31 and 41 end after their first two files were read.
                if (path.startsWith('/proc/32/') || /^\/proc\/(31|41)\/(?!stat$|status$)/u.test(path)) return gone(path);
                // 33 lost its parent 32 and is known by its marker only.
                if (path === '/proc/33/environ') return 'HAPPIER_PROCESS_OWNER=v1.123456789abc.session.living\0';
                return procfs.readFileSync(path);
            }, readlinkSync: path => /^\/proc\/(31|32|41)\//u.test(path) ? gone(path) : procfs.readlinkSync(path) } },
            listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: '123456789abc', trackedSessions: [{
                pid: 30, happySessionId: 'living', processStartTimeMs: snapshot.rows.find(row => row.pid === 30)!.start.startTimeMs }] }) });
        const read = await runtime.readOwners({ freshness: 'fresh' });
        if (read.status !== 'ok') throw new Error('One ended process must not make the whole read fail');
        const owned = Object.fromEntries(read.rows.filter(row => row.pid !== process.pid).map(row => [row.pid, [row.owner, row.level]]));
        const living = { kind: 'session', sessionId: 'living' };
        expect(owned).toEqual({ 30: [living, 'proven'], 31: [living, 'proven'], 33: [living, 'proven'],
            40: [null, 'not_happier'], 41: [null, 'unknown'] });
    });
    it('requires current Environment read before native process disclosure and refuses raw controls without another census owner', async () => {
        const id = 'b'.repeat(64);
        const nativeOwner = { kind: 'container' as const, serverId: 'home', machineId: 'machine',
            serviceId: 'production/web', containerId: id, composeProject: 'production', composeService: 'web', environmentId: 'environment' };
        const procfs = localServiceProcfsFixture([{ pid: 20, uid: '0', command: ['worker', '--token', 'private-token'] },
            { pid: 21, ppid: 20, uid: '0', command: ['worker-child'] }]);
        let nativeReads = 0;
        let signals = 0;
        const censusDependencies = { platform: 'linux' as const, linuxBoundary: { ...procfs,
            readdir: async (path: string) => { nativeReads++; return procfs.readdir(path); },
            readFileSync: (path: string) => path.endsWith('/cgroup') && /^\/proc\/(20|21)\//u.test(path)
                ? `0::/system.slice/docker-${id}.scope` : procfs.readFileSync(path) } };
        const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: '123456789abc', censusDependencies,
            listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', nativeContainers: [{ owner: nativeOwner, pid: 20 }] }) });
        const vitals = createMachineVitalsSampler({ readers: { read: async () => { throw new Error('No metrics demand'); } },
            historyStore });
        const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
        const view = createMachineProcessesView({ platform: 'linux', bootTimeMs: 100, allProcessesVisible: () => false,
            processOwnershipRuntime: runtime, leftBehind, machineVitals: vitals, requesterForOwner: () => null });
        const requester = { accountId: 'reader', custodianAccountId: 'owner' };
        let allowed = false;
        let accessReads = 0;
        const admitted = { ...requester, async canReadEnvironment(target: Readonly<{ serverId: string; environmentId: string }>) {
            expect(target).toEqual({ serverId: 'home', environmentId: 'environment' }); accessReads++; return allowed;
        } };
        try {
            expect((await view.list({ machineId: 'machine' }, requester)).owners).toEqual([]);
            expect((await view.list({ machineId: 'machine' }, admitted)).owners).toEqual([]);
            allowed = true;
            accessReads = 0;
            const before = nativeReads;
            const answers = await Promise.all(Array.from({ length: 8 }, () => view.list({ machineId: 'machine' }, admitted)));
            expect(nativeReads - before).toBe(1);
            expect(accessReads).toBe(8); // One current read per requester disclosure, shared by both service processes.
            expect(answers.every(answer => answer.owners.length === 1 && answer.owners[0].members.length === 2)).toBe(true);
            expect(JSON.stringify(answers)).not.toContain('private-token');
            const member = answers[0].owners[0].members[0];
            allowed = false;
            expect((await view.get({ machineId: 'machine', ref: member.ref }, admitted)).row).toBeNull();
            expect((await view.check({ machineId: 'machine', refs: [member.ref] }, admitted)).checks)
                .toEqual([{ ref: member.ref, present: false, identityEqual: false }]);
            const actions = createProcessActionExecutor({ ownership: runtime, leftBehind, platform: 'linux',
                requesterForOwner: () => null, allProcessesVisible: () => true,
                systemBoundary: { platform: 'linux', censusDependencies, kill() { signals++; }, wait: async () => {} } });
            const target = { ref: member.ref, expect: { level: 'proven' as const, owner: nativeOwner } };
            for (const operation of [actions.executeStop({ machineId: 'machine', targets: [target] }, { accountId: 'owner', isCustodian: true }),
                actions.executeKill({ machineId: 'machine', tree: true, targets: [target] }, { accountId: 'owner', isCustodian: true })]) {
                expect(await operation).toMatchObject({ status: 'refused', outcomes: [{ reasonCode: 'native_service_control_required' }] });
            }
            expect(signals).toBe(0);
        } finally { view.dispose(); leftBehind.dispose(); await vitals.stop(); }
    });

    it('shares the complete passive observation, separates field and attribution demand, and never retains a settled table', async () => {
        const procfs = localServiceProcfsFixture(Array.from({ length: 1000 }, (_, index) => ({ pid: process.pid + index + 1 })));
        let nativeReads = 0;
        const projections: Array<'retained' | 'recover'> = [];
        const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', platform: 'linux',
            censusDependencies: { platform: 'linux', linuxBoundary: { ...procfs,
                readdir: async path => { nativeReads++; return procfs.readdir(path); } } },
            listRoots: (snapshot, options) => {
                projections.push(options.requesterAttribution ?? 'recover');
                return listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: '123456789abc' });
            } });
        const sameDemand = Array.from({ length: 8 }, (_, index) => runtime.readOwners({ freshness: 'shared',
            fields: index % 2 ? ['argv', 'cwd'] : ['cwd', 'argv'] }));
        const answers = await Promise.all(sameDemand);
        expect(answers.every(answer => answer.status === 'ok' && answer.snapshot.rows.length === 1001)).toBe(true);
        expect(nativeReads).toBe(1);
        expect(projections).toEqual(['recover']);

        await Promise.all([runtime.readOwners({ freshness: 'shared', fields: [] }),
            runtime.readOwners({ freshness: 'shared', fields: ['argv'] }),
            runtime.readOwners({ freshness: 'shared', fields: ['argv'], requesterAttribution: 'retained' })]);
        expect(nativeReads).toBe(3);
        expect(projections.slice(1).sort()).toEqual(['recover', 'recover', 'retained']);
        await runtime.readOwners({ freshness: 'shared', fields: ['cwd', 'argv'] });
        expect(nativeReads).toBe(4);
        expect(projections).toHaveLength(5);
        await Promise.all([runtime.readOwners({ freshness: 'fresh', fields: [] }),
            runtime.readOwners({ freshness: 'fresh', fields: [] })]);
        expect(nativeReads).toBe(6);
        expect(projections).toHaveLength(7);
    });

    it('returns typed unavailability for a genuine lifecycle filesystem read failure, never an empty authoritative owner table', async () => {
        const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc',
            censusDependencies: { platform: 'linux', linuxBoundary: localServiceProcfsFixture([]) },
            listRoots: async snapshot => {
                // Genuine missing lifecycle source; only the procfs OS adapter is a fixture.
                await readFile(join(tmpdir(), randomUUID(), 'session-marker.json'), 'utf8');
                return listHappierProcessRoots({ snapshot });
            } });
        await expect(runtime.readOwners({ freshness: 'fresh' })).resolves.toEqual({ status: 'unavailable', reason: 'read_failed' });
        await expect(runtime.resolveSnapshot({ status: 'ok', capturedAtMs: 1000, logicalCpus: 1, rows: [] }))
            .resolves.toEqual({ status: 'unavailable', reason: 'read_failed' });
    });

    it('reads cwd only for listening PIDs when input.listeners is wired and fields omit cwd', async () => {
        const listenerPid = process.pid + 10;
        const otherPids = Array.from({ length: 20 }, (_, index) => process.pid + 20 + index);
        const procfs = localServiceProcfsFixture([
            { pid: listenerPid, cwd: '/workspace/demo' },
            ...otherPids.map(pid => ({ pid, cwd: '/workspace/other' })),
        ]);
        const cwdReads: string[] = [];
        let activeListeners: Array<{ pid?: number; port: number }> = [];
        const runtime = createProcessOwnershipRuntime({
            daemonScopeKey: '123456789abc',
            platform: 'linux',
            listeners: () => activeListeners.map(item => ({
                pid: item.pid,
                protocol: 'tcp' as const,
                host: '127.0.0.1',
                port: item.port,
            })),
            censusDependencies: {
                platform: 'linux',
                linuxBoundary: {
                    ...procfs,
                    readlinkSync: path => {
                        if (path.endsWith('/cwd')) cwdReads.push(path);
                        return procfs.readlinkSync(path);
                    },
                },
            },
            listRoots: snapshot => listHappierProcessRoots({
                snapshot,
                platform: 'linux',
                daemonScopeKey: '123456789abc',
                trackedSessions: [{
                    pid: process.pid,
                    happySessionId: 'session-1',
                    processStartTimeMs: snapshot.rows.find(row => row.pid === process.pid)!.start.startTimeMs,
                }],
            }),
        });

        // 0 listeners -> 0 /cwd reads.
        const noListenerRead = await runtime.readOwners({
            freshness: 'fresh',
            fields: ['cgroup', 'ownershipEnvironment'],
        });
        expect(noListenerRead.status).toBe('ok');
        expect(cwdReads).toEqual([]);

        // 1 listener -> only that 1 listening PID has /cwd read.
        activeListeners = [{ pid: listenerPid, port: 3000 }];
        const oneListenerRead = await runtime.readOwners({
            freshness: 'fresh',
            fields: ['cgroup', 'ownershipEnvironment'],
        });
        expect(oneListenerRead.status).toBe('ok');
        expect(cwdReads).toEqual([`/proc/${listenerPid}/cwd`]);
        if (oneListenerRead.status !== 'ok') throw new Error('expected ok');
        expect(oneListenerRead.snapshot.rows.find(row => row.pid === listenerPid)?.cwd).toBe('/workspace/demo');
        expect(oneListenerRead.snapshot.rows.find(row => row.pid === otherPids[0])?.cwd).toBeUndefined();
    });
});
