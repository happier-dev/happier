import { signExternalActionMachineRequestV1 } from "@happier-dev/protocol/actions/externalActionMachineSignature";
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SessionSpawnNewApiInputSchema } from '@happier-dev/protocol/actions/specs/session/lifecycle';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient } from "socket.io-client";
import { Server } from "socket.io";
import nacl from 'tweetnacl';
import {
    API_TOKEN_FULL_GRANT_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';

const protocolSerializerSpy = vi.hoisted(() => vi.fn());
const protocolPrepareSpy = vi.hoisted(() => vi.fn());

vi.mock("@happier-dev/protocol/actions", async (importOriginal) => {
    const protocol = await importOriginal<typeof import("@happier-dev/protocol/actions")>();
    return {
        ...protocol,
        prepareExternalActionResponseEnvelopeV1: (value: unknown) => {
            protocolPrepareSpy(value);
            return protocol.prepareExternalActionResponseEnvelopeV1(value);
        },
        serializeExternalActionResponseEnvelopeV1: (value: unknown) => {
            protocolSerializerSpy(value);
            return protocol.serializeExternalActionResponseEnvelopeV1(value);
        },
    };
});

import {
    EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
    EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES,
    EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES,
    EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
    ExternalActionDaemonDispatchRequestSchema,
    openExternalActionRequestV2,
    openExternalActionResponseV2,
    sealExternalActionRequestV2,
    prepareExternalActionResponseV2,
    measureExternalActionResponseEnvelopeUtf8BytesV1,
    prepareExternalActionResponseEnvelopeV1,
    getActionSpec,
    bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
    encodeExternalActionResolvedTargetV1,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    ExternalActionExecutionAuthorizationV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
    createExternalActionDaemonDispatchResponseV1,
} from "@happier-dev/protocol/actions";
import { RPC_ERROR_CODES } from "@happier-dev/protocol/rpc/errors";
import { RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import {
    SOCKET_RPC_EVENTS,
    type SocketRpcRequestPayload,
} from "@happier-dev/protocol/socketRpc";

import { qualifyCurrentAccountStoredContentSocket } from "@/app/api/testkit/accountStoredContentCompatibility";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { db } from "@/storage/db";
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqliteTransactionModes } from '@/testkit/observeSqliteRequests';
import { auth } from '@/app/auth/auth';
import { resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { reconcileExternalActionTarget } from '../../../../../cli/src/daemon/externalActions/reconcileExternalActionTarget';

import { createExternalActionDaemonDispatcher } from "./externalActionDispatcher";
import { DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE } from "../socket";
import { registerSocketRpcHandlers } from "./rpc/registerSocketRpcHandlers";
import { createMachineServiceWatchAccess } from "./machineServiceWatchAccess";
import { buildRpcMethodRoom } from "./rpc/rpcMethodRoom";
import { registerExternalActionRoutes } from "../routes/actions/registerExternalActionRoutes";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

const machineId = "machine-external-action-carrier";
const expectedHttpBodyLimitBytes = 33_554_432;
const expectedRequestCarrierLimitBytes = 34_603_008;
const expectedResponseCarrierLimitBytes = 25_000_000;

type RelayedRequestSummary = Readonly<{
    actionId: string;
    socketPayloadBytes: number;
    inputTextBytes: number | null;
    inputHasMultibyteCharacter: boolean;
}>;

function waitForConnection(socket: ReturnType<typeof ioClient>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            socket.off("connect", onConnect);
            socket.off("connect_error", onConnectError);
        };
        const onConnect = () => {
            cleanup();
            resolve();
        };
        const onConnectError = (error: unknown) => {
            cleanup();
            reject(error);
        };

        socket.on("connect", onConnect);
        socket.on("connect_error", onConnectError);
    });
}

// Spawn admission has consumed the canonical public operands since 6324db8cb34a.
function sessionSpawnInput(text: string) {
    return SessionSpawnNewApiInputSchema.parse({
        directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'native.agent', localId: 'agent' } },
        initialInput: { text },
    });
}

function externalActionJsonPayloadWithByteLength(byteLength: number): string {
    const envelope = { v: 1, requestId: 'carrier-boundary', target: { kind: 'machine', machineId },
        input: sessionSpawnInput('é') };
    const paddingLength = byteLength - Buffer.byteLength(JSON.stringify(envelope), 'utf8');
    if (paddingLength < 0) throw new Error("Requested payload is too small");

    envelope.input = sessionSpawnInput('x'.repeat(paddingLength) + 'é');
    const payload = JSON.stringify(envelope);
    if (Buffer.byteLength(payload, "utf8") !== byteLength) {
        throw new Error("External Action payload did not reach the requested byte length");
    }
    return payload;
}

function createExactLimitMultibyteResponseResult(): string {
    const emptyResponse = {
        v: 1,
        actionId: "session.spawn_new",
        requestId: "carrier-response-boundary",
        execution: { ok: true, result: "" },
    } as const;
    const fixedBytes = measureExternalActionResponseEnvelopeUtf8BytesV1(emptyResponse);
    const multibyteMarker = "é";
    const markerBytes = Buffer.byteLength(multibyteMarker, "utf8");
    return "a".repeat(
        EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - fixedBytes - markerBytes,
    ) + multibyteMarker;
}

function summarizeRelayedRequest(rawRequest: unknown): Readonly<{
    summary: RelayedRequestSummary;
    dispatch: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>;
}> {
    const request = rawRequest as SocketRpcRequestPayload;
    const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
    if (dispatch.envelope.v !== 1) {
        throw new TypeError("Expected the V1 carrier branch");
    }
    const input = SessionSpawnNewApiInputSchema.parse(dispatch.envelope.input);
    const text = input.initialInput?.text;

    return {
        summary: {
            actionId: dispatch.actionId,
            socketPayloadBytes: Buffer.byteLength(JSON.stringify(request), "utf8"),
            inputTextBytes: text === undefined ? null : Buffer.byteLength(text, "utf8"),
            inputHasMultibyteCharacter: text?.includes("é") ?? false,
        },
        dispatch,
    };
}

describe("external Action server-to-daemon request carrier", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-external-action-carrier-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterEach(async () => {
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it.each([
        { description: 'retains a shared Machine Resource watch for the signed Account', ownerUseWatch: false },
        { description: 'updates the mounted request count for a Use watch on an owned Machine', ownerUseWatch: true },
    ])('$description and refuses another Account holding the same packet', async ({ ownerUseWatch }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = ownerUseWatch ? owner : await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        await db.machine.create({ data: {
            id: machineId, accountId: owner.id, installationId, installationMlDsa65PublicKey: nacl.sign.keyPair().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'services', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/services', happyHomeDir: '/home/services/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            active: true, operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        if (!ownerUseWatch) {
            const team = await db.team.create({ data: { name: 'Service observers' } });
            await db.teamMembership.createMany({ data: [owner.id, requester.id].map(accountId => ({
                teamId: team.id, accountId, role: 'member',
            })) });
            const grant = await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id, machineId, principal: { kind: 'team', teamId: team.id }, level: 'view',
            }));
            expect(grant).toMatchObject({ kind: 'saved', readiness: 'ready' });
        }
        const actionId = 'machines.services.list';
        const serverId = await getOrCreateServerIdentityId();
        const actionInput = { serverId, machineId };
        const request = { v: 1, machineId, envelope: { v: 1, requestId: 'services-watch', target: { kind: 'machine', machineId },
            input: actionInput, resourceContinuation: { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
                params: { machineId, subscriptionId: 'services', resource: { hostRead: actionId, input: actionInput } } } } };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const io = new Server(app.server, { path: '/v1/updates', transports: ['websocket'] });
        let retainedRequests = 5;
        let mountedRequests = retainedRequests;
        const forwardRpc = vi.fn(async ({ targetUserId, callParams, cancellation, continuationReturn }) => {
            expect(targetUserId).toBe(owner.id);
            const received = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            expect(received.principal.accountId).toBe(requester.id);
            expect(received.executionAuthorization?.binding.installationId).toBe(installationId);
            expect(received.executionAuthorization?.binding.admittedMachineRole).toBe('use');
            if (ownerUseWatch) {
                expect(continuationReturn).toBeDefined();
                const daemonSocketId = 'collector-daemon';
                cancellation.onTargetSelected({ id: daemonSocketId });
                io.to(continuationReturn.socketId).emit(SOCKET_RPC_EVENTS.CONTINUATION, {
                    requestId: continuationReturn.requestId, senderSocketId: daemonSocketId,
                    notification: true, params: { count: retainedRequests },
                });
            }
            const prepared = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: received.envelope.requestId,
                execution: { ok: true, result: { ok: true, subscriptionId: 'services', digest: `sha256:${'a'.repeat(64)}` } } });
            return { ok: true as const, result: createExternalActionDaemonDispatchResponseV1(prepared) };
        });
        const dispatch = createExternalActionDaemonDispatcher({ io, forwardRpc });
        const machineServiceWatchAccess = createMachineServiceWatchAccess(io, false);
        registerExternalActionRoutes(app, { dispatch });
        io.use(async (socket, next) => {
            const credential = await auth.verifyToken(socket.handshake.auth.token);
            if (!credential) return next(new Error('No Account'));
            Object.assign(socket.data, { userId: credential.userId, clientType: 'user-scoped',
                authTokenKind: credential.authTokenKind, authAuthority: credential.authority, tokenEpoch: credential.tokenEpoch });
            registerSocketRpcHandlers({ userId: credential.userId, io, socket, forwardExternalActionToMachine: dispatch,
                sharedServiceWatchAccess: machineServiceWatchAccess.open });
            next();
        });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const token = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const otherToken = await auth.createToken(other.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${token}` }, payload: request });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            // Collector reads sign Use even when the same Account owns the hosting Machine.
            const executionAuthorization = ownerUseWatch
                ? await auth.mintExternalActionExecutionAuthorization({ ...authorization.binding, admittedMachineRole: 'use' })
                : authorization;
            const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
            for (const bearer of [token, otherToken]) {
                const socket = ioClient(endpoint, { path: '/v1/updates', transports: ['websocket'], auth: { token: bearer } });
                sockets.push(socket);
                await waitForConnection(socket);
            }
            const packet = { method: `${machineId}:${RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW}`,
                requestId: 'parked-resource', continuation: true, timeoutMs: null, params: { ...request, executionAuthorization } };
            sockets[0]!.on(SOCKET_RPC_EVENTS.CONTINUATION, frame => {
                if (frame.requestId === packet.requestId && frame.notification) mountedRequests = frame.params.count;
            });
            retainedRequests += 1;
            const { result: acknowledgement, readSnapshots, writeTransactions } = await captureSqliteTransactionModes('Machine',
                () => sockets[0]!.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, packet));
            if (ownerUseWatch) expect({ mountedRequests, retainedRequests }, JSON.stringify(acknowledgement))
                .toEqual({ mountedRequests: 6, retainedRequests: 6 });
            expect(acknowledgement).toMatchObject({ ok: true });
            await expect(sockets[1]!.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, packet)).resolves
                .toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
            await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: { increment: 1 } } });
            await expect(sockets[0]!.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, packet)).resolves
                .toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
            expect(forwardRpc).toHaveBeenCalledTimes(1);
            expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
        } finally {
            sockets.forEach(socket => socket.disconnect());
            await io.close();
            await app.close();
        }
    });

    it.each(['http', 'socket', 'closed-app'])('relays a Team-granted approval over %s and keeps it with the original Account', async (transport) => {
        const owner = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Approval reviewers' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
        const installationId = randomUUID();
        const installation = installationKeyPairFixture();
        await db.machine.create({ data: {
            id: machineId,
            accountId: owner.id,
            installationId,
            installationMlDsa65PublicKey: installation.publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'approval-owner', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/approval-owner', happyHomeDir: '/home/approval-owner/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
            },
        } });
        await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id,
            machineId,
            principal: { kind: 'team', teamId: team.id },
            level: 'view',
        }));
        const admission = await resolveExternalActionExecutionMachineAdmissionInTx(db, {
            actorAccountId: reader.id,
            machineId,
            actionId: 'approval.request.decide',
        });
        expect(admission, JSON.stringify(admission)).toMatchObject({
            kind: 'admitted', custodianAccountId: owner.id, installationId,
        });

        const token = await auth.createToken(reader.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const serverIdentityId = await getOrCreateServerIdentityId();
        const envelope = {
            v: 1 as const,
            requestId: 'team-granted-approval-replay',
            target: { kind: 'machine' as const, machineId },
            input: { artifactId: 'deferred-layout-approval', decision: 'approve' as const, serverIdentityId },
        };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const io = new Server(app.server, { path: '/v1/updates', transports: ['websocket'] });
        let received = 0;
        const forwardRpc = vi.fn(async ({ callParams, targetUserId }) => {
            received += 1;
            expect(targetUserId).toBe(owner.id);
            const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
            const prepared = prepareExternalActionResponseEnvelopeV1({
                v: 1,
                actionId: dispatch.actionId,
                requestId: dispatch.envelope.requestId,
                execution: { ok: true, result: { status: 'approved' } },
            });
            return { ok: true as const, result: createExternalActionDaemonDispatchResponseV1(prepared) };
        });
        const midpoint = Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof createExternalActionDaemonDispatcher>>>>();
        const dispatch = createExternalActionDaemonDispatcher({ io, ...(transport === 'closed-app' ? {} : { forwardRpc }) });
        registerExternalActionRoutes(app, { dispatch });
        io.use(async (socket, next) => {
            if (transport === 'closed-app' && socket.handshake.auth.testDaemon) {
                Object.assign(socket.data, { clientType: 'machine-scoped', userId: owner.id,
                    machineId, verifiedMachineInstallationId: installationId });
                qualifyCurrentAccountStoredContentSocket(socket);
                await socket.join(buildRpcMethodRoom({ userId: owner.id, method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }));
                registerSocketRpcHandlers({ userId: owner.id, io, socket });
                return next();
            }
            const credential = await auth.verifyToken(socket.handshake.auth.token);
            if (!credential) return next(new Error('No Account'));
            Object.assign(socket.data, { userId: credential.userId, clientType: 'user-scoped', authTokenKind: credential.authTokenKind,
                authAuthority: credential.authority, tokenEpoch: credential.tokenEpoch, signIn: credential.signIn });
            registerSocketRpcHandlers({ userId: credential.userId, io, socket, forwardExternalActionToMachine: async (...args) => {
                    const result = await dispatch(...args);
                    if (result.kind === 'response') midpoint.resolve(result);
                    return result;
                } });
            next();
        });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const headers = { authorization: `Bearer ${token}` };
            const issued = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('approval.request.decide'),
                headers,
                payload: { v: 1, machineId, envelope },
            });
            expect(issued.statusCode, issued.body).toBe(200);
            const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            if (transport !== 'http') {
                const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
                const otherToken = await auth.createToken(other.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                for (const bearer of [token, otherToken]) {
                    const socket = ioClient(endpoint, { path: '/v1/updates', transports: ['websocket'],
                        auth: { token: bearer }, reconnection: false });
                    sockets.push(socket);
                    await waitForConnection(socket);
                }
                const packet = { method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
                    requestId: 'approved-guest-collection', continuation: true, timeoutMs: null,
                    params: { v: 1, machineId, envelope, executionAuthorization } };
                await expect(sockets[1]!.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, packet)).resolves
                    .toMatchObject({ ok: false });
                expect(received).toBe(0);
                if (transport === 'closed-app') {
                    const daemon = ioClient(endpoint, { path: '/v1/updates', transports: ['websocket'],
                        auth: { testDaemon: true }, reconnection: false });
                    sockets.push(daemon);
                    await waitForConnection(daemon);
                    const appSocket = sockets[0]!;
                    let started = false;
                    const completed = new Promise<unknown>(resolve => {
                        daemon.once(SOCKET_RPC_EVENTS.REQUEST, (request: SocketRpcRequestPayload, acknowledge: (result: unknown) => void) => {
                            const thenClose = (frame: unknown) => {
                                if (typeof frame !== 'object' || frame === null || !('closed' in frame) || !frame.closed) return;
                                const received = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
                                const prepared = prepareExternalActionResponseEnvelopeV1({
                                    v: 1, actionId: received.actionId, requestId: received.envelope.requestId,
                                    execution: { ok: true, result: { status: 'approved' } },
                                });
                                acknowledge(createExternalActionDaemonDispatchResponseV1(prepared));
                                resolve(frame);
                            };
                            daemon.on(SOCKET_RPC_EVENTS.CONTINUATION, thenClose);
                            daemon.once(SOCKET_RPC_EVENTS.CANCEL, () => resolve('cancelled approval'));
                            daemon.emit(SOCKET_RPC_EVENTS.CONTINUATION, {
                                requestId: request.requestId, returnTo: request.continuationReturn,
                                callId: 'a'.repeat(32), params: { collectionId: 'saved' },
                            });
                        });
                    });
                    appSocket.on(SOCKET_RPC_EVENTS.CONTINUATION, frame => {
                        if (frame.callId === 'a'.repeat(32)) {
                            started = true;
                            appSocket.disconnect();
                        }
                    });
                    appSocket.emit(SOCKET_RPC_EVENTS.CALL, packet, () => {});
                    let testDeadline: ReturnType<typeof setTimeout>;
                    try {
                        await expect(Promise.race([completed, new Promise(resolve => {
                            testDeadline = setTimeout(() => resolve(started ? 'collection callback did not settle' : 'callback never received'), 3000);
                        })])).resolves.toMatchObject({ closed: true });
                        await expect(midpoint.promise).resolves.toMatchObject({
                            kind: 'response', prepared: { response: { execution: { ok: true, result: { status: 'approved' } } } },
                        });
                    } finally {
                        clearTimeout(testDeadline!);
                    }
                    return;
                }
                await expect(sockets[0]!.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, packet)).resolves
                    .toMatchObject({ ok: true, result: { execution: { ok: true, result: { status: 'approved' } } } });
                expect(received).toBe(1);
                return;
            }
            const relayed = await app.inject({
                method: 'POST',
                url: '/v1/actions/approval.request.decide',
                headers,
                payload: { v: 1, machineId, envelope, executionAuthorization },
            });
            expect(relayed.statusCode, relayed.body).toBe(200);
            expect(received).toBe(1);
        } finally {
            sockets.forEach(socket => socket.disconnect());
            await io.close();
            await app.close();
        }
    });

    it.each(['account', 'terminal'] as const)('relays opaque Machine-targeted Session input for an original %s credential and checks the resolved Session', async (kind) => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const other = await db.account.create({ data: { publicKey: `qa7-other-${kind}` } });
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(42));
        const installationId = 'qa7-installation';
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId,
            installationMlDsa65PublicKey: installation.publicKey, metadata: 'opaque', active: true,
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] },
            } } });
        const session = await db.session.create({ data: { accountId: account.id, tag: `qa7-${kind}`, metadata: 'opaque' } });
        const foreign = await db.session.create({ data: { accountId: other.id, tag: `qa7-foreign-${kind}`, metadata: 'opaque' } });
        const unbound = await db.session.create({ data: { accountId: account.id, tag: `qa7-unbound-${kind}`, metadata: 'opaque' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId: session.id, data: 'opaque' } });
        const token = await inTx(async tx => {
            const signInId = await createAccountSignInInTx(tx, { accountId: account.id, kind });
            await tx.machine.update({ where: { id: machineId }, data: { signInId } });
            return await auth.createTokenInTx(tx, account.id, undefined, { signIn: { existing: signInId }, kind,
                authority: kind === 'account' ? 'present_user' : 'account_automation' });
        });
        const homeId = await getOrCreateServerIdentityId();
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const io = new Server(app.server, { path: '/v1/updates', transports: ['websocket'] });
        let receivingSocket: import('socket.io').Socket | undefined;
        let received = 0;
        const waitForDaemonRoom = () => new Promise<void>(resolve => io.once('connection', async socket => {
            receivingSocket = socket;
            socket.data.clientType = 'machine-scoped'; socket.data.userId = account.id;
            socket.data.machineId = machineId; socket.data.verifiedMachineInstallationId = installationId;
            await socket.join(buildRpcMethodRoom({ userId: account.id, method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }));
            resolve();
        }));
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io }) });
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Test server address unavailable');
        const daemon = ioClient(`http://127.0.0.1:${address.port}`, { path: '/v1/updates', transports: ['websocket'], reconnection: false, autoConnect: false });
        const materialFor = (requestId: string) => requestId === 'qa7-current-after-rotation'
            ? { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(9) }
            : { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
        const bindingFor = (requestId: string) => ({ serverIdentityId: homeId, accountId: account.id,
            authentication: { kind, tokenEpoch: account.tokenEpoch }, actionId: 'session.message.send', requestId,
            target: { kind: 'machine' as const, machineId } });
        const verificationStatuses: number[] = [];
        const stamp = new Date();
        // Only the remote daemon transport edge is represented here. Ingress,
        // minting, exact installation guard, crypto and signed resolved-target
        // admission are the real production owners.
        daemon.on(SOCKET_RPC_EVENTS.REQUEST, async (raw: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
            received += 1;
            const request = ExternalActionDaemonDispatchRequestSchema.parse(raw.params);
            if (request.envelope.v !== 2 || !request.envelope.requestId || !request.executionAuthorization) throw new Error('Expected protected dispatch');
            const binding = bindingFor(request.envelope.requestId);
            const material = materialFor(request.envelope.requestId);
            const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request.envelope, binding, material });
            const parsed = getActionSpec('session.message.send').inputSchema.parse(opened?.input);
            const reconciled = reconcileExternalActionTarget({ actionId: 'session.message.send', rawInput: parsed,
                target: request.envelope.target, currentMachineId: machineId });
            if (reconciled.kind !== 'ready' || reconciled.target?.kind !== 'session') throw new Error('Session target was not reconciled');
            const target = reconciled.target;
            const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(request.actionId);
            const authorized = request.executionAuthorization;
            // Mirror the signed currentness producer (06c73e2df3b0).
            const body = { v: 1, admittedMachineRole: authorized.binding.admittedMachineRole };
            const verified = await app.inject({ method: 'POST', url: path, payload: body, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorized.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: request.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorized.token,
                    effectActionId: request.actionId, target, installationId, requestId: authorized.binding.requestId,
                    method: 'POST', path, body, privateKey: installation.secretKey }),
            } });
            verificationStatuses.push(verified.statusCode);
            const prepared = prepareExternalActionResponseV2({ binding, request: request.envelope, executedMachineId: machineId,
                execution: verified.statusCode === 200 ? { ok: true, result: { accepted: true } }
                    : { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' }, material,
                randomBytes: length => new Uint8Array(length).fill(3) });
            if (request.envelope.requestId === 'qa7-rotation-during-response') {
                await db.account.update({ where: { id: account.id }, data: { accountScopedWriteV2At: stamp } });
            }
            acknowledge({ kind: 'response', body: new TextEncoder().encode(prepared.body) });
        });
        const relay = async (sessionId: string, requestId: string, writeStamp: number | null = null) => {
            const binding = bindingFor(requestId);
            const material = materialFor(requestId);
            const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: writeStamp }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material,
                randomBytes: length => new Uint8Array(length).fill(4), input: {
                sessionId, message: 'Reply without tools', localId: requestId, permissionModeOverride: 'read_only', reply: 'none',
            } });
            const response = await app.inject({ method: 'POST', url: '/v1/actions/session.message.send',
                headers: { authorization: `Bearer ${token}`, 'x-happier-authority-ceiling': 'account_automation' }, payload: envelope });
            return { response, execution: response.statusCode === 200
                ? openExternalActionResponseV2({ envelope: response.json(), binding, material, request: envelope }) : null };
        };
        try {
            const connect = async () => {
                const connected = waitForConnection(daemon);
                const joined = waitForDaemonRoom();
                daemon.connect();
                await Promise.all([connected, joined]);
            };
            await connect();
            const valid = await relay(session.id, 'qa7-valid');
            expect(valid.response.statusCode, valid.response.body).toBe(200);
            expect(valid.execution).toMatchObject({ ok: true, result: { accepted: true } });
            expect(verificationStatuses).toEqual([200]);
            const denied = await relay(foreign.id, 'qa7-foreign');
            expect(denied.response.statusCode, denied.response.body).toBe(200);
            expect(denied.execution).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
            expect(verificationStatuses).toEqual([200, 401]);
            const noBinding = await relay(unbound.id, 'qa7-unbound');
            expect(noBinding.response.statusCode).toBe(200);
            expect(noBinding.execution).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
            expect(verificationStatuses).toEqual([200, 401, 401]);
            // A valid room with the wrong installed daemon must never receive
            // input. This is the composed wiring sensitivity check.
            receivingSocket!.data.verifiedMachineInstallationId = 'wrong-installation';
            const miswired = await relay(session.id, 'qa7-miswired');
            expect(miswired.response.statusCode, miswired.response.body).toBe(400);
            expect(miswired.response.json()).toMatchObject({ code: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            expect(received).toBe(3);
            const disconnected = new Promise<void>(resolve => receivingSocket!.once('disconnect', () => resolve()));
            daemon.disconnect();
            await disconnected;
            await db.machine.update({ where: { id: machineId }, data: { active: false } });
            const offline = await relay(session.id, 'qa7-offline');
            expect(offline.response.statusCode, offline.response.body).toBe(409);
            expect(offline.response.json()).toMatchObject({ code: 'target_unavailable' });
            expect(received).toBe(3);

            await db.machine.update({ where: { id: machineId }, data: { active: true } });
            await connect();
            const raced = await relay(session.id, 'qa7-rotation-during-response');
            // The reply belongs to the request that was admitted; the changed write rule meets the next request.
            expect(raced.response.statusCode, raced.response.body).toBe(200);
            expect(raced.execution).toMatchObject({ ok: true, result: { accepted: true } });
            expect(received).toBe(4);

            const predecessor = await relay(session.id, 'qa7-predecessor-after-rotation');
            expect(predecessor.response.json()).toMatchObject({ code: 'invalid_encrypted_envelope' });
            expect(received).toBe(4);
            const current = await relay(session.id, 'qa7-current-after-rotation', stamp.getTime());
            expect(current.response.statusCode, current.response.body).toBe(200);
            expect(current.execution).toMatchObject({ ok: true, result: { accepted: true } });
            expect(received).toBe(5);
        } finally { daemon.disconnect(); await io.close(); await app.close(); }
    });

    it("keeps exact/+1 multibyte request and response boundaries usable through the real daemon socket", async () => {
        expect(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES).toBe(expectedHttpBodyLimitBytes);
        expect(DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE).toBeGreaterThanOrEqual(expectedRequestCarrierLimitBytes);
        expect(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES).toBe(24_000_000);
        expect(EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES)
            .toBe(expectedResponseCarrierLimitBytes);
        expect(DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE)
            .toBeGreaterThanOrEqual(expectedResponseCarrierLimitBytes);

        const account = await db.account.create({
            data: { publicKey: "external-action-carrier-account", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId: "installation-external-action-carrier",
                metadata: encodePlainMachineStoredContent({ host: 'carrier-boundary', platform: 'linux', happyCliVersion: 'test' }),
                metadataVersion: 1,
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                daemonState: null,
                daemonStateVersion: 0,
                active: true,
                operationProtocolCapabilities: {
                    externalActionExecutionAuthorization: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
            select: { id: true },
        });

        const credential = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, 'Carrier boundary'), grant: API_TOKEN_FULL_GRANT_V1 });
        const requestHeaders = { authorization: `Bearer ${credential.token}`, 'content-type': 'application/json' };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const io = new Server(app.server, {
            path: "/v1/updates",
            transports: ["websocket"],
            maxHttpBufferSize: DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE,
        });
        const method = machineId + ":" + EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1;
        const relayedRequests: RelayedRequestSummary[] = [];
        let responseResult: unknown = { accepted: true };
        const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
        const privateBinding = { serverIdentityId: await getOrCreateServerIdentityId(), accountId: account.id,
            credentialId: credential.tokenId, actionId: 'session.spawn_new',
            requestId: 'carrier-response-boundary', target: { kind: 'machine' as const, machineId } };
        let privateRequestBytes = 0;
        const daemonReady = new Promise<void>((resolve) => {
            io.on("connection", async (serverSocket) => {
                serverSocket.data.clientType = "machine-scoped";
                serverSocket.data.userId = account.id;
                serverSocket.data.machineId = machineId;
                serverSocket.data.verifiedMachineInstallationId = "installation-external-action-carrier";
                qualifyCurrentAccountStoredContentSocket(serverSocket);
                await serverSocket.join(buildRpcMethodRoom({
                    userId: account.id,
                    method,
                }));
                resolve();
            });
        });
        const dispatch = createExternalActionDaemonDispatcher({ io });
        registerExternalActionRoutes(app, { dispatch });
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        const port = typeof address === "object" && address ? address.port : null;
        if (!port) {
            io.close();
            await app.close();
            throw new Error("Failed to bind external Action carrier test server");
        }

        const daemonSocket = ioClient("http://127.0.0.1:" + port, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
        });
        daemonSocket.on(SOCKET_RPC_EVENTS.REQUEST, (request: unknown, acknowledge: (response: unknown) => void) => {
            const dispatch = ExternalActionDaemonDispatchRequestSchema.parse((request as SocketRpcRequestPayload).params);
            if (dispatch.envelope.v === 2) {
                privateRequestBytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
                const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: dispatch.envelope, binding: privateBinding, material });
                expect(opened).not.toBeNull();
                const prepared = prepareExternalActionResponseV2({ binding: privateBinding, request: dispatch.envelope,
                    executedMachineId: machineId, execution: { ok: true, result: responseResult }, material,
                    randomBytes: (length) => new Uint8Array(length).fill(3) });
                acknowledge({ kind: 'response', body: new TextEncoder().encode(prepared.body) });
                return;
            }
            const relayed = summarizeRelayedRequest(request);
            relayedRequests.push(relayed.summary);
            const response = {
                v: 1,
                actionId: relayed.dispatch.actionId,
                ...(relayed.dispatch.envelope.requestId === undefined
                    ? {}
                    : { requestId: relayed.dispatch.envelope.requestId }),
                execution: { ok: true, result: responseResult },
            } as const;
            const prepared = prepareExternalActionResponseEnvelopeV1(response);
            acknowledge({
                kind: "response",
                body: new TextEncoder().encode(prepared.body),
            });
        });

        try {
            const connected = waitForConnection(daemonSocket);
            daemonSocket.connect();
            await connected;
            await daemonReady;

            const exactLimitPayload = externalActionJsonPayloadWithByteLength(
                EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES,
            );
            expect(Buffer.byteLength(exactLimitPayload, "utf8")).toBe(expectedHttpBodyLimitBytes);
            expect(exactLimitPayload).toContain("é");

            const exactLimitResponse = await app.inject({
                method: "POST",
                url: "/v1/actions/session.spawn_new",
                headers: requestHeaders,
                payload: exactLimitPayload,
            });

            expect(exactLimitResponse.statusCode, exactLimitResponse.body).toBe(200);
            expect(exactLimitResponse.json()).toMatchObject({ execution: { ok: true } });
            expect(relayedRequests).toEqual([{
                actionId: "session.spawn_new",
                socketPayloadBytes: expect.any(Number),
                inputTextBytes: expect.any(Number),
                inputHasMultibyteCharacter: true,
            }]);
            expect(relayedRequests[0]?.socketPayloadBytes).toBeGreaterThan(expectedHttpBodyLimitBytes);
            expect(relayedRequests[0]?.socketPayloadBytes).toBeLessThanOrEqual(
                expectedRequestCarrierLimitBytes,
            );

            const oneByteOverLimitResponse = await app.inject({
                method: "POST",
                url: "/v1/actions/session.spawn_new",
                headers: requestHeaders,
                payload: externalActionJsonPayloadWithByteLength(
                    EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES + 1,
                ),
            });

            expect(oneByteOverLimitResponse.statusCode).toBe(413);
            expect(oneByteOverLimitResponse.json()).toEqual({
                error: "invalid_request",
                code: "request_too_large",
            });
            expect(relayedRequests).toHaveLength(1);
            expect(daemonSocket.connected).toBe(true);

            const postRejectionResponse = await app.inject({
                method: "POST",
                url: "/v1/actions/session.spawn_new",
                headers: requestHeaders,
                payload: {
                    v: 1,
                    target: { kind: "machine", machineId },
                    input: sessionSpawnInput("still-usable"),
                },
            });

            expect(postRejectionResponse.statusCode).toBe(200);
            expect(relayedRequests).toHaveLength(2);
            expect(daemonSocket.connected).toBe(true);

            const responseBoundaryRequest = {
                method: "POST" as const,
                url: "/v1/actions/session.spawn_new",
                headers: requestHeaders,
                payload: {
                    v: 1,
                    requestId: "carrier-response-boundary",
                    target: { kind: "machine", machineId },
                    input: sessionSpawnInput("response-boundary"),
                },
            };
            const exactResponseResult = createExactLimitMultibyteResponseResult();
            responseResult = exactResponseResult;
            const exactResponse = await app.inject(responseBoundaryRequest);
            expect(exactResponse.statusCode).toBe(200);
            expect(Number(exactResponse.headers["content-length"]))
                .toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
            expect(Buffer.byteLength(exactResponse.body, "utf8"))
                .toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
            expect(exactResponse.body).toContain("é");
            expect(relayedRequests).toHaveLength(3);
            expect(daemonSocket.connected).toBe(true);

            responseResult = exactResponseResult + "a";
            const oversizedResponse = await app.inject(responseBoundaryRequest);
            expect(oversizedResponse.statusCode).toBe(200);
            expect(oversizedResponse.json()).toMatchObject({
                execution: {
                    ok: false,
                    errorCode: "result_too_large",
                    details: {
                        executionCompleted: true,
                        maxSerializedBytes: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
                    },
                },
            });
            expect(relayedRequests).toHaveLength(4);
            expect(daemonSocket.connected).toBe(true);

            responseResult = { carrier: "response-still-usable" };
            const postResponseRejection = await app.inject(responseBoundaryRequest);
            expect(postResponseRejection.statusCode).toBe(200);
            expect(postResponseRejection.json()).toMatchObject({
                execution: { ok: true, result: { carrier: "response-still-usable" } },
            });
            expect(relayedRequests).toHaveLength(5);
            expect(daemonSocket.connected).toBe(true);

            protocolSerializerSpy.mockClear();
            protocolPrepareSpy.mockClear();
            responseResult = { carrier: "daemon-prepared" };
            const daemonPreparedResponse = await app.inject(responseBoundaryRequest);
            expect(daemonPreparedResponse.statusCode).toBe(200);
            expect(daemonPreparedResponse.body).toBe(JSON.stringify({
                v: 1,
                actionId: "session.spawn_new",
                requestId: "carrier-response-boundary",
                execution: { ok: true, result: { carrier: "daemon-prepared" } },
            }));
            expect(protocolSerializerSpy).not.toHaveBeenCalled();
            expect(protocolPrepareSpy).toHaveBeenCalledTimes(1);
            expect(relayedRequests).toHaveLength(6);
            expect(daemonSocket.connected).toBe(true);

            // The real socket must carry base64-expanded V2 bodies above V1's wire ceiling.
            const privateInput = sessionSpawnInput('x'.repeat(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES - 1024));
            const privateRequest = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: privateBinding, input: privateInput,
                material, randomBytes: (length) => new Uint8Array(length).fill(2) });
            responseResult = exactResponseResult;
            const privateResponse = await app.inject({ ...responseBoundaryRequest,
                payload: privateRequest });
            expect(privateResponse.statusCode).toBe(200);
            expect(privateRequestBytes).toBeGreaterThan(expectedRequestCarrierLimitBytes);
            expect(privateRequestBytes).toBeLessThanOrEqual(DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE);
            expect(Buffer.byteLength(privateResponse.body, 'utf8')).toBeGreaterThan(expectedResponseCarrierLimitBytes);
            expect(openExternalActionResponseV2({ envelope: privateResponse.json(), binding: privateBinding,
                request: privateRequest, material })).toEqual({ ok: true, result: exactResponseResult });
            expect(daemonSocket.connected).toBe(true);
        } finally {
            daemonSocket.close();
            io.close();
            await app.close();
        }
    }, 120_000);
});
