import '../../../../ui/sources/dev/vitestSetup';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { configuration } from '@/configuration';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import type { RpcRequest } from '@/api/rpc/types';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { MACHINE_SESSION_STOP_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { createMachineSessionStopLifecycleActionExecutor } from '@/session/actions/lifecycle/createStopSessionLifecycleActionExecutor';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { buildWorkflowActionContext } from '../workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '../workflows/workflowMachineTransport';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '../../../../server/sources/app/api/socket/machineSocketInstallationProof';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '../../../../server/sources/app/clientCompatibility/accountStoredContentCompatibility';
import { narrowCredentialAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Socket } from 'socket.io';
import { io as createSocketClient } from 'socket.io-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { StopSessionResultSchema } from '@happier-dev/protocol/sessionStop';
import { MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1,
    MachineSessionTerminalCaptureResponseV1Schema, MachineSessionTerminalFinalizeResponseV1Schema,
    type MachineSessionTerminalAuthorityV1 } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { createSessionTerminalMetadataSchema } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { z } from 'zod/mini';
import { SessionMetadataTuplePatchV1Schema, createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1,
    accountSettingsParse, projectSessionSharedMetadataV1 } from '@happier-dev/protocol';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createSessionMachineAccessKeyInTx } from '../../../../server/sources/app/accessKeys/sessionMachineAccessKeyMutations';
import { auth } from '../../../../server/sources/app/auth/auth';
import { applySessionTurnMutation } from '../../../../server/sources/app/session/sessionWriteService';
import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { buildRuntimeTurnFailureMarkerLocalId } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { ExactSessionTurnEndMutationV1Schema, SESSION_HOST_LOST_TURN_ISSUE_CODE, SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '../../../../server/sources/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '../../../../server/sources/app/api/utils/enableErrorHandlers';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { createSessionPublisherPresence } from '../../../../server/sources/app/presence/sessionPublisherPresence';
import { buildRpcMethodRoom } from '../../../../server/sources/app/api/socket/rpc/rpcMethodRoom';
import { registerSocketRpcHandlers } from '../../../../server/sources/app/api/socket/rpc/registerSocketRpcHandlers';
import { machineUpdateHandler } from '../../../../server/sources/app/api/socket/machineUpdateHandler';
import { createFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from '../../../../server/sources/app/api/testkit/socketHarness';
import { createSessionActionTarget } from '../../../../ui/sources/components/sessions/actions/sessionActionContext';
import { insertTranscriptMarkers, projectTranscriptTurnEnds } from '../../../../ui/sources/components/sessions/transcript/markers/transcriptMarkers';
import { createSessionFixture } from '../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { commitSessionStoredMessage, fetchSessionById, fetchSessionByIdCompat, fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { insertCutOffAnswerItems } from '@/session/services/transcript/cutOffAnswerItems';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { createComputerSessionStop } from '../guard/actuators/sessionRunnerStop';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { readOwnedWaitingActivation } from './pendingSessionActivationRecovery';
import { reconcileAgentRuntimeRestartDisposition } from './reconcileAgentRuntimeRestartDisposition';
import { createGuardSessionAccess } from '../guard/sessionAccess';
import { buildTrackedSessionFromMarker } from './trackedSessionFromMarker';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readProcessIdentityByPid } from '../processIdentity';
import type { TrackedSession } from '../types';
import { ApiMachineClient } from '@/api/apiMachine';
import { removeStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { createOnChildExited } from './onChildExited';
import { createStopSession } from './stopSession';
import { retireExactTerminalControlServiceability } from './retireTerminalControlServiceability';
import { projectMachineRpcTransportAcknowledgement } from '@/api/machine/projectMachineRpcTransportAcknowledgement';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { createRuntimeSessionClientDurableMutationOutbox } from '@/api/session/client/transport/mutations/createSessionClientDurableMutationOutbox';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { SESSION_HOST_HANDOVER_EXIT_CODE } from '@/session/transport/rpc/localSessionRpcChannel';
import { createEndOwnerRemainder } from '../processes/endOwnerRemainder';
import { createProcessOwnershipRuntime } from '../processes/ownership/processOwnershipRuntime';
import { writeSessionMarker } from '../sessionRegistry';
import { createDisconnectedTerminalHostResumeLifecycle } from '../startup/disconnectedTerminalHostResumeLifecycle';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { applyTrackedSessionTurnLifecycle } from './applyTrackedSessionTurnLifecycle';
import { resolveDisconnectedTerminalHostResumeGate, type DisconnectedTerminalHostCandidate } from './disconnectedTerminalHostSupervision';

const AUTH_SEED = 'stop-retirement-test';

describe.skipIf(process.platform !== 'linux')('plain runner Stop retirement through Home publication', () => {
    let database: LightSqliteHarness;
    beforeAll(async () => {
        database = await createLightSqliteHarness({ tempDirPrefix: 'happier-stop-retirement-', initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HANDY_MASTER_SECRET: AUTH_SEED } });
    }, 0);
    afterAll(async () => { if (database) await database.close(); });

    it.each([
        { state: 'answering', terminal: true },
        { state: 'answering', terminal: false },
        { state: 'completed', terminal: false },
        { state: 'idle', terminal: false },
    ] as const)(
        'settles a reattached $state runner (terminal=$terminal) before it can complete on shutdown', async ({ state, terminal }) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const appToken = await auth.createToken(account.id, undefined, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        });
        // The computer still holds its 0.2 sign-in: Home takes the end of its turns, but no transcript rows yet.
        const released = await createReleasedTokenGenerator({ service: 'handy', seed: AUTH_SEED });
        const credentials = { token: await released.new({ user: account.id, extras: { session: randomUUID() } }), encryption: null };
        const machineId = randomUUID();
        const metadata = { machineId, path: database.baseDir };
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Invalid Session metadata fixture');
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), active: false, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)),
        } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const turnId = randomUUID();
        const startedAt = Date.now() - 3_000;
        const publishTurn = (action: 'begin' | 'complete', id: string, observedAt: number) => applySessionTurnMutation({
            actorUserId: account.id, authentication,
            mutation: { v: 1, sessionId: session.id, mutationId: randomUUID(), action, turnId: id, observedAt },
        });
        if (state !== 'idle') {
            expect(await publishTurn('begin', turnId, startedAt)).toMatchObject({ ok: true, didApply: true });
        }
        if (state === 'completed') {
            expect(await publishTurn('complete', turnId, startedAt + 1_000)).toMatchObject({ ok: true, didApply: true });
        }

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app); enableErrorHandlers(app); enableAuthentication(app);
        sessionRoutes(app); accountRoutes(app);
        if (terminal) sessionPendingRoutes(app);
        const serverUrl = new URL(resolveServerHttpBaseUrl()).origin;
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverUrl });
        const serverId = configuration.activeServerId;
        const machine = new ApiMachineClient(credentials.token, {
            id: machineId, encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        });
        const child = spawn(process.execPath, ['-e', `
            process.once('SIGTERM', () => process.send('shutdown'));
            process.once('message', () => process.exit(0));
            process.send('ready');
        `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
        const exited = once(child, 'exit');
        try {
            expect((await once(child, 'message'))[0]).toBe('ready');
            await writeStoredCredentialsForServerId(serverId, credentials);
            const publishReply = (message: string) => commitSessionStoredMessage({
                token: appToken, sessionId: session.id, localId: randomUUID(), messageRole: 'agent',
                content: { t: 'plain', v: buildAcpAgentMessageEnvelope({
                    provider: 'claude', body: { type: 'message', message },
                }) },
            });
            const publishPrompt = (text: string) => commitSessionStoredMessage({
                token: appToken, sessionId: session.id, localId: randomUUID(), messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
            });
            if (state !== 'idle') await publishPrompt('The first question');
            const reply = state === 'answering' ? await publishReply('A partial answer') : null;
            const pendingLocalId = randomUUID();
            if (terminal) {
                await db.machine.create({ data: {
                    id: machineId, accountId: account.id, installationId: randomUUID(), active: true, lastActiveAt: new Date(),
                    metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux',
                        happyCliVersion: '0.3.4', homeDir: database.baseDir, happyHomeDir: database.baseDir }),
                    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
                    operationProtocolCapabilitiesRevision: 1,
                } });
                expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
                    accountId: account.id, sessionId: session.id, machineId, data: MACHINE_PLAIN_DATA_KEY_MARKER,
                }))).toMatchObject({ ok: true });
                expect(await enqueuePendingMessage({
                    actorUserId: account.id, authentication, sessionId: session.id, localId: pendingLocalId,
                    requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: false,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'The next question' } } },
                })).toMatchObject({ ok: true, didWrite: true });
                const initial = await fetchSessionById({ reason: 'session-control', token: appToken, sessionId: session.id });
                expect(initial && readOwnedWaitingActivation(initial)).toBeNull();
                setActiveAccountSettingsSnapshot({ source: 'network', settingsVersion: 1, loadedAtMs: Date.now(),
                    scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [],
                    settings: accountSettingsParse({ sessionInactiveResumePolicy: 'when_available' }) });
            }
            const pid = child.pid!;
            const identity = await readProcessIdentityByPid(pid);
            if (identity?.processStartTimeMs === undefined) throw new Error('Owned fixture process identity unavailable');
            const trackingKey = legacyPidSessionTrackingKey(pid);
            const tracked = buildTrackedSessionFromMarker({
                marker: { trackingKey, pid, happySessionId: session.id, happyHomeDir: database.baseDir,
                    startedBy: terminal ? 'terminal' : 'daemon', createdAt: startedAt, updatedAt: startedAt,
                    ...(state !== 'idle' ? { activeTurnId: turnId } : {}) },
                startedByFallback: 'reattached', reattachedFromDiskMarker: true,
                processStartTimeMs: identity.processStartTimeMs,
            });
            if (terminal) tracked.agentRuntimeDaemonServiceAuthorityFilePath = '/fixture-unresolved-authority';
            else tracked.agentRuntimeRunnerRestartDisposition = 'runner_authority_unavailable';
            const shutdown = once(child, 'message').then(async ([message]) => {
                if (message !== 'shutdown') throw new Error('Unexpected fixture event');
                // Claude 0.2 translates task_complete from graceful cleanup into this exact completion.
                try {
                    return state === 'answering' ? await publishTurn('complete', turnId, Date.now()) : null;
                } finally {
                    child.send('exit');
                }
            });
            const stopSession = createStopSession({
                trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                readHostAttachmentState: async () => ({ status: 'absent' }),
                readTerminalAttachmentInfo: async () => null,
                waitForTrackedRunnersExit: async () => { await exited; return true; },
            });
            const { withAccess } = createGuardSessionAccess({
                readAccess: () => ({ credentials, custodianAccountId: account.id, serverId: 'local', machineId,
                    serverHttpBaseUrl: serverUrl }),
                resolveRequesterSessionRuntimeContext: async () => null,
                releaseRequesterSessionRuntimeContext: async () => undefined,
                isTrackedCurrent: () => child.exitCode === null && child.signalCode === null,
            });
            const retire = createComputerSessionStop({
                stopSession, withAccess,
                settleRestartedTurn: end => machine.enqueueDaemonTerminalExactTurnEnd(end, { awaitDelivery: true }),
            });
            if (terminal) {
                const versionDir = join(database.baseDir, 'versions', '0.2.30');
                await mkdir(versionDir, { recursive: true });
                const executablePath = join(await realpath(versionDir), 'happier');
                await writeFile(executablePath, '', { mode: 0o755 });
                // The fixture uses Node. Substitute the release executable in
                // the OS observation while keeping its real PID, birth and user.
                const retired = await reconcileAgentRuntimeRestartDisposition({
                    trackedSessions: [tracked],
                    deferRunnerAuthorityReattach: true,
                    legacyTerminals: { channel: 'stable', readProcessIdentity: async () => ({ ...identity, executablePath }),
                        ownsSession: async () => true },
                    retireSession: (id, legacy) => {
                        expect(legacy).toBe(tracked);
                        return retire(id, tracked, { ordinaryEndOnly: true, expectedTrackedRunner: {
                            tracked, processStartTimeMs: identity.processStartTimeMs,
                        } });
                    },
                });
                expect(retired).toEqual([{ sessionId: session.id, result: { status: 'stopped' } }]);
                expect(child.exitCode).toBe(0);
            } else {
                expect(await retire(session.id, tracked)).toEqual({ status: 'stopped' });
            }
            const completion = await shutdown;
            const projection = await fetchSessionTurnsProjection({ token: appToken, sessionId: session.id });
            if (state === 'answering') {
                expect(projection?.turns).toMatchObject([{ turnId, status: 'failed', lastRuntimeIssue: {
                    code: 'session_host_lost',
                } }]);
                expect(completion).toMatchObject({ ok: true, didApply: false, reason: 'terminal-turn' });
            } else if (state === 'completed') {
                expect(projection?.turns).toMatchObject([{ turnId, status: 'completed' }]);
            } else {
                expect(projection?.turns).toEqual([]);
            }
            const nextPrompt = terminal ? await (async () => {
                const next = await fetchSessionById({ reason: 'session-control', token: appToken, sessionId: session.id });
                const waiting = next && readOwnedWaitingActivation(next);
                expect(waiting?.requestId).toBe(pendingLocalId);
                const binding = { accountId: account.id, sessionId: session.id, machineId };
                const publisher = await createSessionPublisherPresence().registerPublisher({
                    socket: createFakeSocket(), binding,
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 },
                });
                if (publisher.status !== 'registered') throw new Error('Expected the successor to open the Session');
                const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
                const claim = () => materializeNextPendingMessage({ actorUserId: account.id, sessionId: session.id,
                    deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
                const input = await claim();
                expect(input).toMatchObject({ ok: true, didMaterialize: true, message: { localId: pendingLocalId,
                    content: { t: 'plain', v: { content: { text: 'The next question' } } } } });
                expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: session.id,
                    localId: pendingLocalId, publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
                expect(await claim()).toMatchObject({ ok: true, didMaterialize: false });
                return db.sessionMessage.findFirstOrThrow({ where: { sessionId: session.id, localId: pendingLocalId }, select: { seq: true } });
            })() : await publishPrompt('The next question');
            const nextTurnId = randomUUID();
            expect(await publishTurn('begin', nextTurnId, Date.now())).toMatchObject({ ok: true, didApply: true });
            const nextReply = await publishReply('A complete answer to the next question');
            // The current computer records which rows its turn covers.
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
                v: 1, sessionId: session.id, mutationId: randomUUID(), action: 'complete', turnId: nextTurnId, observedAt: Date.now(),
                transcriptAnchors: { startUserMessageSeq: nextPrompt.seq, userMessageSeqs: [nextPrompt.seq],
                    startSeqInclusive: nextPrompt.seq, endSeqInclusive: nextReply.seq },
            } })).toMatchObject({ ok: true, didApply: true });
            const reopened = await fetchSessionTurnsProjection({ token: appToken, sessionId: session.id });
            expect(reopened).toMatchObject({ latestTurnId: nextTurnId, turns: expect.arrayContaining([
                expect.objectContaining({ turnId: nextTurnId, status: 'completed' }),
            ]) });
            // After the next answer, a reopened transcript says below the partial answer why it stops, and nowhere else.
            const { messages } = await fetchEncryptedTranscriptMessagesPage({
                token: appToken, sessionId: session.id, afterSeq: 0, limit: 10,
            });
            const rows = messages.flatMap(row => typeof row.seq === 'number' ? [{ seq: row.seq, role: row.messageRole }] : [])
                .sort((left, right) => left.seq - right.seq);
            expect(rows.at(-1)?.seq).toBe(nextReply.seq);
            const shown = insertTranscriptMarkers({
                sessionId: session.id, newDividerAfterSeq: null, viewerScope: null,
                turnEnds: projectTranscriptTurnEnds(reopened!.turns).filter(({ cutOff }) => cutOff),
                items: rows.map(({ seq }) => ({ kind: 'message' as const, id: `row:${seq}`, messageId: String(seq), createdAt: seq, seq })),
                getMessageById: id => rows.find(({ seq }) => String(seq) === id)?.role === 'user'
                    ? { kind: 'user-text', id, localId: null, createdAt: Number(id), text: '' }
                    : { kind: 'agent-text', id, localId: null, createdAt: Number(id), text: '' },
            }).map(item => item.kind === 'transcript-marker' ? item.marker.type : item.id);
            const history = insertCutOffAnswerItems({
                items: rows.map(({ seq }) => ({ id: `row:${seq}`, seq, createdAt: seq, semanticRole: 'event', role: 'event', kind: 'text', text: '' })),
                turns: reopened!.turns, includeRaw: false,
            }).map(({ id }) => id);
            const expected = (notice: string) => rows.flatMap(({ seq }) => seq === reply?.seq ? [`row:${seq}`, notice] : [`row:${seq}`]);
            expect(shown).toEqual(expected('turn-cut-off'));
            expect(history).toEqual(expected(`turn-cut-off:${turnId}`));
        } finally {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await exited;
            if (terminal) resetActiveAccountSettingsSnapshotForTests();
            await machine.shutdown();
            await removeStoredCredentialsForServerId(serverId);
            restoreHttp();
            await app.close();
        }
    });

    it.each([
        { outcome: 'complete', label: 'replays the saved completion' },
        { outcome: 'fail', label: 'replays the real provider failure' },
        { outcome: null, label: 'reports host loss without a saved outcome' },
    ] as const)('settles the exact turn on terminal handover: $label', async ({ outcome }) => {
        await withConfiguredDaemonTestHome({ prefix: 'terminal-handover-completion-' }, async ({ homeDir }) => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            const token = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const machineId = randomUUID();
            const metadata = { machineId, path: homeDir };
            const owner = createSessionOwnerMetadataV1({ metadata });
            if (!owner.ok) throw new Error('Invalid Session metadata fixture');
            const { id: sessionId } = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), active: false, encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)),
            } });
            const turnId = randomUUID();
            const attempts = { runnerSocket: 0, oldRunnerHttp: 0, successorHttp: 0 };
            let oldRunnerGone = false;
            const app = Fastify().withTypeProvider<ZodTypeProvider>();
            app.addHook('preValidation', async (request, reply) => {
                if (request.method !== 'POST' || request.url !== `/v1/sessions/${sessionId}/turns/mutations`) return;
                const result = SessionTurnMutationV1Schema.safeParse(request.body);
                if (!result.success || outcome === null || result.data.action !== outcome || result.data.turnId !== turnId
                    || ExactSessionTurnEndMutationV1Schema.safeParse(result.data).success) return;
                if (!oldRunnerGone) {
                    attempts.oldRunnerHttp++;
                    return reply.code(503).send();
                }
                attempts.successorHttp++;
            });
            enableSchemaValidation(app); enableErrorHandlers(app); enableAuthentication(app);
            sessionRoutes(app); accountRoutes(app);
            const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
            await writeStoredCredentialsForServerId(configuration.activeServerId, { token, encryption: null });
            const machine = new ApiMachineClient(token, { id: machineId, encryptionKey: new Uint8Array(32),
                encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
            const child = spawn(process.execPath, ['-e',
                `process.once('message', () => process.exit(${SESSION_HOST_HANDOVER_EXIT_CODE}));`,
            ], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
            const exited = once(child, 'exit');
            const pane = spawn(process.execPath, ['-e', 'process.once("message", () => process.exit(0));'],
                { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
            const paneExited = once(pane, 'exit');
            const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(child.pid!), pid: child.pid!,
                startedBy: 'daemon', happySessionId: sessionId };
            const sessions = new Map([[tracked.trackingKey, tracked]]);
            let finishViaSocket = false;
            const beginRuntime = () => createRuntimeSessionClientDurableMutationOutbox({ token, sessionId,
                getSocket: () => !finishViaSocket || oldRunnerGone ? null : {
                    connected: true,
                    emit: () => { throw new Error('Unexpected non-acknowledged runner message'); },
                    async emitWithAck(event, body) {
                        expect(event).toBe('session-turn-mutation');
                        expect(SessionTurnMutationV1Schema.parse(body)).toMatchObject({ action: outcome, turnId });
                        attempts.runnerSocket++;
                        throw new Error('Runner socket ended before its terminal acknowledgement');
                    },
                },
                requestReconnect: () => {},
            });
            const current = beginRuntime();
            let next: ReturnType<typeof beginRuntime> | undefined;
            let currentClosed = false;
            const interceptedEnd = Promise.withResolvers<void>();
            const releaseEnd = Promise.withResolvers<void>();
            const lifecycle = createSessionTurnLifecycle({ session: { sessionId,
                enqueueSessionTurnMutation: async mutation => {
                    await current.enqueueSessionTurnMutation(mutation);
                    // ApiSessionClient awaits the flush pass for terminal turns, not Home acceptance.
                    if (mutation.action === 'complete' || mutation.action === 'fail') await current.flush('flush');
                },
            }, onAcceptedTurnLifecycle: async input => {
                if (input.event === 'assistant_message_end') {
                    interceptedEnd.resolve();
                    await releaseEnd.promise;
                    if (oldRunnerGone) return; // The old runtime exited before daemon ingress.
                }
                await applyTrackedSessionTurnLifecycle({ trackedSessions: [tracked], sessionId, ...input });
            } });
            try {
                await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, startedBy: 'daemon' });
                const show = () => fetchSessionTurnsProjection({ token, sessionId });
                const event = { sessionId, turnId, agentTurnId: randomUUID() };
                lifecycle.observeRuntimeEvent({ ...event, kind: 'turn-start', sequence: 1, emittedAtMs: Date.now(), startedBy: 'host' });
                await lifecycle.drainAcceptedLifecycle();
                await current.flush('flush');
                expect(tracked.activeTurnId).toBe(turnId);
                expect(await show()).toMatchObject({ turns: [{ turnId, status: 'in_progress' }] });
                const reply = await commitSessionStoredMessage({ token, sessionId, localId: randomUUID(), messageRole: 'agent',
                    content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider: 'claude', body: { type: 'message', message: 'B reply' } }) },
                });
                const providerIssueCode = 'provider_endpoint_auth_required';
                if (outcome !== null) {
                    finishViaSocket = true;
                    const terminal = { ...event, sequence: 2, emittedAtMs: Date.now() };
                    lifecycle.observeRuntimeEvent(outcome === 'complete' ? { ...terminal, kind: 'turn-complete' } : {
                        ...terminal, kind: 'turn-failed',
                        diagnostic: { code: providerIssueCode, severity: 'error', details: { v: 1, source: 'auth_error' } },
                    });
                    await lifecycle.drainHomeLifecycle();
                    expect(lifecycle.hasActiveTurn()).toBe(false);
                    expect(attempts.runnerSocket).toBeGreaterThan(0);
                    expect(attempts.oldRunnerHttp).toBeGreaterThan(0);
                    await interceptedEnd.promise;
                }
                expect(tracked.activeTurnId).toBe(turnId);
                expect(await show()).toMatchObject({ turns: [{ turnId, status: 'in_progress' }] });
                current.deactivateDelivery();
                await current.close();
                currentClosed = true;
                child.send('retire');
                expect(await exited).toEqual([SESSION_HOST_HANDOVER_EXIT_CODE, null]);
                oldRunnerGone = true;

                const attachmentId = createTerminalAttachmentId();
                const candidate: DisconnectedTerminalHostCandidate = {
                    sessionId, trackingKey: tracked.trackingKey, pid: tracked.pid, happyHomeDir: homeDir, attachmentId,
                    handle: { attachmentId, kind: 'tmux', sessionName: 'terminal-handover', paneId: '%1',
                        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
                    controlDescriptorAvailable: true,
                };
                let admitted: DisconnectedTerminalHostCandidate | undefined;
                const resume = createDisconnectedTerminalHostResumeLifecycle({
                    unresolvedTerminalHostSessionIds: new Set(), clearUnresolvedTerminalHostSession: () => {},
                    findDisconnectedCandidate: () => admitted ?? null, retireCandidate: () => {},
                    // Native OS terminal observation only. The custody decision remains the production gate.
                    resolveResumeGateForCandidate: async current => current.admittedHandover ?? resolveDisconnectedTerminalHostResumeGate({
                        state: 'recoverable_unservable', reason: 'runner_absent', panePid: pane.pid,
                    }, { controlDescriptorAvailable: current.controlDescriptorAvailable, retainedTerminalRecovery: 'adopt' }),
                });
                const daemonScopeKey = randomUUID();
                const processOwnershipRuntime = createProcessOwnershipRuntime({ daemonScopeKey, listRoots: () => [] });
                const onExit = createOnChildExited({
                    trackedSessionsByKey: sessions, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
                    ownerRemainder: createEndOwnerRemainder({ daemonScopeKey, processOwnershipRuntime, firstPass: () => {} }),
                    getApiMachineForSessions: () => machine,
                    spareTerminalHandover: ({ canSpare, endRemainder }) => resume.spareForHandover(candidate, canSpare, endRemainder),
                    onFinalTrackedSessionExitStaged: ({ terminalHandoverAdmission }) => {
                        admitted = resume.selectHandoverCustody(terminalHandoverAdmission, attachmentId, sessions.get(tracked.trackingKey) === tracked);
                    },
                });
                await onExit(tracked.pid, { reason: 'process-missing', code: null, signal: null,
                    trackingKey: tracked.trackingKey, sessionHostHandover: true });
                expect(sessions.size).toBe(0);
                expect(admitted?.admittedHandover?.panePid).toBe(pane.pid);
                expect(await resume.resolveResumePreGate(sessionId)).toEqual({ type: 'resume', retainedTerminalRecovery: 'adopt' });
                if (outcome !== null) {
                    expect(await show()).toMatchObject({ turns: [{ turnId, status: 'in_progress' }] });
                    next = beginRuntime();
                    await next.awaitReady();
                    await next.flush('connect');
                    expect(attempts.successorHttp).toBeGreaterThan(0);
                }
                expect(await show()).toMatchObject({ turns: [outcome === 'complete'
                    ? { turnId, status: 'completed' }
                    : { turnId, status: 'failed', lastRuntimeIssue: {
                        code: outcome === 'fail' ? providerIssueCode : SESSION_HOST_LOST_TURN_ISSUE_CODE,
                    } },
                ] });
                const { messages } = await fetchEncryptedTranscriptMessagesPage({ token, sessionId, afterSeq: 0, limit: 10 });
                expect(messages.filter(row => row.seq === reply.seq)).toHaveLength(1);
                // This boundary exercises lifecycle+journal, not the native provider's own error transcript publisher.
                const syntheticFailureMarker = messages.filter(row => row.localId === buildRuntimeTurnFailureMarkerLocalId(event));
                expect(syntheticFailureMarker).toHaveLength(outcome === null ? 1 : 0);
            } finally {
                oldRunnerGone = true;
                releaseEnd.resolve();
                lifecycle.dispose();
                await lifecycle.drainAcceptedLifecycle();
                if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
                if (pane.exitCode === null && pane.signalCode === null) pane.kill('SIGKILL');
                await Promise.all([exited, paneExited, currentClosed ? null : current.close(), next?.close()]);
                await machine.shutdown();
                restoreHttp();
                await app.close();
            }
        });
    });

    it('uses the starter’s Session authority for same-Machine Workflow Stop, send, and title changes', async () => {
        const [owner, guest] = await Promise.all([
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
        ]);
        const machineId = randomUUID();
        const installationId = randomUUID();
        const homeId = await getOrCreateServerIdentityId();
        const serverId = configuration.activeServerId;
        const serverUrl = 'https://workflow-session-stop.example';
        await db.machine.create({ data: {
            id: machineId, accountId: owner.id, installationId, active: true,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1,
        } });
        await db.machineGrant.create({ data: { machineId, principalKind: 'account', accountId: guest.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const createSession = async (accountId: string) => {
            const metadata = { machineId, path: database.baseDir };
            const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
            if (!ownerMetadata.ok) throw new Error('Invalid Session metadata fixture');
            const session = await db.session.create({ data: {
                accountId, tag: randomUUID(), active: false, encryptionMode: 'plain', metadataLayoutVersion: 1,
                metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata)),
            } });
            await db.accessKey.create({ data: { accountId, machineId, sessionId: session.id, data: 'fixture-access' } });
            return session.id;
        };
        const ownerOrigin = await createSession(owner.id);
        const targetSession = await createSession(owner.id);
        const guestOrigin = await createSession(guest.id);
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app); enableErrorHandlers(app); enableAuthentication(app);
        sessionRoutes(app); accountRoutes(app); machinesRoutes(app);
        const sockets = await createRequesterCurrentnessSocketHarness();
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverUrl });
        const stopEffects: string[] = [];
        const rpc = new RpcHandlerManager({
            scopePrefix: machineId, scopeKind: 'machine', localMachineId: machineId, encryptionMode: 'plain',
            projectTransportAcknowledgement: projectMachineRpcTransportAcknowledgement,
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
                machineId, resolveInstallationId: () => installationId, resolveCustodianAccountId: async () => owner.id,
                verifyMachineAdmission: async () => { throw new Error('Stop should use the authenticated Home admission'); },
            }, source),
            logger() {},
        });
        registerSessionLifecycleRpcHandlers({ rpcHandlerManager: rpc, scopes: MACHINE_SESSION_STOP_RPC_SCOPES,
            actionExecutor: createMachineSessionStopLifecycleActionExecutor({ stopSession: async sessionId => {
                stopEffects.push(sessionId);
                return { status: 'stopped' };
            } }) });
        const ownerToken = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const machineSocket = createSocketClient(sockets.serverUrl, {
            path: '/v1/updates', autoConnect: false, reconnection: false,
            auth: { token: ownerToken, clientType: 'machine-scoped',
                ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
        });
        machineSocket.on(SOCKET_RPC_EVENTS.REQUEST, (request: RpcRequest, acknowledge: (result: unknown) => void) => {
            void rpc.handleRequest(request, undefined, 'authenticated_home_socket').then(acknowledge);
        });
        const presence = createSessionPublisherPresence();
        sockets.server.use(async (socket, next) => {
            const verified = await auth.verifyTokenForRoute(socket.handshake.auth.token);
            if (!verified) return next(new Error('Unauthorized'));
            writeAccountStoredContentCompatibilityForSocket(socket, evaluateAccountStoredContentSocketCompatibility(socket.handshake.auth));
            socket.data.userId = verified.userId;
            socket.data.clientType = socket.handshake.auth.clientType;
            socket.data.authTokenKind = verified.authTokenKind;
            socket.data.authAuthority = narrowCredentialAuthority(verified.authority, socket.handshake.auth.authorityCeiling);
            socket.data.authTokenAuthenticationEvidence = verified.authenticationEvidence;
            if (socket.data.clientType === 'machine-scoped') {
                if (verified.userId !== owner.id) return next(new Error('Unexpected Machine account'));
                // Fixture for an already-verified installation at the network boundary.
                socket.data.machineId = machineId;
                socket.data[VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY] = installationId;
            }
            next();
        });
        sockets.server.on('connection', async socket => {
            if (socket.data.clientType === 'machine-scoped') {
                machineUpdateHandler(owner.id, socket, { sessionPublisherPresence: presence,
                    operationSocketBatchLimits: { ok: false, errorCode: 'socket_capacity_insufficient' } });
                await socket.join(buildRpcMethodRoom({ userId: owner.id, method: `${machineId}:${RPC_METHODS.STOP_SESSION}` }));
                socket.emit('fixture:workflow-machine-ready');
                return;
            }
            registerSocketRpcHandlers({ userId: socket.data.userId, socket, io: sockets.server, sessionPublisherPresence: presence });
        });
        const runs: ReturnType<typeof createWorkflowRunMachineTransport>[] = [];
        const createRun = async (accountId: string, originSessionId: string) => {
            const credentials = { token: await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }), encryption: null };
            const runId = randomUUID();
            const attribution = { serverId, accountId, machineId, installationId };
            const run = createWorkflowRunMachineTransport({
                runId, credentials, requesterWorkAttributionV1: attribution,
                machineAdmission: { actorAccountId: accountId, custodianAccountId: owner.id, encryptionMode: 'plain',
                    machineId, installationId, role: accountId === owner.id ? 'manage' : 'use' },
                boundary: { serverId, serverHttpBaseUrl: serverUrl, happyHomeDir: database.baseDir,
                    getObservedServerIdentityId: () => homeId },
                isCurrent: async () => true,
                transport: { machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options) },
            });
            runs.push(run);
            const executor = createActionExecutor(createCliActionDeps({ credentials, token: credentials.token, sessionId: originSessionId,
                mode: 'plain', ctx: null, serverId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl,
                machineActionDirectTargetTransport: run.transport,
                machineAdmissionTransport: async request => {
                    const response = await machineSocket.emitWithAck(SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, request);
                    return SessionPendingEnqueueByMachineResponseV1Schema.parse(response).result;
                },
            }));
            const requester = await run.resolveActionRequesterContext();
            expect(requester).not.toBeNull();
            const context = { ...buildWorkflowActionContext({ runId, invocationRecordId: randomUUID(),
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
                origin: { kind: 'direct', originSessionId }, workspace: { machineId } }, attribution), ...requester, defaultSessionId: originSessionId };
            return { executor, context, credentials };
        };
        const send = { sessionId: targetSession, message: 'workflow input', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' } as const;
        const title = { sessionId: targetSession, title: 'Workflow title' };
        const stop = { sessionId: targetSession };
        try {
            await new Promise<void>((resolve, reject) => {
                machineSocket.once('fixture:workflow-machine-ready', resolve);
                machineSocket.once('connect_error', reject);
                machineSocket.connect();
            });
            await runWithServerHttpBaseUrl(serverUrl, async () => {
                const ownerRun = await createRun(owner.id, ownerOrigin);
                const guestRun = await createRun(guest.id, guestOrigin);
                expect(await guestRun.executor.execute('session.stop', stop, guestRun.context))
                    .toMatchObject({ ok: true, result: { ok: false, code: 'session_not_found' } });
                expect(await guestRun.executor.execute('session.title.set', title, guestRun.context)).toMatchObject({ ok: false });
                const guestSend = await guestRun.executor.execute('session.message.send', send, guestRun.context);
                expect(guestSend).not.toMatchObject({ ok: true, result: { status: 'accepted' } });
                expect(stopEffects).toEqual([]);

                const stopped = await ownerRun.executor.execute('session.stop', stop, ownerRun.context);
                expect(stopped).toMatchObject({ ok: true, result: { sessionId: targetSession, stopped: true } });
                expect(stopEffects).toEqual([targetSession]);

                expect(await ownerRun.executor.execute('session.title.set', title, ownerRun.context)).toMatchObject({ ok: true });
                const updated = await fetchSessionByIdCompat({ reason: 'session-query', token: ownerRun.credentials.token, sessionId: targetSession });
                expect(updated && tryDecryptSessionOwnerMetadataView({ credentials: ownerRun.credentials,
                    accountEncryptionMode: 'plain', rawSession: updated })).toMatchObject({ summary: { text: title.title } });

                const sent = await ownerRun.executor.execute('session.message.send', send, ownerRun.context);
                const pending = await db.sessionPendingMessage.findMany({ where: { sessionId: targetSession }, select: { localId: true } });
                expect(pending).toHaveLength(1);
                expect(sent).toMatchObject({ ok: true, result: { status: 'accepted', localId: pending[0]?.localId } });
            });
        } finally {
            await Promise.all(runs.map(run => run.dispose()));
            machineSocket.disconnect();
            restoreHttp();
            await sockets.close();
            await app.close();
        }
    });

    it.each(['bound', 'bound-active-turn', 'bound-terminal-turn', 'missing-retirement-binding', 'replacement-runner'] as const)(
        'offers Delete for a stopped managed Session and retires only its own runner with %s', async wiring => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }), encryption: null };
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        let patchRejection: unknown = null;
        let patchValidation: unknown = null;
        let routeValidation: string | null = null;
        let detailFailure: Error | null = null;
        app.addHook('onError', async (request, _reply, error) => {
            if (request.method === 'GET' && request.url.startsWith('/v2/sessions/')) detailFailure = error;
        });
        app.addHook('preHandler', async request => {
            if (request.method === 'PATCH' && request.validationError) routeValidation = request.validationError.message;
        });
        app.addHook('preValidation', async request => {
            if (request.method === 'PATCH') {
                const parsed = SessionMetadataTuplePatchV1Schema.safeParse(request.body);
                if (!parsed.success) patchValidation = parsed.error.issues.map(issue => ({ code: issue.code, path: issue.path, message: issue.message }));
            }
        });
        app.addHook('onSend', async (request, reply, payload) => {
            if (request.method === 'PATCH' && reply.statusCode === 400 && typeof payload === 'string') patchRejection = JSON.parse(payload);
            return payload;
        });
        enableSchemaValidation(app); enableErrorHandlers(app); enableAuthentication(app);
        sessionRoutes(app); accountRoutes(app);
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
        const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
            { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
        const exited = once(child, 'exit');
        try {
            await once(child, 'message');
            const pid = child.pid!;
            const identity = await readProcessIdentityByPid(pid);
            if (!identity) throw new Error('Owned fixture process identity unavailable');
            const projectMetadata = (runnerPid: number, startTimeMs?: number) => {
                const metadata = { path: database.baseDir, machineId, hostPid: runnerPid,
                    hostProcessStartTimeMs: startTimeMs, startedBy: 'daemon', sessionDirectoryV1: { v: 1, kind: 'managed' } };
                const owner = createSessionOwnerMetadataV1({ metadata });
                if (!owner.ok) throw new Error('Invalid canonical owner fixture');
                return { metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
                    ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)) };
            };
            const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain',
                ...projectMetadata(pid, identity.processStartTimeMs), active: false } });
            await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId: session.id, data: 'fixture-access' } });
            const presence = createSessionPublisherPresence();
            const registered = await presence.registerPublisher({ socket: {},
                binding: { accountId: account.id, machineId, sessionId: session.id },
                completeActivitySnapshot: { state: 'active', activeCount: 1 } });
            if (registered.status !== 'registered') throw new Error(`Fixture publisher admission failed: ${JSON.stringify(registered)}`);
            const authentication = createPresentUserSessionAccessAuthentication();
            const exactTurnId = wiring === 'bound-active-turn' || wiring === 'bound-terminal-turn' ? randomUUID() : undefined;
            if (exactTurnId) {
                for (const [action, observedAt] of [['begin', Date.now()], ['cancel', Date.now() + 1]] as const) {
                    if (action === 'cancel' && wiring !== 'bound-terminal-turn') continue;
                    expect(await applySessionTurnMutation({ actorUserId: account.id, authentication,
                        mutation: { v: 1, sessionId: session.id, mutationId: randomUUID(), action,
                            turnId: exactTurnId, observedAt } })).toMatchObject({ ok: true, didApply: true });
                }
            }
            const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, childProcess: child, startedBy: 'daemon', happySessionId: session.id,
                ...(exactTurnId ? { activeTurnId: exactTurnId } : {}),
                processStartTimeMs: identity.processStartTimeMs, stopRequestedAtMs: Date.now(),
                spawnOptions: { directory: database.baseDir } };
            const sessions = new Map([[legacyPidSessionTrackingKey(pid), tracked]]);
            // Replace only the socket carrier. The registered Machine handlers, authority
            // capture, SQLite close and post-commit publication are production owners.
            const machineSocket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId } });
            machineUpdateHandler(account.id, machineSocket as unknown as Socket, { sessionPublisherPresence: presence,
                operationSocketBatchLimits: { ok: false, errorCode: 'socket_capacity_insufficient' } });
            const machine = {
                captureMachineSessionTerminal: async (sessionId: string) => {
                    const ack = vi.fn();
                    await triggerSocketHandler(machineSocket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, { v: 1, sessionId }, ack);
                    return MachineSessionTerminalCaptureResponseV1Schema.parse(ack.mock.calls[0]?.[0]);
                },
                finalizeMachineSessionTerminal: async (target: { sessionId: string; authority: MachineSessionTerminalAuthorityV1 }) => {
                    const ack = vi.fn();
                    await triggerSocketHandler(machineSocket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, { v: 1, ...target }, ack);
                    return MachineSessionTerminalFinalizeResponseV1Schema.parse(ack.mock.calls[0]?.[0]);
                },
                enqueueDaemonTerminalExactTurnEnd: async (mutation) => {
                    const result = await applySessionTurnMutation({ actorUserId: account.id, authentication,
                        mutation: ExactSessionTurnEndMutationV1Schema.parse(mutation) });
                    expect(result).toMatchObject({ ok: true,
                        receipt: { decision: wiring === 'bound-terminal-turn' ? 'duplicate-terminal' : 'applied' } });
                },
            } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal' | 'enqueueDaemonTerminalExactTurnEnd'>;
            const onExit = createOnChildExited({ trackedSessionsByKey: sessions, spawnResourceCleanupByKey: new Map(),
                sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => machine as ApiMachineClient,
                removeSessionMarkerFn: async () => undefined });
            let retirementFailure: string | null = null;
            const stop = createStopSession({ trackedSessionsByKey: sessions,
                readHostAttachmentState: async () => ({ status: 'absent' }), readTerminalAttachmentInfo: async () => null,
                waitForTrackedRunnersExit: async () => {
                    const [code, signal] = await exited;
                    await onExit(pid, { reason: 'process-exited', code, signal });
                    // Daemon-control callers do not pass through the caller RPC's
                    // explicit-stop close. Observed exit must settle Home itself.
                    if (exactTurnId) {
                        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { active: true } }))
                            .toEqual({ active: false });
                    }
                    if (wiring === 'replacement-runner') {
                        await db.session.update({ where: { id: session.id }, data: projectMetadata(pid + 1, identity.processStartTimeMs! + 1) });
                    }
                    return sessions.size === 0;
                },
                ...(wiring === 'missing-retirement-binding' ? {} : {
                    retireAbsentTerminalControlServiceability: async ({ trackedSession }: { trackedSession: TrackedSession }) => {
                        try { return await retireExactTerminalControlServiceability({ credentials, sessionId: session.id, terminalMode: 'plain',
                            expectedRunner: { pid: trackedSession.sessionRunnerPid ?? trackedSession.pid,
                                startTimeMs: trackedSession.runnerProcessIdentity?.processStartTimeMs ?? trackedSession.processStartTimeMs } });
                        } catch (error) { retirementFailure = error instanceof Error ? error.message : 'metadata-write-failed'; throw error; }
                    },
                }),
            });
            const target = { id: 'daemon', data: { clientType: 'machine-scoped', machineId },
                timeout: () => ({ emitWithAck: async () => {
                    const result = StopSessionResultSchema.parse(await stop(session.id));
                    const acknowledgement = projectMachineRpcTransportAcknowledgement({ method: RPC_METHODS.STOP_SESSION, result });
                    return acknowledgement ? { v: 1, result, acknowledgement } : result;
                } }) };
            const io = createSocketRoomDiscoveryHarness(async () => [target]);
            const caller = createFakeSocket({ id: 'caller', data: { clientType: 'user-scoped', authAuthority: 'present_user',
                authTokenAuthenticationEvidence: [] } });
            registerSocketRpcHandlers({ userId: account.id, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method: `${machineId}:${RPC_METHODS.STOP_SESSION}`,
                params: 'fixture-request', authorization: { kind: 'session.write', sessionId: session.id } }, callback);
            const raw = await fetchSessionByIdCompat({ reason: 'session-query', token: credentials.token, sessionId: session.id }).catch(error => {
                if (detailFailure) throw new Error('Composed Session detail failed', { cause: detailFailure });
                throw error;
            });
            if (!raw) throw new Error('Stopped fixture disappeared');
            const owner = tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: 'plain', rawSession: raw });
            const actionTarget = createSessionActionTarget({ session: createSessionFixture({ id: session.id, active: raw.active,
                metadataLayoutVersion: raw.metadataLayoutVersion, ownerMetadataView: owner }), serverId: 'fixture-home', isConnected: false });
            expect(sessions.size).toBe(0);
            const isBound = wiring === 'bound' || wiring === 'bound-active-turn' || wiring === 'bound-terminal-turn';
            if (isBound) {
                expect(patchValidation).toBeNull();
                expect(routeValidation).toBeNull();
                expect(patchRejection).toBeNull();
                expect(retirementFailure).toBeNull();
                expect(callback.mock.calls).toEqual([[{ ok: true, result: { status: 'stopped' } }]]);
            }
            // None of these Sessions has terminal evidence that a runner still holds it.
            expect(actionTarget.canDelete).toBe(true);
            if (isBound) {
                expect(raw.active).toBe(false);
                expect(createSessionTerminalMetadataSchema(z, 'owner').parse(owner?.terminal).controlServiceabilityV1?.retired).toBe(true);
            } else if (wiring === 'replacement-runner') {
                expect(callback).toHaveBeenCalledWith({ ok: true, result: {
                    status: 'incomplete', reason: 'terminal_control_serviceability_retirement_failed',
                    effectAttempted: true,
                    failureCause: expect.objectContaining({ phase: 'stop.plain_control_serviceability_retirement' }),
                } });
                expect(owner?.hostPid).toBe(pid + 1);
            }
        } finally {
            restoreHttp(); await app.close();
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await exited;
        }
    });
});
