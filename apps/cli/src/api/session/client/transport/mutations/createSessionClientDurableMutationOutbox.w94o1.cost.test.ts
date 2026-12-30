import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1,
    SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1,
    SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import {
    SessionTurnMutationReceiptV1Schema,
    SessionTurnMutationV1Schema,
} from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

const fsHooks = vi.hoisted(() => ({
    readPaths: [] as string[],
    nextDeadLetterReadError: null as Error | null,
}));

vi.mock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    return {
        ...actual,
        readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
            const pathStr = String(args[0]);
            fsHooks.readPaths.push(pathStr);
            if (pathStr.endsWith('.dead-letter.json') && fsHooks.nextDeadLetterReadError) {
                const err = fsHooks.nextDeadLetterReadError;
                fsHooks.nextDeadLetterReadError = null;
                throw err;
            }
            return await actual.readFile(...args);
        }),
    };
});

import axios from '@/api/client/credentialAxios';
import { configuration, reloadConfiguration } from '@/configuration';
import { createDeferred } from '@/testkit/async/deferred';

import { createDaemonSessionClientDurableMutationOutbox } from './createDaemonSessionClientDurableMutationOutbox';
import { createRuntimeSessionClientDurableMutationOutbox } from './createRuntimeSessionClientDurableMutationOutbox';
import { resetSessionClientDurableMutationOutboxStateForTests } from './createSessionClientDurableMutationOutbox';
import {
    appendSessionClientDurableMutationDeadLetters,
    createSessionClientDurableMutationPersistenceContext,
    parseDaemonSessionClientDurableMutation,
    parseRuntimeSessionClientDurableMutation,
    resolveSessionClientDurableMutationJournalPaths,
    type SessionClientDurableMutationDeadLetterEntry,
} from './sessionClientDurableMutationPersistence';
import { createTranscriptMessageAppendMutation } from './sessionClientDurableMutationTypes';

function countReadsOf(targetPath: string): number {
    return fsHooks.readPaths.filter((p) => p === targetPath).length;
}

function serverContract() {
    return {
        mode: 'session_sync_v2_pending_input_v1' as const,
        runtimeActivity: 'v2' as const,
        pendingInput: 'v1' as const,
        publisherAuthority: 'indeterminate' as const,
        sessionConnectionEpoch: 1,
        socket: {},
        transcriptTransport: { mode: 'session_transcript_observation_v1' as const },
    };
}

function createConnectedTranscriptSocket() {
    let seq = 0;
    const deliveredLocalIds: string[] = [];
    const observe = (localId: string) => {
        seq += 1;
        deliveredLocalIds.push(localId);
        return { ok: true, status: 'observed', id: `msg-${seq}`, seq, localId, didWrite: true, ingestedAt: 1_000 + seq };
    };
    const socket = {
        connected: true,
        emit: vi.fn(),
        emitWithAck: vi.fn(async (event: string, payload: unknown) => {
            if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
                return { ok: true, supported: true };
            }
            if (event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 && payload && typeof payload === 'object' && 'localId' in payload) {
                return observe(String((payload as { localId: unknown }).localId));
            }
            // Rows that wait together arrive in one frame, and each one gets its own receipt.
            if (event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1) {
                return { ok: true, acks: (payload as { observations: readonly { localId: string }[] }).observations
                    .map(({ localId }) => observe(localId)) };
            }
            return { ok: true };
        }),
    };
    return { socket, deliveredLocalIds };
}

function makeRecoverableSessionEndDeadLetter(
    sessionId: string,
    mutationId: string,
    observedAt: number,
): SessionClientDurableMutationDeadLetterEntry {
    return {
        v: 1,
        kind: 'session_end',
        sessionId,
        mutationId,
        reason: 'retry_exhausted',
        attempts: 5,
        createdAt: observedAt,
        deadLetteredAt: observedAt + 10,
        queuedMutation: {
            kind: 'session_end',
            mutationId,
            payload: {
                v: 1,
                sessionId,
                mutationId,
                source: 'session_end',
                observedAt,
            },
            createdAt: observedAt,
            attempts: 5,
            nextAttemptAt: 0,
        },
    };
}

function makeRecoverableDaemonExactTurnEndDeadLetter(
    sessionId: string,
    mutationId: string,
    turnId: string,
    observedAt: number,
): SessionClientDurableMutationDeadLetterEntry {
    const payload = {
        v: 1 as const,
        sessionId,
        mutationId,
        action: 'end_session' as const,
        turnId,
        observedAt,
    };
    return {
        v: 1,
        kind: 'session_turn_mutation',
        sessionId,
        mutationId,
        reason: 'retry_exhausted',
        attempts: 5,
        createdAt: observedAt,
        deadLetteredAt: observedAt + 10,
        queuedMutation: {
            kind: 'session_turn_mutation',
            mutationId,
            payload,
            createdAt: observedAt,
            attempts: 5,
            nextAttemptAt: 0,
        },
    };
}

describe('W94-O1 durable mutation outbox dead-letter recovery cost & correctness contracts', () => {
    let tempHomeDir = '';
    const savedEnv: Record<string, string | undefined> = {};

    beforeEach(async () => {
        fsHooks.readPaths.length = 0;
        fsHooks.nextDeadLetterReadError = null;
        tempHomeDir = await mkdtemp(join(tmpdir(), 'happier-w94o1-outbox-'));
        for (const key of ['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']) {
            savedEnv[key] = process.env[key];
        }
        process.env.HAPPIER_HOME_DIR = tempHomeDir;
        process.env.HAPPIER_ACTIVE_SERVER_ID = 'w94o1-test';
        process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:9';
        reloadConfiguration();
    });

    afterEach(async () => {
        await resetSessionClientDurableMutationOutboxStateForTests();
        vi.restoreAllMocks();
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        reloadConfiguration();
        if (tempHomeDir) {
            await rm(tempHomeDir, { recursive: true, force: true });
            tempHomeDir = '';
        }
    });

    it('performs ZERO per-flush dead-letter readFile syscalls on N=20 steady-state runtime enqueues when empty', async () => {
        const sessionId = 'w94o1-steady-empty';
        const paths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
        });
        const { socket, deliveredLocalIds } = createConnectedTranscriptSocket();
        const outbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId,
            flushOnReady: false,
            getSocket: () => socket,
            requestReconnect: () => undefined,
        });
        try {
            await outbox.awaitReady();
            await outbox.setSessionSyncPendingInputServerContract(serverContract());

            const deadLetterReadsBeforeSteadyState = countReadsOf(paths.deadLetterPath);
            for (let i = 1; i <= 20; i += 1) {
                const res = await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId,
                    localId: `msg-${i}`,
                    content: `payload-${i}`,
                    createdAt: 1_000 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
                expect(res).toMatchObject({ persisted: true, delivered: true, localId: `msg-${i}` });
            }
            await outbox.flush('timer');
            await outbox.flush('flush');

            expect(deliveredLocalIds).toHaveLength(20);
            expect(countReadsOf(paths.deadLetterPath) - deadLetterReadsBeforeSteadyState).toBe(0);
        } finally {
            await outbox.close();
        }
    });

    it('asks ever more rarely while the connection is away, keeps every message and sends them in order when it is back', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: 1_000_000 });
        const sessionId = 'w94o1-long-outage';
        const { socket, deliveredLocalIds } = createConnectedTranscriptSocket();
        socket.connected = false;
        let tries = 0;
        const outbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId,
            flushOnReady: false,
            getSocket: () => socket,
            requestReconnect: () => undefined,
            onTranscriptMessageDeliveryAttempt: () => { tries += 1; },
        });
        const say = (localId: string) => outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
            sessionId,
            localId,
            content: localId,
            createdAt: Date.now(),
            provenance: { kind: 'non_dependent', source: 'background' },
        }));
        /** The saves between two tries are real file work, so the clock moves in small steps. */
        const away = async (ms: number) => {
            for (let passed = 0; passed < ms; passed += 250) {
                await vi.advanceTimersByTimeAsync(250);
                await outbox.flush('enqueue');
            }
        };
        try {
            await outbox.awaitReady();
            await outbox.setSessionSyncPendingInputServerContract(serverContract());
            await say('first');
            await say('second');
            await say('third');

            await away(60_000);
            const inTheFirstMinute = tries;
            await away(60_000);
            // 0.5, 1, 2, 4 ... seconds, then one try every 30 seconds.
            expect(inTheFirstMinute).toBeLessThanOrEqual(12);
            expect(tries - inTheFirstMinute).toBeLessThanOrEqual(3);
            expect(tries - inTheFirstMinute).toBeGreaterThan(0);
            expect(deliveredLocalIds).toEqual([]);

            // Nobody waits for the next try: the connection itself sends everything.
            socket.connected = true;
            await outbox.flush('connect');
            expect(deliveredLocalIds).toEqual(['first', 'second', 'third']);

            // The next outage starts with short waits again.
            socket.connected = false;
            await say('fourth');
            tries = 0;
            await away(3_000);
            expect(tries).toBeGreaterThanOrEqual(2);
        } finally {
            await outbox.close();
            vi.useRealTimers();
        }
    });

    it('skips redundant startup queuePath readFile in loadSessionClientDurableMutationDeadLetters when dead-letter file is absent', async () => {
        const sessionId = 'w94o1-startup-queue-read';
        const paths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
        });
        const { socket } = createConnectedTranscriptSocket();
        const outbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId,
            flushOnReady: false,
            getSocket: () => socket,
            requestReconnect: () => undefined,
        });
        try {
            await outbox.awaitReady();
            expect(countReadsOf(paths.queuePath)).toBe(1);
        } finally {
            await outbox.close();
        }
    });

    it('performs ZERO per-flush dead-letter readFile/JSON.parse calls even when 200 non-recoverable dead letters exist on disk', async () => {
        const sessionId = 'w94o1-steady-nonrecoverable';
        const paths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
        });
        const persistenceContext = createSessionClientDurableMutationPersistenceContext({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
            parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
        });
        const nonRecoverableEntries: SessionClientDurableMutationDeadLetterEntry[] = Array.from(
            { length: 200 },
            (_, idx) => ({
                v: 1,
                kind: 'session_turn_mutation',
                sessionId,
                mutationId: `rejected-${idx + 1}`,
                reason: 'session_turn_mutation_rejected',
                deadLetteredAt: 500 + idx,
            }),
        );
        await appendSessionClientDurableMutationDeadLetters(sessionId, nonRecoverableEntries, persistenceContext);

        const { socket, deliveredLocalIds } = createConnectedTranscriptSocket();
        const outbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId,
            flushOnReady: false,
            getSocket: () => socket,
            requestReconnect: () => undefined,
        });
        try {
            await outbox.awaitReady();
            await outbox.setSessionSyncPendingInputServerContract(serverContract());

            const deadLetterReadsBeforeSteadyState = countReadsOf(paths.deadLetterPath);
            for (let i = 1; i <= 15; i += 1) {
                const res = await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId,
                    localId: `nonrec-msg-${i}`,
                    content: `payload-${i}`,
                    createdAt: 2_000 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
                expect(res).toMatchObject({ persisted: true, delivered: true });
            }

            expect(deliveredLocalIds).toHaveLength(15);
            expect(countReadsOf(paths.deadLetterPath) - deadLetterReadsBeforeSteadyState).toBe(0);
        } finally {
            await outbox.close();
        }
    });

    it('recovers single-page AND multi-page (>100) pre-existing recoverable dead letters at startup and re-arms the fast path once drained', async () => {
        const deliveredEndTimes: number[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            deliveredEndTimes.push(Number((body as { time?: unknown })?.time ?? -1));
            return { status: 200, data: { ok: true } };
        });

        // Part A: single-page (2 recoverable dead-letter rows)
        const singleSessionId = 'w94o1-startup-single-page';
        const singlePaths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId: singleSessionId,
            custody: 'runtime',
        });
        const singleCtx = createSessionClientDurableMutationPersistenceContext({
            activeServerDir: configuration.activeServerDir,
            sessionId: singleSessionId,
            custody: 'runtime',
            parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
        });
        await appendSessionClientDurableMutationDeadLetters(singleSessionId, [
            makeRecoverableSessionEndDeadLetter(singleSessionId, 'end-1', 1001),
            makeRecoverableSessionEndDeadLetter(singleSessionId, 'end-2', 1002),
        ], singleCtx);

        const { socket: singleSocket } = createConnectedTranscriptSocket();
        const singleOutbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId: singleSessionId,
            flushOnReady: false,
            getSocket: () => singleSocket,
            requestReconnect: () => undefined,
        });
        try {
            await singleOutbox.awaitReady();
            await singleOutbox.setSessionSyncPendingInputServerContract(serverContract());
            const readsAfterReady = countReadsOf(singlePaths.deadLetterPath);
            await singleOutbox.flush('startup');
            expect(deliveredEndTimes).toEqual([1001, 1002]);
            // startup flush did not re-read dead-letter file because ready already recovered all <100 rows.
            expect(countReadsOf(singlePaths.deadLetterPath) - readsAfterReady).toBe(0);

            const persistedSingle = JSON.parse(readFileSync(singlePaths.deadLetterPath, 'utf8')) as {
                entries: Array<{ mutationId: string; recoveryAttemptedAt?: number }>;
            };
            expect(persistedSingle.entries.every((e) => typeof e.recoveryAttemptedAt === 'number')).toBe(true);

            // Subsequent steady-state enqueues incur 0 dead-letter reads.
            for (let i = 1; i <= 5; i += 1) {
                await singleOutbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId: singleSessionId,
                    localId: `after-single-${i}`,
                    content: `ok-${i}`,
                    createdAt: 3_000 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
            }
            expect(countReadsOf(singlePaths.deadLetterPath) - readsAfterReady).toBe(0);
        } finally {
            await singleOutbox.close();
        }

        // Part B: multi-page (105 recoverable dead-letter rows > 100 batch limit)
        deliveredEndTimes.length = 0;
        const multiSessionId = 'w94o1-startup-multi-page';
        const multiPaths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId: multiSessionId,
            custody: 'runtime',
        });
        const multiCtx = createSessionClientDurableMutationPersistenceContext({
            activeServerDir: configuration.activeServerDir,
            sessionId: multiSessionId,
            custody: 'runtime',
            parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
        });
        await appendSessionClientDurableMutationDeadLetters(
            multiSessionId,
            Array.from({ length: 105 }, (_, i) => (
                makeRecoverableSessionEndDeadLetter(multiSessionId, `end-multi-${i + 1}`, 5_000 + i)
            )),
            multiCtx,
        );

        const { socket: multiSocket } = createConnectedTranscriptSocket();
        const multiOutbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId: multiSessionId,
            flushOnReady: false,
            getSocket: () => multiSocket,
            requestReconnect: () => undefined,
        });
        try {
            await multiOutbox.awaitReady();
            await multiOutbox.setSessionSyncPendingInputServerContract(serverContract());
            // Ready recovered page 1 (100 rows); flush must recover remaining 5 rows and drain all 105.
            await multiOutbox.flush('startup');
            expect(deliveredEndTimes).toHaveLength(105);

            const persistedMulti = JSON.parse(readFileSync(multiPaths.deadLetterPath, 'utf8')) as {
                entries: Array<{ mutationId: string; recoveryAttemptedAt?: number }>;
            };
            expect(persistedMulti.entries).toHaveLength(105);
            expect(persistedMulti.entries.every((e) => typeof e.recoveryAttemptedAt === 'number')).toBe(true);

            // Once drained (<100 returned on page 2), steady-state fast path is re-armed -> 0 reads.
            const readsAfterDrained = countReadsOf(multiPaths.deadLetterPath);
            for (let i = 1; i <= 5; i += 1) {
                await multiOutbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId: multiSessionId,
                    localId: `after-multi-${i}`,
                    content: `ok-${i}`,
                    createdAt: 6_000 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
            }
            expect(countReadsOf(multiPaths.deadLetterPath) - readsAfterDrained).toBe(0);
        } finally {
            await multiOutbox.close();
        }
    });

    it('re-arms dead-letter recovery on activateDelivery(), flush("connect"), and transient recovery EIO, then re-arms fast path', async () => {
        const deliveredEndTimes: number[] = [];
        const recoveredEnd = createDeferred();
        vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            deliveredEndTimes.push(Number((body as { time?: unknown })?.time ?? -1));
            recoveredEnd.resolve();
            return { status: 200, data: { ok: true } };
        });

        const sessionId = 'w94o1-rearm-boundaries';
        const paths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
        });
        const ctx = createSessionClientDurableMutationPersistenceContext({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
            parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
        });
        const { socket } = createConnectedTranscriptSocket();
        const outbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId,
            initiallyActive: false,
            flushOnReady: false,
            getSocket: () => socket,
            requestReconnect: () => undefined,
        });
        try {
            await outbox.awaitReady();
            await outbox.setSessionSyncPendingInputServerContract(serverContract());
            const readsAfterReady = countReadsOf(paths.deadLetterPath);

            // Enqueues while inactive incur 0 dead-letter reads.
            for (let i = 1; i <= 3; i += 1) {
                await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId,
                    localId: `inactive-${i}`,
                    content: `inactive-${i}`,
                    createdAt: 7_000 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
            }
            expect(countReadsOf(paths.deadLetterPath) - readsAfterReady).toBe(0);

            // activateDelivery() re-arms recovery once, then returns to 0 on subsequent enqueues.
            await outbox.activateDelivery();
            expect(countReadsOf(paths.deadLetterPath) - readsAfterReady).toBe(1);

            const readsAfterActivate = countReadsOf(paths.deadLetterPath);
            for (let i = 1; i <= 5; i += 1) {
                await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId,
                    localId: `active-${i}`,
                    content: `active-${i}`,
                    createdAt: 7_100 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
            }
            expect(countReadsOf(paths.deadLetterPath) - readsAfterActivate).toBe(0);

            // Reconnect ("connect") with transient EIO keeps recovery pending until next flush succeeds.
            await appendSessionClientDurableMutationDeadLetters(sessionId, [
                makeRecoverableSessionEndDeadLetter(sessionId, 'end-after-reconnect', 8_001),
            ], ctx);
            fsHooks.nextDeadLetterReadError = Object.assign(new Error('transient dead-letter EIO'), { code: 'EIO' });
            await outbox.flush('connect');
            expect(fsHooks.nextDeadLetterReadError).toBeNull();
            expect(deliveredEndTimes).toEqual([]);

            // Next steady-state enqueue sees recovery still pending after the EIO, recovers & delivers it, then disarms.
            await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                sessionId,
                localId: 'post-eio-1',
                content: 'post-eio-1',
                createdAt: 8_100,
                provenance: { kind: 'non_dependent', source: 'background' },
            }));
            // Transcript enqueue can settle on its own ACK before the recovered end is sent.
            await recoveredEnd.promise;
            expect(deliveredEndTimes).toEqual([8_001]);

            const readsAfterRecovered = countReadsOf(paths.deadLetterPath);
            for (let i = 2; i <= 6; i += 1) {
                await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId,
                    localId: `post-eio-${i}`,
                    content: `post-eio-${i}`,
                    createdAt: 8_100 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
            }
            expect(countReadsOf(paths.deadLetterPath) - readsAfterRecovered).toBe(0);
        } finally {
            await outbox.close();
        }
    });

    it('applies the exact same 0-read steady-state fast path to daemon custody while staying disjoint from runtime dead letters', async () => {
        const sessionId = 'w94o1-daemon-custody';
        const daemonPaths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'daemon',
        });
        const runtimePaths = resolveSessionClientDurableMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'runtime',
        });
        const daemonCtx = createSessionClientDurableMutationPersistenceContext({
            activeServerDir: configuration.activeServerDir,
            sessionId,
            custody: 'daemon',
            parseQueuedMutation: parseDaemonSessionClientDurableMutation,
        });
        await appendSessionClientDurableMutationDeadLetters(sessionId, [
            makeRecoverableDaemonExactTurnEndDeadLetter(sessionId, 'daemon-exact-end-1', 'turn-daemon-1', 9_001),
        ], daemonCtx);

        const deliveredTurnIds: string[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            const mutation = SessionTurnMutationV1Schema.parse(body);
            const turnId = 'turnId' in mutation ? mutation.turnId : undefined;
            if (turnId) deliveredTurnIds.push(turnId);
            return {
                status: 200,
                data: {
                    success: true,
                    applied: true,
                    receipt: SessionTurnMutationReceiptV1Schema.parse({
                        v: 1,
                        sessionId,
                        mutationId: mutation.mutationId,
                        action: mutation.action,
                        ...(turnId ? { turnId } : {}),
                        observedAt: mutation.observedAt,
                        decision: 'applied',
                        appliedAt: 9_100,
                    }),
                },
            };
        });

        const deliveredTranscripts: string[] = [];
        const daemonOutbox = createDaemonSessionClientDurableMutationOutbox({
            token: 'token',
            sessionId,
            getSocket: () => null,
            requestReconnect: () => undefined,
            enableExactTurnDelivery: true,
            deliverTranscriptMessage: async (mutation) => {
                deliveredTranscripts.push(mutation.localId);
                return true;
            },
        });
        try {
            await daemonOutbox.awaitReady();
            await daemonOutbox.flush('startup');
            expect(deliveredTurnIds).toEqual(['turn-daemon-1']);

            const daemonDeadLetterReadsAfterStartup = countReadsOf(daemonPaths.deadLetterPath);
            for (let i = 1; i <= 10; i += 1) {
                const res = await daemonOutbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
                    sessionId,
                    localId: `daemon-msg-${i}`,
                    content: `daemon-payload-${i}`,
                    createdAt: 9_200 + i,
                    provenance: { kind: 'non_dependent', source: 'background' },
                }));
                expect(res).toMatchObject({ persisted: true, delivered: true });
            }

            expect(deliveredTranscripts).toHaveLength(10);
            expect(countReadsOf(daemonPaths.deadLetterPath) - daemonDeadLetterReadsAfterStartup).toBe(0);
            expect(countReadsOf(runtimePaths.deadLetterPath)).toBe(0);
        } finally {
            await daemonOutbox.close();
        }
    });
});
