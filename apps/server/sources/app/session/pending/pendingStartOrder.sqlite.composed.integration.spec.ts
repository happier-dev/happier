import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { encodePlainMachineStoredContent, FeaturesResponseSchema, MACHINE_PLAIN_DATA_KEY_MARKER,
    SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol';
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
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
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
    it.each([
        ['the computer', 'after_foreground_ready'], ['the computer', 'after_runtime_idle'],
        ['the Account', 'after_foreground_ready'], ['the Account', 'after_runtime_idle'],
    ] as const)('goes behind the one that already waits, to an Agent that reports no activity (through %s, %s)', async (through, deliveryTiming) => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
        const homeId = await getOrCreateServerIdentityId();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const machineTarget = { homeId, accountId: owner.id, machineId: machine.id, installationId: machine.installationId! };
        const { id: sessionId } = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
            active: false, currentStorageState: 'hosted', metadata: JSON.stringify({ machineId: machine.id, path: '/repo', claudeSessionId: 'native-session',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) } });
        await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: { ...machineTarget, sessionId } } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId, data: 'fixture-access' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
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
            const waiting = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/pending`, headers: { authorization: `Bearer ${token}` },
                payload: { localId: 'earlier', messageRole: 'user', targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' },
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'The earlier one' } } } } });
            expect(waiting.statusCode, waiting.body).toBe(200);
            const readStart = () => db.session.findUniqueOrThrow({ where: { id: sessionId },
                select: { pendingActivationRequestId: true, pendingActivationStatus: true } });
            expect(await readStart()).toEqual({ pendingActivationRequestId: null, pendingActivationStatus: null });

            let start: Awaited<ReturnType<typeof readStart>> | undefined;
            const sent = await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
                credentials: { token, encryption: null }, idOrPrefix: sessionId, localId: 'later', message: 'The later one',
                requestedAction: { v: 1, kind: 'enqueue' }, wait: false, timeoutMs: 5_000, explicitMessageSend: true,
                executionAuthority: 'present_user', targetMachineId: machine.id, serverIdentityId: homeId,
                serverFeaturesSnapshot: FeaturesResponseSchema.parse({ features: {}, capabilities: {
                    serverIdentity: { serverIdentityId: homeId },
                    encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' },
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
            expect(start).toEqual({ pendingActivationRequestId: 'later', pendingActivationStatus: 'waiting' });

            // The started runner reports what the host knows of an Agent that says nothing about background work.
            const activity = createHostRuntimeActivityProjection({ sessionId, agentRuntimeApplicability: 'not_applicable',
                enqueueRegisteredSessionStateFieldMutation: () => {} });
            const binding = { accountId: owner.id, machineId: machine.id, sessionId };
            const runner = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: activity.readSnapshot() });
            if (runner.status !== 'registered') throw new Error('Expected the started runner');
            const publisherAuthority = { ...binding, committedFence: runner.committedFence };
            const taken: string[] = [];
            for (let turn = 0; turn < 2; turn += 1) {
                const next = await materializeNextPendingMessage({ actorUserId: owner.id, sessionId, publisherAuthority, deliveryTiming,
                    deliveryState: 'provider', foregroundState: 'ready' });
                if (!next.ok || !next.didMaterialize) throw new Error(`Nothing for the Agent: ${JSON.stringify(next)}`);
                taken.push(next.message.localId!);
                expect(await resolveAcceptedPendingDelivery({ actorUserId: owner.id, sessionId, localId: next.message.localId!, publisherAuthority }))
                    .toMatchObject({ ok: true });
            }
            expect(taken).toEqual(['earlier', 'later']);
        } finally {
            uninstall();
            await app.close();
        }
    });
});
