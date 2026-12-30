import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { deriveAccountMachineKeyFromRecoverySecret, encodePlainMachineStoredContent, FeaturesResponseSchema, MACHINE_PLAIN_DATA_KEY_MARKER,
    SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol';
import type { PendingForegroundState } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG, DIRECT_SIGN_IN_RESTART_FAILURE_PHASE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { auth } from '@/app/auth/auth';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { writeSessionDataKeyEnvelopeInTx } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { encodeBase64, encrypt } from '../../../../../cli/src/api/encryption';
import { createResourceDataKey } from '../../../../../cli/src/api/encryption/resourceDataKey';
import { createHostRuntimeActivityProjection } from '../../../../../cli/src/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { sendSessionMessage } from '../../../../../cli/src/session/services/sendSessionMessage';
import { installAxiosFastifyAdapter } from '../../../../../cli/src/testkit/http/axiosAdapter';
import { materializeNextPendingMessage } from './materializeNextPendingMessage';
import { resolveAcceptedPendingDelivery } from './pendingMessageService';

describe('a message that starts a stopped Session', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-start-order-', initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    // The App hands the message to the Session's computer, which gives it to the Home itself or through its Account.
    type DeliveryCase = readonly [
        through: 'the computer' | 'the Account',
        deliveryTiming: 'after_foreground_ready' | 'after_runtime_idle',
        mode: 'plain' | 'e2ee',
        foreground?: PendingForegroundState,
        priorStartFailure?: 'after a replacement refused to start' | 'after Send now retries a replacement'
            | 'Send retries before signal' | 'Send now retries before signal',
    ];
    it.each<DeliveryCase>([
        ['the computer', 'after_foreground_ready', 'plain'], ['the computer', 'after_runtime_idle', 'plain'],
        ['the Account', 'after_foreground_ready', 'plain'], ['the Account', 'after_runtime_idle', 'plain'],
        ['the computer', 'after_foreground_ready', 'e2ee'], ['the Account', 'after_foreground_ready', 'e2ee'],
        ['the computer', 'after_foreground_ready', 'e2ee', 'ready'],
        ['the computer', 'after_foreground_ready', 'e2ee', 'active_steerable'],
        ['the computer', 'after_foreground_ready', 'e2ee', 'active_unsteerable'],
        ['the computer', 'after_foreground_ready', 'plain', undefined, 'after a replacement refused to start'],
        ['the computer', 'after_foreground_ready', 'plain', undefined, 'after Send now retries a replacement'],
        ['the computer', 'after_foreground_ready', 'plain', undefined, 'Send retries before signal'],
        ['the computer', 'after_foreground_ready', 'plain', undefined, 'Send now retries before signal'],
    ])('starts or rejoins the Session with safe delivery (through %s, %s, %s, %s) %s', async (through, deliveryTiming, mode, foreground, priorStartFailure) => {
        const secret = new Uint8Array(32).fill(7);
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(
            tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey), encryptionMode: mode } });
        const homeId = await getOrCreateServerIdentityId();
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
        const machineKey = await createResourceDataKey({ suite: 'legacy', purpose: 'machine', credentials, mode });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            ...(machineKey.mode === 'e2ee'
                ? { metadata: encodeBase64(encrypt(machineKey.dataKey, 'dataKey', {})), dataEncryptionKey: decodeBase64(machineKey.dataEncryptionKey) }
                : { metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) }),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const machineTarget = { homeId, accountId: owner.id, machineId: machine.id, installationId: machine.installationId! };
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode });
        const metadata = { machineId: machine.id, path: '/repo', claudeSessionId: 'native-session',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
        const { id: sessionId } = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: mode,
            active: false, currentStorageState: 'hosted',
            metadata: resource.mode === 'e2ee' ? encodeBase64(encrypt(resource.dataKey, 'dataKey', metadata)) : JSON.stringify(metadata) } });
        if (resource.mode === 'e2ee') expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId, recipientAccountId: owner.id,
            encryptedDataKey: decodeBase64(resource.dataEncryptionKey), markRecipientChanged: false }))).toMatchObject({ ok: true });
        await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: { ...machineTarget, sessionId } } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId, data: 'fixture-access' } });
        const socket = Object.assign(createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
            data: { clientType: 'machine-scoped', machineId: machine.id, authAuthority: 'present_user',
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { handshake: { auth: { token } } });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true,
            limits: { maxItems: 200, maxSerializedBytes: 524_288 } }, resolveCurrentSessionMachine: async () => machine.id });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
        sessionPendingRoutes(app);
        await app.ready();
        const origin = 'https://start-order.test';
        const uninstall = installAxiosFastifyAdapter({ app, origin });
        try {
            // Sent while the computer was away, under "Only if machine is online".
            const earlier = { role: 'user', content: { type: 'text', text: 'The earlier one' } };
            const waiting = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/pending`, headers: { authorization: `Bearer ${token}` },
                payload: { localId: 'earlier', messageRole: 'user', targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' },
                    ...(resource.mode === 'e2ee' ? { ciphertext: encodeBase64(encrypt(resource.dataKey, 'dataKey', earlier)) }
                        : { content: { t: 'plain', v: earlier } }) } });
            expect(waiting.statusCode, waiting.body).toBe(200);
            if (priorStartFailure === 'after a replacement refused to start' || priorStartFailure === 'after Send now retries a replacement') {
                const blocked = await app.inject({
                    method: 'POST', url: `/v2/sessions/${sessionId}/pending/earlier/delivery/block`,
                    headers: { authorization: `Bearer ${token}` },
                    payload: { reason: BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG,
                        runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                            code: 'agent_signed_out', occurredAt: 2,
                            failureCause: { phase: 'client_start', failureReason: 'unknown',
                                actionCause: { phase: DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, errorClass: 'Error', errorCode: 'agent_signed_out', httpStatus: null } } } },
                });
                expect(blocked.statusCode, blocked.body).toBe(200);
                expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: 'earlier' } } }))
                    .toMatchObject({ deliveryState: 'blocked', deliveryFailure: { code: 'agent_signed_out' } });
            }
            const readStart = () => db.session.findUniqueOrThrow({ where: { id: sessionId },
                select: { pendingActivationRequestId: true, pendingActivationStatus: true } });
            expect(await readStart()).toEqual({ pendingActivationRequestId: null, pendingActivationStatus: null });

            let start: Awaited<ReturnType<typeof readStart>> | undefined;
            const sent = await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
                credentials, idOrPrefix: sessionId, localId: 'later', message: 'The later one',
                ...(foreground === undefined ? { requestedAction: { v: 1, kind: 'enqueue' } as const } : {}),
                wait: false, timeoutMs: 5_000, explicitMessageSend: true,
                executionAuthority: 'present_user', targetMachineId: machine.id, serverIdentityId: homeId,
                serverFeaturesSnapshot: FeaturesResponseSchema.parse({ features: {}, capabilities: {
                    serverIdentity: { serverIdentityId: homeId },
                    encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: mode },
                    session: { pendingInput: { protocolVersion: 5 } } } }),
                ...(through === 'the computer' ? {
                    inputAdmission: buildTrustedHostSessionInputAdmissionV1('ui', { requestRef: 'later', origin: null,
                        requester: { serverId: homeId, accountId: owner.id }, persona: { serverId: homeId, sessionId } }),
                    machineAdmissionTransport: async request => {
                        let response: unknown;
                        await getSocketHandler(socket, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1)(request, (value: unknown) => { response = value; });
                        return SessionPendingEnqueueByMachineResponseV1Schema.parse(response).result;
                    } } : {}),
                // The Agent process is the boundary. A daemon that ends right here leaves the start to the next one.
                machineResumeTransport: async () => {
                    start = await readStart();
                    return { type: 'success', sessionId };
                },
            }));
            expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId: 'later' } });

            if (priorStartFailure === 'after Send now retries a replacement') {
                const retry = await app.inject({
                    method: 'PATCH', url: `/v2/sessions/${sessionId}/pending/earlier/action`,
                    headers: { authorization: `Bearer ${token}` },
                    payload: { requestedAction: { v: 1, kind: 'send_now' } },
                });
                expect(retry.statusCode, retry.body).toBe(200);
                expect(retry.json()).toMatchObject({ didUpdate: true, requestedAction: { kind: 'send_now' } });
            }

            // The started or returning runner reports what the host knows of an Agent that says nothing about background work.
            const activity = createHostRuntimeActivityProjection({ sessionId, agentRuntimeApplicability: 'not_applicable',
                enqueueRegisteredSessionStateFieldMutation: () => {} });
            const binding = { accountId: owner.id, machineId: machine.id, sessionId };
            const runner = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: activity.readSnapshot() });
            if (runner.status !== 'registered') throw new Error('Expected the started runner');
            const publisherAuthority = { ...binding, committedFence: runner.committedFence };
            const claim = (foregroundState: PendingForegroundState) => materializeNextPendingMessage({
                actorUserId: owner.id, sessionId, publisherAuthority, deliveryTiming,
                deliveryState: 'provider', foregroundState,
            });
            if (priorStartFailure === 'Send retries before signal' || priorStartFailure === 'Send now retries before signal') {
                const first = await materializeNextPendingMessage({ actorUserId: owner.id, sessionId, publisherAuthority,
                    deliveryTiming, deliveryState: 'provider', foregroundState: 'ready' });
                expect(first).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'earlier' } });
                const pendingUrl = `/v2/sessions/${sessionId}/pending/earlier`;
                const headers = { authorization: `Bearer ${token}` };
                const blocked = await app.inject({ method: 'POST', url: pendingUrl + '/delivery/block', headers,
                    payload: { reason: 'runtime_config_blocked',
                        runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                            code: 'remainder_capture_unavailable', occurredAt: 2,
                            failureCause: { phase: 'client_start', failureReason: 'unknown',
                                actionCause: { phase: DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, errorClass: 'Error',
                                    errorCode: 'remainder_capture_unavailable', httpStatus: null } } } },
                });
                expect(blocked.statusCode, blocked.body).toBe(200);
                expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: 'earlier' } } }))
                    .toMatchObject({ deliveryState: 'blocked', deliveryFailure: { code: 'remainder_capture_unavailable' } });
                const requestedAction = { v: 1, kind: priorStartFailure === 'Send now retries before signal' ? 'send_now' : 'enqueue' };
                const retry = await app.inject({ method: 'PATCH', url: pendingUrl + '/action', headers, payload: { requestedAction } });
                expect(retry.statusCode, retry.body).toBe(200);
                expect(retry.json()).toMatchObject({ didUpdate: true, requestedAction });
            }
            const taken: string[] = [];
            if (foreground === 'active_steerable') {
                const next = await claim(foreground);
                expect(next).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'later', providerAction: 'steer' } });
                expect(await resolveAcceptedPendingDelivery({ actorUserId: owner.id, sessionId, localId: 'later', publisherAuthority }))
                    .toMatchObject({ ok: true });
                taken.push('later');
            } else if (foreground === 'active_unsteerable') {
                expect(await claim(foreground)).toMatchObject({ ok: true, didMaterialize: false });
            }
            while (taken.length < 2) {
                const next = await claim('ready');
                if (!next.ok || !next.didMaterialize) throw new Error(`Nothing for the Agent: ${JSON.stringify(next)}`);
                taken.push(next.message.localId!);
                expect(await resolveAcceptedPendingDelivery({ actorUserId: owner.id, sessionId, localId: next.message.localId!, publisherAuthority }))
                    .toMatchObject({ ok: true });
            }
            expect(start).toEqual({ pendingActivationRequestId: 'later', pendingActivationStatus: 'waiting' });
            expect(taken).toEqual(foreground === 'active_steerable' ? ['later', 'earlier'] : ['earlier', 'later']);
            expect(await claim('ready')).toMatchObject({ ok: true, didMaterialize: false });
        } finally {
            uninstall();
            await app.close();
        }
    });
});
