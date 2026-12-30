import { readFile, rename } from 'node:fs/promises';

import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { SessionTurnMutationReceiptV1Schema, SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { configuration } from '@/configuration';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { createDaemonSessionClientDurableMutationOutbox, createRuntimeSessionClientDurableMutationOutbox } from '@/api/session/client/transport/mutations/createSessionClientDurableMutationOutbox';
import { resolveSessionClientDurableMutationJournalPaths } from '@/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import { writeSessionMarker, readSessionMarker, removeSessionMarker } from '../sessionRegistry';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import { applyTrackedSessionTurnLifecycle } from './applyTrackedSessionTurnLifecycle';
import { stageObservedExit } from './stageObservedExit';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

vi.mock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    return { ...actual, rename: vi.fn(actual.rename) };
});

describe('observed exit across local admission and Home turn start', () => {
    it.each([
        { nativeStarted: false, markerFailure: 'none' },
        { nativeStarted: true, markerFailure: 'none' },
        { nativeStarted: true, markerFailure: 'transient' },
        { nativeStarted: true, markerFailure: 'persistent' },
        { nativeStarted: true, markerFailure: 'removed_after_admission' },
    ] as const)('settles once with the same host identity ($nativeStarted; marker failure=$markerFailure)', async ({ nativeStarted, markerFailure }) => {
        await withConfiguredDaemonTestHome({ prefix: 'observed-exit-start-' }, async () => {
            const sessionId = 'observed-exit-session';
            const turnId = 'native-turn-incarnation-1';
            const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, startedBy: 'daemon', happySessionId: sessionId };
            const homeTurns = new Set<string>();
            const requests: Array<{ action: string; turnId?: string }> = [];
            // HTTP is the system boundary. Both custody owners, marker writes,
            // lifecycle production and exact receipt admission remain real.
            const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
                const mutation = SessionTurnMutationV1Schema.parse(body);
                const id = 'turnId' in mutation ? mutation.turnId : undefined;
                requests.push({ action: mutation.action, ...(id ? { turnId: id } : {}) });
                if (mutation.action === 'begin') homeTurns.add(mutation.turnId);
                const decision = id && homeTurns.has(id) ? 'applied' : 'missing-turn';
                return { status: 200, data: { success: true, applied: decision === 'applied',
                    receipt: SessionTurnMutationReceiptV1Schema.parse({
                        v: 1, sessionId, mutationId: mutation.mutationId, action: mutation.action,
                        ...(id ? { turnId: id } : {}), observedAt: mutation.observedAt,
                        decision, appliedAt: 300,
                    }),
                } };
            });
            const runtime = createRuntimeSessionClientDurableMutationOutbox({
                token: 'token', sessionId, initiallyActive: false,
                getSocket: () => null, requestReconnect: () => undefined,
            });
            const createDaemon = () => createDaemonSessionClientDurableMutationOutbox({
                token: 'token', sessionId, getSocket: () => null, requestReconnect: () => undefined,
            });
            const daemon = createDaemon();
            try {
                await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, startedBy: 'daemon' });
                await Promise.all([runtime.awaitReady(), daemon.awaitReady()]);
                // Input admission owns an exact local identity before the native
                // Agent starts. That authority is deliberately not a Home begin.
                const markerRemoved = markerFailure === 'removed_after_admission';
                if (markerFailure === 'none' || markerRemoved) {
                    expect(await applyTrackedSessionTurnLifecycle({
                        trackedSessions: [tracked], sessionId, event: 'prompt_or_steer', turnId,
                    })).toEqual({ status: 'recorded', activeTurnId: turnId });
                }
                if (markerRemoved) await removeSessionMarker(tracked.trackingKey);
                if (nativeStarted) {
                    let markerCalls = 0;
                    let startCustody: Awaited<ReturnType<typeof applyTrackedSessionTurnLifecycle>> | undefined;
                    let markerRenameFailed = false;
                    let restorePlatform: (() => void) | undefined;
                    const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
                    vi.mocked(rename).mockImplementation(async (from, to) => {
                        if (markerFailure !== 'none' && !markerRemoved && (!markerRenameFailed || markerFailure === 'persistent') && String(to).endsWith(`pid-${tracked.pid}.json`)) {
                            markerRenameFailed = true;
                            if (markerFailure === 'transient') {
                                const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
                                restorePlatform = () => platform.mockRestore();
                            }
                            throw Object.assign(new Error('Marker publication unavailable'), { code: markerFailure === 'transient' ? 'EBUSY' : 'EIO' });
                        }
                        try { await actualFs.rename(from, to); }
                        finally { restorePlatform?.(); restorePlatform = undefined; }
                    });
                    let markerAttempted!: () => void;
                    const markerAttempt = new Promise<void>(resolve => { markerAttempted = resolve; });
                    const lifecycle = createSessionTurnLifecycle({ session: { sessionId,
                        enqueueSessionTurnMutation: mutation => runtime.enqueueSessionTurnMutation(mutation),
                    }, onAcceptedTurnLifecycle: async input => {
                        markerCalls++;
                        try {
                            startCustody = await applyTrackedSessionTurnLifecycle({ trackedSessions: [tracked], sessionId, ...input });
                            if (startCustody.status !== 'recorded') throw new Error(startCustody.status);
                        } finally { markerAttempted(); }
                    } });
                    lifecycle.observeRuntimeEvent({ kind: 'turn-start', sequence: 1,
                        sessionId, emittedAtMs: 100, turnId, startedBy: 'host', agentTurnId: 'provider-turn-other' });
                    try {
                        await markerAttempt;
                        expect(tracked.activeTurnId).toBe(turnId);
                        await lifecycle.drainAcceptedLifecycle();
                        expect(markerCalls).toBe(1);
                        expect(startCustody).toEqual({ status: markerRemoved ? 'ignored_marker_not_updated' : 'recorded', activeTurnId: turnId });
                        expect(markerRenameFailed).toBe(markerFailure !== 'none' && !markerRemoved);
                    } finally {
                        lifecycle.retireAcceptedLifecyclePublication();
                        lifecycle.dispose();
                        restorePlatform?.();
                        vi.mocked(rename).mockImplementation(actualFs.rename);
                        await lifecycle.drainAcceptedLifecycle();
                    }
                    await runtime.activateDelivery();
                } else {
                    const paths = resolveSessionClientDurableMutationJournalPaths({
                        activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId,
                    });
                    await expect(readFile(paths.queuePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
                }
                expect((await readSessionMarker(tracked.trackingKey))?.activeTurnId).toBe(markerFailure === 'persistent' || markerRemoved ? undefined : turnId);
                await stageObservedExit({ trackedSession: tracked, hostLost: true, observedAt: 200,
                    enqueueExactTurnEnd: async (mutation) => {
                        if (mutation.action !== 'fail') throw new Error('Expected an exact host-loss mutation');
                        await expect(runtime.enqueueSessionTurnMutation(mutation)).rejects.toThrow();
                        await daemon.enqueueExactTurnEnd(mutation);
                    },
                    releaseMarkerEvidence: async () => { await removeSessionMarker(tracked.trackingKey); },
                });
                await daemon.flush('flush');
                expect(requests).toEqual([
                    ...(nativeStarted ? [{ action: 'begin', turnId }] : []),
                    { action: 'fail', turnId },
                ]);
                const paths = resolveSessionClientDurableMutationJournalPaths({
                    activeServerDir: configuration.activeServerDir, custody: 'daemon', sessionId,
                });
                await expect(readFile(paths.queuePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
                if (!nativeStarted) {
                    expect(JSON.parse(await readFile(paths.deadLetterPath, 'utf8'))).toMatchObject({ entries: [{
                        reason: 'session_turn_mutation_rejected', diagnostic: { decision: 'missing-turn' },
                    }] });
                }
                vi.useFakeTimers();
                try {
                    await vi.advanceTimersByTimeAsync(60_000);
                    await daemon.flush('connect');
                } finally { vi.useRealTimers(); }
                await daemon.close();
                const restarted = createDaemon();
                try { await restarted.awaitReady(); await restarted.flush('startup'); }
                finally { await restarted.close(); }
                expect(requests).toHaveLength(nativeStarted ? 2 : 1);
            } finally {
                vi.useRealTimers();
                await Promise.all([runtime.close(), daemon.close()]);
                post.mockRestore();
                vi.mocked(rename).mockReset().mockImplementation((await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).rename);
            }
        });
    });

    it('ends a turn whose start the dead host had saved but not sent, also after the next host sends it', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'observed-exit-unsent-start-' }, async () => {
            const sessionId = 'observed-exit-unsent-session';
            const turnId = 'native-turn-incarnation-2';
            const turns = new Map<string, string>();
            const receipts = new Map<string, string>();
            const requests: string[] = [];
            const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
                const mutation = SessionTurnMutationV1Schema.parse(body);
                if (mutation.action !== 'begin' && mutation.action !== 'fail') throw new Error('Unexpected turn change');
                requests.push(mutation.action);
                // Home answers a repeated change from its receipt, and never reopens an ended turn.
                const current = turns.get(turnId);
                const decision = receipts.get(mutation.mutationId) ?? (mutation.action === 'begin'
                    ? current === 'failed' ? 'stale-terminal' : 'applied'
                    : current === 'in_progress' ? 'applied' : 'missing-turn');
                if (decision === 'applied' && !receipts.has(mutation.mutationId)) {
                    turns.set(turnId, mutation.action === 'begin' ? 'in_progress' : 'failed');
                }
                receipts.set(mutation.mutationId, decision);
                return { status: 200, data: { success: true, applied: decision === 'applied',
                    receipt: SessionTurnMutationReceiptV1Schema.parse({
                        v: 1, sessionId, mutationId: mutation.mutationId, action: mutation.action,
                        turnId, observedAt: mutation.observedAt, decision, appliedAt: 300,
                    }),
                } };
            });
            const createRuntime = () => createRuntimeSessionClientDurableMutationOutbox({
                token: 'token', sessionId, initiallyActive: false,
                getSocket: () => null, requestReconnect: () => undefined,
            });
            const killed = createRuntime();
            const daemon = createDaemonSessionClientDurableMutationOutbox({
                token: 'token', sessionId, getSocket: () => null, requestReconnect: () => undefined,
            });
            let next: ReturnType<typeof createRuntime> | undefined;
            try {
                await killed.enqueueSessionTurnMutation({ v: 1, sessionId, mutationId: 'begin-unsent', action: 'begin', turnId, observedAt: 100 });
                await stageObservedExit({
                    trackedSession: { pid: process.pid, happySessionId: sessionId, activeTurnId: turnId },
                    hostLost: true, observedAt: 200,
                    enqueueExactTurnEnd: mutation => daemon.enqueueExactTurnEnd(mutation),
                    releaseMarkerEvidence: async () => undefined,
                });
                await daemon.flush('flush');
                next = createRuntime();
                await next.activateDelivery();
                expect(turns.get(turnId)).toBe('failed');
                expect(requests).toEqual(['begin', 'fail', 'begin']);
            } finally {
                await Promise.all([killed.close(), daemon.close(), next?.close()]);
                post.mockRestore();
            }
        });
    });
});
