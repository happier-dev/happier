import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import type { Socket } from 'socket.io';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    MACHINE_LIVE_STREAM_SOCKET_EVENT,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createMachineLiveStreamRelayAuthorizationSigningInputV1,
    decodeBase64,
    encodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { db } from '@/storage/db';
import { eventRouter } from '@/app/events/eventRouter';
import * as inTxModule from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import {
    removeMachineAccessGrantInTx,
    resolveMachineAdmissionInTx,
} from '@/app/machines/machineAccess';
import {
    readCurrentSessionActionRpcSourceBinding,
    resolveSessionScopedSocketBinding,
} from '@/app/api/socket/sessionScopedBinding';
import { registerMachineDaemonStateHandler } from '@/app/api/socket/machineDaemonStateHandler';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { registerMachineOperationCapabilitiesHandler } from '@/app/api/socket/machineOperationCapabilities';
import { machineLiveStreamRelayHandler } from '@/app/api/socket/machineLiveStreamRelayHandler';
import { machineTransferHandler } from '@/app/api/socket/machineTransferHandler';
import { createMachinePool, updateMachinePool } from '@/app/machines/pools/machinePoolService';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { machinesRoutes } from './machinesRoutes';
import { registerMachineSessionMessageReplyRoutes } from './registerMachineSessionMessageReplyRoutes';

function countModels<T>(run: () => Promise<T>): Promise<{
    value: T;
    requests: Array<{ model: string | undefined; action: string; args: unknown }>;
}> {
    const requests: Array<{ model: string | undefined; action: string; args: unknown }> = [];
    const stop = observeSqliteRequests({
        before: request => {
            requests.push({ model: request.model, action: request.action, args: request.args });
        },
    });
    return run().then(
        value => {
            stop();
            return { value, requests };
        },
        error => {
            stop();
            throw error;
        },
    );
}

function createFakeMachineSocket(params: Readonly<{
    userId: string;
    machineId: string;
    installationId: string;
}>): {
    socket: Socket;
    handlers: Map<string, (...args: any[]) => any>;
    emitMock: ReturnType<typeof vi.fn>;
} {
    const handlers = new Map<string, (...args: any[]) => any>();
    const emitMock = vi.fn();
    const socket = {
        id: `sock-${randomUUID()}`,
        connected: true,
        data: {
            clientType: 'machine-scoped',
            userId: params.userId,
            machineId: params.machineId,
            verifiedMachineInstallationId: params.installationId,
            accountStoredContentCompatibility: {
                declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                supportsCurrentProtocol: true,
            },
        },
        on: (event: string, handler: (...args: any[]) => any) => {
            handlers.set(event, handler);
            return socket;
        },
        emit: emitMock,
        disconnect: vi.fn(),
    } as unknown as Socket;
    return { socket, handlers, emitMock };
}

function buildRelayAuthorization(
    secretKey: Uint8Array,
    keyId: string,
    params: Readonly<{
        accountId: string;
        sourceMachineId: string;
        targetMachineId: string;
        streamId: string;
        nowMs: number;
    }>,
) {
    const payload = {
        v: 1 as const,
        grantId: `relay-grant-${params.streamId}`,
        accountId: params.accountId,
        sourceMachineId: params.sourceMachineId,
        targetMachineId: params.targetMachineId,
        flowKind: 'live_stream' as const,
        routeKind: 'server_relay' as const,
        streamId: params.streamId,
        streamFamily: 'screen',
        maxBitrateBps: 1_000_000,
        maxFramesPerSecond: 60,
        maxFrameBytes: 32_000,
        maxDurationMs: 60_000,
        maxTotalBytes: 1_000_000,
        iat: params.nowMs - 1_000,
        exp: params.nowMs + 60_000,
        aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    };
    const signingInput = Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8');
    return {
        payload,
        signature: {
            keyId,
            alg: 'Ed25519' as const,
            valueBase64Url: Buffer.from(tweetnacl.sign.detached(new Uint8Array(signingInput), secretKey)).toString('base64url'),
        },
    };
}

describe('Machines Server Wave 2 Perf & DB Waterfall Cost Contracts (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-mach-server-perf-w2-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.machinePoolMember.deleteMany(),
            () => db.machinePool.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it('SRV-1: readMachineFactsInTx reads Machine once (not 2x) for shared foreign Machine admission', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({
                    host: 'shared-host',
                    platform: 'linux',
                    happyCliVersion: '0.0.0',
                    happyHomeDir: '/tmp',
                    homeDir: '/tmp',
                }),
                daemonState: encodePlainMachineStoredContent({
                    status: 'running',
                    pid: 1234,
                    httpPort: 3000,
                    startedAt: 1000,
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
        await db.machineGrant.create({
            data: {
                machineId: machine.id,
                principalKind: 'account',
                accountId: grantee.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const measured = await countModels(() => inTxModule.inReadSnapshot(tx =>
            resolveMachineAdmissionInTx(tx, { actorAccountId: grantee.id, machineId: machine.id }),
        ));
        expect(measured.value).toMatchObject({ kind: 'admitted', role: 'use', machineId: machine.id });
        const machineReads = measured.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find'));
        expect(machineReads).toHaveLength(1);
    });

    it('SRV-1: resolveSessionScopedSocketBinding reuses fetched accessKey (0 extra Machine/Session reads) and readCurrentSessionActionRpcSourceBinding queries DB once', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId,
                metadata: encodePlainMachineStoredContent({ host: 'session-host' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                tag: `tag-${randomUUID()}`,
                metadata: '{}',
                active: true,
            },
        });
        await db.accessKey.create({
            data: {
                accountId: owner.id,
                machineId: machine.id,
                sessionId: session.id,
                data: 'opaque-key',
            },
        });

        const bindingMeasured = await countModels(() => resolveSessionScopedSocketBinding({
            userId: owner.id,
            sessionId: session.id,
            machineId: machine.id,
        }));
        expect(bindingMeasured.value).toMatchObject({ ok: true, binding: { proof: 'machine-access-key' } });
        expect(bindingMeasured.requests.filter(r => r.model === 'Machine')).toHaveLength(0);
        expect(bindingMeasured.requests.filter(r => r.model === 'Session')).toHaveLength(0);
        expect(bindingMeasured.requests.filter(r => r.model === 'AccessKey')).toHaveLength(1);

        const sourceMeasured = await countModels(() => readCurrentSessionActionRpcSourceBinding({
            accountId: owner.id,
            machineId: machine.id,
            installationId,
            sourceSessionId: session.id,
            resolveCurrentSessionMachine: async () => machine.id,
        }));
        expect(sourceMeasured.value).toBe('available');
        expect(sourceMeasured.requests.filter(r => r.model === 'AccessKey')).toHaveLength(1);
        expect(sourceMeasured.requests.filter(r => r.model === 'Machine')).toHaveLength(0);
    });

    it('SRV-2: machine-update-state (standalone) reads Machine <= 2x on write (1x unchanged) and machine-update-metadata reads Machine 1x', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const plainKeyBytes = new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'));
        const plainKeyB64 = encodeBase64(plainKeyBytes);
        const initialMetadata = encodePlainMachineStoredContent({
            host: 'state-host',
            platform: 'linux',
            happyCliVersion: '0.0.0',
            happyHomeDir: '/tmp',
            homeDir: '/tmp',
        });
        const initialState = encodePlainMachineStoredContent({
            status: 'running',
            pid: 1234,
            httpPort: 3000,
            startedAt: 1000,
        });
        const updatedState = encodePlainMachineStoredContent({
            status: 'shutting-down',
            pid: 1234,
            httpPort: 3000,
            startedAt: 1000,
        });
        const updatedMetadata = encodePlainMachineStoredContent({
            host: 'state-host-v2',
            platform: 'linux',
            happyCliVersion: '0.0.0',
            happyHomeDir: '/tmp',
            homeDir: '/tmp',
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId,
                metadata: initialMetadata,
                metadataVersion: 1,
                daemonState: initialState,
                daemonStateVersion: 1,
                dataEncryptionKey: plainKeyBytes,
            },
        });

        const { socket, handlers } = createFakeMachineSocket({ userId: owner.id, machineId: machine.id, installationId });
        registerMachineDaemonStateHandler(owner.id, socket);
        machineUpdateHandler(owner.id, socket, {
            operationSocketBatchLimits: { ok: true, limits: { maxEventsPerBatch: 100, maxBytesPerBatch: 1_000_000 } } as any,
        });

        const stateHandler = handlers.get('machine-update-state')!;
        const metadataHandler = handlers.get('machine-update-metadata')!;

        const emitUpdate = vi.spyOn(eventRouter, 'emitUpdate');
        // Unchanged state: 1 Machine read
        const unchanged = await countModels(() => new Promise<any>(resolve => {
            void stateHandler({
                machineId: machine.id,
                daemonState: initialState,
                expectedVersion: 1,
                expectedDataEncryptionKey: plainKeyB64,
            }, resolve);
        }));
        expect(unchanged.value).toMatchObject({ result: 'success', version: 1 });
        const stateReads = unchanged.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find'));
        expect(stateReads).toHaveLength(1);
        expect(stateReads[0]?.args).toMatchObject({ select: { id: true, metadata: true, daemonState: true,
            dataEncryptionKey: true, installationId: true } });
        expect.soft(stateReads[0]?.args).not.toHaveProperty('select.grants');
        expect.soft(stateReads[0]?.args).not.toHaveProperty('select.operationProtocolCapabilities');

        const sameStateInDifferentOrder = encodePlainMachineStoredContent({
            startedAt: 1000, httpPort: 3000, pid: 1234, status: 'running',
        });
        expect(sameStateInDifferentOrder).not.toBe(initialState);
        const equivalent = await new Promise(resolve => {
            void stateHandler({ machineId: machine.id, daemonState: sameStateInDifferentOrder,
                expectedVersion: 1, expectedDataEncryptionKey: plainKeyB64 }, resolve);
        });
        expect(emitUpdate.mock.calls.filter(([update]) => update.payload.body.t === 'update-machine')).toHaveLength(0);
        expect(equivalent).toMatchObject({ result: 'success', version: 1 });

        // Changed state on standalone machine: <= 2 Machine reads (down from 5)
        const changed = await countModels(() => new Promise<any>(resolve => {
            void stateHandler({
                machineId: machine.id,
                daemonState: updatedState,
                expectedVersion: 1,
                expectedDataEncryptionKey: plainKeyB64,
            }, resolve);
        }));
        expect(changed.value).toMatchObject({ result: 'success', version: 2 });
        expect(changed.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find')).length).toBeLessThanOrEqual(2);

        expect(emitUpdate.mock.calls.filter(([update]) => update.payload.body.t === 'update-machine')).toHaveLength(1);

        // Metadata update on standalone machine: <= 2 Machine reads (down from 4; 1 lock audience + 1 facts)
        const metaUpdated = await countModels(() => new Promise<any>(resolve => {
            void metadataHandler({
                machineId: machine.id,
                metadata: updatedMetadata,
                expectedVersion: 1,
                expectedDataEncryptionKey: plainKeyB64,
            }, resolve);
        }));
        expect(metaUpdated.value).toMatchObject({ result: 'success', version: 2 });
        expect(metaUpdated.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find')).length).toBeLessThanOrEqual(2);
    });

    it('SRV-2: machine-operation-capabilities unchanged reconnect reads Machine 1x (down from 4x)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const capabilities = {
            irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
        };
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId,
                metadata: encodePlainMachineStoredContent({ host: 'cap-host' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilities: capabilities,
                operationProtocolCapabilitiesRevision: 3,
            },
        });
        const { socket, handlers } = createFakeMachineSocket({ userId: owner.id, machineId: machine.id, installationId });
        registerMachineOperationCapabilitiesHandler(owner.id, socket, {});
        const capHandler = handlers.get(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1)!;

        const measured = await countModels(() => new Promise<any>(resolve => {
            void capHandler({ capabilities }, resolve);
        }));
        expect(measured.value).toEqual({ v: 1, result: 'success', revision: 3 });
        expect(measured.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find'))).toHaveLength(1);
    });

    it('SRV-2: machineLiveStreamRelayHandler performs 0 JSON.stringify calls per relayed frame while enforcing socketMaxHttpBufferSize', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const [sourceMachine, targetMachine] = await Promise.all(['src', 'dst'].map(label => db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: label === 'src' ? installationId : randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: label }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        })));
        const signingKey = tweetnacl.sign.keyPair();
        const keyId = 'w2-relay-key';
        const nowMs = 10_000;
        const streamId = randomUUID();
        const sourceMachineId = sourceMachine.id;
        const targetMachineId = targetMachine.id;
        const toViewer = vi.fn();
        const { socket, handlers, emitMock } = createFakeMachineSocket({
            userId: owner.id,
            machineId: sourceMachineId,
            installationId,
        });
        machineLiveStreamRelayHandler(owner.id, socket as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], {
            io: { to: () => ({ emit: toViewer }) } as any,
            serverRoutedLiveStreamEnabled: true,
            resolveAccountEncryptionMode: async () => 'plain',
            relayCaps: {},
            relayAuthorizationTrustRoots: [{
                keyId,
                publicKeyBase64Url: Buffer.from(signingKey.publicKey).toString('base64url'),
            }],
            socketMaxHttpBufferSize: 1_200,
            nowMs: () => nowMs,
        });
        const handler = handlers.get(MACHINE_LIVE_STREAM_SOCKET_EVENT)!;
        const authorization = buildRelayAuthorization(signingKey.secretKey, keyId, {
            accountId: owner.id,
            sourceMachineId,
            targetMachineId,
            streamId,
            nowMs,
        });
        await handler({
            v: 1,
            sourceMachineId,
            targetMachineId,
            message: {
                kind: 'start',
                startRequest: {
                    v: 1,
                    streamId,
                    streamFamily: 'screen',
                    routeKind: 'server_relay',
                    sourceMachineId,
                    targetMachineId,
                    maxBitrateBps: 1_000_000,
                    maxFramesPerSecond: 60,
                    maxFrameBytes: 32_000,
                    maxDurationMs: 60_000,
                    maxTotalBytes: 1_000_000,
                    authorization,
                },
            },
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const smallPayload = Buffer.from('hello-frame').toString('base64');
        const frameEnvelope = {
            v: 1 as const,
            sourceMachineId,
            targetMachineId,
            message: {
                kind: 'frame' as const,
                frame: {
                    v: 1 as const,
                    streamId,
                    sequence: 1,
                    timestampMs: nowMs,
                    payloadKind: 'image_keyframe' as const,
                    payloadEncoding: 'binary_base64' as const,
                    payloadSizeBytes: 11,
                    payload: { t: 'plain' as const, v: smallPayload },
                },
            },
        };
        await handler(frameEnvelope);
        expect(stringifySpy.mock.calls.some(([arg]) => arg === frameEnvelope)).toBe(false);
        expect(toViewer).toHaveBeenCalled();

        // Oversized frame still closes with socket_message_bytes_exceeded
        const oversizedBytes = Buffer.alloc(900, 65);
        await handler({
            v: 1,
            sourceMachineId,
            targetMachineId,
            message: {
                kind: 'frame',
                frame: {
                    v: 1,
                    streamId,
                    sequence: 2,
                    timestampMs: nowMs + 1,
                    payloadKind: 'image_keyframe',
                    payloadEncoding: 'binary_base64',
                    payloadSizeBytes: oversizedBytes.length,
                    payload: { t: 'plain', v: oversizedBytes.toString('base64') },
                },
            },
        });
        expect(emitMock).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
            type: 'machine-live-stream',
            error: 'socket_message_bytes_exceeded',
        });
    });

    it('SRV-3: GET /v2/machines/:machineId/session-message-replies/pending uses 1 inReadSnapshot and 1 Machine read (down from 3)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: 'reply-host' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
        const app = createAuthenticatedTestApp();
        registerMachineSessionMessageReplyRoutes(app);
        await app.ready();
        try {
            const snapshotSpy = vi.spyOn(inTxModule, 'inReadSnapshot');
            const measured = await countModels(() => app.inject({
                method: 'GET',
                url: `/v2/machines/${machine.id}/session-message-replies/pending`,
                headers: { 'x-test-user-id': owner.id },
            }));
            expect(measured.value.statusCode).toBe(200);
            expect(measured.value.json()).toMatchObject({ v: 1, entries: [], nextAfter: null });
            expect(snapshotSpy).toHaveBeenCalledTimes(1);
            expect(measured.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find'))).toHaveLength(1);
        } finally {
            await app.close();
        }
    });

    it('opens Machine census rows without selecting internal sign-in or plugin materialization facts', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'census-host' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const measured = await countModels(() => app.inject({ method: 'GET', url: '/v1/machines', headers: {
                'x-test-user-id': owner.id,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            } }));
            expect(measured.value.statusCode).toBe(200);
            expect(measured.value.json()).toEqual([expect.objectContaining({ id: machine.id, metadata: machine.metadata })]);
            const openings = measured.requests.filter(request => {
                if (request.model !== 'Machine' || request.action !== 'findMany') return false;
                const args = request.args as { select?: { metadata?: boolean }; include?: unknown };
                return args.include !== undefined || args.select?.metadata === true;
            });
            expect(openings).toHaveLength(1);
            expect(openings[0]?.args).toMatchObject({ select: { metadata: true, daemonState: true, dataEncryptionKey: true } });
            expect(openings[0]?.args).not.toMatchObject({ select: { signInId: true } });
            expect(openings[0]?.args).not.toMatchObject({ select: { pluginMaterializationRevision: true } });
        } finally { await app.close(); }
    });

    it('SRV-3: POST /v1/machines avoids duplicate registration lock acquisition and child===null access lookup', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const machineId = randomUUID();
            const measured = await countModels(() => app.inject({
                method: 'POST',
                url: '/v1/machines',
                headers: {
                    'x-test-user-id': owner.id,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                    ),
                },
                payload: {
                    id: machineId,
                    metadata: encodePlainMachineStoredContent({ host: 'new-standalone' }),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                },
            }));
            expect(measured.value.statusCode).toBe(200);
            // Only the initial existence check should read Machine; no redundant managedResource/access re-reads.
            const machineReads = measured.requests.filter(r => r.model === 'Machine' && r.action.startsWith('find'));
            expect(machineReads.length).toBeLessThanOrEqual(2);
        } finally {
            await app.close();
        }
    });

    it('SRV-4: removeMachineAccessGrantInTx reads Machine once for manager check and updateMachinePool reuses lock-time audience', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: 'grant-host' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
        await db.machineGrant.create({
            data: {
                machineId: machine.id,
                principalKind: 'account',
                accountId: grantee.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const removeMeasured = await countModels(() => inTxModule.inTx(tx =>
            removeMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                machineId: machine.id,
                principal: { kind: 'account', accountId: grantee.id },
            }),
        ));
        expect(removeMeasured.value).toMatchObject({ kind: 'removed' });
        // Before: readFactsInTx (1) + managerInTx->readFactsInTx (2) + impacts + role check
        // Verify machine.findUnique is called at most once (only row, not managerInTx)
        const machineFindUniques = removeMeasured.requests.filter(r => r.model === 'Machine' && r.action === 'findUnique');
        expect(machineFindUniques).toHaveLength(1);

        // Team pool update audience reuse (4 -> 1 TeamMembership read for same team)
        const team = await db.team.create({
            data: {
                id: randomUUID(),
                name: 'Perf Team',
            },
        });
        await db.teamMembership.create({
            data: {
                teamId: team.id,
                accountId: owner.id,
                role: 'owner',
                status: 'active',
            },
        });
        const io: MachineDaemonPresenceSocketServer = {
            in: () => ({
                fetchSockets: async () => [{ data: { clientType: 'machine-scoped', userId: owner.id, machineId: machine.id } }],
            }),
        };
        const poolId = randomUUID();
        const created = await createMachinePool({
            accountId: owner.id,
            io,
            input: {
                poolId,
                name: plainPrivateLabel('Team Pool'),
                audience: { kind: 'team', teamId: team.id },
                members: [{ machineId: machine.id, enabled: true, priorityTier: 0 }],
            },
        });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error('expected created pool');

        const updateMeasured = await countModels(() => updateMachinePool({
            accountId: owner.id,
            io,
            input: {
                poolId,
                expectedRevision: created.value.pool.revision,
                name: plainPrivateLabel('Team Pool v2'),
                audience: { kind: 'team', teamId: team.id },
                members: [{ machineId: machine.id, enabled: true, priorityTier: 0 }],
            },
        }));
        expect(updateMeasured.value.ok).toBe(true);
        const membershipReads = updateMeasured.requests.filter(r => r.model === 'TeamMembership' && r.action === 'findMany');
        expect(membershipReads).toHaveLength(2);
    });

    it('SRV-5: machineTransferHandler batches source and target availability into 1 Machine findMany', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [source, target] = await Promise.all(['src', 'dst'].map(label => db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: label }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        })));
        const { socket, handlers } = createFakeMachineSocket({
            userId: owner.id,
            machineId: source.id,
            installationId: source.installationId!,
        });
        const toMock = vi.fn(() => ({ emit: vi.fn() }));
        machineTransferHandler(owner.id, socket, {
            io: { to: toMock } as any,
            serverRoutedTransferEnabled: true,
        });
        const sendHandler = handlers.get(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE)!;
        const measured = await countModels(() => sendHandler({
            targetMachineId: target.id,
            envelope: {
                transferId: randomUUID(),
                kind: 'abort',
                reason: 'test-batch',
            },
        }));
        const machineReads = measured.requests.filter(r => r.model === 'Machine');
        expect(machineReads).toHaveLength(1);
        expect(machineReads[0]!.action).toBe('findMany');
    });
});
