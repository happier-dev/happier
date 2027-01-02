import { createHash, randomUUID } from 'node:crypto';
import { type AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FeaturesResponseSchema,
    type IrohMachineHandshakeV1,
} from '@happier-dev/protocol';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    FILESYSTEM_TRANSFER_ACTION_IDS,
    FilesystemUploadOutputSchema,
    type FilesystemUploadOutput,
} from '@happier-dev/protocol/actions/filesystemActionFamily';
import { MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createIrohNodeNativeModule, loadIrohNodeNativeAddon } from '@happier-dev/iroh-native/node';
import { createIrohTestControllerFromNativeAddon } from '@happier-dev/iroh-native/test-controller';

import {
    TokenStorage,
    createBufferedTransferDestination,
    createPlainMachineRowFixture,
    downloadBulkPayloadViaDirectExportToDestination,
    invokeWorkspaceFileSystemAction,
    primeServerFeaturesSnapshot,
    probeIrohMachineTransferLifecycleAvailability,
    resetRuntimeFetch,
    resetServerFeaturesClientForTests,
    resolveMachineCarrierRoute,
    setRuntimeFetch,
    setServerProfileIdentityForUrl,
    storage,
    uploadBulkPayloadFromFileViaMachineCarrier,
    upsertAndActivateServer,
    type Machine,
} from '@happier-tests/ui-machine-carrier';
import { startMachineCarrierGrantIntegrationFixture } from '@happier-tests/server-machine-carrier-grant';
import { registerPeerMediationIrohMachineAdmissionRoute } from '../../../../apps/cli/src/daemon/peer/mediation/loopback/irohMachineAdmission';
import { RpcHandlerManager } from '../../../../apps/cli/src/api/rpc/RpcHandlerManager';
import { registerMachineDirectTransferImportRpcHandlers } from '../../../../apps/cli/src/api/machine/rpcHandlers.directTransferImports';
import { buildDirectTransferImportSessionEndpointPath } from '../../../../apps/cli/src/machines/transfer/directPeerTransport';
import {
    createPreparedFilesystemTransferActionExecutor,
    projectPreparedFilesystemActionResult,
} from '../../../../apps/cli/src/machines/transfer/createPreparedFilesystemTransferActionExecutor';
import { createDirectTransferServerLifecycle } from '../../../../apps/cli/src/machines/transfer/directTransferServerLifecycle';
// The fixture substitutes local delivery for the account-relayed request transport.
// The UI Action front door, daemon handlers, and native happier/machine/1
// transfer streams all run through their production owners.
const homeMachine = vi.hoisted(() => ({ accountId: 'account-1', machineId: 'machine-1' }));
const machineRpcBoundary = vi.hoisted(() => ({
    current: null as null | ((method: string, payload: unknown) => Promise<unknown>),
    invocations: [] as Array<{ method: string; payload: unknown; response: unknown }>,
}));
const nativeBoundary = vi.hoisted(() => ({ current: null as ReturnType<typeof createIrohNodeNativeModule> | null }));
const machineTunnelBoundary = vi.hoisted(() => ({ calls: [] as unknown[], errors: [] as string[] }));

// The Home grant route evaluates real admission against this persisted Machine row.
vi.mock('../../../../apps/server/sources/storage/db', async () => {
    const { createMachineAdmissionPersistenceBoundary } = await vi.importActual<{
        createMachineAdmissionPersistenceBoundary(accountId: string): {
            db: object;
            setAvailabilityReader(read: (machineId: string) => Promise<'available' | 'missing'>): void;
        };
    }>('../../../../apps/server/sources/app/api/testkit/machineAdmissionPersistenceBoundary');
    const boundary = createMachineAdmissionPersistenceBoundary(homeMachine.accountId);
    boundary.setAvailabilityReader(async (machineId) => machineId === homeMachine.machineId ? 'available' : 'missing');
    return { db: boundary.db };
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc', () => ({
    callGuardedMachineRpcWithPolicy: async (params: Readonly<{ method: string; payload: unknown }>) => {
        const invoke = machineRpcBoundary.current;
        if (!invoke) throw new Error('Composed fixture target did not register production machine RPC handlers');
        const response = await invoke(params.method, params.payload);
        machineRpcBoundary.invocations.push({ method: params.method, payload: params.payload, response });
        return response;
    },
}));
// Expo discovery is the genuine native boundary. This is the real addon-backed
// module; route, grant, admission, lease, transfer, and target owners remain production.
vi.mock('@happier-dev/iroh-native', async (importOriginal) => ({
    ...await importOriginal<typeof import('@happier-dev/iroh-native')>(),
    getOptionalHappierIrohNativeModule: () => nativeBoundary.current,
}));
vi.mock('../../../../apps/ui/sources/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal(),
    desktopHostKind: () => null,
    isDesktopHost: () => false,
    invokeDesktopHost: () => {
        throw new Error('The real native-module fixture must not use a desktop host bridge');
    },
}));

type UploadResult =
    | Readonly<{ success: true; path: string; sizeBytes: number; sha256: string }>
    | Readonly<{ success: false; error: string; errorCode?: string }>;

type CallAdmittedTransferAction = NonNullable<Parameters<typeof uploadBulkPayloadFromFileViaMachineCarrier<UploadResult>>[0]['callAdmittedAction']>;
type AcceptedUpload = Extract<FilesystemUploadOutput, { success: true; status: 'accepted' }>;

const [uploadActionId, downloadActionId] = FILESYSTEM_TRANSFER_ACTION_IDS;
const addonPath = process.env.HAPPIER_TEST_IROH_NODE_ADDON_PATH;
const selectedTopology = process.env.HAPPIER_MACHINE_TRANSFER_TEST_TOPOLOGY;
const describeReal = process.env.HAPPIER_RUN_MACHINE_TRANSFER_REAL_INTEGRATION === '1' && addonPath
    ? describe
    : describe.skip;

/** Deterministic bytes whose distinct test chunks are checked at the call site. */
function createPatternedPayload(byteLength: number): Buffer {
    const payload = Buffer.alloc(byteLength);
    let state = 0x9e37_79b9;
    for (let index = 0; index < byteLength; index += 1) {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        // The low byte repeats every 256 positions, making 256 KiB chunks identical.
        payload[index] = state >>> 24;
    }
    return payload;
}

function expectedSha256(payload: Buffer): string {
    return createHash('sha256').update(payload).digest('hex');
}


async function reserveLoopbackPort(): Promise<number> {
    const probe = Fastify();
    try {
        await probe.listen({ host: '127.0.0.1', port: 0 });
        return (probe.server.address() as AddressInfo).port;
    } finally {
        await probe.close();
    }
}

function buildMachine(machineId: string, endpoint: Readonly<{
    endpointId: string;
    directAddresses?: readonly string[];
    relayUrls?: readonly string[];
}>): Machine {
    const machineEndpoint = {
        endpointId: endpoint.endpointId,
        ...(endpoint.directAddresses ? { directAddresses: [...endpoint.directAddresses] } : {}),
        ...(endpoint.relayUrls ? { relayUrls: [...endpoint.relayUrls] } : {}),
    };
    return {
        id: machineId,
        seq: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        active: true,
        activeAt: Date.now(),
        // The App has opened this computer's row, so the route needs no Sync engine.
        availability: { kind: 'available' },
        metadata: { host: 'target.local', platform: 'linux', happyCliVersion: '0.0.0-test', happyHomeDir: '/home/tester/.happier', homeDir: '/home/tester' },
        metadataVersion: 1,
        operationProtocolCapabilities: {
            finiteTransferRpc: { protocolVersions: [1] },
            irohMachineEndpoint: { protocolVersions: [1], ...machineEndpoint },
        },
        operationProtocolCapabilitiesRevision: 1,
        daemonState: {
            peerMediation: { iroh: { endpoint: machineEndpoint } },
            transfer: {
                supported: { import: true, export: true },
                listenerClasses: {
                    loopback_http: { enabled: true, configured: true, active: true, available: true },
                    tailscale_serve_https: { enabled: false, configured: false, active: false },
                },
                lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
            },
        },
        daemonStateVersion: 1,
    };
}

describeReal('production transfer caller over the raw native MachineTunnel into the production target transfer owner', () => {
    // A skipped Vitest suite still evaluates its declaration callback. Load the
    // optional native addon in the hook instead, so an ordinary UI integration
    // run can collect this file and skip it cleanly when the real-runner inputs
    // are absent.
    let testController!: ReturnType<typeof createIrohTestControllerFromNativeAddon>;
    let native!: ReturnType<typeof createIrohNodeNativeModule>;
    const openFastifyApps: FastifyInstance[] = [];
    const endpointKeyRoots: string[] = [];
    const applicationEndpointHandles = new Set<string>();
    let applicationKeyRoot: string;
    let applicationNative: ReturnType<typeof createIrohNodeNativeModule>;

    beforeAll(async () => {
        const raw = loadIrohNodeNativeAddon(addonPath!);
        testController = createIrohTestControllerFromNativeAddon(raw);
        native = createIrohNodeNativeModule(raw);
        applicationKeyRoot = await mkdtemp(join(tmpdir(), 'happier-machine-transfer-client-'));
        endpointKeyRoots.push(applicationKeyRoot);
    });

    beforeEach(() => {
        // Use a fresh adapter object for each case so the package-owned WeakMap
        // endpoint owner cannot retain a handle after this fixture deliberately
        // shuts the native endpoint down. Production keeps one adapter and one
        // endpoint for the application process lifetime.
        applicationNative = {
            ...native,
            createEndpoint: async (input) => {
                const endpoint = await native.createEndpoint({
                    ...input,
                    keyPath: join(applicationKeyRoot, 'endpoint.key'),
                });
                applicationEndpointHandles.add(endpoint.endpointHandle);
                return endpoint;
            },
            startMachineTunnel: async (input) => {
                machineTunnelBoundary.calls.push(input);
                try {
                    const result = await native.startMachineTunnel(input);
                    return result;
                } catch (error) {
                    machineTunnelBoundary.errors.push(error instanceof Error
                        ? `${error.name}: ${error.message}`
                        : String(error));
                    throw error;
                }
            },
        };
        machineTunnelBoundary.calls = [];
        machineTunnelBoundary.errors = [];
        machineRpcBoundary.current = null;
        machineRpcBoundary.invocations = [];
        nativeBoundary.current = applicationNative;
        resetServerFeaturesClientForTests();
        setRuntimeFetch(globalThis.fetch.bind(globalThis));
    });

    afterEach(async () => {
        nativeBoundary.current = null;
        for (const endpointHandle of [...applicationEndpointHandles]) {
            await native.shutdownEndpoint({ endpointHandle });
            applicationEndpointHandles.delete(endpointHandle);
        }
    });

    afterAll(async () => {
        nativeBoundary.current = null;
        machineRpcBoundary.current = null;
        resetRuntimeFetch();
        resetServerFeaturesClientForTests();
        await Promise.all(openFastifyApps.splice(0).map(async (app) => await app.close()));
        await testController?.restoreAutomatic();
        await Promise.all(endpointKeyRoots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
    });

    async function runComposedTransfer(input: Readonly<{
        topology: 'direct' | 'relay';
        transferKind: 'file' | 'attachment';
        invalidateGrant?: boolean;
        invalidatePreparedCapability?: boolean;
        declareShortSize?: boolean;
        cancelMidUpload?: boolean;
    }>) {
        expect(await probeIrohMachineTransferLifecycleAvailability()).toBe(true);
        if (input.topology === 'direct') await testController.forceDirectOnly();
        else await testController.forceRelayOnly(process.env.HAPPIER_TEST_IROH_EXTERNAL_RELAY_URL);
        const relayUrl = input.topology === 'relay' ? testController.getTestRelayUrl() : null;
        if (input.topology === 'relay' && !relayUrl) throw new Error('test relay URL unavailable');

        const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-machine-transfer-target-owner-'));
        const targetFileRoot = join(fixtureRoot, 'target-machine-files');
        const targetAttachmentRoot = join(fixtureRoot, 'target-machine-attachment-workspace');
        const attachmentSessionId = 'attachment-session';
        const targetAttachmentWorkDir = join(fixtureRoot, 'target-machine-handler');
        await Promise.all([
            mkdir(targetFileRoot, { recursive: true }),
            mkdir(targetAttachmentRoot, { recursive: true }),
            mkdir(targetAttachmentWorkDir, { recursive: true }),
        ]);

        // Production destination transfer owner: the daemon direct-transfer server lifecycle
        // (real import session manager, AEAD chunk decryption, size limits, hash, finalize)
        // plus the production machine RPC handler roots registered on a real manager.
        const directTransferLifecycle = createDirectTransferServerLifecycle({
            bindPort: await reserveLoopbackPort(),
            listenerClasses: ['loopback_http'],
            advertisedHosts: ['127.0.0.1'],
            idleStopMs: 120_000,
            attachmentUpload: {
                resolveSessionWorkingDirectory: async sessionId => sessionId === attachmentSessionId ? targetAttachmentRoot : null,
            },
        });
        const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
        registerMachineDirectTransferImportRpcHandlers({
            rpcHandlerManager,
            prepareImportSession: (request, scope) => directTransferLifecycle.prepareImportSession(request, scope),
            abortImportSession: directTransferLifecycle.abortImportSession,
        });
        machineRpcBoundary.current = (method, payload) => rpcHandlerManager.invokeLocal(method, payload);
        const executeTransfer = createPreparedFilesystemTransferActionExecutor({
            lifecycle: directTransferLifecycle,
            workingDirectory: targetFileRoot,
            accessPolicy: { kind: 'restrictedRoots', roots: [targetFileRoot, targetAttachmentRoot] },
        });
        const invalidPreparedUploadId = 'unknown-import-upload-capability';
        let acceptedUpload: AcceptedUpload['prepared'] | undefined;
        let actualPreparedUploadId: string | undefined;
        const operations: Promise<ActionExecuteResult>[] = [];
        const homeId = `srv_${randomUUID()}`;
        const callAdmittedAction: CallAdmittedTransferAction = async ({ actionId, input: actionInput, machineId, serverId, accountId, signal }) => {
            const result = await invokeWorkspaceFileSystemAction({ machineId, serverId: serverId ?? undefined, rootPath: '' }, actionId, actionInput, {
                accountId,
                signal,
                confirmed: true,
                delivery: async ({ actionId, input: admittedInput, context }) => {
                    if (actionId !== uploadActionId && actionId !== downloadActionId) {
                        throw new Error(`Unexpected transfer Action ${actionId}`);
                    }
                    let accept!: (receipt: unknown) => void;
                    const accepted = new Promise<unknown>((resolve) => {
                        accept = (receipt) => {
                            if (actionId !== uploadActionId) {
                                resolve(receipt);
                                return;
                            }
                            const upload = FilesystemUploadOutputSchema.parse(receipt);
                            if (!upload.success || upload.status !== 'accepted') throw new Error('Expected an accepted upload');
                            const { prepared } = upload;
                            if (!input.invalidatePreparedCapability) {
                                acceptedUpload = prepared;
                            } else {
                                actualPreparedUploadId = prepared.uploadId;
                                acceptedUpload = {
                                    ...prepared,
                                    uploadId: invalidPreparedUploadId,
                                    endpointCandidates: prepared.endpointCandidates.map((candidate) => {
                                        const url = new URL(candidate.url);
                                        url.pathname = buildDirectTransferImportSessionEndpointPath(invalidPreparedUploadId);
                                        return { ...candidate, url: url.href };
                                    }),
                                };
                            }
                            resolve({ ...upload, prepared: acceptedUpload });
                        };
                    });
                    const operation = executeTransfer({
                        actionId,
                        input: admittedInput,
                        context: {
                            ...context,
                            serverId: homeId,
                            // The daemon-side operation owns its lifetime after acceptance.
                            signal: undefined,
                            operationAcceptance: { operationId: randomUUID(), actionId, accept },
                        },
                    }).then(projectPreparedFilesystemActionResult);
                    operations.push(operation);
                    return await Promise.race([accepted, operation.then((result) => result.ok ? result.result : result)]);
                },
            });
            return result.ok ? result.result : result;
        };

        const endpointRequest = {
            relayPolicy: 'automatic' as const,
            relayUrls: relayUrl ? [relayUrl] : [],
            capProfile: 'machineBulk' as const,
        };
        const targetKeyRoot = await mkdtemp(join(tmpdir(), 'happier-machine-transfer-target-'));
        endpointKeyRoots.push(targetKeyRoot);
        const target = await native.createEndpoint({
            ...endpointRequest,
            keyPath: join(targetKeyRoot, 'endpoint.key'),
        });
        const targetStatus = await native.getEndpointStatus(target.endpointHandle);
        const directAddresses = input.topology === 'direct' ? targetStatus?.directAddresses ?? [] : [];
        const { accountId, machineId } = homeMachine;
        const accountToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;

        const targetDescriptor = {
            endpointId: target.endpointId,
            ...(directAddresses.length > 0 ? { directAddresses } : {}),
            ...(relayUrl ? { relayUrls: [relayUrl] } : {}),
        };
        const machine = buildMachine(machineId, targetDescriptor);
        const features = FeaturesResponseSchema.parse({
            features: {
                machines: {
                    enabled: true,
                    peerMediation: { enabled: true },
                    transfer: {
                        enabled: true,
                        directPeer: { enabled: true },
                        serverRouted: { enabled: true },
                    },
                },
            },
            capabilities: { serverIdentity: { serverIdentityId: homeId } },
        });
        const grantFixture = await startMachineCarrierGrantIntegrationFixture({
            accountId,
            features,
            machine: MachinePublishedRowWireV1Schema.parse(createPlainMachineRowFixture({ id: machineId, accountId, machine })),
            targetEndpointId: target.endpointId,
            invalidateGrant: input.invalidateGrant === true,
        });
        const serverUrl = grantFixture.serverUrl;
        const localProfile = await upsertAndActivateServer({ serverUrl, scope: 'device' });
        const profile = await setServerProfileIdentityForUrl(serverUrl, homeId, localProfile.id);
        if (!profile) throw new Error('Fixture Home identity was not attached to its profile');
        const serverId = profile.id;
        const credentialsStored = await TokenStorage.setCredentialsForServerUrl(
            serverUrl,
            { serverId },
            { token: accountToken },
        );
        expect(credentialsStored).toBe(true);

        storage.setState((state) => ({
            profileScope: { serverId, accountId },
            machines: { ...state.machines, [machineId]: machine },
            machineListByServerId: { ...state.machineListByServerId, [serverId]: [machine] },
        }));
        primeServerFeaturesSnapshot({
            serverId,
            snapshot: {
                status: 'ready',
                features,
                serverIdentityId: homeId,
            },
        });

        const verifiedHandshakes: IrohMachineHandshakeV1[] = [];
        const admissionApp = Fastify();
        registerPeerMediationIrohMachineAdmissionRoute(admissionApp, {
            accountId,
            machineId,
            trustRoots: [{
                keyId: grantFixture.signingKeyId,
                publicKey: grantFixture.signingPublicKeyBase64Url,
            }],
            nowMs: () => Date.now(),
            admission: {
                localEndpointId: target.endpointId,
                role: 'acceptor',
                allowedFlows: ['finite_transfer'],
                resolveApplicationTarget: async ({ handshake, signal, authenticatedRemoteEndpointId }) => {
                    const application = await directTransferLifecycle.resolveFiniteTransferApplicationTarget(
                        handshake.grant.payload.grantId,
                        signal,
                        { homeId, accountId: handshake.accountId },
                        authenticatedRemoteEndpointId,
                    );
                    verifiedHandshakes.push(handshake);
                    return application;
                },
            },
        });
        await admissionApp.listen({ host: '127.0.0.1', port: 0 });
        openFastifyApps.push(admissionApp);
        const admissionPort = (admissionApp.server.address() as AddressInfo).port;
        await native.startMachineAcceptor({ endpointHandle: target.endpointHandle, admissionPort });

        // 512 KiB + 1: multi-chunk at the default 256 KiB target chunk size, so chunk
        // sequencing and finalization assembly are exercised on every run.
        const payload = createPatternedPayload((512 * 1024) + 1);
        expect(payload.subarray(0, 256 * 1024).equals(payload.subarray(256 * 1024, 512 * 1024))).toBe(false);
        const declaredSizeBytes = input.declareShortSize === true
            ? payload.byteLength - 1
            : payload.byteLength;
        const directImportRequest = input.transferKind === 'attachment'
            ? {
                t: 'session_attachment_upload_v1' as const,
                sessionId: attachmentSessionId,
                workingDirectory: targetAttachmentWorkDir,
                messageLocalId: 'message-1',
                fileName: 'composed-attachment.bin',
                sizeBytes: declaredSizeBytes,
                uploadLocation: 'workspace' as const,
                workspaceRootPath: targetAttachmentRoot,
                workspaceRelativeDir: '.happier/uploads',
            }
            : {
                t: 'session_file_upload_v1' as const,
                workingDirectory: targetFileRoot,
                path: 'payload.bin',
                sizeBytes: declaredSizeBytes,
                overwrite: true,
            };

        const abortController = new AbortController();
        const fileReader = {
            sizeBytes: payload.byteLength,
            readBytes: async (offset: number, length: number) => payload.subarray(offset, offset + length),
            close: async () => {},
        };

        const importHttpResponses: Array<{ method: string; path: string; status: number }> = [];
        setRuntimeFetch(async (request, init) => {
            const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
            const isImport = url.pathname.startsWith('/machine-transfers/direct/imports/');
            const response = await globalThis.fetch(request, init).catch((error: unknown) => {
                // Node's fetch reports a dropped loopback socket differently from native App fetch.
                if (isImport && !init?.signal?.aborted && error instanceof TypeError && error.message === 'fetch failed'
                    && error.cause instanceof Error && 'code' in error.cause
                    && (error.cause.code === 'UND_ERR_SOCKET' || error.cause.code === 'ECONNRESET')) {
                    throw new TypeError('Network request failed', { cause: error });
                }
                throw error;
            });
            if (isImport) {
                importHttpResponses.push({
                    method: init?.method ?? 'GET',
                    path: url.pathname,
                    status: response.status,
                });
            }
            return response;
        });

        const result = await uploadBulkPayloadFromFileViaMachineCarrier<UploadResult>({
            machineId,
            serverId,
            callAdmittedAction,
            fileReader,
            directImportRequest,
            timeoutMs: 15_000,
            signal: input.cancelMidUpload ? abortController.signal : null,
            // The sender reads ahead. Cancel only once the target has acknowledged bytes.
            onProgress: input.cancelMidUpload ? () => abortController.abort(new Error('canceled by fixture')) : undefined,
        });

        const acceptorStatus = await native.getMachineAcceptorStatus(target.endpointHandle);
        const bufferedDownloadDestination = createBufferedTransferDestination(payload.byteLength);
        try {
            expect(
                grantFixture.grantRequests,
                JSON.stringify({ result }),
            ).toHaveLength(1);
            expect(grantFixture.grantAuthorizationHeaders).toEqual([`Bearer ${accountToken}`]);
            expect(grantFixture.grantRequests[0]).toMatchObject({
                v: 2,
                machineId,
                flowKind: 'bounded_transfer',
                routeKind: 'iroh_peer',
                scope: { kind: 'bounded_transfer', mode: 'carrier' },
                iroh: {
                    initiator: { kind: 'account_client', endpointId: expect.stringMatching(/^[0-9a-f]{64}$/u) },
                    target: { machineId, endpointId: target.endpointId },
                    operationKind: 'finite_transfer',
                },
            });
            if (input.invalidateGrant) {
                expect(result, JSON.stringify({ result, importHttpResponses, tunnelErrors: machineTunnelBoundary.errors }))
                    .toMatchObject({ success: false, errorCode: 'machine_carrier_transport_failed' });
                expect(verifiedHandshakes).toHaveLength(0);
                expect(acceptorStatus?.streamsAccepted).toBe(0);
                // The native target refuses both the chunk and its same-carrier abort.
                expect(acceptorStatus?.streamsRejected).toBe(2);
                expect(importHttpResponses).toEqual([]);
                expect(machineRpcBoundary.invocations).toEqual([]);
                await expect(stat(join(targetFileRoot, 'payload.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
                return;
            }

            const preparedImport = input.transferKind === 'file'
                ? acceptedUpload
                : machineRpcBoundary.invocations.find(
                    (invocation) => invocation.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE,
                )?.response as { uploadId?: unknown; expectedSizeBytes?: unknown } | undefined;
            const preparedUploadId = preparedImport?.uploadId;
            expect(typeof preparedUploadId).toBe('string');
            // The carrier grant only admits a finite transfer. Prepared-transfer identity and
            // byte commitment remain owned by the existing import lifecycle below the carrier.
            expect(grantFixture.grantRequests[0]).toMatchObject({
                scope: { kind: 'bounded_transfer', mode: 'carrier' },
            });
            expect((grantFixture.grantRequests[0] as { scope?: Record<string, unknown> }).scope).not.toHaveProperty('transferId');
            expect(preparedImport?.expectedSizeBytes).toBe(declaredSizeBytes);
            expect(verifiedHandshakes.length, JSON.stringify({
                result,
                connectionsAccepted: acceptorStatus?.connectionsAccepted,
                tunnelStarts: machineTunnelBoundary.calls.length,
                tunnelErrors: machineTunnelBoundary.errors,
            })).toBeGreaterThan(0);
            expect(verifiedHandshakes).toEqual(verifiedHandshakes.map((handshake) => expect.objectContaining({
                accountId,
                flow: 'finite_transfer',
            })));
            expect(acceptorStatus?.lastPath?.observedPath).toBe(input.topology);

            if (input.invalidatePreparedCapability || input.declareShortSize || input.cancelMidUpload) {
                expect(result).toMatchObject({ success: false });
                expect(result).not.toHaveProperty('cleanupError');
                if (typeof preparedUploadId !== 'string') throw new Error('Prepared upload ID missing');
                const importPath = buildDirectTransferImportSessionEndpointPath(preparedUploadId);
                const chunks = importHttpResponses.filter(({ method }) => method === 'PUT');
                if (input.invalidatePreparedCapability) {
                    expect(actualPreparedUploadId).toEqual(expect.any(String));
                    expect(preparedUploadId).toBe(invalidPreparedUploadId);
                    expect(preparedUploadId).not.toBe(actualPreparedUploadId);
                    expect(chunks).toEqual([{ method: 'PUT', path: `${importPath}/chunks/0`, status: 404 }]);
                    expect((await directTransferLifecycle.activity.read()).items.map(({ ownerRef }) => ownerRef)).toContain(actualPreparedUploadId);
                } else {
                    expect(chunks).toEqual(input.declareShortSize ? [
                        { method: 'PUT', path: `${importPath}/chunks/0`, status: 200 },
                        { method: 'PUT', path: `${importPath}/chunks/1`, status: 200 },
                        { method: 'PUT', path: `${importPath}/chunks/2`, status: 400 },
                    ] : [{ method: 'PUT', path: `${importPath}/chunks/0`, status: 200 }]);
                    await expect(operations[0]).resolves.toMatchObject({ ok: false });
                    expect((await directTransferLifecycle.activity.read()).items.map(({ ownerRef }) => ownerRef)).not.toContain(preparedUploadId);
                }
                expect(importHttpResponses.filter(({ method }) => method === 'POST')).toEqual([
                    { method: 'POST', path: `${importPath}/abort`, status: 200 },
                ]);
                await expect(stat(join(targetFileRoot, 'payload.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
                return;
            }

            // Finalize receipt exactness from the production target lifecycle.
            expect(result).toMatchObject({
                success: true,
                sizeBytes: payload.byteLength,
                sha256: expectedSha256(payload),
            });
            if (result.success !== true) throw new Error('upload result unexpectedly unsuccessful');
            expect(result.path).toEqual(input.transferKind === 'file'
                ? join(targetFileRoot, 'payload.bin')
                : expect.stringMatching(/^\.happier\/uploads\/messages\/attachment-session\/message-1\/[0-9a-f]{8}-composed-attachment\.bin$/u));

            // Exact recovered bytes at the production destination.
            const destinationPath = input.transferKind === 'file'
                ? join(targetFileRoot, 'payload.bin')
                : resolve(targetAttachmentRoot, result.path);
            await expect(readFile(destinationPath)).resolves.toEqual(payload);

            // Production download/read-back through the same carrier and export owner.
            const download = await downloadBulkPayloadViaDirectExportToDestination({
                machineId,
                serverId,
                callAdmittedAction,
                request: {
                    t: 'workspace_file_download_v1',
                    workingDirectory: input.transferKind === 'file' ? targetFileRoot : targetAttachmentRoot,
                    path: input.transferKind === 'file' ? 'payload.bin' : result.path,
                    asZip: false,
                },
                destination: bufferedDownloadDestination.destination,
                timeoutMs: 15_000,
                acquirePreparedCarrier: async ({ operationId: downloadOperationId }) => {
                    const machineRoute = await resolveMachineCarrierRoute(machineId, serverId);
                    if (machineRoute.kind !== 'iroh_peer') return null;
                    return await machineRoute.acquire({
                        operationId: downloadOperationId,
                    });
                },
            });
            expect(download, JSON.stringify({ download, tunnelErrors: machineTunnelBoundary.errors })).toMatchObject({
                ok: true,
                name: input.transferKind === 'file' ? 'payload.bin' : basename(result.path),
                sizeBytes: payload.byteLength,
            });
            expect(Buffer.from(bufferedDownloadDestination.toBase64(), 'base64')).toEqual(payload);
        } finally {
            machineRpcBoundary.current = null;
            await directTransferLifecycle.stop().catch(() => undefined);
            await Promise.allSettled(operations);
            await native.stopMachineAcceptor({ endpointHandle: target.endpointHandle });
            await native.shutdownEndpoint({ endpointHandle: target.endpointHandle });
            await admissionApp.close();
            openFastifyApps.splice(openFastifyApps.indexOf(admissionApp), 1);
            await grantFixture.close();
            await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
            await rm(fixtureRoot, { recursive: true, force: true });
        }
    }

    for (const topology of ['direct', 'relay'] as const) {
        if (selectedTopology && selectedTopology !== topology) continue;
        for (const transferKind of ['file', 'attachment'] as const) {
            it(`moves exact ${transferKind} bytes through the production target over ${topology} Iroh and reads them back`, { timeout: 150_000 }, async () => {
                await runComposedTransfer({ topology, transferKind });
            });
        }
    }

    if (!selectedTopology || selectedTopology === 'direct') {
        it('rejects an invalid production-minted grant at admission without any standard fallback', { timeout: 120_000 }, async () => {
            await runComposedTransfer({ topology: 'direct', transferKind: 'file', invalidateGrant: true });
        });

        it('rejects an unknown prepared upload capability after valid carrier admission without finalizing a destination', { timeout: 120_000 }, async () => {
            await runComposedTransfer({ topology: 'direct', transferKind: 'file', invalidatePreparedCapability: true });
        });

        it('rejects an oversize upload at the production target and aborts the owned session without fallback', { timeout: 120_000 }, async () => {
            await runComposedTransfer({ topology: 'direct', transferKind: 'file', declareShortSize: true });
        });

        it('cancels a mid-upload transfer, aborts the owned target session, and never falls back', { timeout: 120_000 }, async () => {
            await runComposedTransfer({ topology: 'direct', transferKind: 'file', cancelMidUpload: true });
        });
    }

    if (selectedTopology === 'relay' && process.env.HAPPIER_TEST_IROH_EXTERNAL_RELAY_URL) {
        it('rejects an invalid grant at the target while the stock Docker relay is reachable', { timeout: 120_000 }, async () => {
            await runComposedTransfer({ topology: 'relay', transferKind: 'file', invalidateGrant: true });
        });
    }
});
