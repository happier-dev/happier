import { randomUUID } from 'node:crypto';
import { io as connectSocket, type Socket as ClientSocket } from 'socket.io-client';
import type { Server } from 'socket.io';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { signRunnerEndpointProjectionProofV1 } from '@happier-dev/protocol/ephemeralRunner/endpointProjection';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';

import { startSocket } from '@/app/api/socket';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import type { RestrictedSocketAdmission } from '@/app/api/socket/restrictedSocketAdmission';
import { getMachineSocketRoom, getUserMachinesSocketRoom } from '@/app/api/socketRooms';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getMachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { auth } from '@/app/auth/auth';
import { registerTeamCredentialProviderBrokerRoutes } from '@/app/teams/credentials/providerBrokerRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { peerMediationGrantSigningEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { logger } from '@/utils/logging/log';

import { readEphemeralRunnerEndpointProjection } from './endpointProjection';
import { materializeEphemeralRunner } from './materializeEphemeralRunner';
import { createMaterializedEphemeralRunnerFixture } from './materializedRunner.testkit';
import { revokeMaterializedEphemeralRunnerBindingInTx } from './materializedTeardown';
import {
    materializationFixture,
    materializationRequest,
    presentUserAuthentication,
    runnerOpenAiProviderProjection,
} from './runnerMaterialization.testkit';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-runner-broker-presence-',
        initAuth: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: 'srv_activation_service',
            HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: '1',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            ...peerMediationGrantSigningEnv(),
        },
    });
}, 480_000);
afterAll(async () => { await harness?.close(); });

function connect(client: ClientSocket): Promise<void> {
    return new Promise((resolve, reject) => {
        client.once('connect', resolve);
        client.once('connect_error', reject);
        client.connect();
    });
}

it('opens a reviewed Team provider when the exact Runner machine-runtime socket is connected', async () => {
    const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const fixture = await materializationFixture('plain', false, false, undefined, custodian.id);
    const { activationId, machineId, sessionId } = fixture.created.activation;
    const installation = fixture.claim.payload.installation;
    const { application, sourceRevision } = fixture.review.credentialSelectionBinding;
    const request = materializationRequest(fixture);
    const materialized = await materializeEphemeralRunner({
        creatorAccountId: fixture.account.id,
        request: { ...request, session: { ...request.session, teamCredentialBindings: [{
            v: 1, slot: { kind: 'provider_model' }, resourceId: fixture.resource.id,
            expectedResourceRevision: fixture.resource.revision, deliveryMode: 'brokered', teamId: fixture.team.id,
        }] } },
        authentication: presentUserAuthentication,
        env: process.env,
    });
    expect(materialized.status).toBe('materialized');
    await db.session.update({ where: { id: sessionId }, data: { active: true } });

    const projection = await readEphemeralRunnerEndpointProjection({
        activationId,
        request: signRunnerEndpointProjectionProofV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                activationId, machineId, sessionId,
                launchManifestCommitment: fixture.review.launchManifestCommitment,
                creatorTokenEpoch: fixture.account.tokenEpoch,
            },
            activationSecretKey: fixture.activationKey.secretKey,
            installationSecretKey: fixture.installationKey.secretKey,
        }),
    });
    if (projection.status !== 'materialized') throw new Error('Runner token projection failed');

    const brokerMachineId = fixture.brokerMachine.id;
    await db.machine.update({ where: { id: brokerMachineId }, data: {
        metadata: encodePlainMachineStoredContent({}),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const brokerAuth = await enrollMachineForSocket(brokerMachineId);
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const stopSocket = startSocket(app);
    registerTeamCredentialProviderBrokerRoutes(app);
    machinesRoutes(app);
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const socketCompatibility = buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
    const clients: ClientSocket[] = [];
    function daemon(auth: Record<string, unknown>): ClientSocket {
        const client = connectSocket(url, {
            path: '/v1/updates', transports: ['websocket'], reconnection: false, autoConnect: false,
            auth: { ...auth, ...socketCompatibility },
        });
        clients.push(client);
        return client;
    }
    const io = app.machineDaemonPresence as Server;
    const warnings = vi.spyOn(logger, 'warn');
    try {
        const broker = daemon(brokerAuth);
        await connect(broker);
        const projectionMethod = `${brokerMachineId}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`;
        broker.on(SOCKET_RPC_EVENTS.REQUEST, (request: SocketRpcRequestPayload, respond: (value: unknown) => void) => {
            if (request.method === projectionMethod) respond(runnerOpenAiProviderProjection(application, sourceRevision));
        });
        await new Promise<void>(resolve => {
            broker.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
            broker.emit(SOCKET_RPC_EVENTS.REGISTER, { method: projectionMethod });
        });
        expect(await broker.timeout(5_000).emitWithAck(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
            machineId: brokerMachineId,
            capabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: fixture.brokerEndpointId },
            },
        })).toMatchObject({ result: 'success' });

        const runner = daemon({
            token: projection.runtimeToken, clientType: 'machine-scoped', machineId,
            installationId: installation.installationId, installationPublicKey: installation.publicKey,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, installationId: installation.installationId, machineId, accountId: fixture.account.id },
                privateKey: Buffer.from(fixture.installationKey.secretKey).toString('base64url'),
            }),
        });
        await connect(runner);
        expect(await runner.timeout(5_000).emitWithAck(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
            machineId,
            capabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'c'.repeat(64) } },
        })).toMatchObject({ result: 'success' });

        const room = getMachineSocketRoom(fixture.account.id, machineId);
        const brokerRoom = getMachineSocketRoom(custodian.id, brokerMachineId);
        const fetchRooms = vi.spyOn(io.sockets.adapter, 'fetchSockets');
        const open = async () => {
            const warningStart = warnings.mock.calls.length;
            const response = await app.inject({
                method: 'POST', url: PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${projection.runtimeToken}` },
                payload: { v: 1, resourceId: fixture.resource.id, expectedResourceRevision: fixture.resource.revision,
                    initiatorMachineId: machineId, consumer: { kind: 'session', sessionId },
                    modelId: 'gpt-5', application, sourceRevision },
            });
            const { ok, reasonCode, target } = response.json();
            const diagnostic = warnings.mock.calls.slice(warningStart).map(([row]) => row)
                .find(row => row && typeof row === 'object' && 'module' in row && row.module === 'provider-broker-admission');
            const refusalReason = diagnostic && 'refusalReason' in diagnostic ? diagnostic.refusalReason : undefined;
            return { statusCode: response.statusCode, ok, reasonCode, refusalReason, brokerMachineId: target?.brokerMachineId };
        };
        expect(await open()).toEqual({ statusCode: 200, ok: true, brokerMachineId, reasonCode: undefined, refusalReason: undefined });
        expect(fetchRooms.mock.calls.flatMap(([options]) => [...options.rooms])
            .filter(candidate => candidate === room || candidate === brokerRoom).sort()).toEqual([room, brokerRoom].sort());
        fetchRooms.mockRestore();

        expect(io.sockets.adapter.rooms.get(getUserMachinesSocketRoom(fixture.account.id))?.has(runner.id!) ?? false).toBe(false);
        expect(await getMachineDaemonPresenceInventory({ io, accountId: fixture.account.id }))
            .toMatchObject({ state: 'known', machineIds: new Set() });
        expect(await getMachineDaemonPresenceInventory({ io, accountId: fixture.account.id, machineIds: [machineId] }))
            .toMatchObject({ state: 'known', machineIds: new Set() });
        expect(await getMachineDaemonPresenceInventory({ io, accountId: custodian.id, machineIds: [brokerMachineId] }))
            .toMatchObject({ state: 'known', machineIds: new Set([brokerMachineId]) });
        const accountToken = await auth.createToken(fixture.account.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const list = await app.inject({ method: 'GET', url: '/v1/machines', headers: {
            authorization: `Bearer ${accountToken}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        } });
        expect(list.statusCode).toBe(200);
        expect(list.json()).toEqual([]);

        const serverRunner = io.sockets.sockets.get(runner.id!);
        if (!serverRunner) throw new Error('Runner socket missing');
        const disconnected = new Promise<void>(resolve => serverRunner.once('disconnect', () => resolve()));
        runner.disconnect();
        await disconnected;
        const offline = { statusCode: 200, ok: false, reasonCode: 'broker_unavailable', refusalReason: 'initiator_offline' };
        expect(await open()).toMatchObject(offline);

        const sameAccountOtherMachine = await createMaterializedEphemeralRunnerFixture({ accountId: fixture.account.id });
        const otherAccount = await createMaterializedEphemeralRunnerFixture();
        for (const other of [sameAccountOtherMachine, otherAccount]) {
            const { token, machineId, installationId, installationPublicKey, installationProof } = other;
            await connect(daemon({ token, clientType: 'machine-scoped', machineId, installationId, installationPublicKey, installationProof }));
            expect(await open()).toMatchObject(offline);
        }

        const adapter = io.sockets.adapter;
        const fetchSockets = adapter.fetchSockets.bind(adapter);
        const incomplete = vi.spyOn(adapter, 'fetchSockets').mockImplementation(options => {
            return options.rooms.has(room) ? Promise.reject(new Error('Machine room adapter unavailable')) : fetchSockets(options);
        });
        try {
            expect(await open()).toMatchObject({ ...offline, refusalReason: 'initiator_presence_unknown' });
        } finally {
            incomplete.mockRestore();
        }

        // A remote adapter can return a socket at the right address with a different admission.
        const admission = serverRunner.data.ephemeralRunnerAdmission as RestrictedSocketAdmission | undefined;
        if (admission?.kind !== 'machine-runtime') throw new Error('Runner admission missing');
        const stale = vi.spyOn(adapter, 'fetchSockets').mockImplementation(async options => {
            if (!options.rooms.has(room)) return fetchSockets(options);
            return [{ id: serverRunner.id, handshake: serverRunner.handshake, rooms: new Set([room]), data: {
                ...serverRunner.data, ephemeralRunnerAdmission: { ...admission,
                    principal: { ...admission.principal, activationId: sameAccountOtherMachine.activationId } },
            } }];
        });
        try {
            expect(await open()).toMatchObject(offline);
        } finally {
            stale.mockRestore();
        }

        expect(await inTx(tx => revokeMaterializedEphemeralRunnerBindingInTx(tx, {
            accountId: fixture.account.id, sessionId, machineId,
        }))).toBe('revoked');
        expect(await open()).toMatchObject({ statusCode: 401 });
    } finally {
        warnings.mockRestore();
        for (const client of clients) client.close();
        await stopSocket();
        await app.close();
    }
}, 30_000);
