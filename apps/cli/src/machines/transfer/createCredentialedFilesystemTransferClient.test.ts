import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyExternalActionMachineRequestV1, verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { machineRowKeysFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import * as installationStore from '@/daemon/identity/store';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import nacl from 'tweetnacl';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import * as filesystem from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DIRECT_ROUTE_GRANT_AUDIENCE_V1, IrohMachineHandshakeV1Schema, createDirectRouteGrantSigningInputV2, type DirectRouteGrantPayloadV2 } from '@happier-dev/protocol';
import { DirectRouteGrantRequestV2Schema } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decodeDeploymentChildExecutionV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { openWorkspaceSyncTargetContent } from '@/api/rpc/workspaceSyncTargetContent';
import { admitDeploymentArchiveChildForHost } from '@/api/deploymentChildExecutionAuthorization';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { IrohNativeOperationError } from '@happier-dev/iroh-native/node';
import * as persistence from '@/persistence';
import { logger } from '@/ui/logger';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { createPreparedFilesystemTransferActionExecutor, projectPreparedFilesystemActionResult } from './createPreparedFilesystemTransferActionExecutor';
import { EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { createDeploymentChildRequesterHarness } from '@/testkit/backends/deploymentChildRequesterHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
// Transform the real, lazily imported API graph during collection, not inside
// the transport contract's test deadline. No API owner is replaced.
import '@/api/api';
import { createCredentialedFilesystemTransferClient } from './createCredentialedFilesystemTransferClient';
import { createDeploymentImageArchiveCopyForHost } from '@/deployments/targets/ownServer/imageArchiveCopy';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from '@/deployments/targets/ownServer/paths';
import { readNativeComposeArchiveTransportIdentity } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { projectDeploymentException, projectDeploymentFailure, projectDeploymentReceiptFailure, refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { deploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

beforeEach(() => {
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
});

// The addon is the native/OS boundary. Runtime ownership, grant/proof creation,
// installed requester custody and HTTP signing remain real.
const nativeBoundary = vi.hoisted(() => ({ load: vi.fn(), dial: vi.fn() }));
vi.mock('@happier-dev/iroh-native/node', async original => ({
    ...await original<typeof import('@happier-dev/iroh-native/node')>(),
    resolveIrohNodeAddonPath: () => import.meta.filename,
    loadIrohNodeNativeAtPath: nativeBoundary.load,
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('credentialed deployment archive byte transport', () => {
    it.each(['stored_session', 'api_token'] as const)('retains the installed finite actor while using only exact root-scoped Machine and grant reads, then refuses withdrawal (%s)', async credentialProvenance => {
        const channel = await createRequesterCurrentnessSocketHarness();
        const fixture = await createDeploymentChildRequesterHarness();
        const directory = await mkdtemp(join(tmpdir(), 'happier-private-archive-copy-'));
        const sourceRoot = join(directory, 'source', resolveOwnServerDeploymentEnvironmentInstanceIdForHost(fixture.homeIdentityId, fixture.job.input.environmentId), 'image-archives', 'deployment');
        const destinationRoot = join(directory, 'destination');
        await Promise.all([mkdir(sourceRoot, { recursive: true }), mkdir(destinationRoot)]);
        const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
        const nativeEffect = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: directory,
            accessPolicy: { kind: 'restrictedRoots', roots: [sourceRoot, destinationRoot, join(directory, 'receiver-deployments')] } });
        const issuer = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(81)), secretKey: new Uint8Array(32).fill(81) };
        const trustRoot = { keyId: 'archive-issuer', publicKey: Buffer.from(issuer.publicKey).toString('base64url') };
        // The Home hands Ann the requester's key copy, which her computer can't open.
        const publishedKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: new Uint8Array(32).fill(82),
            recipientPublicKey: nacl.box.keyPair.fromSecretKey(fixture.machineKey).publicKey,
            randomBytes: nacl.randomBytes })).toString('base64');
        const holder = installationKeyPairFixture(new Uint8Array(32).fill(83));
        const holderInstallation = { version: 1 as const, createdAt: 1, installationId: 'holder-installation',
            publicKey: Buffer.from(holder.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(holder.secretKey).toString('base64url') };
        // Ann's own computer as her own read shows it.
        if (fixture.receiverEncryption.encryptionMode === 'plain' || fixture.ann.encryption?.type !== 'legacy') throw new Error('Expected encrypted custody');
        const annRow = { id: fixture.job.machineId, installationId: fixture.installed.installationId,
            ...machineRowKeysFixture(fixture.receiver), storageMode: 'e2ee',
            metadata: createMachineContentCodec(fixture.receiverEncryption).encodeStored({ host: 'receiver', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: '/home/ann', happyHomeDir: '/home/ann/.happier', ...machineMetadataKeysFixture(readInstallationMlDsa65PublicKey(fixture.installed)) }), metadataVersion: 1,
            daemonState: null, daemonStateVersion: 0,
            dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: fixture.receiverEncryption.encryptionKey,
                recipientPublicKey: nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(fixture.ann.encryption.secret)).publicKey,
                randomBytes: nacl.randomBytes })).toString('base64') };
        const archiveOrigin = { environmentId: fixture.job.input.environmentId, deploymentId: 'deployment',
            holderMachineId: 'holder', holderInstallationId: 'holder-installation' };
        let expectedSignedOrigin = archiveOrigin;
        const machineReads: string[] = [];
        const grantActors: string[] = [];
        const paths: string[] = [];
        const phases: string[] = [];
        const accepted: unknown[] = [];
        const terminalReads: Array<() => Promise<unknown>> = [];
        const boundaryErrors: unknown[] = [];
        let current = true;
        let refuseSource = false;
        const sourceFailureCause = { phase: 'deployment.archive.source', errorClass: 'Error' as const,
            errorCode: 'filesystem_transfer_custody_required', httpStatus: null };
        let sequence = 0;
        const operations = new Map(['holder', fixture.job.machineId].map(machineId => [machineId,
            createHostActionOperationRuntime({ serverId: fixture.homeIdentityId, machineId,
                custodyBinding: { serverId: fixture.homeIdentityId, installationId: machineId === 'holder'
                    ? archiveOrigin.holderInstallationId : fixture.installed.installationId }, resolveAccountId: async () => 'ann',
                generateOperationId: () => `archive-child-${++sequence}` })]));
        // Profile and credential files are OS boundaries. The same real resolver
        // captures them before the private target_copy invocation.
        vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(fixture.ann);
        const settings = await persistence.readSettingsWithServerProfileObservations();
        vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ ...settings,
            activeServerId: fixture.profileId, servers: { [fixture.profileId]: { id: fixture.profileId, name: 'Home',
            serverUrl: fixture.serverHttpBaseUrl, webappUrl: fixture.serverHttpBaseUrl, createdAt: 0, updatedAt: 0,
            homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1,
                homeServerIdentityId: fixture.homeIdentityId, canonicalServerUrl: fixture.serverHttpBaseUrl, revision: 1,
                endpoints: [{ kind: 'https', url: fixture.serverHttpBaseUrl }] } } } });
        const proof = (headers: Readonly<Record<string, unknown>>, method: string, path: string, body?: unknown) => {
            expect(headers.Authorization).toBeUndefined();
            expect(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(fixture.root.token);
            const decoded = decodeDeploymentChildExecutionV1(String(headers[EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER] ?? ''),
                String(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] ?? ''));
            expect(decoded?.archiveOrigin).toEqual(expectedSignedOrigin);
            expect(verifyExternalActionMachineRequestV1({ authorizationToken: fixture.root.token, effectActionId: fixture.job.actionId,
                target: fixture.root.binding.target, installationId: fixture.installed.installationId,
                requestId: fixture.root.binding.requestId, method, path, body, deploymentChildExecution: decoded ?? undefined,
                signature: String(headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? ''), publicKey: fixture.receiver.publicKey })).toBe(true);
        };
        const homeReads = { profile: 0, features: 0 };
        vi.spyOn(axios, 'get').mockImplementation(async (url: string, options) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') {
                homeReads.profile++;
                return { status: 200, data: { id: options?.headers?.Authorization === `Bearer ${fixture.ann.token}` ? 'ann' : 'bob' } };
            }
            if (path === '/v2/account/settings') return { status: 200, data: { content: fixture.settingsContent, version: 1 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: fixture.currentness };
            if (path === '/v1/machines' || path === '/v1/machines/holder' || path === `/v1/machines/${fixture.job.machineId}`) {
                // Ann's own reads confirm a computer's key: hers is there, the holder is hidden from her.
                const annReads = options?.headers?.Authorization === `Bearer ${fixture.ann.token}`;
                if (annReads && path === `/v1/machines/${fixture.job.machineId}`) return { status: 200, data: { machine: annRow } };
                if (annReads && path === '/v1/machines/holder')
                    throw new AxiosError('Machine not found', 'ERR_BAD_REQUEST', undefined, undefined,
                        { status: 404, data: { error: 'Machine not found' }, statusText: 'Not Found', headers: {}, config: { headers: new AxiosHeaders() } });
                machineReads.push(path);
                // Ann is not a member of the Source Team and has no ambient holder grant.
                if (path === '/v1/machines') throw Object.assign(new Error('Ann cannot list the holder'), { code: 'action_forbidden' });
                proof(options?.headers ?? {}, 'GET', path);
                const machineId = path.split('/').at(-1)!;
                return { status: 200, data: { machine: { id: machineId, kind: 'persistent', active: true,
                    installationId: machineId === 'holder' ? archiveOrigin.holderInstallationId : fixture.installed.installationId,
                    ...machineRowKeysFixture(machineId === 'holder' ? holder : fixture.receiver,
                        machineId === 'holder' ? archiveOrigin.holderInstallationId : fixture.installed.installationId),
                    storageMode: 'e2ee', dataEncryptionKey: publishedKey,
                    revokedAt: null, replacedByMachineId: null,
                    operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) } },
                    operationProtocolCapabilitiesRevision: 1 } } };
            }
            throw new Error(`Unexpected transfer HTTP read: ${path}`);
        });
        const nativeFetch = globalThis.fetch;
        vi.stubGlobal('fetch', vi.fn(async (...args: Parameters<typeof fetch>) => {
            const [url, init] = args;
            if (new URL(String(url)).pathname.startsWith('/v1/features')) {
                homeReads.features++;
                return Response.json({ features: {}, capabilities: {
                    serverIdentity: { serverIdentityId: fixture.homeIdentityId },
                    machines: { peerMediation: { grantSigningKeys: [trustRoot] } } } });
            }
            return nativeFetch(url, init);
        }));
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            const path = new URL(String(url)).pathname;
            paths.push(path);
            expect(path).toBe('/v1/machines/peer/mediation/route-grants');
            proof(options?.headers ?? {}, 'POST', path, body);
            if (!current) return { status: 403, data: { error: 'action_forbidden' } };
            const request = DirectRouteGrantRequestV2Schema.parse(body);
            const now = Date.now();
            const payload = { v: 2, grantId: 'finite-archive-grant', accountId: 'ann', machineId: request.machineId,
                flowKind: request.flowKind, routeKind: request.routeKind, scope: request.scope, iat: now, exp: now + request.ttlMs,
                aud: DIRECT_ROUTE_GRANT_AUDIENCE_V1, endpointFingerprint: request.endpointFingerprint,
                iroh: request.iroh, proofKind: 'ephemeral_ml_dsa_65', ephemeralPublicKeyBase64Url: request.ephemeralPublicKeyBase64Url } satisfies DirectRouteGrantPayloadV2;
            grantActors.push(payload.accountId);
            return { status: 200, data: { ok: true, grant: { payload, signature: { alg: 'ml-dsa-65', keyId: trustRoot.keyId,
                valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createDirectRouteGrantSigningInputV2(payload)), issuer.secretKey)).toString('base64url') } } } };
        });
        const openTunnels = new Map<string, () => Promise<void>>();
        let tunnelSequence = 0;
        const dialArchiveTunnel = async (request: { handshakeJson: string }) => {
            const handshake = IrohMachineHandshakeV1Schema.parse(JSON.parse(request.handshakeJson));
            expect(handshake.accountId).toBe('ann');
            const tunnelAbort = new AbortController();
            const sockets = new Set<Socket>();
            const server = createServer({ allowHalfOpen: true }, clientSocket => {
                sockets.add(clientSocket);
                clientSocket.once('close', () => sockets.delete(clientSocket));
                clientSocket.pause();
                void (async () => {
                    try {
                        const target = await lifecycle.resolveFiniteTransferApplicationTarget(
                            handshake.grant.payload.grantId, tunnelAbort.signal,
                            { homeId: fixture.homeIdentityId, accountId: handshake.accountId });
                        if (clientSocket.destroyed || tunnelAbort.signal.aborted) { clientSocket.destroy(); return; }
                        const upstream = connect({ host: '127.0.0.1', port: target.port, allowHalfOpen: true });
                        sockets.add(upstream);
                        upstream.once('close', () => sockets.delete(upstream));
                        upstream.setNoDelay(true);
                        upstream.once('connect', () => {
                            if (target.localCapability) upstream.write(target.localCapability, 'ascii');
                            clientSocket.setNoDelay(true);
                            clientSocket.pipe(upstream);
                            upstream.pipe(clientSocket);
                            clientSocket.resume();
                        });
                        clientSocket.once('error', () => upstream.destroy());
                        clientSocket.once('close', () => upstream.destroy());
                        upstream.once('error', () => clientSocket.destroy());
                        upstream.once('close', () => clientSocket.destroy());
                    } catch { clientSocket.destroy(); }
                })();
            });
            await new Promise<void>((resolve, reject) => {
                server.once('error', reject);
                server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => { server.off('error', reject); resolve(); });
            });
            const address = server.address();
            if (!address || typeof address === 'string') { server.close(); throw new Error('Archive tunnel bridge did not bind'); }
            const machineTunnelId = `archive-tunnel-${++tunnelSequence}`;
            openTunnels.set(machineTunnelId, async () => {
                tunnelAbort.abort();
                for (const socket of sockets) socket.destroy();
                sockets.clear();
                await new Promise<void>(resolve => server.close(() => resolve()));
            });
            return { machineTunnelId, endpointHandle: 'archive-endpoint', localPort: address.port,
                connectionActive: true, remoteEndpointId: 'b'.repeat(64), observedPath: 'direct', startedAtMs: 1, lastErrorCode: null };
        };
        const closeArchiveTunnel = async (request?: { machineTunnelId?: string }) => {
            const close = request?.machineTunnelId ? openTunnels.get(request.machineTunnelId) : undefined;
            if (close && request?.machineTunnelId) { openTunnels.delete(request.machineTunnelId); await close(); }
        };
        const closeAllArchiveTunnels = async () => {
            const closers = [...openTunnels.values()];
            openTunnels.clear();
            await Promise.all(closers.map(close => close()));
        };
        nativeBoundary.dial.mockImplementation(dialArchiveTunnel);
        const startEndpoint = vi.fn(async () => ({ endpointHandle: 'archive-endpoint', endpointId: 'a'.repeat(64) }));
        const shutdownEndpoint = vi.fn(closeAllArchiveTunnels);
        nativeBoundary.load.mockReturnValue({ available: true, native: {
            createEndpoint: startEndpoint,
            getEndpointStatus: async () => ({ active: true, endpointId: 'a'.repeat(64), relayUrls: [], directAddresses: [] }),
            startMachineTunnel: nativeBoundary.dial, stopMachineTunnel: closeArchiveTunnel, shutdownEndpoint,
        } });
        let prepared: Awaited<ReturnType<typeof fixture.prepare>> | undefined;
        let client: Awaited<ReturnType<typeof createCredentialedFilesystemTransferClient>> | undefined;
        try {
            prepared = await fixture.prepare();
            const context = { externalActionExecutionAuthorization: prepared.authorization, originalActionEnvelope: fixture.envelope,
                externalActionTarget: fixture.root.binding.target, signal: new AbortController().signal };
            const receiver = await admitDeploymentArchiveChildForHost({ context,
                machineId: fixture.job.machineId, installationId: fixture.installed.installationId });
            client = await createCredentialedFilesystemTransferClient({ credentials: fixture.ann, serverId: fixture.profileId,
                serverApiUrl: fixture.serverHttpBaseUrl, executeAction: async () => { throw new Error('No filesystem phase requested by carrier admission'); },
                deploymentArchive: { context, receiver, installationId: fixture.installed.installationId,
                    privateKey: fixture.installed.privateKey, archiveOrigin, async assertCurrent() {} } });
            let failure: unknown;
            try {
                const tunnel = await client.openMachineTunnel({ targetMachineId: 'holder', serverId: fixture.profileId });
                await tunnel.close();
            } catch (error) { failure = error; }
            expect(machineReads).not.toContain('/v1/machines');
            expect(machineReads).toContain('/v1/machines/holder');
            expect(failure).toBeUndefined();
            expect(grantActors).toEqual(['ann']);
            expect(paths).toEqual(['/v1/machines/peer/mediation/route-grants']);
            // The Socket.IO boundary stands in for Home/manager admission here;
            // the S0 journey owns that admission. The operation, acceptance,
            // entry capture, encrypted byte HTTP and terminal owners stay real.
            channel.server.on('connection', socket => {
                if (socket.handshake.auth.token !== fixture.ann.token) return;
                socket.on(SOCKET_RPC_EVENTS.CALL, (packet: SocketRpcRequestPayload, ack: (result: unknown) => void) => {
                    void (async () => {
                        const machineId = packet.method.slice(0, packet.method.indexOf(':'));
                        const routing = packet.externalActionExecution?.deploymentChildExecution;
                        const content = routing && typeof packet.params === 'string' && await openWorkspaceSyncTargetContent({ ciphertext: packet.params,
                            installation: machineId === 'holder' ? holderInstallation : fixture.installed, machineId, method: packet.method, routing });
                        if (!content) throw new Error('Expected a request sealed to this computer');
                        const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
                        const method = packet.method.slice(packet.method.indexOf(':') + 1);
                        const runtime = operations.get(machineId);
                        if (!runtime || !packet.externalActionExecution) throw new Error('Unexpected finite receiver');
                        const parent = packet.externalActionExecution.deploymentChildExecution;
                        expect(parent?.archiveOrigin).toEqual(archiveOrigin);
                        expect(packet.externalActionExecution.authorization.binding).toEqual(fixture.root.binding);
                        expect(packet.externalActionExecution.authorization.requesterAccountContext).toBeUndefined();
                        expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: fixture.root.token,
                            effectActionId: packet.externalActionExecution.effectActionId, target: fixture.root.binding.target,
                            installationId: fixture.installed.installationId, method: packet.method, requestId: packet.requestId!,
                            params: packet.params, deploymentChildExecution: parent,
                            signature: packet.externalActionExecution.machineSignature, publicKey: fixture.receiver.publicKey })).toBe(true);
                        const rpcContext = { signal: context.signal, callerInputAuthorization: packet.externalActionExecution.authorization,
                            workspaceSyncSourceExecution: { method: packet.method, requestId: packet.requestId!,
                                params: StrictJsonValueSchema.parse(decoded.params), originalActionEnvelope: fixture.envelope,
                                externalActionExecution: packet.externalActionExecution },
                            machineAdmission: { actorAccountId: 'ann', custodianAccountId: 'ann', machineId,
                                installationId: machineId === 'holder' ? archiveOrigin.holderInstallationId : fixture.installed.installationId,
                                role: 'use' as const, encryptionMode: 'e2ee' as const }, verifyMachineAdmissionCurrent: async () => current };
                        let response: unknown;
                        if (method === ACTION_OPERATION_RPC_METHODS_V2.get) {
                            phases.push('action.operations.get');
                            response = await runtime.handlers.getV2(decoded.params, rpcContext);
                        } else {
                            const request = TargetedActionRpcRequestV1Schema.parse(decoded.params);
                            const actionId = machineId === 'holder' ? 'daemon.filesystem.download' as const : 'daemon.filesystem.copy' as const;
                            expect(request.target).toEqual({ kind: 'machine', machineId });
                            phases.push(actionId);
                            const result = refuseSource && machineId === 'holder'
                                ? { ok: false as const, errorCode: 'filesystem_transfer_custody_required',
                                    error: 'Source archive custody is unavailable', failureCause: sourceFailureCause }
                                : await runtime.observeExecution({ actionId, input: request.input, rpcContext,
                                execute: operation => nativeEffect({ actionId, input: request.input,
                                    context: { ...operation, serverId: fixture.profileId, runtimeAccountId: 'ann',
                                        externalActionTarget: { kind: 'machine', machineId } }, requesterAccountId: 'ann',
                                    assertCurrentAuthority: async () => { if (!current) throw Object.assign(new Error('action_forbidden'), { code: 'action_forbidden' }); }
                                }).then(projectPreparedFilesystemActionResult) });
                            if (result.ok) {
                                accepted.push(result.result);
                                const receipt = result.result;
                                if (receipt && typeof receipt === 'object' && 'operationId' in receipt && typeof receipt.operationId === 'string') {
                                    const operationId = receipt.operationId;
                                    terminalReads.push(() => callExactMachineRpc({ credentials: fixture.ann,
                                        machineId, serverUrl: fixture.serverHttpBaseUrl, method: ACTION_OPERATION_RPC_METHODS_V2.get,
                                        request: { operationId, waitForTerminal: true }, timeoutMs: null,
                                        externalAction: { context, effectActionId: 'action.operations.get',
                                            installationId: fixture.installed.installationId, privateKey: fixture.installed.privateKey,
                                            deploymentArchive: { origin: archiveOrigin, receiver } } }));
                                }
                            }
                            response = result.ok ? result.result : result;
                        }
                        ack({ ok: true, result: await socketRpcCodec.encodeResponse(content, response, decoded.callId) });
                    })().catch(error => { boundaryErrors.push(error); ack({ ok: false, error: 'Finite boundary refused' }); });
                });
            });
            const executor = createCliActionExecutorFromCredentials({ credentials: fixture.ann, readCredentials: async () => fixture.ann,
                serverId: fixture.profileId, serverIdentityId: fixture.homeIdentityId, serverApiUrl: fixture.serverHttpBaseUrl,
                machineId: fixture.job.machineId, externalActionMachineInstallationId: fixture.installed.installationId,
                externalActionMachineRequestPrivateKey: fixture.installed.privateKey });
            const bytes = Buffer.from([0, 255, 128, 10, 13, 42]);
            await writeFile(join(sourceRoot, 'image.tar'), bytes);
            const copy = (name: string, origin = archiveOrigin, signal = context.signal) => executor.executeDeploymentChildFilesystemAction({ actionId: 'daemon.filesystem.copy',
                input: { kind: 'target_copy', source: { serverId: fixture.profileId, machineId: 'holder', rootPath: sourceRoot, path: 'image.tar' },
                    destination: { serverId: fixture.profileId, machineId: fixture.job.machineId, rootPath: destinationRoot, path: name },
                    overwrite: false, recursive: false }, context: { ...context, signal }, receiver, archiveOrigin: origin, async assertCurrent() {} });
            const transport = await readNativeComposeArchiveTransportIdentity(join(sourceRoot, 'image.tar'));
            const archivePath = join(sourceRoot, `${transport.sha256}.tar`);
            await writeFile(archivePath, bytes);
            const receivingRoot = join(directory, 'receiver-deployments');
            if (!('deploymentId' in fixture.job)) throw new Error('Expected a job of one deployment');
            const receivingArchiveRoot = join(receivingRoot,
                resolveOwnServerDeploymentEnvironmentInstanceIdForHost(fixture.homeIdentityId, fixture.job.input.environmentId),
                'image-archives', fixture.job.deploymentId);
            const receivingPath = join(receivingArchiveRoot, `${transport.sha256}.tar`);
            const features = createServerUrlServerFeaturesSnapshotStore({ serverUrl: fixture.serverHttpBaseUrl, token: fixture.ann.token });
            await features.refresh();
            const heldHome = { finiteTransferAccountId: 'ann', resolveServerFeaturesSnapshot: features.getSnapshot };
            const hostCopy = createDeploymentImageArchiveCopyForHost({ ...heldHome, credentials: { ...fixture.ann, credentialProvenance },
                credentialProfileId: fixture.profileId, serverId: fixture.homeIdentityId,
                serverHttpBaseUrl: fixture.serverHttpBaseUrl, machineId: fixture.job.machineId,
                installationId: fixture.installed.installationId, deploymentRoot: receivingRoot });
            const archiveCopyRequest = { archive: { ...transport,
                holder: { serverId: fixture.homeIdentityId, machineId: 'holder', installationId: 'holder-installation',
                    rootPath: sourceRoot, path: archivePath } },
                destination: { rootPath: receivingArchiveRoot, path: receivingPath }, context,
                signal: context.signal, async assertCurrent() {} } satisfies Parameters<typeof hostCopy>[0];
            const beforeArchive = { ...homeReads };
            const received = await hostCopy(archiveCopyRequest);
            expect(received).toMatchObject({ path: receivingPath });
            expect(await readFile(receivingPath)).toEqual(bytes);
            expect(boundaryErrors).toEqual([]);
            expect(homeReads).toEqual(beforeArchive);
            const unadmitted = createCliActionExecutorFromCredentials({ credentials: { ...fixture.ann, credentialProvenance: 'api_token' } });
            expect(await unadmitted.execute('daemon.filesystem.copy', { kind: 'target_copy',
                source: { serverId: fixture.profileId, machineId: 'holder', rootPath: sourceRoot, path: archivePath },
                destination: { serverId: fixture.profileId, machineId: fixture.job.machineId, rootPath: receivingArchiveRoot, path: receivingPath },
                overwrite: false, recursive: false }, { surface: 'cli' })).toMatchObject({ ok: false, errorCode: 'filesystem_transfer_custody_required' });

            expect(accepted).toEqual([expect.objectContaining({ status: 'accepted', entryTree: expect.any(Object), prepared: expect.any(Object) }),
                expect.objectContaining({ status: 'accepted', prepared: expect.objectContaining({ manifest: expect.any(Object) }) })]);
            expect(phases).toContain('action.operations.get');
            expect(await Promise.all(terminalReads.map(read => read()))).toEqual(expect.arrayContaining([
                expect.objectContaining({ operation: expect.objectContaining({ actionId: 'daemon.filesystem.download', state: 'succeeded' }) }),
                expect.objectContaining({ operation: expect.objectContaining({ actionId: 'daemon.filesystem.copy', state: 'succeeded' }) })]));
            expect(boundaryErrors).toEqual([]);
            const remove = filesystem.rm;
            let failedCleanupDirectory: string | undefined;
            const scratchRemove = vi.spyOn(filesystem, 'rm').mockImplementation(async (path, options) => {
                if (!failedCleanupDirectory && typeof path === 'string' && basename(path).startsWith('filesystem-copy-destination-')) {
                    failedCleanupDirectory = path;
                    throw Object.assign(new Error('Receiver scratch directory could not be removed'), { code: 'EIO' });
                }
                await remove(path, options);
            });
            const cleanupWarnings = vi.spyOn(logger, 'warnLocalFile');
            try {
                expect(await copy('receiver-cleanup.tar')).toMatchObject({ ok: true, result: { status: 'completed' } });
                expect(await readFile(join(destinationRoot, 'receiver-cleanup.tar'))).toEqual(bytes);
                expect(cleanupWarnings).toHaveBeenCalledWith(expect.any(String),
                    expect.objectContaining({ phase: 'daemon.filesystem.copy.cleanup.destination_scratch', errorCode: 'EIO' }));
            } finally {
                scratchRemove.mockRestore();
                if (failedCleanupDirectory) await Promise.all([
                    remove(failedCleanupDirectory, { recursive: true, force: true }),
                    remove(`${failedCleanupDirectory}.owner.json`, { force: true }),
                ]);
            }
            refuseSource = true;
            shutdownEndpoint.mockImplementationOnce(async () => {
                await closeAllArchiveTunnels();
                throw Object.assign(new Error('Native endpoint shutdown was not acknowledged'), { code: 'EIO' });
            });
            let sourceFailure: unknown;
            try { await hostCopy(archiveCopyRequest); } catch (error) { sourceFailure = error; }
            expect(projectDeploymentReceiptFailure(projectDeploymentFailure('filesystem_transfer_custody_required', sourceFailure),
                'activate')).toMatchObject({ code: 'filesystem_transfer_custody_required', failureCause: sourceFailureCause });
            expect(cleanupWarnings).toHaveBeenCalledWith(expect.any(String),
                expect.objectContaining({ phase: 'daemon.filesystem.copy.cleanup.source_transport', errorCode: 'EIO' }));
            cleanupWarnings.mockRestore();
            refuseSource = false;
            const phasesBeforeWrongOrigin = phases.length;
            expectedSignedOrigin = { ...archiveOrigin, holderInstallationId: 'replaced-holder-installation' };
            expect(await copy('wrong-origin.tar', expectedSignedOrigin)).toMatchObject({ ok: false, errorCode: 'machine_target_not_current' });
            expect(phases).toHaveLength(phasesBeforeWrongOrigin);
            await expect(readFile(join(destinationRoot, 'wrong-origin.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            expectedSignedOrigin = archiveOrigin;
            const carrierCode = 'machine_carrier_unavailable';
            const carrierCause = { errorClass: 'Error', errorCode: carrierCode, httpStatus: null } as const;
            const unreachable = () => new IrohNativeOperationError('transport-unreachable', 'Private native detail',
                { nativeReason: 'relay_disabled' });
            const expectCarrierFailure = (result: Awaited<ReturnType<typeof copy>>, expected: Record<string, unknown>) => {
                expect.soft(result).toMatchObject({ ok: false, errorCode: carrierCode });
                const parsed = ActionFailureCauseV1Schema.safeParse(result.ok ? undefined : result.failureCause);
                expect.soft(parsed.success && parsed.data).toEqual({ ...carrierCause, ...expected });
            };
            startEndpoint.mockRejectedValueOnce(new IrohNativeOperationError('invalid-request', 'Private startup detail'));
            expectCarrierFailure(await copy('startup-failed.tar'), { phase: 'daemon.filesystem.copy.source.iroh.runtime_start',
                nativeErrorReason: 'startup_failed', nativeErrorCode: 'invalid-request' });
            await expect(readFile(join(destinationRoot, 'startup-failed.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            const sourceDialCause = { phase: 'daemon.filesystem.copy.source.iroh.tunnel_open',
                nativeErrorCode: 'transport-unreachable', nativeErrorReason: 'relay_disabled' };
            nativeBoundary.dial.mockRejectedValueOnce(unreachable());
            expectCarrierFailure(await copy('unreachable.tar'), sourceDialCause);
            await expect(readFile(join(destinationRoot, 'unreachable.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            nativeBoundary.dial.mockImplementationOnce(dialArchiveTunnel)
                .mockRejectedValueOnce(new IrohNativeOperationError('transport-timeout', 'Private native detail',
                    { nativeReason: 'relay_disabled' }));
            expectCarrierFailure(await copy('destination-unreachable.tar'), {
                ...sourceDialCause, phase: 'daemon.filesystem.copy.destination.iroh.tunnel_open', nativeErrorCode: 'transport-timeout' });
            await expect(readFile(join(destinationRoot, 'destination-unreachable.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            nativeBoundary.dial.mockRejectedValueOnce(unreachable());
            const archiveCarrierFailure = projectDeploymentException(await hostCopy(archiveCopyRequest).catch(error => error));
            const archiveReceiptFailure = projectDeploymentReceiptFailure(archiveCarrierFailure, 'restore');
            expect.soft(archiveReceiptFailure.code).toBe(carrierCode);
            expect.soft(archiveReceiptFailure.failureCause).toEqual({ ...carrierCause, ...sourceDialCause });
            nativeBoundary.dial.mockRejectedValueOnce(new IrohNativeOperationError('endpoint-identity-mismatch', 'Wrong authenticated native endpoint'));
            expect(await copy('identity-mismatch.tar')).toMatchObject({ ok: false, errorCode: 'identity_mismatch' });
            await expect(readFile(join(destinationRoot, 'identity-mismatch.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            const cancellation = new AbortController();
            nativeBoundary.dial.mockImplementationOnce(async () => {
                cancellation.abort();
                throw new IrohNativeOperationError('transport-unavailable', 'Dial stopped after caller cancellation');
            });
            const cancelled = await copy('cancelled.tar', archiveOrigin, cancellation.signal);
            expect(cancelled).toMatchObject({ ok: false, details: { status: 'cancelled' } });
            expect(cancelled).not.toMatchObject({ errorCode: 'machine_carrier_unavailable' });
            await expect(readFile(join(destinationRoot, 'cancelled.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            // Admission refusals keep the owning typed cause and recovery; a stop stays a cancellation.
            const childCopy = (name: string, assertCurrent: () => Promise<void>, signal = context.signal) => executor.executeDeploymentChildFilesystemAction({
                actionId: 'daemon.filesystem.copy', input: { kind: 'target_copy',
                    source: { serverId: fixture.profileId, machineId: 'holder', rootPath: sourceRoot, path: 'image.tar' },
                    destination: { serverId: fixture.profileId, machineId: fixture.job.machineId, rootPath: destinationRoot, path: name },
                    overwrite: false, recursive: false }, context: { ...context, signal }, receiver, archiveOrigin, assertCurrent });
            const contentFailure = deploymentArtifactReadFailureV1('body');
            expect(await childCopy('content.tar', async () => refuseDeploymentArtifactRead(contentFailure))).toMatchObject({
                ok: false, errorCode: 'deployment_content_unavailable', failureCause: contentFailure.failureCause,
                details: projectDeploymentFailureRecoveryV1({}, contentFailure.error) });
            const stoppedChild = new AbortController();
            stoppedChild.abort();
            expect(await childCopy('stopped.tar', async () => {}, stoppedChild.signal))
                .toMatchObject({ ok: false, errorCode: 'cancelled' });
            const grantsBeforeWithdrawal = grantActors.length;
            current = false;
            fixture.setCurrent(false);
            expect(await copy('withdrawn.tar')).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
            await expect(readFile(join(destinationRoot, 'withdrawn.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
            const readsBeforeCancellation = machineReads.length;
            const stopped = new AbortController();
            stopped.abort();
            await expect(client.openMachineTunnel({ targetMachineId: 'holder', serverId: fixture.profileId, signal: stopped.signal }))
                .rejects.toMatchObject({ name: 'AbortError' });
            expect(machineReads).toHaveLength(readsBeforeCancellation);
            expect(grantActors).toHaveLength(grantsBeforeWithdrawal);
        } finally { await client?.close(); await closeAllArchiveTunnels(); await lifecycle.stop(); await prepared?.dispose(); await channel.close();
            await rm(directory, { recursive: true, force: true }); }
    });
});
