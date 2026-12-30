import { access, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { createDaemonSessionClientDurableMutationOutbox } from './createDaemonSessionClientDurableMutationOutbox';
import { createRuntimeSessionClientDurableMutationOutbox } from './createRuntimeSessionClientDurableMutationOutbox';
import {
    appendSessionClientDurableMutationDeadLetters,
    createSessionClientDurableMutationDeadLetterEntry,
    createSessionClientDurableMutationPersistenceContext,
    loadSessionClientDurableMutationOutbox,
    parseDaemonSessionClientDurableMutation,
    saveSessionClientDurableMutationOutbox,
} from './sessionClientDurableMutationPersistence';
import {
    createRegisteredSessionStateFieldMutation,
    createTranscriptMessageAppendMutation,
    type DaemonUsageLimitRecoveryFieldMutation,
    type QueuedSessionClientDurableMutation,
    type SessionClientDurableMutationSocket,
} from './sessionClientDurableMutationTypes';
import { configuration } from '@/configuration';

async function waitForFile(filePath: string): Promise<void> {
    for (;;) {
        try {
            await access(filePath);
            return;
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    }
}

function queuedExactEnd(params: Readonly<{
    sessionId: string;
    mutationId: string;
    turnId: string;
    observedAt: number;
}>): Extract<QueuedSessionClientDurableMutation, { kind: 'session_turn_mutation' }> {
    return {
        kind: 'session_turn_mutation',
        mutationId: params.mutationId,
        payload: {
            v: 1,
            sessionId: params.sessionId,
            mutationId: params.mutationId,
            action: 'end_session',
            turnId: params.turnId,
            observedAt: params.observedAt,
        },
        createdAt: params.observedAt,
        attempts: 0,
        nextAttemptAt: 0,
    };
}

async function runLegacyStaleWriter(args: readonly string[]): Promise<void> {
    const [sessionId, writer, readyPath, releasePath] = args;
    if (!sessionId || !writer || !readyPath || !releasePath) throw new Error('Missing legacy writer arguments');
    const staleSnapshot = await loadSessionClientDurableMutationOutbox(sessionId);
    const mutation: QueuedSessionClientDurableMutation = writer === 'runtime'
        ? {
            kind: 'transcript_message_append',
            mutationId: 'legacy-runtime-transcript',
            payload: createTranscriptMessageAppendMutation({
                sessionId,
                localId: 'legacy-local',
                content: 'legacy runtime transcript',
                createdAt: 100,
                provenance: { kind: 'non_dependent', source: 'external' },
            }),
            createdAt: 100,
            attempts: 0,
            nextAttemptAt: 0,
        }
        : queuedExactEnd({
            sessionId,
            mutationId: 'legacy-daemon-exact',
            turnId: 'legacy-turn',
            observedAt: 101,
        });
    await writeFile(readyPath, 'ready');
    await waitForFile(releasePath);
    await saveSessionClientDurableMutationOutbox(sessionId, [...staleSnapshot, mutation]);
}

async function runRuntimeStage(args: readonly string[]): Promise<void> {
    const [sessionId, readyPath, releasePath] = args;
    if (!sessionId || !readyPath || !releasePath) throw new Error('Missing runtime stage arguments');
    const outbox = createRuntimeSessionClientDurableMutationOutbox({
        token: 'runtime-token',
        sessionId,
        initiallyActive: false,
        flushOnReady: false,
        getSocket: () => ({ connected: false, emit: () => undefined }),
        requestReconnect: () => undefined,
    });
    await outbox.awaitReady();
    await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
        sessionId,
        localId: 'runtime-local',
        content: 'runtime transcript',
        createdAt: 200,
        provenance: { kind: 'non_dependent', source: 'external' },
    }));
    await writeFile(readyPath, 'ready');
    await waitForFile(releasePath);
    await outbox.enqueueRegisteredSessionStateFieldMutation(createRegisteredSessionStateFieldMutation({
        sessionId,
        fieldId: 'runtime.activity',
        deliveryClass: 'durable_best_effort',
        source: 'runtime',
        observedAt: 201,
        op: {
            kind: 'set',
            value: { state: 'unknown', activeCount: 0 },
        },
    }));
}

/** A stopped Run's answer: stored here, sent to a Home that never acknowledges it. */
async function runStoppedAnswerStage(args: readonly string[]): Promise<void> {
    const [sessionId, sentPath, returnedPath] = args;
    if (!sessionId || !sentPath || !returnedPath) throw new Error('Missing stopped answer arguments');
    const socket: SessionClientDurableMutationSocket = {
        connected: true,
        emit: () => undefined,
        emitWithAck: async (_event, ...eventArgs) => {
            await writeFile(sentPath, JSON.stringify(eventArgs[0]));
            return await new Promise(() => undefined);
        },
    };
    const outbox = createRuntimeSessionClientDurableMutationOutbox({
        token: 'runtime-token', sessionId, flushOnReady: false,
        getSocket: () => socket, requestReconnect: () => undefined,
    });
    await outbox.awaitReady();
    await outbox.setSessionSyncPendingInputServerContract({
        mode: 'session_sync_v2_pending_input_v1', runtimeActivity: 'v2', pendingInput: 'v1',
        publisherAuthority: 'indeterminate', sessionConnectionEpoch: 1, socket,
        transcriptTransport: { mode: 'session_transcript_observation_v1' },
    });
    const stop = new AbortController();
    const answer = outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
        sessionId, localId: 'stopped-answer', content: 'the finished answer', createdAt: 400,
        provenance: { kind: 'non_dependent', source: 'external' },
    }), { admission: { signal: new AbortController().signal, requireDelivery: true, localCustodySuffices: stop.signal } });
    await waitForFile(sentPath);
    stop.abort();
    await writeFile(`${returnedPath}.tmp`, JSON.stringify(await answer));
    await rename(`${returnedPath}.tmp`, returnedPath);
    // Stay alive until the test kills this process.
    await waitForFile(`${returnedPath}.never`);
}

async function runDaemonStage(args: readonly string[]): Promise<void> {
    const [sessionId] = args;
    if (!sessionId) throw new Error('Missing daemon stage session id');
    const outbox = createDaemonSessionClientDurableMutationOutbox({
        token: 'daemon-token',
        sessionId,
        enableExactTurnDelivery: false,
        getSocket: () => null,
        requestReconnect: () => undefined,
        deliverUsageLimitRecovery: async () => false,
    });
    await outbox.awaitReady();
    await outbox.enqueueExactTurnEnd({
        v: 1,
        sessionId,
        mutationId: 'daemon-exact-queued',
        action: 'end_session',
        turnId: 'daemon-turn-queued',
        observedAt: 300,
    });
    await outbox.enqueueUsageLimitRecovery(createRegisteredSessionStateFieldMutation({
        sessionId,
        fieldId: 'runtime.usageLimitRecovery',
        source: 'daemon',
        observedAt: 301,
        op: { kind: 'clear' },
    }) as DaemonUsageLimitRecoveryFieldMutation);
    await outbox.close();

    const persistenceContext = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir,
        custody: 'daemon',
        sessionId,
        parseQueuedMutation: parseDaemonSessionClientDurableMutation,
    });
    const deadLetterMutation = queuedExactEnd({
        sessionId,
        mutationId: 'daemon-exact-dead-letter',
        turnId: 'daemon-turn-dead-letter',
        observedAt: 302,
    });
    await appendSessionClientDurableMutationDeadLetters(sessionId, [
        createSessionClientDurableMutationDeadLetterEntry({
            sessionId,
            mutation: deadLetterMutation,
            reason: 'retry_exhausted',
        }),
    ], persistenceContext);
}

async function runRuntimeRecovery(args: readonly string[]): Promise<void> {
    const [sessionId, resultPath] = args;
    if (!sessionId || !resultPath) throw new Error('Missing runtime recovery arguments');
    const deliveredTranscriptLocalIds: string[] = [];
    const deliveredFieldIds: string[] = [];
    let sequence = 0;
    const socket: SessionClientDurableMutationSocket = {
        connected: true,
        emit: () => undefined,
        emitWithAck: async (event, ...eventArgs) => {
            if (event !== SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1) {
                throw new Error(`Unexpected runtime socket event: ${event}`);
            }
            const payload = eventArgs[0] as { localId?: unknown };
            const localId = typeof payload.localId === 'string' ? payload.localId : null;
            if (localId) deliveredTranscriptLocalIds.push(localId);
            sequence += 1;
            return {
                ok: true,
                status: 'observed',
                id: `message-${sequence}`,
                seq: sequence,
                localId,
                didWrite: true,
                ingestedAt: Date.now(),
            };
        },
    };
    const outbox = createRuntimeSessionClientDurableMutationOutbox({
        token: 'runtime-token',
        sessionId,
        flushOnReady: false,
        getSocket: () => socket,
        requestReconnect: () => undefined,
        deliverRegisteredSessionStateFieldMutation: async (mutation) => {
            deliveredFieldIds.push(mutation.fieldId);
            if (mutation.fieldId === 'runtime.activity') {
                return {
                    delivered: true,
                    settlement: {
                        status: 'applied',
                        committedProjection: {
                            state: 'unknown',
                            activeCount: 0,
                            observedAt: mutation.observedAt,
                            revision: 1,
                        },
                        committedRevision: 1,
                    },
                };
            }
            return true;
        },
    });
    await outbox.awaitReady();
    await outbox.setSessionSyncPendingInputServerContract({
        mode: 'session_sync_v2_pending_input_v1',
        runtimeActivity: 'v2',
        pendingInput: 'v1',
        publisherAuthority: 'indeterminate',
        sessionConnectionEpoch: 1,
        socket,
        transcriptTransport: { mode: 'session_transcript_observation_v1' },
    });
    await outbox.flush('flush');
    await writeFile(resultPath, JSON.stringify({ deliveredTranscriptLocalIds, deliveredFieldIds }));
    await outbox.close();
}

async function runDaemonRecovery(args: readonly string[]): Promise<void> {
    const [sessionId, resultPath] = args;
    if (!sessionId || !resultPath) throw new Error('Missing daemon recovery arguments');
    const deliveredExactMutationIds: string[] = [];
    const deliveredUsageMutationIds: string[] = [];
    const socket: SessionClientDurableMutationSocket = {
        connected: true,
        emit: () => undefined,
        emitWithAck: async (event, ...eventArgs) => {
            if (event !== 'session-turn-mutation') throw new Error(`Unexpected daemon socket event: ${event}`);
            const mutation = eventArgs[0] as {
                v: 1;
                sessionId: string;
                mutationId: string;
                action: 'end_session';
                turnId: string;
                observedAt: number;
            };
            deliveredExactMutationIds.push(mutation.mutationId);
            return {
                receipt: {
                    v: mutation.v,
                    sessionId: mutation.sessionId,
                    mutationId: mutation.mutationId,
                    action: mutation.action,
                    turnId: mutation.turnId,
                    observedAt: mutation.observedAt,
                    decision: 'applied',
                    appliedAt: mutation.observedAt + 1,
                },
            };
        },
    };
    const exact = createDaemonSessionClientDurableMutationOutbox({
        token: 'daemon-token',
        sessionId,
        enableExactTurnDelivery: true,
        getSocket: () => socket,
        requestReconnect: () => undefined,
    });
    await exact.awaitReady();
    const usage = createDaemonSessionClientDurableMutationOutbox({
        token: 'daemon-token',
        sessionId,
        getSocket: () => null,
        requestReconnect: () => undefined,
        deliverUsageLimitRecovery: async (mutation) => {
            deliveredUsageMutationIds.push(mutation.mutationId);
            return true;
        },
    });
    await usage.awaitReady();
    await exact.flush('startup');
    await writeFile(resultPath, JSON.stringify({ deliveredExactMutationIds, deliveredUsageMutationIds }));
    await usage.close();
    await exact.close();
}

async function runWaitCancel(args: readonly string[], restart: boolean): Promise<void> {
    const [sessionId, boundaryPath, resultPath, account] = args;
    if (!sessionId || !boundaryPath || !resultPath) throw new Error('Missing wait cancellation fixture arguments');
    const { default: axios } = await import('axios');
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    const { createRecoveryIntentFileStore } = await import('@/daemon/connectedServices/recoveryScheduler/recoveryIntentFileStore');
    const { createInactiveUsageLimitRecoveryCheckOwner } = await import('@/daemon/connectedServices/usageLimitRecovery/inactiveUsageLimitRecoveryCheckOwner');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { SessionMetadataTuplePatchV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
    const { createDaemonSessionMutationCustody } = await import('@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody');
    const { createRequesterSessionAccountContextCustody } = await import('@/daemon/sessionEncryption/requesterSessionAccountContextCustody');
    const { releaseUnretainedRequesterSessionRuntimeContext } = await import('@/daemon/sessionEncryption/requesterSessionRuntimeContextLifetime');
    const { requesterActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
    const { projectSessionAccessCapabilitiesV1 } = await import('@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1');
    const { buildSessionMetadataEnvelopeFields } = await import('@/session/metadata/buildSessionMetadataEnvelopeCreateFields');
    const { readSessionMetadataViews } = await import('@/session/transport/encryption/sessionEncryptionContext');
    const { buildRecoveryIntentFromUsageLimitIssue } = await import('@/session/usageLimitRecoveryControls/buildUsageLimitRecoveryIntent');
    const { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } = await import('@/testkit/backends/sessionFixtures');
    const { createTestMetadata } = await import('@/testkit/backends/sessionMetadata');
    const installed = { token: 'daemon-token', encryption: null } as const;
    const guest = account === 'guest' || account === 'guest-shared';
    const credentials = guest ? { token: 'guest-token', encryption: null } as const : installed;
    const machineId = 'machine-1';
    const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
        agentId: 'claude', agentTurnId: 'interrupted-turn', occurredAt: 100,
        usageLimit: { v: 1, resetAtMs: 200, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
    } satisfies SessionRuntimeIssueV1;
    const intent = buildRecoveryIntentFromUsageLimitIssue({ issue, resumePromptMode: 'standard' });
    if (!intent) throw new Error('Expected the stopped wait');
    const metadata = { ...createTestMetadata({ machineId, flavor: 'claude' }), sessionUsageLimitRecoveryV1: intent };
    const fields = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain',
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        storedContentMode: 'plain', metadata, agentState: null });
    if (!fields.displayProjectionV1) throw new Error('Expected the stopped Session owner display');
    const home = createSessionRecordFixture({
        id: sessionId, active: false, machineId, encryptionMode: 'plain', latestTurnId: issue.agentTurnId,
        latestTurnStatus: 'failed', lastRuntimeIssue: issue, metadataLayoutVersion: fields.metadataLayoutVersion,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
        displayProjectionV1: fields.displayProjectionV1, metadataVersion: fields.displayProjectionV1.sourceMetadataVersion, share: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    });
    const { ownerMetadata: _ownerMetadata, displayProjectionV1: _displayProjection, ...shared } = home;
    const edit = { accessLevel: 'edit', canApprovePermissions: false } as const;
    const sharedWithInstalled = account === 'guest-shared' ? {
        ...shared,
        share: edit,
        effectiveAccess: { v: 1, level: 'edit', sources: [{ kind: 'direct', shareId: 'share-1' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [edit] }) },
    } : undefined;
    const allowCommit = Promise.withResolvers<void>();
    let commits = 0;
    axios.defaults.adapter = async (request) => {
        const path = new URL(request.url ?? '', request.baseURL).pathname;
        const reply = (data: unknown) => ({ status: 200, statusText: 'OK', headers: {}, config: request, data });
        if (path === '/v1/account/encryption/currentness') return reply(createAccountEncryptionCurrentnessFixture());
        if (path === '/v2/sessions' || path === '/v2/sessions/archived') return reply({ sessions: [], nextCursor: null });
        if (path === '/v2/sessions/lookup-by-tags') return reply({ sessions: [] });
        if (path !== `/v2/sessions/${sessionId}`) throw new Error(`Unexpected Home request: ${path}`);
        if (request.headers.get('authorization') !== `Bearer ${credentials.token}`) {
            if (request.method === 'get' && sharedWithInstalled && request.headers.get('authorization') === `Bearer ${installed.token}`) {
                return reply({ session: sharedWithInstalled });
            }
            return { ...reply({ error: 'session_not_found' }), status: 404 };
        }
        if (request.method === 'get') return reply({ session: home });
        if (request.method !== 'patch') throw new Error(`Unexpected Home method: ${request.method}`);
        const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(request.data));
        if (patch.mode !== 'owner') throw new Error('Expected the stopped Session owner patch');
        if (!restart) {
            await writeFile(boundaryPath, JSON.stringify(patch));
            await new Promise(() => {});
        }
        await allowCommit.promise;
        commits++;
        const committed = readSessionMetadataViews({ credentials, accountEncryptionMode: 'plain', rawSession: {
            ...home, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
        } }).presentation.metadata?.sessionUsageLimitRecoveryV1;
        if (!committed) throw new Error('Expected the stopped Session wait in the committed owner patch');
        await writeFile(resultPath, JSON.stringify(committed));
        return reply({ success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: home.metadataVersion + 1 }, agentState: { version: home.agentStateVersion } });
    };
    const custody = createDaemonSessionMutationCustody({ credentials: installed });
    const requester = { credentials, serverHttpBaseUrl: configuration.apiServerUrl, isCurrent: async () => true };
    const guestCustody = guest ? createDaemonSessionMutationCustody({ credentials }) : null;
    // The test supplies the retained sign-in at the Account-opening boundary.
    // The real custody releases the restarted Account as soon as the operation ends.
    const sessionAccount = {
        bootstrap: requester,
        daemonSessionMutationCustody: guestCustody,
        dispose: async () => { await guestCustody?.close(); },
    } as unknown as import('@/daemon/sessionEncryption/requesterSessionCredentials').RequesterSessionRuntimeContext;
    const { withSessionAccountContext } = createRequesterSessionAccountContextCustody({
        trackedSessions: new Map(), serverId: configuration.activeServerId, machineId,
        externalActionAccountId: 'owner', isRetired: () => false,
        resolveRequesterSessionRuntimeContext: async target => guest && target === sessionId ? sessionAccount : null,
        releaseRequesterSessionRuntimeContext: context =>
            releaseUnretainedRequesterSessionRuntimeContext(context, restart ? [] : [sessionAccount]),
    });
    const owner = createInactiveUsageLimitRecoveryCheckOwner();
    let nowMs = issue.occurredAt;
    const scheduler = owner.createScheduler({ nowMs: () => nowMs,
        store: createRecoveryIntentFileStore(join(configuration.activeServerDir, 'connected-services', 'inactive-usage-limit-recovery.json')) });
    const { registerMachineSessionGoalRpcHandlers } = await import('@/api/machine/rpcHandlers.sessionGoals');
    const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {},
        authorizeRequest: async () => ({ ok: true }) });
    let launches = 0;
    const { probeInactiveUsageLimitRecovery } = registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: rpc, deps: {
        currentMachineId: machineId, readStoredCredentials: async () => installed, isUsageLimitRecoveryEnabled: () => true,
        withSessionAccountContext,
        stageUsageLimitRecoveryMutation: input => custody.stage(input),
        readInactiveSessionUsageLimitRecovery: ({ sessionId: target }) => scheduler.read(target),
        cancelInactiveSessionUsageLimitRecoveryCheck: async input => { await owner.cancelExact({ ...input, scheduler }); },
        resumeInactiveSessionWhenUsageLimitReady: async () => { launches++; return true; },
    } });
    if (restart) {
        const { ApiMachineClient } = await import('@/api/apiMachine');
        const machine = new ApiMachineClient(installed.token, { id: machineId, encryptionKey: new Uint8Array(32),
            encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
            undefined, { withSessionAccountContext });
        const recovery = machine.recoverDaemonTerminalSessionMutationJournals({
            bindUsageLimitRecoveryJournals: ids => custody.bindRecoveredJournals(ids),
        });
        try {
            // Home still serves the pre-cancel snapshot when the wait reaches its reset.
            nowMs = issue.usageLimit.resetAtMs;
            const watch = { sessionId, status: 'armed', intentRevision: 7, dueAtMs: nowMs } as const;
            const features = FeaturesResponseSchema.parse({
                features: { sessions: { enabled: true, usageLimitRecovery: { enabled: true } } }, capabilities: {},
            });
            await owner.observeProjectedWait({
                credentials, machineId, scheduler, watch, signal: new AbortController().signal,
                readWait: async () => watch, runInAccount: run => run(), isCurrent: () => true,
                currentMachineHost: metadata.host, currentMachineHomeDir: metadata.homeDir ?? tmpdir(),
                getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
                runCheckNow: target => probeInactiveUsageLimitRecovery(target, intent.resumePromptMode, guest),
            });
            const result = await scheduler.checkNow({ sessionId });
            if (result.status !== 'inactive' || launches !== 0) {
                throw new Error(`Restarted wait was not disarmed: ${result.status}, launches=${launches}`);
            }
        } finally {
            allowCommit.resolve();
            scheduler.dispose();
            const recovered = await recovery;
            if (!recovered.recoveredSessionIds.includes(sessionId) || recovered.retainedSessionIds.length) {
                throw new Error(`Restart did not recover the exact Session journal: ${JSON.stringify(recovered)}`);
            }
            if (commits !== 1) throw new Error(`Expected one Cancel committed by the Session Account, got ${commits}`);
            await custody.close();
        }
        return;
    }
    const result = await rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, {
        sessionId, issueFingerprint: intent.issueFingerprint, armedAtMs: intent.armedAtMs,
    }, guest ? { rpcContext: {
        machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', machineId, installationId: 'installation',
            role: 'use', encryptionMode: 'plain' },
        callerInputAuthorization: { requesterAccountProjection: { [requesterActionContext]: requester } } as unknown as
            NonNullable<import('@/api/rpc/types').RpcHandlerContext['callerInputAuthorization']>,
    } } : undefined);
    const replyFile = `${resultPath}.tmp`;
    await writeFile(replyFile, JSON.stringify({
        result, expected: { issueFingerprint: intent.issueFingerprint, armedAtMs: intent.armedAtMs },
    }));
    await rename(replyFile, resultPath);
    // The test kills the first daemon process while Home's commit is held open.
    await waitForFile(`${boundaryPath}.release`);
}

const [mode, ...args] = process.argv.slice(2);

if (mode === 'legacy-stale-writer') await runLegacyStaleWriter(args);
else if (mode === 'runtime-stage') await runRuntimeStage(args);
else if (mode === 'daemon-stage') await runDaemonStage(args);
else if (mode === 'stopped-answer-stage') await runStoppedAnswerStage(args);
else if (mode === 'runtime-recovery') await runRuntimeRecovery(args);
else if (mode === 'daemon-recovery') await runDaemonRecovery(args);
else if (mode === 'wait-cancel-stage') await runWaitCancel(args, false);
else if (mode === 'wait-cancel-restart') await runWaitCancel(args, true);
else throw new Error(`Unknown custody process fixture mode: ${String(mode)}`);
