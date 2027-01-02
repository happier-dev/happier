import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DIRECT_SIGN_IN_RESTART_FAILURE_PHASE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { Agent, get } from 'node:http';
import { io as connect } from 'socket.io-client';
import { startApi } from '@/app/api/api';
import { auth } from '@/app/auth/auth';
import { initiateShutdown } from '@/utils/process/shutdown';
import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMessageFromPending } from '@/app/session/pending/pendingMessageTranscriptCommit';
import { blockPendingDelivery, enqueuePendingMessage, discardPendingMessage } from '@/app/session/pending/pendingMessageService';
import { bindSessionInputReplyAcceptedTurnInTx, readSessionMessageReplyInTx } from '@/app/session/messages/sessionMessageReply';
import { expireSessionPublisherCandidates } from '@/app/presence/sessionPublisherPresence';
import { preparePresenceTimeouts } from '@/app/presence/timeout';
import { transitionSessionArchiveStateInTx } from '@/app/session/archive/transitionSessionArchiveStateInTx';
import { applySessionTurnMutation, clearSessionSourceRuntimeProjectionsInTx, updateSessionAgentState } from '@/app/session/sessionWriteService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { sessionPendingRoutes } from './pendingRoutes';

const authentication = createPresentUserSessionAccessAuthentication();

describe('held settled reply wait', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-reply-wait-', initAuth: true, env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        } });
        await getOrCreateServerIdentityId();
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const openWaits = () => {
        let open = 0;
        const subscribe = eventRouter.onSessionInputReplyChange?.bind(eventRouter);
        if (!subscribe) return () => open;
        const spy = vi.spyOn(eventRouter, 'onSessionInputReplyChange').mockImplementation(listener => {
            open += 1;
            const unsubscribe = subscribe(listener);
            return () => { open -= 1; unsubscribe(); };
        });
        onTestFinished(() => spy.mockRestore());
        return () => open;
    };
    const expectHeld = async (response: PromiseLike<unknown>, open: () => number, count = 1) => {
        const first = await Promise.race([
            Promise.resolve(response).then(() => 'answered'),
            vi.waitFor(() => expect(open()).toBe(count)).then(() => 'holding'),
        ]);
        expect(first, 'the reply route answered before its original input settled').toBe('holding');
    };
    const waitingInput = async (localId: string, encryptionMode: 'plain' | 'e2ee' = 'plain', waitForReply = true) => {
        const account = await db.account.create({ data: { encryptionMode } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode, metadata: '{}' } });
        const content = encryptionMode === 'e2ee' ? { t: 'encrypted', c: 'fixture-content' } as const
            : { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Wait for me' } } } as const;
        expect(await enqueuePendingMessage({ actorUserId: account.id, sessionId: session.id, localId, authentication,
            content, requestedAction: { v: 1, kind: 'enqueue' }, ...(waitForReply ? { reply: { mode: 'wait' } } : {}) }))
            .toMatchObject({ ok: true });
        return { account, session, content, url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply` };
    };

    it('keeps the ordinary read unchanged without the opt-in', async () => {
        const { account, session, url } = await waitingInput('unchanged-read');
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const response = await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': account.id } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual(await inTx(tx => readSessionMessageReplyInTx(tx, {
                accountId: account.id, sessionId: session.id, localId: 'unchanged-read', authentication })));
            expect(response.json()).not.toHaveProperty('settled');
        });
    });

    it.each(['complete', 'fail', 'cancel'] as const)('holds an admitted original with no reply custody through a late turn (%s)', async action => {
        const open = openWaits();
        const localId = 'bootstrap-without-reply';
        const { account, session, content, url } = await waitingInput(localId, 'plain', false);
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const read = (suffix = '') => app.inject({ method: 'GET', url: `${url}${suffix}`,
                headers: { 'x-test-user-id': account.id } });
            const none = { v: 1, status: 'none' };
            expect((await read()).json()).toEqual(none);

            const held = read('?wait=settled');
            await expectHeld(held, open);
            const input = await inTx(async tx => {
                const pending = await tx.sessionPendingMessage.findUniqueOrThrow({
                    where: { sessionId_localId: { sessionId: session.id, localId } },
                });
                const written = await createSessionMessageFromPending(tx, {
                    sessionId: session.id, sessionEncryptionMode: 'plain', storagePolicy: 'optional',
                    localId, content, messageRole: 'user', pendingRequestedAction: pending.requestedAction,
                    inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt),
                });
                if (!written.ok || !written.message) throw new Error('Pending original was not materialized');
                await tx.sessionPendingMessage.delete({ where: { id: pending.id } });
                return written.message;
            });
            const turnId = 'late-primary-turn';
            const turn = { v: 1, sessionId: session.id, turnId };
            const observedAt = Date.now();
            const mutate = (mutation: Record<string, unknown>) => applySessionTurnMutation({
                actorUserId: account.id, authentication, mutation: { ...turn, mutationId: randomUUID(), ...mutation },
            });
            expect(await mutate({ action: 'begin', observedAt, startingInputId: localId,
                transcriptAnchors: { userMessageSeqs: [input.seq] } })).toMatchObject({ ok: true, didApply: true });
            await expectHeld(held, open);
            const final = action === 'complete' ? await db.sessionMessage.create({ data: {
                sessionId: session.id, seq: input.seq + 1, messageRole: 'agent',
                content: { t: 'plain', v: { text: 'The exact late answer' } },
            } }) : null;
            expect(await mutate({ action, observedAt: observedAt + 1,
                ...(action === 'cancel' ? { reason: 'explicit_stop' } : {}),
                ...(action === 'fail' ? { issue: { v: 1, scope: 'primary_session', status: 'failed',
                    source: 'stream_error', code: 'fixture_turn_failure', occurredAt: observedAt + 1 } } : {}),
                ...(final ? { transcriptAnchors: { startSeqInclusive: input.seq, endSeqInclusive: final.seq,
                    finalAssistantMessageSeq: final.seq } } : {}),
            })).toMatchObject({ ok: true, didApply: true });
            const settled = { v: 1, settled: 'reply', reply: none };
            expect((await held).json()).toEqual(settled);
            expect((await read('?wait=settled')).json()).toEqual(settled);
            expect((await read()).json()).toEqual(none);
            expect(open()).toBe(0);
        });
    });

    it('holds until the custody settles, then releases its wake', async () => {
        const open = openWaits();
        const localId = 'held-until-settled';
        const { account, session, url } = await waitingInput(localId);
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const held = app.inject({ method: 'GET', url: `${url}?wait=settled`, headers: { 'x-test-user-id': account.id } });
            await expectHeld(held, open);
            expect(await discardPendingMessage({ actorUserId: account.id, sessionId: session.id, localId, authentication }))
                .toMatchObject({ ok: true });
            const response = await held;
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ v: 1, settled: 'reply',
                reply: { status: 'available', progress: { mode: 'wait', outcome: { kind: 'cancelled' } } } });
            expect(open()).toBe(0);
            // A settled custody answers the held read at once.
            expect((await app.inject({ method: 'GET', url: `${url}?wait=settled`, headers: { 'x-test-user-id': account.id } })).json())
                .toMatchObject({ settled: 'reply', reply: { progress: { outcome: { kind: 'cancelled' } } } });
            expect(open()).toBe(0);
        });
    });

    it.each(['plain', 'e2ee'] as const)('releases accepted input waits when Home expires the exact running Session turn (%s)', async encryptionMode => {
        const open = openWaits();
        const localId = 'held-during-publisher-loss';
        const { account, session, url } = await waitingInput(localId, encryptionMode);
        const turnId = 'accepted-primary-turn';
        await db.session.update({ where: { id: session.id }, data: { active: true,
            latestTurnId: turnId, latestTurnStatus: 'in_progress' } });
        expect(await inTx(tx => bindSessionInputReplyAcceptedTurnInTx(tx, {
            sessionId: session.id, localId, acceptedTurnId: turnId,
        }))).toBe(true);
        const app = createAuthenticatedTestApp();
        registerSessionMessageRoutes(app);
        await app.ready();
        onTestFinished(() => app.close());
        const read = (suffix = '') => app.inject({ method: 'GET', url: `${url}${suffix}`,
            headers: { 'x-test-user-id': account.id } });
        const held = read('?wait=settled&observe=publisher-loss');
        await expectHeld(held, open);

        expect(await expireSessionPublisherCandidates({ candidates: [{
            sessionId: session.id, observedFence: session.lastActiveAt,
        }] })).toEqual([expect.objectContaining({ status: 'expired', sessionId: session.id })]);
        const failure = { status: 'available', progress: { acceptedTurnId: turnId,
            outcome: { kind: 'failed', runtimeIssueV1: { code: 'session_host_lost' } } } };
        expect((await read('?observe=publisher-loss')).json()).toMatchObject(failure);
        const response = await held;
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ settled: 'reply', reply: failure });
        expect(open()).toBe(0);
        expect((await read()).json().progress).not.toHaveProperty('outcome');
        await db.session.update({ where: { id: session.id }, data: { latestTurnId: 'another-turn' } });
        expect((await read('?observe=publisher-loss')).json().progress).not.toHaveProperty('outcome');
    });

    it('keeps an accepted input waiting for its answer when the Session returns after a Home restart', async () => {
        const open = openWaits();
        const localId = 'held-through-home-restart';
        const { account, session, url } = await waitingInput(localId);
        const turnId = 'turn-through-home-restart';
        const lastBeat = Date.now() - 150_000;
        await db.session.update({ where: { id: session.id }, data: { active: true, lastActiveAt: new Date(lastBeat),
            latestTurnId: turnId, latestTurnStatus: 'in_progress' } });
        expect(await inTx(tx => bindSessionInputReplyAcceptedTurnInTx(tx, {
            sessionId: session.id, localId, acceptedTurnId: turnId,
        }))).toBe(true);
        const app = createAuthenticatedTestApp();
        registerSessionMessageRoutes(app);
        await app.ready();
        onTestFinished(() => app.close());
        const read = (suffix: string) => app.inject({ method: 'GET', url: `${url}${suffix}`,
            headers: { 'x-test-user-id': account.id } });
        const held = read('?wait=settled&observe=publisher-loss');
        await expectHeld(held, open);

        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const deadlines = preparePresenceTimeouts();
        try {
            await deadlines.start();
            await vi.advanceTimersByTimeAsync(90_000);
            expect((await read('?observe=publisher-loss')).json().progress).not.toHaveProperty('outcome');
            await db.session.update({ where: { id: session.id }, data: { lastActiveAt: new Date() } });
            await vi.advanceTimersByTimeAsync(60_000);
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).active).toBe(true);
        } finally {
            await deadlines.stop();
            vi.useRealTimers();
        }
        expect((await read('?observe=publisher-loss')).json().progress).not.toHaveProperty('outcome');
        await expectHeld(held, open);
    });

    it('settles when its Session is archived or Home shuts down', async () => {
        const open = openWaits();
        const archivedInput = await waitingInput('held-archived');
        const shutdownInput = await waitingInput('held-shutdown');
        const app = createAuthenticatedTestApp();
        registerSessionMessageRoutes(app);
        await app.ready();
        onTestFinished(() => app.close());
        const hold = (input: typeof archivedInput) => app.inject({ method: 'GET', url: `${input.url}?wait=settled`,
            headers: { 'x-test-user-id': input.account.id } });
        const archived = hold(archivedInput);
        await expectHeld(archived, open);
        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: archivedInput.session.id, wasArchived: false, archivedAt: new Date() }));
        expect((await archived).json()).toMatchObject({ v: 1, settled: 'session_archived',
            reply: { status: 'available', progress: { mode: 'wait' } } });
        const shutdown = hold(shutdownInput);
        await expectHeld(shutdown, open);
        await app.close();
        expect((await shutdown).json()).toMatchObject({ v: 1, settled: 'server_shutdown', reply: { status: 'available' } });
        expect(open()).toBe(0);
    });

    it('releases its wake when the caller leaves', async () => {
        const open = openWaits();
        const { account, url } = await waitingInput('held-left');
        const app = createAuthenticatedTestApp();
        registerSessionMessageRoutes(app);
        const address = await app.listen({ host: '127.0.0.1', port: 0 });
        onTestFinished(() => app.close());
        const left = new AbortController();
        const waiting = fetch(`${address}${url}?wait=settled&pendingRequests=0,0`, { headers: { 'x-test-user-id': account.id }, signal: left.signal })
            .then(() => 'answered', () => 'left');
        await expectHeld(waiting, open);
        left.abort();
        expect(await waiting).toBe('left');
        await vi.waitFor(() => expect(open()).toBe(0));
    });

    it('settles a live reply wait when Home shuts down with Socket.IO connected', async () => {
        const { account, url } = await waitingInput('held-during-home-stop');
        const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        vi.stubEnv('PORT', '0');
        vi.stubEnv('HAPPIER_SERVER_HOST', '127.0.0.1');
        const app = await startApi();
        const origin = app.listeningOrigin;
        const client = connect(origin, {
            path: '/v1/updates', transports: ['websocket'], auth: { token }, autoConnect: false, reconnection: false,
        });
        const agent = new Agent({ keepAlive: true });
        let shuttingDown: Promise<void> | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                client.once('connect', resolve);
                client.once('connect_error', reject);
                client.connect();
            });
            // Home startup subscribes its cloud publisher to the same reply-change stream.
            const open = openWaits();
            const held = new Promise<{ status: number | undefined; body: unknown } | { error: string }>(resolve => {
                const completeWithError = (error: NodeJS.ErrnoException) => resolve({ error: error.code ?? error.message });
                get(`${origin}${url}?wait=settled`, {
                    agent, headers: { authorization: `Bearer ${token}` },
                }, async (response) => {
                    try {
                        const chunks = [];
                        for await (const chunk of response) chunks.push(chunk);
                        resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
                    } catch (error) {
                        if (error instanceof Error) completeWithError(error);
                        else resolve({ error: String(error) });
                    }
                }).on('error', completeWithError);
            });
            await expectHeld(held, open);

            const disconnected = new Promise<void>(resolve => { client.once('disconnect', () => resolve()); });
            shuttingDown = initiateShutdown('test');
            expect(await held).toMatchObject({ status: 200, body: { settled: 'server_shutdown' } });
            await Promise.all([disconnected, shuttingDown]);
        } finally {
            client.close();
            agent.destroy();
            await (shuttingDown ?? initiateShutdown('test cleanup'));
            vi.unstubAllEnvs();
        }
    });

    it('settles when Pending blocks the unclaimed input, as it does for a block before the read', async () => {
        const open = openWaits();
        const routes = (app: Parameters<typeof registerSessionMessageRoutes>[0]) => {
            registerSessionMessageRoutes(app);
            sessionPendingRoutes(app);
        };
        const parked = await waitingInput('held-then-blocked');
        const early = await waitingInput('blocked-then-read');
        await withAuthenticatedTestApp(routes, async app => {
            // The daemon's real refusal when it cannot claim an input for an unavailable target.
            const block = (input: typeof parked, localId: string) => app.inject({ method: 'POST',
                url: `/v2/sessions/${input.session.id}/pending/${localId}/delivery/block`,
                headers: { 'x-test-user-id': input.account.id }, payload: { reason: 'session_input_target_unavailable' } });
            const hold = (input: typeof parked) => app.inject({ method: 'GET', url: `${input.url}?wait=settled`,
                headers: { 'x-test-user-id': input.account.id } });

            expect((await block(early, 'blocked-then-read')).statusCode).toBe(200);
            const before = (await hold(early)).json();
            expect(open()).toBe(0);

            const held = hold(parked);
            await expectHeld(held, open);
            expect((await block(parked, 'held-then-blocked')).statusCode).toBe(200);
            const after = (await held).json();
            expect(after).toMatchObject({ v: 1, settled: 'delivery_blocked', reply: { status: 'available', progress: { mode: 'wait' } } });
            expect(after.reply.progress).not.toHaveProperty('outcome');
            expect(before).toEqual(after);
            expect(open()).toBe(0);
        });
        // The block leaves the input queued for a retry; its reply custody stays open.
        for (const [input, localId] of [[parked, 'held-then-blocked'], [early, 'blocked-then-read']] as const) {
            expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: input.session.id, localId } },
                select: { status: true, deliveryState: true, deliveryBlockedReason: true } }))
                .toEqual({ status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' });
        }
    });

    it('keeps an ordinary reply wait open while its input awaits a sign-in restart, until archive', async () => {
        const open = openWaits();
        const localId = 'ordinary-input-saved-for-restart';
        const { account, session, url } = await waitingInput(localId);
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const read = (suffix = '') => app.inject({ method: 'GET', url: `${url}${suffix}`,
                headers: { 'x-test-user-id': account.id } });
            const held = read('?wait=settled');
            await expectHeld(held, open);
            expect(await blockPendingDelivery({ actorUserId: account.id, sessionId: session.id, localId, authentication,
                reason: 'runtime_config_blocked', runtimeIssueV1: {
                    v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                    code: 'agent_signed_out', occurredAt: Date.now(),
                    failureCause: { phase: 'client_start', failureReason: 'authentication_required',
                        actionCause: { phase: DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, errorClass: 'Error',
                            errorCode: null, httpStatus: null } },
                },
            })).toMatchObject({ ok: true, didUpdate: true });
            expect((await read()).json()).toMatchObject({ status: 'available', progress: { mode: 'wait' } });
            const terminalOnBlock = await read('?wait=settled&delivery=stop-at-block');
            expect(terminalOnBlock.json()).toMatchObject({ settled: 'delivery_blocked' });
            await expectHeld(held, open);
            await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: session.id, wasArchived: false, archivedAt: new Date() }));
            expect((await held).json()).toMatchObject({ settled: 'session_archived', reply: { status: 'available', progress: { mode: 'wait' } } });
        });
    });

    it('settles a Workflow reply on generic uncertain custody while its Session is still active', async () => {
        const open = openWaits();
        const localId = 'uncertain-live-input';
        const { account, session, url } = await waitingInput(localId);
        await withAuthenticatedTestApp(app => {
            registerSessionMessageRoutes(app);
            sessionPendingRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const held = app.inject({ method: 'GET', headers, url: `${url}?wait=settled&observe=publisher-loss` }).then(response => response.json());
            await expectHeld(held, open);
            const blocked = await app.inject({ method: 'POST', headers,
                url: `/v2/sessions/${session.id}/pending/${localId}/delivery/block`,
                payload: { reason: 'delivery_outcome_uncertain' } });
            expect(blocked.statusCode).toBe(200);
            await expect(held).resolves.toMatchObject({ settled: 'delivery_blocked', reply: { status: 'available' } });
            expect(open()).toBe(0);
        });
    });

    it('wakes on a change to the original Session pending request counts', async () => {
        const open = openWaits();
        const localId = 'held-attention';
        const { account, session, url } = await waitingInput(localId);
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const hold = (counts: string) => app.inject({ method: 'GET', url: `${url}?wait=settled&pendingRequests=${counts}`, headers });
            const writeCounts = async (version: number, count: number) => {
                expect(await updateSessionAgentState({ actorUserId: account.id, sessionId: session.id,
                    agentStateCiphertext: JSON.stringify({ requests: count ? { permission: { tool: 'Write' } } : {} }),
                    expectedVersion: version, pendingPermissionRequestCount: count, pendingUserActionRequestCount: 0 }))
                    .toMatchObject({ ok: true });
            };
            const before = hold('0,0');
            try {
                await expectHeld(before, open);
                await writeCounts(0, 1);
                const opened = await Promise.race([Promise.resolve(before).then(response => response.json()),
                    vi.waitFor(() => expect(open()).toBe(0)).then(() => before.then(response => response.json()))]);
                expect(opened).toEqual({ v: 1, settled: 'pending_requests_changed',
                    pendingRequests: { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0 } });

                const legacy = app.inject({ method: 'GET', url: `${url}?wait=settled`, headers });
                await expectHeld(legacy, open);
                const closing = hold('1,0');
                await expectHeld(closing, open, 2);
                await writeCounts(1, 0);
                expect((await closing).json()).toEqual({ v: 1, settled: 'pending_requests_changed',
                    pendingRequests: { pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 } });
                expect(open()).toBe(1);

                await writeCounts(2, 1);
                const replaced = hold('1,0');
                await expectHeld(replaced, open, 2);
                await inTx(tx => clearSessionSourceRuntimeProjectionsInTx({ tx, sessionId: session.id, previousTurnStatusObservedAt: null }));
                await vi.waitFor(() => expect(open()).toBe(1));
                expect((await replaced).json()).toMatchObject({ settled: 'pending_requests_changed',
                    pendingRequests: { pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 } });
                await discardPendingMessage({ actorUserId: account.id, sessionId: session.id, localId, authentication });
                expect((await legacy).json()).toMatchObject({ settled: 'reply' });
            } finally {
                await discardPendingMessage({ actorUserId: account.id, sessionId: session.id, localId, authentication });
            }
        });
    });

    it('refuses counts from a Session without the original input', async () => {
        const { account } = await waitingInput('held-original-input');
        const other = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', pendingPermissionRequestCount: 1,
        } });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const response = await app.inject({ method: 'GET',
                url: `/v2/sessions/${other.id}/messages/by-local-id/held-original-input/reply?wait=settled&pendingRequests=unknown`,
                headers: { 'x-test-user-id': account.id } });
            expect(response.json()).toEqual({ v: 1, settled: 'reply', reply: { v: 1, status: 'unavailable' } });
        });
    });

    it('answers another Account at once with its unavailable read', async () => {
        const { session, url } = await waitingInput('held-foreign');
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            expect((await app.inject({ method: 'GET', url: `${url}?wait=settled&pendingRequests=unknown`, headers: { 'x-test-user-id': foreign.id } })).json())
                .toEqual({ v: 1, settled: 'reply', reply: { v: 1, status: 'unavailable' } });
        });
        expect(session.accountId).not.toBe(foreign.id);
    });
});
