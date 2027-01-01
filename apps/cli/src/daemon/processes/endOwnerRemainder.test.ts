import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createProcessOwnershipRuntime, resolveLinuxHappierAllowedUids } from './ownership/processOwnershipRuntime';
import { createEndOwnerRemainder } from './endOwnerRemainder';
import { readProcessCensus, type ProcessStartIdentity } from '@/processes/census/processCensus';
import type { ProcessCensusDependencies } from '@/processes/census/processCensus';
import { equalProcessStart, type HappierProcessRoot } from './ownership/types';
import { readTestProcessPid, spawnInlineNodeParentWithChild, waitForProcessExit } from '@/testkit/process/spawn';
import { SESSION_HOST_HANDOVER_EXIT_CODE } from '@/session/transport/rpc/localSessionRpcChannel';
import { createTerminalAttachmentId, type BoundTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import type { TerminalHostAdapter } from '@happier-dev/agents';
import {
    createDisconnectedTerminalHostResumeLifecycle, stopDisconnectedTerminalHostCandidate,
} from '../startup/disconnectedTerminalHostResumeLifecycle';
import { resolveDisconnectedTerminalHostResumeGate, type DisconnectedTerminalHostCandidate } from '../sessions/disconnectedTerminalHostSupervision';
import { createStopSession } from '../sessions/stopSession';
import { createOnChildExited } from '../sessions/onChildExited';
import { waitForTrackedRunnerProcessesExit } from '../sessions/waitForTrackedRunnerProcessesExit';
import { listHappierProcessRoots } from './roots/listHappierProcessRoots';
import { createLeftBehindPass } from './leftBehind/leftBehindPass';
import type { TrackedSession } from '../types';
import { hostedSessionFixture } from '../testkit/hostedSession.testkit';
import { formatProcessOwnerTag, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { spawn } from 'node:child_process';
import { createHappierLinuxScopeName } from '../platform/linux/systemdUserResourceGovernor';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

it.skipIf(process.platform !== 'linux')('ends a fully departed owner without re-reading the whole machine to terminate nothing', async () => {
    const scope = '123456789abc';
    const owner = { kind: 'session', sessionId: `departed-${randomUUID()}` } as const;
    let wholeHostCensuses = 0;
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', linuxBoundary: {
        readFile, readlink,
        readdir: async (path: string) => { if (path === '/proc') wholeHostCensuses++; return await readdir(path); },
    } };
    const runtime = createProcessOwnershipRuntime({ daemonScopeKey: scope, censusDependencies,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, daemonScopeKey: scope, trackedSessions: [], endedRoots: [] }) });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    try {
        const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: scope,
            retainEndedRoots: () => {}, firstPass: leftBehind.firstPass, systemBoundary: { censusDependencies } });
        expect(await remainder.end(owner)).toEqual({ status: 'complete', outcomes: [] });
        // One ownership view plus the left-behind pass; nothing to signal, so no terminator rounds.
        expect(wholeHostCensuses).toBe(2);
    } finally { leftBehind.dispose?.(); }
});

it.skipIf(process.platform !== 'linux').each([
    { evidence: 'fence', signalDenied: false }, { evidence: 'fence', signalDenied: true },
    { evidence: 'marker', signalDenied: false },
    { evidence: 'marker', signalDenied: false, handover: 'stop-after' },
    { evidence: 'marker', signalDenied: true, handover: 'stop-after' },
    { evidence: 'marker', signalDenied: false, handover: 'stop-during' },
    { evidence: 'marker', signalDenied: false, handover: 'stop-before-candidate-publication' },
    { evidence: 'marker', signalDenied: false, handover: 'stop-intent-pending-at-exit' },
    { evidence: 'marker', signalDenied: false, handover: 'stop-at-original-exit' },
])('settles a detached native member with $evidence evidence (signal denied=$signalDenied, handover=$handover)', async ({ evidence, signalDenied, handover }) => {
    const scope = '123456789abc';
    const owner = { kind: 'session', sessionId: `detached-fence-stop-${randomUUID()}` } as const;
    const unit = createHappierLinuxScopeName(`v1.${scope}.session.${owner.sessionId}`)!;
    const prefix = `/user.slice/happier-jobs.slice/${unit}`;
    const ownerTag = `v1.${scope}.session.${owner.sessionId}`;
    const fixtureLifetimeMs = 20_000;
    const fixtureStartedAt = Date.now();
    // The intermediate exits before Stop. Fence-only children have an empty
    // environment; marker-only children have no constructed cgroup evidence.
    const nativeScript = handover
        ? `process.on('SIGHUP', () => {}); process.stdout.write(String(process.pid)); setTimeout(() => {}, ${fixtureLifetimeMs});`
        : `setTimeout(() => {}, ${fixtureLifetimeMs});`;
    const parent = spawn(process.execPath, ['-e', `
        const result = require('node:child_process').spawnSync(process.execPath, ['-e', \`
            const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(nativeScript)}], {
                detached: true, stdio: ${handover ? "['ignore', 'pipe', 'ignore']" : "'ignore'"}, env: ${JSON.stringify(evidence === 'marker' ? { HAPPIER_PROCESS_OWNER: ownerTag } : {})}
            });
            ${handover
                ? `child.stdout.once('data', pid => { process.stdout.write(pid); child.stdout.destroy(); child.unref(); });`
                : `process.stdout.write(String(child.pid)); child.unref();`}
        \`], { encoding: 'utf8' });
        process.stdout.write(result.stdout + '\\n');
        ${handover
            ? `process.stdin.once("data", () => process.exit(${SESSION_HOST_HANDOVER_EXIT_CODE}));`
            : `setTimeout(() => {}, ${fixtureLifetimeMs});`}
    `], { stdio: [handover ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const nativeKill = process.kill.bind(process);
    let childIdentity: { pid: number; start: ProcessStartIdentity } | undefined;
    let leftBehind: ReturnType<typeof createLeftBehindPass> | undefined;
    try {
        const childPid = await readTestProcessPid(parent);
        const retained: HappierProcessRoot[] = [];
        const censusDependencies: ProcessCensusDependencies = { platform: 'linux', linuxBoundary: {
            readdir, readlink,
            async readFile(path, encoding) {
                const pid = Number(path.split('/')[2]);
                if (evidence === 'fence' && path.endsWith('/cgroup') && [parent.pid, childPid].includes(pid)) return `0::${prefix}\n`;
                return readFile(path, encoding);
            },
        } };
        const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
        if (initial.status !== 'ok') throw new Error('Native census unavailable');
        const root = initial.rows.find(row => row.pid === parent.pid)!;
        const child = initial.rows.find(row => row.pid === childPid)!;
        childIdentity = { pid: child.pid, start: child.start };
        expect(child.ppid).not.toBe(parent.pid);
        expect(child.ownerTag).toBe(evidence === 'marker' ? ownerTag : undefined);
        const exitObserved = Promise.withResolvers<void>();
        const stopAddressed = Promise.withResolvers<void>();
        let exitSettled = false;
        const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(root.pid), pid: root.pid, processStartTimeMs: root.start.startTimeMs,
            happySessionId: owner.sessionId, startedBy: 'daemon', childProcess: handover ? undefined : parent, linuxLaunchUnit: unit,
            ...(handover === 'stop-at-original-exit' ? { stopRequestedAtMs: Date.now() } : {}),
            ...(handover ? { reattachedFromDiskMarker: true, hostedSession: hostedSessionFixture({
                observed: exitObserved.promise,
                hasReportedCommandEnd: () => exitSettled,
                end: async () => {
                    stopAddressed.resolve();
                    return { status: 'termination_requested' };
                },
            }) } : {}) };
        const sessions = new Map([[tracked.trackingKey, tracked]]);
        const runtime = createProcessOwnershipRuntime({ daemonScopeKey: scope, censusDependencies,
            listRoots: snapshot => listHappierProcessRoots({ snapshot, daemonScopeKey: scope,
                trackedSessions: sessions.values(), endedRoots: retained }) });
        leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
        const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: scope,
            retainEndedRoots: roots => { retained.push(...roots); }, firstPass: leftBehind.firstPass,
            systemBoundary: { censusDependencies,
                kill: (pid, signal) => signalDenied && pid === childPid ? true : nativeKill(pid, signal) } });
        if (handover) {
            const departed = once(parent, 'exit');
            parent.stdin!.end('handover');
            await expect(departed).resolves.toEqual([SESSION_HOST_HANDOVER_EXIT_CODE, null]);
            const view = await runtime.readOwners({ freshness: 'fresh', requesterAttribution: 'retained' });
            if (view.status !== 'ok') throw new Error('Native ownership view unavailable after host departure');
            expect(view.rows.find(row => row.pid === childPid)).toMatchObject({
                owner, evidence: expect.arrayContaining([expect.objectContaining({ kind: 'marker', state: 'met' })]),
            });
            const attachmentId = createTerminalAttachmentId();
            const candidate: DisconnectedTerminalHostCandidate = {
                sessionId: owner.sessionId, trackingKey: tracked.trackingKey, pid: tracked.pid, happyHomeDir: tmpdir(), attachmentId,
                handle: { attachmentId, kind: 'tmux', sessionName: 'native-terminal', paneId: '%1',
                    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
                controlDescriptorAvailable: true,
            };
            let disconnected: DisconnectedTerminalHostCandidate | null = null;
            const lifecycle = createDisconnectedTerminalHostResumeLifecycle({
                unresolvedTerminalHostSessionIds: new Set(), clearUnresolvedTerminalHostSession: () => {},
                findDisconnectedCandidate: () => disconnected,
                // The native child is real; this terminal-adapter substitute supplies only the exact pane identity.
                resolveResumeGateForCandidate: async current => current.admittedHandover ?? resolveDisconnectedTerminalHostResumeGate({
                    state: 'recoverable_unservable', reason: 'runner_absent', panePid: childPid,
                }, { controlDescriptorAvailable: current.controlDescriptorAvailable, retainedTerminalRecovery: 'adopt' }),
                retireCandidate: request => {
                    if (disconnected?.attachmentId === request.attachmentId) disconnected = null;
                },
            });
            let descriptor: BoundTerminalHostAttachmentInfo | null = {
                version: 2, attachmentId, sessionId: owner.sessionId,
                handle: { ...candidate.handle, attachmentId }, updatedAt: Date.now(),
            };
            let nativeAliveAtDisposal = false;
            const dispose = vi.fn<TerminalHostAdapter['dispose']>(async () => {
                const snapshot = await readProcessCensus({ freshness: 'fresh', pids: [childPid] });
                if (snapshot.status !== 'ok') throw new Error('Cannot prove the native fixture identity');
                const current = snapshot.rows.find(row => row.pid === childPid);
                if (current && current.state !== 'zombie') {
                    expect(equalProcessStart(current.start, child.start)).toBe(true);
                    nativeAliveAtDisposal = true;
                    // Terminal boundary: detachment can leave an owned native member ignoring hangup.
                    nativeKill(childPid, 'SIGHUP');
                }
            });
            const tmux: TerminalHostAdapter = {
                kind: 'tmux', dispose, createOrAttachHost: async () => candidate.handle,
                interruptTurn: async () => {},
                injectUserPrompt: async () => { throw new Error('No input expected during Stop'); },
                evaluateLiveness: async () => ({ paneAlive: dispose.mock.calls.length === 0, observedAt: Date.now() }),
            };
            const stopBoundaries = {
                ownerRemainder: remainder,
                terminalHostAdapters: { tmux },
                readHostAttachmentState: async () => descriptor
                    ? { status: 'present' as const, info: descriptor } : { status: 'absent' as const },
                removeHostAttachmentInfo: async () => { descriptor = null; return true; },
                areTrackedRunnersExited: async () => waitForProcessExit(root.pid, { timeoutMs: 2000 }),
                waitForTrackedRunnersExit: async () => waitForProcessExit(root.pid, { timeoutMs: 2000 }),
            };
            const stopTracked = createStopSession({ ...stopBoundaries, trackedSessionsByKey: sessions });
            const intentEntered = Promise.withResolvers<void>();
            const intentReceipt = Promise.withResolvers<void>();
            const afterTrackingRetired = handover === 'stop-intent-pending-at-exit';
            const startExplicitStop = () => lifecycle.runStop(owner.sessionId, async () => {
                if (afterTrackingRetired) {
                    // Stop has published its local barrier but still awaits the Home intent receipt.
                    intentEntered.resolve();
                    await intentReceipt.promise;
                }
                const stopOptions = { stoppedByPerson: true } as const;
                const result = await stopTracked(owner.sessionId, stopOptions);
                if (afterTrackingRetired) {
                    expect(result).toMatchObject({ status: 'incomplete', reason: 'tracked_runner_absent' });
                }
                if (result.status !== 'incomplete' || result.reason !== 'tracked_runner_absent' || !disconnected) {
                    return { stopResult: result, ...(disconnected ? { retireCandidate: disconnected } : {}) };
                }
                const selected = disconnected;
                const stopResult = await stopDisconnectedTerminalHostCandidate(selected, stopBoundaries, stopOptions);
                return { stopResult, retireCandidate: selected };
            });
            let racingStop: ReturnType<typeof startExplicitStop> | undefined;
            let racingResume: ReturnType<typeof lifecycle.resolveResumePreGate> | undefined;
            const onUnexpectedExit = vi.fn(async () => {});
            // The Home transport reports inactive; return to the real exit observer to complete local custody.
            const machine = {
                captureMachineSessionTerminal: async (sessionId: string) => ({ v: 1, status: 'already_inactive', sessionId } as const),
                finalizeMachineSessionTerminal: async () => { throw new Error('Already inactive Session was finalized again'); },
                enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('The Stop fixture has no active turn'); },
            };
            const onChildExited = createOnChildExited({
                trackedSessionsByKey: sessions, ownerRemainder: remainder, spawnResourceCleanupByKey: new Map(),
                sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => machine,
                removeSessionMarkerFn: async () => {}, onUnexpectedExit,
                spareTerminalHandover: ({ canSpare, endRemainder }) => lifecycle.spareForHandover(candidate, canSpare, panePid => {
                    const ending = endRemainder(panePid);
                    if (handover === 'stop-during') racingStop = startExplicitStop();
                    return ending;
                }),
                onFinalTrackedSessionExitStaged: async ({ terminalHandoverAdmission }) => {
                    if (handover === 'stop-before-candidate-publication' || afterTrackingRetired) {
                        expect(terminalHandoverAdmission).toBeDefined();
                        racingStop = startExplicitStop();
                        await (afterTrackingRetired ? intentEntered.promise : stopAddressed.promise);
                    }
                    const handoverCustody = lifecycle.selectHandoverCustody(
                        terminalHandoverAdmission, descriptor?.attachmentId, sessions.get(tracked.trackingKey) === tracked,
                    );
                    if (handoverCustody) {
                        disconnected = handoverCustody;
                    } else if (afterTrackingRetired) {
                        // As in the daemon's final-exit callback, this v2 attachment is still registered
                        // if handover publication was declined. This is the actual persisted descriptor.
                        disconnected = candidate;
                    }
                },
            });
            if (handover === 'stop-at-original-exit') {
                racingStop = startExplicitStop();
                await stopAddressed.promise;
            }
            try {
                await onChildExited(tracked.pid, { reason: 'process-missing', code: null, signal: null, trackingKey: tracked.trackingKey,
                    sessionHostHandover: true });
                const result = () => tracked.ownerRemainderResult?.outcomes.find(outcome => outcome.pid === childPid)?.outcome ?? null;
                if (handover === 'stop-after') {
                    expect(onUnexpectedExit).toHaveBeenCalledOnce();
                    expect(await lifecycle.resolveResumePreGate(owner.sessionId)).toEqual({ type: 'resume', retainedTerminalRecovery: 'adopt' });
                    expect(result()).toBeNull();
                    expect(() => nativeKill(childPid, 0)).not.toThrow();
                } else if (afterTrackingRetired) {
                    expect(sessions.size).toBe(0);
                    expect(disconnected).toMatchObject({ attachmentId, admittedHandover: { panePid: childPid } });
                    expect(() => nativeKill(childPid, 0)).not.toThrow();
                    racingResume = lifecycle.resolveResumePreGate(owner.sessionId);
                } else if (handover === 'stop-before-candidate-publication') {
                    expect(racingStop).toBeDefined();
                    expect(disconnected).toMatchObject({ attachmentId, admittedHandover: { panePid: childPid } });
                } else {
                    expect(disconnected).toBeNull();
                    if (handover === 'stop-at-original-exit') {
                        expect(result()).toBe('ended');
                        expect(onUnexpectedExit).not.toHaveBeenCalled();
                    } else {
                        expect(racingStop).toBeDefined();
                    }
                }
            } finally {
                exitSettled = true;
                exitObserved.resolve();
                intentReceipt.resolve();
            }
            if (signalDenied) {
                await expect(startExplicitStop()).resolves.toEqual({
                    status: 'incomplete', reason: 'runner_signal_incomplete', effectAttempted: true,
                });
                expect(dispose).toHaveBeenCalledOnce();
                expect(nativeAliveAtDisposal).toBe(true);
                expect(descriptor?.attachmentId).toBe(attachmentId);
                expect(() => nativeKill(childPid, 0)).not.toThrow();
                return;
            }
            await expect(racingStop ?? startExplicitStop()).resolves.toEqual({ status: 'stopped' });
            expect(dispose).toHaveBeenCalledOnce();
            expect(nativeAliveAtDisposal).toBe(handover === 'stop-after' || afterTrackingRetired);
            expect(descriptor).toBeNull();
            expect(await (racingResume ?? lifecycle.resolveResumePreGate(owner.sessionId))).toBeNull();
            expect(await waitForProcessExit(childPid, { timeoutMs: 2000 })).toBe(true);
            return;
        }
        const stop = createStopSession({ trackedSessionsByKey: sessions, ownerRemainder: remainder,
            readHostAttachmentState: async () => ({ status: 'absent' }),
            areTrackedRunnersExited: async () => parent.exitCode !== null || parent.signalCode !== null,
            waitForTrackedRunnersExit: async () => waitForProcessExit(root.pid, { timeoutMs: 2000 }) });
        expect(await stop(owner.sessionId)).toEqual(signalDenied
            ? { status: 'incomplete', reason: 'runner_signal_incomplete' } : { status: 'stopped' });
        if (signalDenied) {
            sessions.clear();
            const view = await runtime.readOwners({ freshness: 'fresh', requesterAttribution: 'retained' });
            expect(view.status).toBe('ok');
            if (view.status !== 'ok') throw new Error('Native census unavailable');
            expect(view.rows.find(row => row.pid === childPid)).toMatchObject({ owner, ownerEnded: true, level: 'left_behind' });
        } else {
            // This assertion must be won by Stop, not the fixture's expiry.
            expect(Date.now() + 2000).toBeLessThan(fixtureStartedAt + fixtureLifetimeMs);
            expect(await waitForProcessExit(childPid, { timeoutMs: 2000 })).toBe(true);
        }
        expect(() => nativeKill(process.pid, 0)).not.toThrow();
    } finally {
        leftBehind?.dispose();
        parent.kill('SIGKILL');
        const identity = childIdentity;
        if (identity) {
            const snapshot = await readProcessCensus({ freshness: 'fresh', pids: [identity.pid] });
            const current = snapshot.status === 'ok' ? snapshot.rows.find(row => row.pid === identity.pid) : undefined;
            if (current && equalProcessStart(current.start, identity.start)) {
                try { nativeKill(identity.pid, 'SIGKILL'); } catch { /* Exact native fixture generation only. */ }
            }
            await waitForProcessExit(identity.pid);
        }
    }
}, 20_000);

it.each(['absent', 'zombie', 'unreadable', 'outside_survivor'] as const)('settles a departed captured tree using its native evidence (%s)', async state => {
    const owner = { kind: 'session', sessionId: 'departed-tree' } as const;
    let censusReads = 0;
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { censusReads++; return [String(process.pid), ...(state === 'outside_survivor' ? ['6000'] : state === 'absent' ? [] : ['5100'])]; },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            if (pid === 5100 && state === 'unreadable') throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return pid + ' (fixture) ' + [pid === 5100 ? 'Z' : 'S', '1', '5000', '1', '0', '0',
                ...Array(13).fill('0'), pid === 6000 ? '210' : pid === 5100 ? '110' : '10', '0', '0'].join(' ');
            if (pid === 6000 && path.endsWith('/environ')) return 'HAPPIER_PROCESS_OWNER=v1.123456789abc.session.departed-tree\0';
            return '';
        },
    } };
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: '123456789abc',
        censusDependencies, listRoots: () => state === 'outside_survivor' ? [{ owner, pid: 5000,
            start: { startTimeMs: 1000 }, ownerCreatedAtMs: 0, ownerCreatedStartTimeMs: 1000, live: false }] : [] });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime,
        daemonScopeKey: '123456789abc', firstPass: leftBehind.firstPass, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); return true; } } });
    const roots = Array.from({ length: 70 }, (_, index): HappierProcessRoot => ({ owner, pid: 5100 + index,
        start: { startTimeMs: 1100 + index }, live: true, ownerCreatedAtMs: 0 }));
    const result = await remainder.end(owner, { scope: 'subtree', ownership: [], roots });
    leftBehind.dispose();
    expect(result.outcomes).toHaveLength(roots.length);
    expect(signals).toEqual([]);
    if (state === 'unreadable') {
        expect(result.status).toBe('incomplete');
        expect(result.outcomes).toContainEqual({ pid: 5100, outcome: 'refused', reason: 'identity_unavailable' });
        return;
    }
    expect(result.status).toBe('complete');
    expect(result.outcomes.every(outcome => outcome.outcome === 'gone_before')).toBe(true);
    if (state === 'outside_survivor') {
        // A complete captured tree does not erase another observed member of
        // this owner: its Left-behind observation still needs a fresh pass.
        expect(censusReads).toBe(2);
        return;
    }
    // A fresh complete census already proves all captured generations absent.
    // Repeating whole-machine reads per departed PID delays the owning respawn.
    expect(censusReads).toBe(1);
});

it('protects a captured generation reowned during the final native identity read while retiring other targets', async () => {
    const owner = { kind: 'session', sessionId: 'departed' } as const;
    const root: HappierProcessRoot = { owner: { kind: 'session', sessionId: 'resumed' },
        pid: 5101, start: { startTimeMs: 1100 }, live: true, ownerCreatedAtMs: 0 };
    const rows = new Map([[process.pid, { parent: 1, ticks: 10 }],
        [5101, { parent: 1, ticks: 110 }], [5102, { parent: 1, ticks: 120 }]]);
    let inventoriedRoot = false;
    let reowned = false;
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { inventoriedRoot = false; return [...rows.keys()].map(String); }, async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            const row = rows.get(pid);
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) {
                if (pid === root.pid) {
                    if (inventoriedRoot) reowned = true;
                    inventoriedRoot = true;
                }
                return pid + ' (fixture) ' + ['S', String(row.parent), '5000', '1', '0', '0',
                    ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ');
            }
            return '';
        },
    } };
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: '123456789abc', censusDependencies,
        listRoots: () => reowned ? [root] : [] });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime,
        daemonScopeKey: '123456789abc', firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
    const result = await remainder.end(owner, { scope: 'subtree', ownership: [], roots: [
        { ...root, owner, pid: 5102, start: { startTimeMs: 1200 } }, { ...root, owner },
    ] });
    expect(reowned).toBe(true);
    expect(signals).toEqual([5102]);
    expect(result).toMatchObject({ status: 'incomplete', outcomes: expect.arrayContaining([
        { pid: 5101, outcome: 'refused', reason: 'containment_authority_changed' }, { pid: 5102, outcome: 'ended' },
    ]) });
});

it('retires other captured targets while preserving a live reowned root and its subtree', async () => {
    const owner = { kind: 'session', sessionId: 'departed' } as const;
    const root: HappierProcessRoot = { owner: { kind: 'session', sessionId: 'resumed' },
        pid: 5101, start: { startTimeMs: 1100 }, live: true, ownerCreatedAtMs: 0 };
    const rows = new Map([[process.pid, { parent: 1, ticks: 10 }],
        [5101, { parent: 1, ticks: 110 }], [5102, { parent: 1, ticks: 120 }],
        [5103, { parent: 5101, ticks: 130 }]]);
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { return [...rows.keys()].map(String); }, async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            const row = rows.get(pid);
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return pid + ' (fixture) ' + ['S', String(row.parent), '5000', '1', '0', '0',
                ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ');
            return '';
        },
    } };
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: '123456789abc', censusDependencies,
        listRoots: () => [root] });
    const signals: number[] = [];
    const retained: HappierProcessRoot[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime,
        daemonScopeKey: '123456789abc', firstPass: () => {}, retainEndedRoots: roots => { retained.push(...roots); },
        systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
    const result = await remainder.end(owner, { scope: 'subtree', ownership: [], roots: [5101, 5102, 5103].map(pid => ({
        ...root, owner, pid, start: { startTimeMs: rows.get(pid)!.ticks * 10 },
    })) });
    expect(result).toMatchObject({ status: 'complete', outcomes: [{ pid: 5102, outcome: 'ended' }] });
    expect(signals).toEqual([5102]);
    expect([...rows.keys()].sort()).toEqual([process.pid, 5101, 5103].sort());
    expect(retained.map(root => root.pid)).toEqual([5102]);
});

it.each(['exit', 'stop'] as const)('retires a Run-tagged native child with its captured Session generation after refresh (%s)', async retirement => {
    const happierHomeDir = '/fixture/refresh-run-remainder';
    const scope = resolveProcessOwnerScopeKey(happierHomeDir);
    const owner = { kind: 'session', sessionId: 'refresh-run-remainder' } as const;
    const run = { kind: 'run', runId: 'review-native' } as const;
    const parent = spawn(process.execPath, ['-e', `
        const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
            detached: true, stdio: 'ignore', env: { ...process.env, HAPPIER_PROCESS_OWNER: ${JSON.stringify(formatProcessOwnerTag({ happierHomeDir, owner: run }))} }
        });
        process.stdout.write(String(child.pid) + '\\n');
        setInterval(() => {}, 1000);
    `], { stdio: ['ignore', 'pipe', 'pipe'] });
    const childPid = await new Promise<number>(resolve => parent.stdout.once('data', data => resolve(Number(String(data).trim()))));
    try {
        const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
        if (initial.status !== 'ok') throw new Error('Native census unavailable');
        const native = initial.rows.find(row => row.pid === parent.pid)!;
        const root: HappierProcessRoot = { owner, pid: native.pid, start: native.start, live: true, ownerCreatedAtMs: 0 };
        let roots: readonly HappierProcessRoot[] = [root, { ...root, owner: run }];
        const runtime = createProcessOwnershipRuntime({ daemonScopeKey: scope, listRoots: () => roots });
        const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: scope, firstPass: () => {} });
        const captured = await remainder.captureTree(owner, { pid: native.pid, start: native.start });
        const departed = once(parent, 'exit'); parent.kill('SIGKILL'); await departed;
        // A new live Session incarnation must neither hide the retired tree nor
        // become a target of its generation-specific physical cleanup.
        const self = initial.rows.find(row => row.pid === process.pid)!;
        roots = [{ ...root, live: false }, { ...root, owner: run, live: false },
            { ...root, pid: self.pid, start: self.start }];
        if (retirement === 'exit') {
            const result = await remainder.end(owner, captured);
            expect(result.outcomes).toContainEqual(expect.objectContaining({ pid: childPid, outcome: 'ended' }));
        } else {
            const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(native.pid), pid: native.pid, processStartTimeMs: native.start.startTimeMs,
                happySessionId: owner.sessionId, startedBy: 'daemon', ownerRemainderCapture: captured };
            const stop = createStopSession({ trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]), ownerRemainder: remainder,
                areTrackedRunnersExited: async () => true, waitForTrackedRunnersExit: async () => true });
            expect(await stop(owner.sessionId)).toEqual({ status: 'stopped' });
        }
        expect(await waitForProcessExit(childPid, { timeoutMs: 2000 })).toBe(true);
        expect(() => process.kill(process.pid, 0)).not.toThrow();
    } finally {
        parent.kill('SIGKILL');
        try { process.kill(childPid, 'SIGKILL'); } catch { /* Exact owned native fixture. */ }
        await waitForProcessExit(childPid);
    }
}, 15_000);

it('keeps the Stop receipt incomplete when a captured child actually survives both signals', async () => {
    const { parent, childPid } = await spawnInlineNodeParentWithChild();
    const sessionId = 'surviving-remainder-stop';
    const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
    if (initial.status !== 'ok') throw new Error('Native census unavailable');
    const root = initial.rows.find(row => row.pid === parent.pid)!;
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(root.pid), pid: root.pid, processStartTimeMs: root.start.startTimeMs,
        happySessionId: sessionId, startedBy: 'daemon', childProcess: parent };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc',
        listRoots: snapshot => listHappierProcessRoots({ snapshot, trackedSessions: sessions.values() }) });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const nativeKill = process.kill.bind(process);
    // Genuine signal boundary: acknowledge signals to this exact child without
    // delivering them. Native observations must still find the live generation.
    const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc',
        firstPass: leftBehind.firstPass, systemBoundary: { kill: (pid, signal) => pid === childPid ? true : nativeKill(pid, signal) } });
    try {
        const captured = await remainder.capture({ kind: 'session', sessionId });
        expect(captured?.ownership.some(row => row.pid === childPid && row.level === 'proven')).toBe(true);
        const exited = once(parent, 'exit'); parent.kill('SIGKILL'); await exited;
        // The exit observer uses this pre-exit capture to retain unmarked lineage.
        tracked.ownerRemainderResult = await remainder.end({ kind: 'session', sessionId }, captured);
        expect(tracked.ownerRemainderResult).toMatchObject({ status: 'incomplete',
            outcomes: [{ pid: childPid, outcome: 'survived' }] });
        expect(nativeKill(childPid, 0)).toBe(true);
        const physicallyExited = async ({ runners }: Readonly<{ runners: readonly Readonly<{ pid: number }>[] }>) =>
            await waitForTrackedRunnerProcessesExit({ runners: runners.map(({ pid }) => ({ pid })), timeoutMs: 0, pollIntervalMs: 0 });
        const stop = createStopSession({ trackedSessionsByKey: sessions, ownerRemainder: remainder,
            areTrackedRunnersExited: physicallyExited, waitForTrackedRunnersExit: physicallyExited });
        await expect(stop(sessionId)).resolves.toMatchObject({ status: 'incomplete', reason: 'runner_signal_incomplete' });
    } finally {
        leftBehind.dispose();
        parent.kill('SIGKILL');
        try { nativeKill(childPid, 'SIGKILL'); } catch { /* Exact test-owned child only. */ }
        await waitForProcessExit(childPid);
    }
});

it('retains only a captured ended subtree while its shared daemon owner remains live', async () => {
    const { parent, childPid } = await spawnInlineNodeParentWithChild();
    const owner = { kind: 'happier' } as const;
    const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
    if (initial.status !== 'ok') throw new Error('Native census unavailable');
    const self = initial.rows.find(row => row.pid === process.pid)!;
    const daemonRoot: HappierProcessRoot = { owner, pid: self.pid, start: self.start, live: true, ownerCreatedAtMs: 0 };
    const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', listRoots: () => [daemonRoot] });
    const retained: HappierProcessRoot[] = [];
    const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc',
        retainEndedRoots: roots => { retained.push(...roots); }, firstPass: () => {} });
    try {
        const capture = await remainder.captureTree(owner, { pid: parent.pid! });
        expect(capture?.roots.map(root => root.pid).sort()).toEqual([parent.pid!, childPid].sort());
        const exited = once(parent, 'exit'); parent.kill('SIGKILL'); await exited;
        await remainder.observeEnd(owner, capture);
        expect(retained.map(root => root.pid).sort()).toEqual([parent.pid!, childPid].sort());
        expect(retained.every(root => !root.live)).toBe(true);
        expect(() => process.kill(childPid, 0)).not.toThrow();
    } finally {
        parent.kill('SIGKILL');
        try { process.kill(childPid, 'SIGKILL'); } catch { /* owned probe only */ }
    }
}, 15_000);

it('observes an ended terminal without terminating its surviving child', async () => {
    const { parent, childPid } = await spawnInlineNodeParentWithChild();
    const owner = { kind: 'terminal', terminalId: 'terminal-remainder-probe' } as const;
    const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
    if (initial.status !== 'ok') throw new Error('Native census unavailable');
    const root = initial.rows.find(row => row.pid === parent.pid)!;
    const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', listRoots: () => [] });
    const retained: HappierProcessRoot[] = [];
    let observed = false;
    const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc',
        retainEndedRoots: roots => { retained.push(...roots); }, firstPass: () => { observed = true; } });
    try {
        const exited = once(parent, 'exit'); parent.kill('SIGKILL'); await exited;
        await remainder.observeEnd(owner, { roots: [{ owner, pid: root.pid, start: root.start, live: true, ownerCreatedAtMs: 0 }], ownership: [] });
        expect(retained).toMatchObject([{ owner, live: false }]);
        expect(observed).toBe(true);
        expect(() => process.kill(childPid, 0)).not.toThrow();
    } finally {
        parent.kill('SIGKILL');
        try { process.kill(childPid, 'SIGKILL'); } catch { /* owned probe only */ }
    }
}, 15_000);

it('ends an unmarked reparented child using captured generation-bound pre-exit chain evidence', async () => {
    const { parent, childPid } = await spawnInlineNodeParentWithChild();
    const owner = { kind: 'session', sessionId: 'remainder-probe' } as const;
    const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
    if (initial.status !== 'ok') throw new Error('Native census unavailable');
    const root = initial.rows.find(row => row.pid === parent.pid)!;
    const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', listRoots: () => [{
        owner, pid: root.pid, start: root.start, live: parent.exitCode === null && parent.signalCode === null,
        ownerCreatedAtMs: 0,
    }] });
    const firstPassOwners: string[] = [];
    const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc',
        firstPass: value => { firstPassOwners.push(value.kind); } });
    try {
        const captured = await remainder.capture(owner);
        expect(captured?.ownership.find(row => row.pid === childPid)?.level).toBe('proven');
        const departed = once(parent, 'exit');
        parent.kill('SIGKILL');
        await departed;
        const result = await remainder.end(owner, captured);
        expect(result).toMatchObject({ status: 'complete', outcomes: [{ pid: childPid, outcome: 'ended' }] });
        await waitForProcessExit(childPid, { timeoutMs: 2000 });
        expect(firstPassOwners).toEqual(['session']);
    } finally {
        parent.kill('SIGKILL');
        try { process.kill(childPid, 'SIGKILL'); } catch { /* disposable probe may already have ended */ }
    }
}, 15_000);

it('does not sweep a new live owner sharing the old physical fence', async () => {
    const oldOwner = { kind: 'session', sessionId: 'old-owner' } as const;
    const newOwner = { kind: 'session', sessionId: 'new-owner' } as const;
    const scope = '123456789abc';
    const rows = new Map([
        [process.pid, { parent: 1, ticks: 10, cgroup: '', tag: '' }],
        [4100, { parent: 1, ticks: 100, cgroup: '/old-fence', tag: `v1.${scope}.session.old-owner` }],
        [4101, { parent: 4100, ticks: 110, cgroup: '/old-fence', tag: `v1.${scope}.session.old-owner` }],
    ]);
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { return [...rows.keys()].map(String); },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const row = rows.get(Number(path.split('/')[2]));
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return `${path.split('/')[2]} (fixture) ${['S', String(row.parent), '5000', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
            if (path.endsWith('/environ')) return row.tag ? `HAPPIER_PROCESS_OWNER=${row.tag}\0` : '';
            if (path.endsWith('/cgroup')) return row.cgroup ? `0::${row.cgroup}\n` : '';
            return '';
        },
    } };
    const oldRoot: HappierProcessRoot = { owner: oldOwner, pid: 4100, start: { startTimeMs: 1000 }, live: true,
        ownerCreatedAtMs: 0, ownerCreatedStartTimeMs: 1000, containment: { kind: 'linux_unit', prefix: '/old-fence' } };
    let roots: readonly HappierProcessRoot[] = [oldRoot];
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: scope,
        censusDependencies, listRoots: () => roots });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: scope,
        firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
    const captured = await remainder.capture(oldOwner);
    roots = [{ ...oldRoot, live: false }, { ...oldRoot, owner: newOwner, live: true, containment: undefined }];
    rows.set(4101, { parent: 1, ticks: 110, cgroup: '', tag: `v1.${scope}.session.old-owner` });
    const result = await remainder.end(oldOwner, captured);
    expect(result).toMatchObject({ status: 'complete', outcomes: [{ pid: 4101, outcome: 'ended' }] });
    expect(signals).toEqual([4101]);
    expect(rows.has(4100)).toBe(true);
});

it.each(['still running', 'already ended itself', 'its PID was reused'] as const)('ends the server of a stopped hosted Session once and no other server (%s)', async state => {
    const scope = '123456789abc';
    const owner = { kind: 'session', sessionId: 'stopped' } as const;
    const service = (id: string) => `v1.${scope}.service.${id}`;
    // The host (4000) serves both Sessions and stays; each server has its own Session's saved record.
    const rows = new Map([
        [process.pid, { parent: 1, ticks: 10, tag: `v1.${scope}.happier.daemon` }],
        [4000, { parent: process.pid, ticks: 100, tag: `v1.${scope}.happier.daemon` }],
        [4100, { parent: 4000, ticks: 110, tag: service('stopped-server') }],
        [4200, { parent: 4000, ticks: 120, tag: service('other-server') }],
    ]);
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { return [...rows.keys()].map(String); },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            const row = rows.get(pid);
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return `${pid} (fixture) ${['S', String(row.parent), '5000', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
            if (path.endsWith('/environ')) return `HAPPIER_PROCESS_OWNER=${row.tag}\0`;
            return '';
        },
    } };
    const hosted = (happySessionId: string) => ({ pid: 4000, processStartTimeMs: 1000, happySessionId, hostedSession: hostedSessionFixture() });
    let sessions = [hosted('stopped'), hosted('other')];
    let ended: readonly HappierProcessRoot[] = [];
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: scope, censusDependencies,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: scope, bootTimeMs: 0,
            trackedSessions: sessions, endedRoots: ended,
            sessionServices: [{ sessionId: 'stopped', instanceId: 'stopped-server' }, { sessionId: 'other', instanceId: 'other-server' }] }) });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: scope,
        firstPass: () => {}, retainEndedRoots: roots => { ended = roots; }, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
    const captured = await remainder.capture(owner);
    expect(captured?.ownership.map(row => row.pid)).toEqual([4100]);
    sessions = [hosted('other')];
    if (state === 'already ended itself') rows.delete(4100);
    if (state === 'its PID was reused') rows.set(4100, { parent: 4000, ticks: 900, tag: service('other-server') });
    expect(await remainder.end(owner, captured)).toMatchObject({ status: 'complete' });
    await remainder.end(owner, captured);
    expect(signals).toEqual(state === 'still running' ? [4100] : []);
    expect([...rows.keys()]).toEqual(expect.arrayContaining([process.pid, 4000, 4200]));
});

it.each(['outside', 'inside'] as const)('ends a program a hosted Session left running through its server, before the Session is untracked (%s the daemon unit)', async unit => {
    const scope = '123456789abc';
    const owner = { kind: 'session', sessionId: 'stopped' } as const;
    const service = (id: string) => `v1.${scope}.service.${id}`;
    const cgroup = unit === 'inside' ? `/user.slice/${createHappierLinuxScopeName(`v1.${scope}.happier.daemon`)}` : '/user.slice';
    const rows = new Map([
        [process.pid, { parent: 1, ticks: 10, tag: `v1.${scope}.happier.daemon` }],
        [4000, { parent: process.pid, ticks: 100, tag: `v1.${scope}.happier.daemon` }],
        [4100, { parent: 4000, ticks: 110, tag: service('stopped-server') }],
        // Started in the background by the Agent; its shell is gone.
        [4150, { parent: 1, ticks: 115, tag: service('stopped-server') }],
        [4200, { parent: 4000, ticks: 120, tag: service('other-server') }],
        [4250, { parent: 1, ticks: 125, tag: service('other-server') }],
    ]);
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { return [...rows.keys()].map(String); },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            const row = rows.get(pid);
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return `${pid} (fixture) ${['S', String(row.parent), String(pid), '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
            if (path.endsWith('/environ')) return `HAPPIER_PROCESS_OWNER=${row.tag}\0`;
            if (path.endsWith('/cgroup')) return `0::${cgroup}\n`;
            return '';
        },
    } };
    let commandEnded = false;
    const hosted = (happySessionId: string, hasReportedCommandEnd = () => false) => ({ pid: 4000, processStartTimeMs: 1000, happySessionId,
        hostedSession: hostedSessionFixture({ hasReportedCommandEnd }) });
    let sessions = [hosted('stopped', () => commandEnded), hosted('other')];
    let services = [{ sessionId: 'stopped', instanceId: 'stopped-server' }, { sessionId: 'other', instanceId: 'other-server' }];
    let ended: readonly HappierProcessRoot[] = [];
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: scope, censusDependencies,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: scope, bootTimeMs: 0,
            trackedSessions: sessions, endedRoots: ended, sessionServices: services }) });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: scope,
        firstPass: () => {}, retainEndedRoots: roots => { ended = roots; }, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
    const captured = await remainder.capture(owner);
    // The Session ends its server and that server's record; its host lives on and is still tracked for it.
    commandEnded = true;
    rows.delete(4100);
    services = services.slice(1);
    expect(await remainder.end(owner, captured)).toMatchObject({ status: 'complete' });
    expect(signals).toEqual([4150]);
    expect([...rows.keys()]).toEqual([process.pid, 4000, 4200, 4250]);
    // An idle host is Happier's own, never something the last Session left behind.
    sessions = [];
    const idle = await runtime.readOwners({ freshness: 'fresh', requesterAttribution: 'retained' });
    if (idle.status !== 'ok') throw new Error('ownership unavailable');
    expect(idle.rows.find(row => row.pid === 4000)).toMatchObject({ owner: { kind: 'happier' }, ownerEnded: false });
});

it.each(['Z', 'S', 'exits_during_grace'] as const)('requires ownership after enrichment disappears only for still-live members (%s)', async (stateAfterSignal) => {
    const owner = { kind: 'session', sessionId: 'exiting-remainder' } as const;
    const scope = '123456789abc';
    const rows = new Map([
        [process.pid, { parent: 1, ticks: 10, state: 'S' }],
        [4100, { parent: 1, ticks: 100, state: 'S' }],
        [4101, { parent: 4100, ticks: 110, state: 'S' }],
        [4102, { parent: 1, ticks: 120, state: 'S' }],
    ]);
    const enrichmentLost = new Set<number>();
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() { return [...rows.keys()].map(String); },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            const row = rows.get(pid);
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return `${pid} (fixture) ${[row.state, String(row.parent), '5000', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
            if (path.endsWith('/environ')) {
                if (enrichmentLost.has(pid)) throw Object.assign(new Error('process enrichment unavailable'), { code: 'EACCES' });
                return pid === process.pid ? '' : `HAPPIER_PROCESS_OWNER=v1.${scope}.session.${owner.sessionId}\0`;
            }
            return '';
        },
    } };
    const root: HappierProcessRoot = { owner, pid: 4100, start: { startTimeMs: 1000 }, live: true,
        ownerCreatedAtMs: 0, ownerCreatedStartTimeMs: 1000 };
    let roots: readonly HappierProcessRoot[] = [root];
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: scope,
        censusDependencies, listRoots: () => roots });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: scope,
        firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies,
            ...(stateAfterSignal === 'exits_during_grace' ? { wait: async () => { rows.delete(4102); } } : {}),
            kill(pid) {
                signals.push(pid);
                if (pid === 4102) {
                    rows.set(pid, { ...rows.get(pid)!, parent: 1, state: stateAfterSignal === 'exits_during_grace' ? 'S' : stateAfterSignal });
                    enrichmentLost.add(pid);
                } else rows.delete(pid);
                return true;
            },
        } });
    const captured = await remainder.capture(owner);
    roots = [{ ...root, live: false }];
    rows.delete(root.pid);
    const result = await remainder.end(owner, captured);
    if (stateAfterSignal !== 'S') {
        expect(result).toMatchObject({ status: 'complete', outcomes: [
            { pid: 4101, outcome: 'ended' }, { pid: 4102, outcome: 'ended' },
        ] });
    } else {
        expect(result).toMatchObject({ status: 'incomplete', outcomes: expect.arrayContaining([
            { pid: 4102, outcome: 'refused', reason: 'containment_authority_changed' },
        ]) });
    }
    expect(signals.sort()).toEqual([4101, 4102]);
});

it('does not retire a resumed live owner generation while completing an older runner exit', async () => {
    const old = await spawnInlineNodeParentWithChild();
    const resumed = await spawnInlineNodeParentWithChild();
    const owner = { kind: 'session', sessionId: 'resumed-remainder-probe' } as const;
    const snapshot = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
    if (snapshot.status !== 'ok') throw new Error('Native census unavailable');
    const oldRoot = snapshot.rows.find(row => row.pid === old.parent.pid)!;
    const newRoot = snapshot.rows.find(row => row.pid === resumed.parent.pid)!;
    let current = oldRoot;
    const runtime = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', listRoots: () => [{
        owner, pid: current.pid, start: current.start, live: true, ownerCreatedAtMs: 0,
    }] });
    const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc', firstPass: () => {} });
    try {
        const capture = await remainder.capture(owner);
        const exited = once(old.parent, 'exit'); old.parent.kill('SIGKILL'); await exited;
        current = newRoot;
        expect(await remainder.end(owner, capture)).toMatchObject({ status: 'complete', outcomes: [] });
        const after = await readProcessCensus({ freshness: 'fresh', pids: [resumed.childPid, resumed.parent.pid!] });
        expect(after.status === 'ok' && after.rows.filter(row => [resumed.parent.pid, resumed.childPid].includes(row.pid) && row.state !== 'zombie')).toHaveLength(2);
    } finally {
        old.parent.kill('SIGKILL'); resumed.parent.kill('SIGKILL');
        for (const pid of [old.childPid, resumed.childPid]) { try { process.kill(pid, 'SIGKILL'); } catch { /* owned probes only */ } }
    }
}, 15_000);

it.each(['alias_fences', 'retry_captured'] as const)('completes the native fence lifecycle with %s', async scenario => {
    const owner = { kind: 'session', sessionId: 'fence-lifecycle' } as const;
    const rows = new Map([[process.pid, { parent: 1, ticks: 10, cgroup: '' }],
        [4101, { parent: 1, ticks: 110, cgroup: '/session-fence' }]]);
    const root: HappierProcessRoot = { owner, pid: 4100, start: { startTimeMs: 1000 }, live: false,
        ownerCreatedAtMs: 0, containment: { kind: 'linux_unit', prefix: '/session-fence' } };
    const roots = scenario === 'alias_fences' ? [root, { ...root, pid: 4099, start: { startTimeMs: 900 } }] : [root];
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', linuxBoundary: {
        async readdir() { return [...rows.keys()].map(String); }, async readlink() { return '/fixture'; },
        async readFile(path) {
            const row = rows.get(Number(path.split('/')[2]));
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return `${path.split('/')[2]} (fixture) ${['S', String(row.parent), '5000', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
            if (path.endsWith('/cgroup')) return row.cgroup ? `0::${row.cgroup}\n` : '';
            return '';
        },
    } };
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: '123456789abc', censusDependencies, listRoots: () => roots });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc',
        firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) {
                signals.push(pid);
                if (scenario === 'retry_captured' && signals.length < 3) return true;
                rows.delete(pid);
                if (scenario === 'alias_fences' && pid === 4101) rows.set(4102, { parent: 1, ticks: 120, cgroup: '/session-fence' });
                return true;
            } } });
    const captured = scenario === 'retry_captured' ? { scope: 'subtree' as const, ownership: [], roots: [root,
        { ...root, pid: 4101, start: { startTimeMs: 1100 }, containment: undefined }] } : undefined;
    const result = await remainder.end(owner, captured);
    expect(result.status).toBe('complete');
    expect(result.outcomes).toContainEqual(expect.objectContaining({ pid: scenario === 'alias_fences' ? 4102 : 4101, outcome: 'ended' }));
    expect([...rows.keys()]).toEqual([process.pid]);
});

it('shares full inventories across a captured tree and ends descendants first', async () => {
    const owner = { kind: 'session', sessionId: 'exiting-session' } as const;
    const scope = '123456789abc';
    async function endCapturedTree(pids: readonly number[]) {
        const rows = new Map([[process.pid, 10], ...pids.map(pid => [pid, pid] as const)]);
        const captured = pids.map(pid => ({ owner, pid, start: { startTimeMs: pid * 10 }, live: true, ownerCreatedAtMs: 0 }));
        let fullReads = 0;
        const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
            async readdir() { fullReads++; return [...rows.keys()].map(String); },
            async readlink() { return '/fixture'; },
            async readFile(path) {
                const pid = Number(path.split('/')[2]);
                const ticks = rows.get(pid);
                if (ticks === undefined) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
                if (path.endsWith('/status')) return 'Uid:\t1000\n';
                if (!path.endsWith('/stat')) return '';
                const parent = pid !== pids[0] && pids.includes(pid) ? pids[0] : 1;
                return `${pid} (fixture) ${['S', String(parent), '5000', '1', '0', '0', ...Array(13).fill('0'), String(ticks), '0', '0'].join(' ')}`;
            },
        } };
        const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: scope, censusDependencies, listRoots: () => [] });
        const signals: number[] = [];
        const remainder = createEndOwnerRemainder({ platform: 'linux', daemonScopeKey: scope, processOwnershipRuntime: runtime,
            firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies,
                kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
        const result = await remainder.end(owner, { scope: 'subtree', roots: captured, ownership: [] });
        return { result, signals, fullReads };
    }
    const single = await endCapturedTree([4100]);
    const several = await endCapturedTree([4100, 4101, 4102]);
    expect(several.result.status).toBe('complete');
    expect(several.signals).toEqual([4102, 4101, 4100]);
    expect(several.fullReads).toBe(single.fullReads);
});

it.each(['resumed_during_cleanup', 'unrelated_process_ended'] as const)('ends a departed fenced runner as complete with %s', async scenario => {
    const owner = { kind: 'session', sessionId: 'departed-fence' } as const;
    const unrelated = 5000;
    const oldRoot: HappierProcessRoot = { owner, pid: 4100, start: { startTimeMs: 1000 }, live: true,
        ownerCreatedAtMs: 0, containment: { kind: 'linux_unit', prefix: '/old-fence' } };
    const rows = new Map([[process.pid, 10], [unrelated, 20]]);
    let roots: readonly HappierProcessRoot[] = [];
    let censusReads = 0;
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() {
            censusReads++;
            if (scenario === 'resumed_during_cleanup' && censusReads === 4) {
                rows.set(4200, 300);
                roots = [{ owner, pid: 4200, start: { startTimeMs: 3000 }, live: true, ownerCreatedAtMs: 0 }];
            }
            return [...rows.keys()].map(String);
        },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const pid = Number(path.split('/')[2]);
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) return `${pid} (fixture) ${['S', '1', '5000', '1', '0', '0', ...Array(13).fill('0'), String(rows.get(pid)), '0', '0'].join(' ')}`;
            // Another process either hides its cgroup or ends between its own two reads.
            if (path.endsWith('/cgroup') && pid === unrelated) throw Object.assign(new Error('cgroup'),
                { code: scenario === 'unrelated_process_ended' ? 'ESRCH' : 'EACCES' });
            if (path.endsWith('/cgroup')) return '0::/elsewhere\n';
            return '';
        },
    } };
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: '123456789abc', censusDependencies, listRoots: () => roots });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: '123456789abc',
        firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies, kill(pid) { signals.push(pid); return true; } } });
    const result = await remainder.end(owner, { scope: 'subtree', ownership: [], roots: [oldRoot] });
    expect(result).toEqual({ status: 'complete', outcomes: [{ pid: 4100, outcome: 'gone_before' }] });
    expect(signals).toEqual([]);
    // Nothing is left to signal, so an unrelated exit must not start the terminator's four whole-machine rounds.
    if (scenario === 'unrelated_process_ended') expect(censusReads).toBe(2);
});

it.each(['root', 'member', 'member_at_signal'] as const)('refuses a fence whose %s changes live owner after the initial exclusive proof', async reowned => {
    const oldOwner = { kind: 'session', sessionId: 'old-owner' } as const;
    const newOwner = { kind: 'session', sessionId: 'new-owner' } as const;
    const scope = '123456789abc';
    const rows = new Map([[process.pid, { parent: 1, ticks: 10, cgroup: '' }],
        [4100, { parent: 1, ticks: 100, cgroup: '/old-fence' }], [4101, { parent: 4100, ticks: 110, cgroup: '/old-fence' }]]);
    const oldRoot: HappierProcessRoot = { owner: oldOwner, pid: 4100, start: { startTimeMs: 1000 }, live: false,
        ownerCreatedAtMs: 0, containment: { kind: 'linux_unit', prefix: '/old-fence' } };
    let roots: readonly HappierProcessRoot[] = [oldRoot];
    let reads = 0;
    let rootReads = 0;
    const reown = () => { roots = [oldRoot, { ...oldRoot, owner: newOwner,
        ...(reowned !== 'root' ? { pid: 4101, start: { startTimeMs: 1100 } } : {}),
        live: true, containment: undefined }]; };
    const censusDependencies: ProcessCensusDependencies = { platform: 'linux', selfPid: process.pid, linuxBoundary: {
        async readdir() {
            if (++reads >= 2 && reowned !== 'member_at_signal') reown();
            return [...rows.keys()].map(String);
        },
        async readlink() { return '/fixture'; },
        async readFile(path) {
            const row = rows.get(Number(path.split('/')[2]));
            if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
            if (path.endsWith('/status')) return 'Uid:\t1000\n';
            if (path.endsWith('/stat')) {
                if (Number(path.split('/')[2]) === 4101 && rootReads === 3 && reowned === 'member_at_signal') reown();
                return `${path.split('/')[2]} (fixture) ${['S', String(row.parent), '5000', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
            }
            if (path.endsWith('/cgroup')) return row.cgroup ? `0::${row.cgroup}\n` : '';
            return '';
        },
    } };
    const runtime = createProcessOwnershipRuntime({ platform: 'linux', daemonScopeKey: scope, censusDependencies,
        listRoots: () => { rootReads++; return roots; } });
    const signals: number[] = [];
    const remainder = createEndOwnerRemainder({ platform: 'linux', processOwnershipRuntime: runtime, daemonScopeKey: scope,
        firstPass: () => {}, systemBoundary: { platform: 'linux', censusDependencies,
            kill(pid) { signals.push(pid); rows.delete(pid); return true; } } });
    const result = await remainder.end(oldOwner);
    expect(result.status).toBe('incomplete');
    expect(signals).toEqual([]);
    expect(rows.has(4100)).toBe(true);
});

it.skipIf(process.platform !== 'linux')('spares a crashed runner\'s held Agent tree while ending the rest of the owner, then ends it on the next end', async () => {
    const scope = '123456789abc';
    const owner = { kind: 'session', sessionId: `held-spare-${randomUUID()}` } as const;
    const ownerTag = `v1.${scope}.session.${owner.sessionId}`;
    // The runner leaves two owner-tagged trees: a holder with its Agent child, and an ordinary leftover.
    const runner = spawn(process.execPath, ['-e', `
        const { spawn } = require('node:child_process');
        const env = { ...process.env, HAPPIER_PROCESS_OWNER: ${JSON.stringify(ownerTag)} };
        const holder = spawn(process.execPath, ['-e', "const a = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); process.stdout.write(String(a.pid) + '\\\\n'); setTimeout(() => {}, 60000)"],
            { detached: true, stdio: ['ignore', 'pipe', 'ignore'], env });
        const leftover = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore', env });
        holder.stdout.once('data', agent => { process.stdout.write(JSON.stringify({ holder: holder.pid, agent: Number(String(agent).trim()), leftover: leftover.pid }) + '\\n'); holder.unref(); leftover.unref(); });
    `], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HAPPIER_PROCESS_OWNER: ownerTag } });
    const line = await new Promise<string>(resolve => runner.stdout.once('data', chunk => resolve(String(chunk))));
    const pids = JSON.parse(line) as { holder: number; agent: number; leftover: number };
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    let leftBehind: ReturnType<typeof createLeftBehindPass> | undefined;
    try {
        const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
        if (initial.status !== 'ok') throw new Error('Native census unavailable');
        const root = initial.rows.find(row => row.pid === runner.pid)!;
        const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(root.pid), pid: root.pid, processStartTimeMs: root.start.startTimeMs,
            happySessionId: owner.sessionId, startedBy: 'daemon', childProcess: runner };
        const sessions = new Map([[tracked.trackingKey, tracked]]);
        const retained: HappierProcessRoot[] = [];
        const runtime = createProcessOwnershipRuntime({ daemonScopeKey: scope,
            listRoots: snapshot => listHappierProcessRoots({ snapshot, daemonScopeKey: scope,
                trackedSessions: sessions.values(), endedRoots: retained }) });
        leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
        const remainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey: scope,
            retainEndedRoots: roots => { retained.push(...roots); }, firstPass: leftBehind.firstPass });
        // The runner crashes; its exit observation ends the owner remainder (onChildExited).
        const capture = await remainder.capture(owner);
        runner.kill('SIGKILL');
        await once(runner, 'exit');
        // Runner exit with a live held Agent: the leftover ends, the holder tree stays.
        expect((await remainder.end(owner, capture, { spare: [pids.holder] })).status).toBe('complete');
        expect(await waitForProcessExit(pids.leftover, { timeoutMs: 3000 })).toBe(true);
        expect([alive(pids.holder), alive(pids.agent)]).toEqual([true, true]);
        // Give-up (no respawn, Stop, startup failure): the next end has nothing spared.
        expect((await remainder.end(owner)).status).toBe('complete');
        expect(await waitForProcessExit(pids.holder, { timeoutMs: 3000 })).toBe(true);
        expect(await waitForProcessExit(pids.agent, { timeoutMs: 3000 })).toBe(true);
    } finally {
        leftBehind?.dispose();
        for (const pid of Object.values(pids)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already ended */ } }
    }
}, 60_000);

it('runs a single /proc census across observeEnd and leftBehindPass while still observing left-behind survivors', async () => {
    const scope = '123456789abc';
    const owner = { kind: 'terminal', terminalId: 'term-single-census' } as const;
    const ownerTag = `v1.${scope}.terminal.term-single-census`;
    let procDirReads = 0;
    const rows = new Map<number, { parent: number; ticks: number; tag: string }>([
        [process.pid, { parent: 1, ticks: 10, tag: '' }],
        [6201, { parent: 1, ticks: 200, tag: ownerTag }],
    ]);
    const censusDependencies: ProcessCensusDependencies = {
        platform: 'linux',
        selfPid: process.pid,
        now: () => 5_000,
        linuxBoundary: {
            async readdir() { procDirReads += 1; return [...rows.keys()].map(String); },
            async readlink() { return '/fixture'; },
            async readFile(path) {
                const pid = Number(path.split('/')[2]);
                const row = rows.get(pid);
                if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
                if (path.endsWith('/status')) return 'Uid:\t1000\n';
                if (path.endsWith('/stat')) return `${pid} (survivor) ${['S', String(row.parent), '6200', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
                if (path.endsWith('/environ')) return row.tag ? `HAPPIER_PROCESS_OWNER=${row.tag}\0` : '';
                return '';
            },
        },
    };
    const retained: HappierProcessRoot[] = [];
    const runtime = createProcessOwnershipRuntime({
        platform: 'linux',
        daemonScopeKey: scope,
        censusDependencies,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: scope, endedRoots: retained }),
    });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    try {
        const remainder = createEndOwnerRemainder({
            platform: 'linux',
            processOwnershipRuntime: runtime,
            daemonScopeKey: scope,
            retainEndedRoots: roots => { retained.push(...roots); },
            firstPass: leftBehind.firstPass,
        });
        const captured: HappierProcessRoot = {
            owner, pid: 6200, start: { startTimeMs: 1000 }, live: true, ownerCreatedAtMs: 0,
        };
        const result = await remainder.observeEnd(owner, { roots: [captured], ownership: [] });
        expect(result).toEqual({ status: 'complete', outcomes: [] });
        // Cost contract: observeEnd + leftBehindPass share one census read (not two).
        expect(procDirReads).toBe(1);
        expect(retained).toHaveLength(1);
        expect(retained[0]).toMatchObject({ pid: 6200, live: false });
    } finally {
        leftBehind.dispose();
    }
});

it('preserves unrelated left-behind candidates and confirmation timers when a finite terminal exits', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const scope = '123456789abc';
    const unrelatedOwner = { kind: 'terminal', terminalId: 'term-unrelated' } as const;
    const finiteOwner = { kind: 'terminal', terminalId: 'term-finite' } as const;
    const unrelatedTag = `v1.${scope}.terminal.term-unrelated`;
    const rows = new Map<number, { parent: number; ticks: number; tag: string }>([
        [process.pid, { parent: 1, ticks: 10, tag: '' }],
        [7101, { parent: 1, ticks: 200, tag: unrelatedTag }],
    ]);
    let fullProcScans = 0;
    const censusDependencies: ProcessCensusDependencies = {
        platform: 'linux',
        selfPid: process.pid,
        now: () => Date.now(),
        linuxBoundary: {
            async readdir(path) {
                if (path === '/proc') {
                    fullProcScans += 1;
                    return [...rows.keys()].map(String);
                }
                return [];
            },
            async readlink() { return '/fixture'; },
            async readFile(path) {
                const pid = Number(path.split('/')[2]);
                const row = rows.get(pid);
                if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
                if (path.endsWith('/status')) return 'Uid:\t1000\n';
                if (path.endsWith('/stat')) return `${pid} (survivor) ${['S', String(row.parent), '7100', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
                if (path.endsWith('/environ')) return row.tag ? `HAPPIER_PROCESS_OWNER=${row.tag}\0` : '';
                return '';
            },
        },
    };
    const retained: HappierProcessRoot[] = [
        { owner: unrelatedOwner, pid: 7100, start: { startTimeMs: 1000 }, live: false, ownerCreatedAtMs: 0, endedAtMs: 10_000 },
    ];
    const runtime = createProcessOwnershipRuntime({
        platform: 'linux',
        daemonScopeKey: scope,
        censusDependencies,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: scope, endedRoots: retained }),
    });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    try {
        const remainder = createEndOwnerRemainder({
            platform: 'linux',
            processOwnershipRuntime: runtime,
            daemonScopeKey: scope,
            retainEndedRoots: roots => { retained.push(...roots); },
            firstPass: leftBehind.firstPass,
        });
        // Prime unrelated owner's left-behind candidate and 60s confirmation timer.
        await leftBehind.firstPass(unrelatedOwner);
        expect(leftBehind.confirmed()).toEqual([]);

        // Finite terminal exits after targeted spawn capture. observeEnd must NOT pass a
        // pids-filtered partial view that wipes unrelatedOwner's candidate or cancels its timer.
        const scansBeforeObserveEnd = fullProcScans;
        await remainder.observeEnd(finiteOwner, {
            roots: [{ owner: finiteOwner, pid: 7200, start: { startTimeMs: 2000 }, live: true, ownerCreatedAtMs: 0 }],
            ownership: [],
        });
        // Cost contract: observeEnd + leftBehindPass share a single full-host census.
        expect(fullProcScans - scansBeforeObserveEnd).toBe(1);

        // Even if a caller directly feeds a pids-scoped partial view to leftBehindPass.firstPass,
        // the defensive guard must refuse to wipe unrelated candidates.
        const partialView = await runtime.readOwners({
            freshness: 'fresh',
            requesterAttribution: 'retained',
            pids: [7200],
            includeDescendants: true,
        });
        await leftBehind.firstPass(finiteOwner, partialView);

        // Advance past the 60s confirmation timer — unrelatedOwner's survivor MUST be confirmed.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(leftBehind.confirmed()).toMatchObject([{ pid: 7101, owner: unrelatedOwner }]);
    } finally {
        leftBehind.dispose();
        vi.useRealTimers();
    }
});

it('observeEnd skips unrelated host UIDs via allowedUids and omits unused cmdline/cwd/exe/auxv fields while preserving setsid and member-UID survivors', async () => {
    // The process reader pauses with setImmediate between groups; only the clock and the timers stand still.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(20_000);
    const scope = '123456789abc';
    const owner = { kind: 'terminal', terminalId: 'term-uid-filter' } as const;
    const ownerTag = `v1.${scope}.terminal.term-uid-filter`;
    const selfUid = 1000;
    const memberUid = 2401;
    const setsidSurvivorPid = 8101;
    const memberSurvivorPid = 8102;
    const unrelatedPids = Array.from({ length: 150 }, (_, index) => 12_000 + index)
        .filter(pid => pid !== process.pid);
    const unrelatedPidSet = new Set(unrelatedPids);
    const rows = new Map<number, { parent: number; ticks: number; uid: number; tag: string }>([
        [process.pid, { parent: 1, ticks: 10, uid: selfUid, tag: '' }],
        [setsidSurvivorPid, { parent: 1, ticks: 200, uid: selfUid, tag: ownerTag }],
        [memberSurvivorPid, { parent: 1, ticks: 210, uid: memberUid, tag: '' }],
        ...unrelatedPids.map((pid, index): [number, { parent: number; ticks: number; uid: number; tag: string }] => [
            pid,
            { parent: 1, ticks: 50, uid: index % 2 === 0 ? 0 : 3000, tag: '' },
        ]),
    ]);
    const readFiles: string[] = [];
    const readLinks: string[] = [];
    let observedSnapshotPids: number[] = [];

    const censusDependencies: ProcessCensusDependencies = {
        platform: 'linux',
        selfPid: process.pid,
        now: () => Date.now(),
        linuxBoundary: {
            async readdir() { return [...rows.keys()].map(String); },
            lstatSync(path) {
                const pid = Number(path.split('/')[2]);
                const row = rows.get(pid);
                if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
                return { uid: row.uid };
            },
            async readlink(path) {
                readLinks.push(path);
                return '/fixture';
            },
            async readFile(path) {
                readFiles.push(path);
                const pid = Number(path.split('/')[2]);
                const row = rows.get(pid);
                if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
                if (path.endsWith('/status')) return `Uid:\t${row.uid}\n`;
                if (path.endsWith('/stat')) return `${pid} (survivor) ${['S', String(row.parent), '8100', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
                if (path.endsWith('/cgroup')) return '0::/user.slice\n';
                if (path.endsWith('/environ')) return row.tag ? `HAPPIER_PROCESS_OWNER=${row.tag}\0` : '';
                if (path.endsWith('/cmdline')) return 'survivor\0';
                return '';
            },
        },
    };
    const retained: HappierProcessRoot[] = [];
    const runtime = createProcessOwnershipRuntime({
        platform: 'linux',
        daemonScopeKey: scope,
        censusDependencies,
        resolveAllowedUids: () => new Set([selfUid, memberUid]),
        listRoots: snapshot => {
            observedSnapshotPids = snapshot.rows.map(row => row.pid);
            return listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: scope, endedRoots: retained });
        },
    });
    const leftBehind = createLeftBehindPass({ processOwnershipRuntime: runtime });
    try {
        const remainder = createEndOwnerRemainder({
            platform: 'linux',
            processOwnershipRuntime: runtime,
            daemonScopeKey: scope,
            retainEndedRoots: roots => { retained.push(...roots); },
            firstPass: leftBehind.firstPass,
        });
        const captured: HappierProcessRoot = {
            owner, pid: 8100, start: { startTimeMs: 1000 }, live: true, ownerCreatedAtMs: 0,
        };
        const result = await remainder.observeEnd(owner, { roots: [captured], ownership: [] });
        expect(result).toEqual({ status: 'complete', outcomes: [] });

        // Cost contract: zero procfs file reads for unrelated host PIDs.
        expect(readFiles.filter(path => {
            const match = /^\/proc\/(\d+)\//u.exec(path);
            return match ? unrelatedPidSet.has(Number(match[1])) : false;
        })).toEqual([]);
        // Minimal field projection: observeEnd skips cmdline, cwd, exe, and auxv.
        expect(readFiles.filter(path => path.endsWith('/cmdline') || path.endsWith('/auxv'))).toEqual([]);
        expect(readLinks).toEqual([]);

        // Both setsid/PPID=1 selfUid survivor and linuxUsersV1 member-UID process remain visible.
        expect(observedSnapshotPids.sort((a, b) => a - b)).toEqual([process.pid, setsidSurvivorPid, memberSurvivorPid].sort((a, b) => a - b));

        // Left-behind confirmation after 60s confirms the setsid survivor without touching unrelated UIDs.
        await vi.advanceTimersByTimeAsync(60_000);
        await vi.waitFor(() => expect(leftBehind.confirmed()).toMatchObject([{ pid: setsidSurvivorPid, owner }]));
        expect(readFiles.filter(path => {
            const match = /^\/proc\/(\d+)\//u.exec(path);
            return match ? unrelatedPidSet.has(Number(match[1])) : false;
        })).toEqual([]);
    } finally {
        leftBehind.dispose();
        vi.useRealTimers();
    }
});

it('observeEnd fails open to all host UIDs when allowedUids are unavailable', async () => {
    const scope = '123456789abc';
    const owner = { kind: 'terminal', terminalId: 'term-fail-open' } as const;
    const rows = new Map<number, { parent: number; ticks: number; uid: number }>([
        [process.pid, { parent: 1, ticks: 10, uid: 1000 }],
        [9101, { parent: 1, ticks: 200, uid: 2405 }],
    ]);
    let observedSnapshotPids: number[] = [];
    const runtime = createProcessOwnershipRuntime({
        platform: 'linux',
        daemonScopeKey: scope,
        resolveAllowedUids: () => undefined,
        censusDependencies: {
            platform: 'linux',
            selfPid: process.pid,
            now: () => 5_000,
            linuxBoundary: {
                async readdir() { return [...rows.keys()].map(String); },
                lstatSync(path) {
                    const pid = Number(path.split('/')[2]);
                    return { uid: rows.get(pid)!.uid };
                },
                async readlink() { return '/fixture'; },
                async readFile(path) {
                    const pid = Number(path.split('/')[2]);
                    const row = rows.get(pid);
                    if (!row) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
                    if (path.endsWith('/status')) return `Uid:\t${row.uid}\n`;
                    if (path.endsWith('/stat')) return `${pid} (member) ${['S', String(row.parent), '9100', '1', '0', '0', ...Array(13).fill('0'), String(row.ticks), '0', '0'].join(' ')}`;
                    if (path.endsWith('/cgroup')) return '0::/user.slice\n';
                    return '';
                },
            },
        },
        listRoots: snapshot => {
            observedSnapshotPids = snapshot.rows.map(row => row.pid);
            return listHappierProcessRoots({ snapshot, platform: 'linux', daemonScopeKey: scope });
        },
    });
    const remainder = createEndOwnerRemainder({
        platform: 'linux',
        processOwnershipRuntime: runtime,
        daemonScopeKey: scope,
        firstPass: () => undefined,
    });
    await remainder.observeEnd(owner);
    expect(observedSnapshotPids.sort((a, b) => a - b)).toEqual([process.pid, 9101].sort((a, b) => a - b));
});

it('resolveLinuxHappierAllowedUids includes selfUid, sharedAgent, linuxUsersV1 passwd/binding UIDs and fails open on unknown coverage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-allowed-uids-'));
    try {
        const passwdPath = join(dir, 'passwd');
        await writeFile(passwdPath, [
            'root:x:0:0:root:/root:/bin/bash',
            'daemon:x:1000:1000::/home/daemon:/bin/bash',
            'happier-agent:x:998:998::/var/lib/happier-agent:/usr/sbin/nologin',
            'hpm-0123456789abcdef01234567:x:2401:2401::/var/lib/happier-members/a:/usr/sbin/nologin',
            'otheruser:x:3000:3000::/home/other:/bin/bash',
        ].join('\n'));

        const activeServerDir = join(dir, 'server');
        await mkdir(join(activeServerDir, 'agent-isolation', 'members'), { recursive: true });

        const resolved = await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            sharedAgentUid: 997,
            activeServerDir,
            passwdPath,
            readMemberBindings: async () => ({
                bindings: [{ uid: 2402 }],
                coverage: 'complete',
            }),
        });
        expect(resolved ? [...resolved].sort((a, b) => a - b) : undefined).toEqual([997, 998, 1000, 2401, 2402]);

        // Fail open when member binding coverage is unknown.
        expect(await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            activeServerDir,
            passwdPath,
            readMemberBindings: async () => ({ bindings: [], coverage: 'unknown' }),
        })).toBeUndefined();

        // Fail open when isolation policy is unavailable / unread.
        expect(await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            isolationStatusKind: 'unavailable',
            passwdPath,
        })).toBeUndefined();

        // Fail open when /etc/passwd cannot be read.
        expect(await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            passwdPath: join(dir, 'missing-passwd'),
        })).toBeUndefined();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

it('resolveLinuxHappierAllowedUids fails open for NSS-backed happier-agent, transitional isolation statuses, and non-directory/symlinked members dir', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-allowed-uids-failopen-'));
    try {
        const passwdWithoutSharedAgent = join(dir, 'passwd-nss');
        await writeFile(passwdWithoutSharedAgent, [
            'root:x:0:0:root:/root:/bin/bash',
            'daemon:x:1000:1000::/home/daemon:/bin/bash',
        ].join('\n'));

        const passwdWithSharedAgent = join(dir, 'passwd-local');
        await writeFile(passwdWithSharedAgent, [
            'root:x:0:0:root:/root:/bin/bash',
            'daemon:x:1000:1000::/home/daemon:/bin/bash',
            'happier-agent:x:998:998::/var/lib/happier-agent:/usr/sbin/nologin',
        ].join('\n'));

        // Effective shared-agent isolation where happier-agent is NSS-backed (absent from /etc/passwd and sharedAgentUid) must fail open.
        expect(await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            isolationStatusKind: 'effective',
            expectSharedAgentUid: true,
            passwdPath: passwdWithoutSharedAgent,
        })).toBeUndefined();

        // Providing sharedAgentUid explicitly resolves the expected shared-agent UID even on NSS-backed hosts.
        const withExplicitSharedUid = await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            isolationStatusKind: 'effective',
            expectSharedAgentUid: true,
            sharedAgentUid: 997,
            passwdPath: passwdWithoutSharedAgent,
        });
        expect(withExplicitSharedUid ? [...withExplicitSharedUid].sort((a, b) => a - b) : undefined).toEqual([997, 1000]);

        // Effective shared-agent isolation with happier-agent present in /etc/passwd resolves cleanly.
        const withPasswdSharedUid = await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            isolationStatusKind: 'effective',
            expectSharedAgentUid: true,
            passwdPath: passwdWithSharedAgent,
        });
        expect(withPasswdSharedUid ? [...withPasswdSharedUid].sort((a, b) => a - b) : undefined).toEqual([998, 1000]);

        // Transitional or unknown isolation status kinds fail open.
        for (const statusKind of ['applying', 'enable_required', 'future_unknown_status']) {
            expect(await resolveLinuxHappierAllowedUids({
                selfUid: 1000,
                isolationStatusKind: statusKind,
                passwdPath: passwdWithSharedAgent,
            })).toBeUndefined();
        }

        // Symlinked agent-isolation/members fails open.
        const symlinkServerDir = join(dir, 'server-symlink');
        const symlinkTargetDir = join(dir, 'external-members');
        await mkdir(join(symlinkServerDir, 'agent-isolation'), { recursive: true });
        await mkdir(symlinkTargetDir, { recursive: true });
        await symlink(symlinkTargetDir, join(symlinkServerDir, 'agent-isolation', 'members'));
        expect(await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            isolationStatusKind: 'effective',
            activeServerDir: symlinkServerDir,
            passwdPath: passwdWithSharedAgent,
            readMemberBindings: async () => ({ bindings: [{ uid: 2402 }], coverage: 'complete' }),
        })).toBeUndefined();

        // Non-directory (regular file) agent-isolation/members fails open.
        const fileServerDir = join(dir, 'server-file');
        await mkdir(join(fileServerDir, 'agent-isolation'), { recursive: true });
        await writeFile(join(fileServerDir, 'agent-isolation', 'members'), 'not-a-dir');
        expect(await resolveLinuxHappierAllowedUids({
            selfUid: 1000,
            isolationStatusKind: 'effective',
            activeServerDir: fileServerDir,
            passwdPath: passwdWithSharedAgent,
            readMemberBindings: async () => ({ bindings: [{ uid: 2402 }], coverage: 'complete' }),
        })).toBeUndefined();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
