import { expect, it } from 'vitest';
import { MachineProcessesAnswerV1Schema, MachineProcessesScopedDetailV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import type { ProcessCensusSnapshot } from '@/processes/census/processCensus';
import { createHappierLinuxScopeName, formatProcessOwnerTag, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { listHappierProcessRoots } from '../roots/listHappierProcessRoots';
import { resolveProcessOwnership } from '../ownership/resolveProcessOwnership';
import { indexProcessDiscovery, projectMachineProcesses } from './projectMachineProcesses';
import { toScopedDetail } from './projectScopedMachineProcesses';
import { resolveProcessOwnerRequester, type ProcessOwnerRootSource } from '../ownership/resolveProcessOwnerRequester';
import type { HappierProcessRoot, ResolvedProcessOwnership } from '../ownership/types';
import type { NormalizedLocalServiceInventorySnapshot } from '@/daemon/local/services/inventory/scanner';
import { processRef } from './processRef';
import { buildMachineProcessesView } from '../../../../../ui/sources/components/machines/processes/processesPresentation';
import { resolveProcessesOwnerStopTarget } from '../../../../../ui/sources/components/machines/processes/resolveProcessesOwnerStopTarget';

it('carries the native Session root through the compact wire answer into the widget Action target', () => {
    // The OS census is the system boundary. Root identity, ownership, strict wire admission,
    // and the UI presentation model all run through their production owners.
    const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = {
        status: 'ok', capturedAtMs: 100_000, logicalCpus: 4,
        rows: [{ pid: 10, ppid: 1 }, { pid: 20, ppid: 1 }, { pid: 21, ppid: 20 }].map(row => ({
            ...row, name: 'happier', start: { startTimeMs: row.pid, native: `linux-proc:${row.pid}` },
            principal: { kind: 'uid', value: '1' }, memory: { bytes: row.pid, kind: 'rss' }, cpuTimeUs: 0,
        })),
    };
    const roots = listHappierProcessRoots({ snapshot, selfPid: 10, platform: 'linux', bootTimeMs: 1000,
        daemonScopeKey: '123456789abc', trackedSessions: [{ pid: 20, processStartTimeMs: 20, happySessionId: 'owner-session' }] });
    const rows = resolveProcessOwnership({ snapshot, roots, daemonPrincipal: snapshot.rows[0].principal,
        daemonScopeKey: '123456789abc', platform: 'linux' });
    const answer = MachineProcessesAnswerV1Schema.parse(projectMachineProcesses({ status: 'ok', snapshot, roots, rows },
        { machineId: 'machine', scope: 'happier', view: 'owners' }, { accountId: 'owner', custodianAccountId: 'owner' },
        { platform: 'linux', selfPid: 10, allProcessesVisible: false, confirmed: [], bootTimeMs: 1000,
            requesterForOwner: () => ({ accountId: 'owner', displayName: 'Owner' }) }));
    const rootRef = processRef(20, snapshot.rows[1].start);
    expect(answer.owners.find(row => row.rowId === 'session:owner-session')).toMatchObject({
        root: { ref: rootRef, level: 'proven' }, canStartAgain: true, members: [],
        totals: { processCount: 2, memoryBytes: 41 },
    });
    const view = buildMachineProcessesView({ answer, scope: 'happier', ownersOnly: true,
        sort: { key: 'memory', direction: 'descending' } });
    const item = view.items.find(row => row.key === 'o:session:owner-session');
    if (item?.kind !== 'owner') throw new Error('Expected the physical Session owner in Processes');
    expect(resolveProcessesOwnerStopTarget(item)).toEqual({ ref: rootRef,
        expect: { level: 'proven', owner: { kind: 'session', sessionId: 'owner-session' } } });
});

it('carries the hosted Session lifecycle fact through strict Machine and Session views without claiming the shared native host', () => {
    const happierHomeDir = '/happier';
    const daemonScopeKey = resolveProcessOwnerScopeKey(happierHomeDir, 'linux');
    const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = {
        status: 'ok', capturedAtMs: 100_000, logicalCpus: 4,
        rows: [
            { pid: 10, ppid: 1 },
            { pid: 20, ppid: 10 },
            { pid: 21, ppid: 20, sessionId: 'hosted-one' },
            { pid: 22, ppid: 20, sessionId: 'hosted-two' },
        ].map(({ sessionId, ...row }) => ({
            ...row, name: 'happier', start: { startTimeMs: row.pid, native: `linux-proc:${row.pid}` },
            principal: { kind: 'uid', value: '1' }, memory: { bytes: row.pid, kind: 'rss' }, cpuTimeUs: 0,
            ownerTag: formatProcessOwnerTag({ happierHomeDir, platform: 'linux',
                owner: sessionId ? { kind: 'session', sessionId } : { kind: 'happier' } }),
        })),
    };
    const target = { serverId: 'home', machineId: 'machine', installationId: 'install' };
    const requester = { accountId: 'owner', custodianAccountId: 'owner' };
    const roots = listHappierProcessRoots({ snapshot, selfPid: 10, platform: 'linux', bootTimeMs: 1000, daemonScopeKey,
        trackedSessions: ['hosted-one', 'hosted-two'].map(happySessionId => ({
            pid: 20, processStartTimeMs: 20, happySessionId, hostedSession: hostedSessionFixture(),
            requesterWorkAttributionV1: { ...target, accountId: requester.accountId },
        })) });
    const rows = resolveProcessOwnership({ snapshot, roots, daemonPrincipal: snapshot.rows[0].principal,
        daemonScopeKey, platform: 'linux' });
    const discovery = { status: 'ok' as const, snapshot, roots, rows };
    const options = { platform: 'linux' as const, selfPid: 10, allProcessesVisible: false, confirmed: [], bootTimeMs: 1000,
        requesterForOwner: (owner: HappierProcessRoot['owner'], allRoots: ProcessOwnerRootSource) =>
            resolveProcessOwnerRequester(owner, allRoots, { target, custodianAccountId: requester.custodianAccountId }) };

    const answer = MachineProcessesAnswerV1Schema.parse(projectMachineProcesses(discovery,
        { machineId: target.machineId, scope: 'happier', view: 'owners' }, requester, options));
    expect(rows.find(row => row.pid === 20)).toMatchObject({ owner: { kind: 'happier' }, level: 'proven' });
    const view = buildMachineProcessesView({ answer, scope: 'happier', ownersOnly: true,
        sort: { key: 'memory', direction: 'descending' } });
    for (const sessionId of ['hosted-one', 'hosted-two']) {
        const item = view.items.find(row => row.key === `o:session:${sessionId}`);
        if (item?.kind !== 'owner') throw new Error('Expected the hosted Session owner in Processes');
        expect(item).toMatchObject({ rootRef: null, processCount: 1 });
        expect(resolveProcessesOwnerStopTarget(item)).toEqual({ ref: processRef(20, snapshot.rows[1].start),
            expect: { level: 'proven', owner: { kind: 'session', sessionId } } });
    }

    const sessionId = 'hosted-two';
    const tree = projectMachineProcesses(discovery, { machineId: target.machineId, scope: 'happier', view: 'tree', sessionId },
        requester, options);
    const detail = MachineProcessesScopedDetailV1Schema.parse(toScopedDetail({
        kind: 'detail', sessionId, platform: tree.platform, evidenceModel: tree.evidenceModel,
    }, tree.owners, indexProcessDiscovery(discovery), new Map(), snapshot.capturedAtMs));
    expect(detail).toMatchObject({ state: 'live', sessionOwner: { owner: { kind: 'session', sessionId }, hostedSession: true,
        members: [{ pid: 22, level: 'proven' }] }, associatedOwners: [] });
});

it('gives every Session in the shared host its own row when the host holds no process of theirs', () => {
    const happierHomeDir = '/happier';
    const daemonScopeKey = resolveProcessOwnerScopeKey(happierHomeDir, 'linux');
    const tag = (owner: Parameters<typeof formatProcessOwnerTag>[0]['owner']) => formatProcessOwnerTag({ happierHomeDir, platform: 'linux', owner });
    // An Agent's own server runs in a unit named after the server, which this daemon doesn't know.
    const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = {
        status: 'ok', capturedAtMs: 100_000, logicalCpus: 4,
        rows: [
            { pid: 10, ppid: 1, ownerTag: tag({ kind: 'happier' }) },
            { pid: 20, ppid: 10, ownerTag: tag({ kind: 'happier' }) },
            { pid: 21, ppid: 20, ownerTag: tag({ kind: 'service', serviceId: 'agent-server' }) },
        ].map(row => ({
            ...row, name: 'node', start: { startTimeMs: row.pid, native: `linux-proc:${row.pid}` },
            principal: { kind: 'uid', value: '1' }, memory: { bytes: row.pid, kind: 'rss' }, cpuTimeUs: 0,
        })),
    };
    const target = { serverId: 'home', machineId: 'machine', installationId: 'install' };
    const people = { 'own-session': 'owner', 'guest-session': 'guest' };
    const roots = listHappierProcessRoots({ snapshot, selfPid: 10, platform: 'linux', bootTimeMs: 1000, daemonScopeKey,
        trackedSessions: Object.entries(people).map(([happySessionId, accountId]) => ({
            pid: 20, processStartTimeMs: 20, happySessionId, hostedSession: hostedSessionFixture(),
            requesterWorkAttributionV1: { ...target, accountId },
        })) });
    const rows = resolveProcessOwnership({ snapshot, roots, daemonPrincipal: snapshot.rows[0].principal, daemonScopeKey, platform: 'linux' });
    const read = (accountId: string, view: 'tree' | 'owners' = 'tree') => MachineProcessesAnswerV1Schema.parse(projectMachineProcesses(
        { status: 'ok', snapshot, roots, rows }, { machineId: target.machineId, scope: 'happier', view },
        { accountId, custodianAccountId: 'owner' },
        { platform: 'linux', selfPid: 10, allProcessesVisible: false, confirmed: [], bootTimeMs: 1000,
            requesterIdentities: new Map([['guest', { accountId: 'guest', displayName: 'Ben' }]]),
            requesterForOwner: (owner, allRoots) => resolveProcessOwnerRequester(owner, allRoots, { target, custodianAccountId: 'owner' }) }));

    const hostRef = processRef(20, snapshot.rows[1].start);
    for (const view of ['tree', 'owners'] as const) {
        const answer = read('owner', view);
        expect(answer.owners.filter(row => row.owner.kind === 'session')).toEqual([
            expect.objectContaining({ rowId: 'session:own-session', hostedSession: true, root: { ref: hostRef, level: 'proven' },
                members: [], totals: { processCount: 0, memoryBytes: null } }),
            expect.objectContaining({ rowId: 'session:guest-session', hostedSession: true, requester: { accountId: 'guest', displayName: 'Ben' } }),
        ]);
        expect(answer.owners[0]!.requester).toBeUndefined();
    }
    expect(read('guest').owners.map(row => row.rowId)).toEqual(['session:guest-session']);

    const shown = buildMachineProcessesView({ answer: read('owner'), scope: 'happier', sort: { key: 'memory', direction: 'descending' } });
    const guest = shown.items.find(row => row.key === 'o:session:guest-session');
    if (guest?.kind !== 'owner') throw new Error('Expected the guest Session in Processes');
    // The shared process is never offered as this Session's own tree to kill.
    expect(guest.rootRef).toBeNull();
    expect(resolveProcessesOwnerStopTarget(guest)).toEqual({ ref: hostRef,
        expect: { level: 'proven', owner: { kind: 'session', sessionId: 'guest-session' } } });
    expect(shown.items.find(row => row.kind === 'process' && row.row.pid === 20)).toMatchObject({ hostedSessionCount: 2 });
});

it.each(['own unit', 'shared unit'] as const)('counts the Agent server a Session in the shared host started to that Session only (%s)', unit => {
    const happierHomeDir = '/happier';
    const daemonScopeKey = resolveProcessOwnerScopeKey(happierHomeDir, 'linux');
    const tag = (owner: Parameters<typeof formatProcessOwnerTag>[0]['owner']) => formatProcessOwnerTag({ happierHomeDir, platform: 'linux', owner });
    const daemonUnit = `/${createHappierLinuxScopeName(tag({ kind: 'happier' }))}`;
    const server = (serviceId: string) => { const ownerTag = tag({ kind: 'service', serviceId });
        return { ownerTag, cgroup: unit === 'own unit' ? `/${createHappierLinuxScopeName(ownerTag)}` : daemonUnit }; };
    const guestServer = server('guest-server');
    const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = {
        status: 'ok', capturedAtMs: 100_000, logicalCpus: 4,
        rows: [
            { pid: 10, ppid: 1, ownerTag: tag({ kind: 'happier' }), cgroup: daemonUnit },
            { pid: 20, ppid: 10, ownerTag: tag({ kind: 'happier' }), cgroup: daemonUnit },
            { pid: 21, ppid: 20, ...guestServer },
            { pid: 22, ppid: 21, ...guestServer },
            { pid: 23, ppid: 20, ...server('server-of-an-ended-session') },
        ].map(row => ({
            ...row, name: 'node', start: { startTimeMs: row.pid, native: `linux-proc:${row.pid}` },
            principal: { kind: 'uid', value: '1' }, memory: { bytes: row.pid, kind: 'rss' }, cpuTimeUs: 0,
        })),
    };
    const roots = listHappierProcessRoots({ snapshot, selfPid: 10, platform: 'linux', bootTimeMs: 1000, daemonScopeKey,
        sessionServices: [{ sessionId: 'guest-session', instanceId: 'guest-server' }, { sessionId: 'ended-session', instanceId: 'server-of-an-ended-session' }],
        trackedSessions: ['own-session', 'guest-session'].map(happySessionId => ({
            pid: 20, processStartTimeMs: 20, happySessionId, hostedSession: hostedSessionFixture() })) });
    const rows = resolveProcessOwnership({ snapshot, roots, daemonPrincipal: snapshot.rows[0].principal, daemonScopeKey, platform: 'linux' });
    const answer = MachineProcessesAnswerV1Schema.parse(projectMachineProcesses({ status: 'ok', snapshot, roots, rows },
        { machineId: 'machine', scope: 'happier' }, { accountId: 'owner', custodianAccountId: 'owner' },
        { platform: 'linux', selfPid: 10, allProcessesVisible: false, confirmed: [], bootTimeMs: 1000,
            requesterForOwner: () => ({ accountId: 'owner', displayName: 'Owner' }) }));
    const row = (sessionId: string) => answer.owners.find(owner => owner.rowId === `session:${sessionId}`);
    expect(row('guest-session')).toMatchObject({ members: [{ pid: 21, level: 'proven' }, { pid: 22, level: 'proven' }],
        totals: { processCount: 2, memoryBytes: 43 }, root: { ref: processRef(20, snapshot.rows[1].start) } });
    expect(row('own-session')).toMatchObject({ members: [], totals: { processCount: 0, memoryBytes: null } });
    expect(row('ended-session')).toBeUndefined();
    expect(rows.filter(item => item.owner?.kind === 'session').map(item => item.pid)).toEqual([21, 22]);
});

it.each(['after a daemon restart', 'after its Stop'] as const)('shows the server an ended Session left running as left behind (%s)', when => {
    const daemonScopeKey = resolveProcessOwnerScopeKey('/happier', 'linux');
    const tag = (owner: Parameters<typeof formatProcessOwnerTag>[0]['owner']) => formatProcessOwnerTag({ happierHomeDir: '/happier', platform: 'linux', owner });
    const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = {
        status: 'ok', capturedAtMs: 100_000, logicalCpus: 4,
        rows: [{ pid: 10, ppid: 1, ownerTag: tag({ kind: 'happier' }) }, { pid: 21, ppid: 1, ownerTag: tag({ kind: 'service', serviceId: 'its-server' }) }]
            .map(row => ({ ...row, name: 'node', start: { startTimeMs: row.pid }, principal: { kind: 'uid', value: '1' },
                memory: { bytes: row.pid, kind: 'rss' }, cpuTimeUs: 0 })),
    };
    const owner = { kind: 'session', sessionId: 'ended-session' } as const;
    const restarted = when === 'after a daemon restart';
    const roots = listHappierProcessRoots({ snapshot, selfPid: 10, platform: 'linux', bootTimeMs: 1000, daemonScopeKey,
        ...(restarted ? { sessionServices: [{ sessionId: owner.sessionId, instanceId: 'its-server' }] } : {}),
        endedRoots: [{ owner, pid: 20, processStartTimeMs: 20, live: false, endedAtMs: 50_000,
            ...(restarted ? {} : { serviceIds: ['its-server'] }) }] });
    expect(resolveProcessOwnership({ snapshot, roots, daemonPrincipal: snapshot.rows[0].principal, daemonScopeKey, platform: 'linux' })
        .find(row => row.pid === 21)).toMatchObject({ owner, ownerEnded: true, level: 'left_behind' });
});

it('visits unmatched roots and inventory entries once and resolves requester evidence once per owner', () => {
    const target = { serverId: 'home', machineId: 'machine', installationId: 'install' };
    const context = { target, custodianAccountId: 'owner' };
    const snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }> = {
        status: 'ok', capturedAtMs: 100_000, logicalCpus: 4,
        rows: Array.from({ length: 100 }, (_, i) => ({
            pid: i + 10, ppid: 1, name: 'worker', start: { startTimeMs: i + 10 },
            principal: { kind: 'uid', value: '1' }, memory: null, cpuTimeUs: 0,
        })),
    };
    const roots: HappierProcessRoot[] = [];
    const rows: ResolvedProcessOwnership[] = snapshot.rows.map((row, i) => {
        const group = Math.floor(i / 2);
        const owner = group === 1 || group === 2 ? { kind: 'terminal', terminalId: String(group), sessionId: '3' } as const
            : { kind: 'session', sessionId: String(group) } as const;
        roots.push({ owner, pid: row.pid, start: row.start, live: true, ownerCreatedAtMs: row.pid,
            ...(owner.kind === 'session' ? { requesterWorkAttributionV1: { ...target, accountId: i === 99 ? 'conflicting' : 'owner' } } : {}) });
        return { ...row, owner, ownerEnded: false, level: 'proven', evidence: [], chain: [] };
    });
    let rootVisits = 0;
    roots.push(...Array.from({ length: 50 }, (_, i): HappierProcessRoot => ({
        get owner() { rootVisits++; return { kind: 'session', sessionId: 'historical-' + i }; },
        pid: i + 1000, start: { startTimeMs: 0 }, live: false, ownerCreatedAtMs: 0,
    })));
    let inventoryVisits = 0;
    const entries: NormalizedLocalServiceInventorySnapshot['entries'] = Array.from({ length: 3 }, (_, i) => ({
        id: 'listener-' + i, machineId: 'machine', address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        port: 5173 + i, protocol: 'tcp', detectedAt: 1, lastSeenAt: 1,
        get state() { inventoryVisits++; return 'listening'; }, source: 'detected', labels: [], confidence: 'high',
        processOwnershipConfidence: 'high', workspaceAssociationConfidence: 'high', diagnostics: [],
        provenance: { process: { pid: 10, processStartTimeMs: i === 0 ? 10 : i === 1 ? 9 : undefined, lineagePids: [10], command: 'worker', redacted: true } },
    }));
    let requesterReads = 0;
    const answer = projectMachineProcesses({ status: 'ok', snapshot, roots, rows },
        { machineId: 'machine', scope: 'happier', view: 'tree' }, { accountId: 'owner', custodianAccountId: 'owner' },
        { platform: 'linux', selfPid: 10, allProcessesVisible: false, confirmed: [], bootTimeMs: 0,
            ports: { v: 1, machineId: 'machine', generatedAt: 1, refreshState: 'idle', entries, diagnostics: [] },
            requesterForOwner: (owner, allRoots) => {
                requesterReads++;
                return resolveProcessOwnerRequester(owner, allRoots, context);
            } });
    expect(answer.owners).toHaveLength(49);
    expect(answer.owners[0]).toMatchObject({ root: { ref: processRef(10, rows[0].start) },
        members: [{ ports: [{ port: 5173 }, { port: 5175 }] }, { pid: 11 }] });
    expect({ requesterReads, rootVisits, inventoryVisits }).toEqual({ requesterReads: 50, rootVisits: 50, inventoryVisits: 3 });
});
