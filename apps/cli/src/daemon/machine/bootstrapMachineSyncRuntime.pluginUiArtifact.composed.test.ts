import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import fs from 'fs/promises';
import { Server } from 'node:net';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { openZipEntriesV1 } from '@happier-dev/protocol/archives/zipEntriesV1';
import { DaemonPluginUiArtifactBytesReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui/uiArtifactsManifest';
import { PreparedTransferRpcResponseV1Schema } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { TransferChunkEnvelopeSchema } from '@happier-dev/protocol/machines/transfer/transferStream';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createFiniteTransferRecipient, openFiniteTransfer } from '@happier-dev/transfers/node';

import type { ApiMachineClient } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { registerMachineRpcHandlers } from '@/api/machine/rpcHandlers';
import { configuration } from '@/configuration';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { requestDirectPeerTransferToFile } from '@/machines/transfer/directPeerTransport';
import { bindTransferEnvelope } from '@happier-dev/transfers';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { resolveDirectPeerTransferChunkBytes } from '@/machines/transfer/transferRuntimeConfig';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH } from '@/plugins/install/ui/generatedArtifacts';
import { createRegistryHostV1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { computeGitBlobShaV1, computeGitTreeShaV1 } from '@happier-dev/protocol/registries/registryGitTreeV1';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/merged';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { DirectTransferExportPrepareRequest } from '@/api/machine/rpcHandlers.directTransferExports';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { reserveEphemeralPort } from '@/testkit/http/portUtils';
import { createActiveDaemonComposerMediaStageStore } from '@/transfers/staging/composerMediaStageStore';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from '@/daemon/serverWork';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from './bootstrapMachineSyncRuntime';

const fileOpens = vi.hoisted(() => vi.fn());
const skillPayloadPaths = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, async writeFile(...args: Parameters<typeof actual.writeFile>) {
        const [file, body] = args;
        await actual.writeFile(...args);
        if (typeof file === 'string' && typeof body === 'string'
            && (basename(file) === 'skill.json' || body.startsWith('[{"path":"SKILL.md"'))) skillPayloadPaths.push(file);
    }, open: async (...args: Parameters<typeof actual.open>) => {
        const handle = await actual.open(...args);
        fileOpens(args[0]);
        return handle;
    } };
});

describe('production Machine Plugin UI Artifact export composition', () => {
    it('registers the digest reader and serves a cold multi-megabyte Artifact through the incumbent bounded Home phases', async () => {
        const bytes = new Uint8Array(4 * 1024 * 1024).fill(97);
        const relativePath = 'hosted-web/panel/index.html';
        const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'panel', tier: 'hostedWeb', entry: relativePath,
            digest, files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.length }],
            builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '1.0.0' });
        const author = definePlugin({ id: 'artifact.transfer', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
            ui: { renderers: [{ id: 'panel', kind: 'hostedWeb', source: { kind: 'artifact', artifact: 'panel' } }] } });
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
            controller: pluginReloadController, coldStart: true,
            resolveContributes: async happyHomeDir => await resolveMergedContributionRegistry({
                happyHomeDir, pluginIds: ['artifact.transfer', 'happier.agent.claude'],
            }),
            plugins: [{ manifest: author.manifest,
                files: { 'daemon.mjs': 'export function activate() {}',
                    [`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/ui-artifacts.json`]: JSON.stringify({ version: 2, entries: [graph] }),
                    [`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${relativePath}`]: bytes } }] });
        const lifecycle = createDirectTransferServerLifecycle({ bindPort: await reserveEphemeralPort(), listenerClasses: [] });
        const manager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {},
            authorizeRequest: async () => ({ ok: true }) });
        const payloadWrites = vi.spyOn(fs, 'writeFile');
        let registration: ReturnType<typeof registerMachineRpcHandlers> | undefined;
        let prepare: NonNullable<Parameters<typeof registerMachineRpcHandlers>[0]['handlers']['directTransferExport']>['prepareExportSession'] | undefined;
        // The Machine client owns this admission and hands it to the handlers; the substitute below does the same.
        const filesystemEffectAdmission = createFilesystemEffectAdmission({
            resolveHomeServerIdentityId: async () => 'artifact-home',
            resolveHostIdentity: async () => ({ machineId: 'artifact-machine', installationId: 'installation', custodianAccountId: 'owner' }),
        });
        // Only the physical Machine socket/subscription boundary is substituted.
        // Bootstrap constructs the export handler, and the real registration,
        // source admission, prepared HTTP handler and encryption stay composed.
        const transport = { ...createApiMachineTransportFixture(), connect() {},
            updateDaemonState: async () => {}, updateMachineMetadata: async () => {},
            emitExternalSessionTranscriptUpdate() {},
            setRPCHandlers: ((handlers, deps) => {
                prepare = handlers.directTransferExport?.prepareExportSession;
                registration = registerMachineRpcHandlers({ rpcHandlerManager: manager, handlers, deps: { ...deps, filesystemEffectAdmission } });
                return registration;
            }) satisfies ApiMachineClient['setRPCHandlers'],
        };
        let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
        const version = '1'.repeat(40);
        const source = { id: 'skill-repository', title: 'Skills', format: 'git', kinds: ['skill'],
            url: 'https://github.com/example/skills', enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
        } satisfies RegistrySourceDescriptorV1;
        const skillBody = '---\nname: fixture\n---\nSkill body';
        const skillBytes = new TextEncoder().encode(skillBody);
        const tree = computeGitTreeShaV1([{ path: 'SKILL.md', unixMode: 0o644, bytes: skillBytes }]);
        const host = createRegistryHostV1({ host: 'node', readSources: async () => [source], http: {
            getJson: async () => ({ ok: true, fetchedAt: 1, value: { sha: tree, tree: [{ path: 'SKILL.md', mode: '100644',
                type: 'blob', sha: computeGitBlobShaV1(skillBytes), size: skillBytes.length }] } }),
            getText: async () => ({ ok: true, fetchedAt: 1, value: skillBody }),
            getBytes: async () => ({ ok: true, fetchedAt: 1, value: skillBytes }),
        } });
        try {
            runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId: 'artifact-machine',
                machine: { id: 'artifact-machine', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
                preferredHost: 'localhost', happyHomeDir: configuration.happyHomeDir, happyLibDir: configuration.happyHomeDir,
                filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                createConnectedApiMachine: () => transport as unknown as ApiMachineClient,
                attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
                startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
                spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
                stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
                loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown() {},
                directPeerServerLifecycle: lifecycle, directTransferRegistryHost: host,
                connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
                daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'artifact-machine', serverIdentityId: 'artifact-home' }),
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {} }) }),
            });
            const home = join(configuration.happyHomeDir, 'skill-home');
            const skill = join(home, '.claude', 'skills', 'fixture');
            await fs.mkdir(skill, { recursive: true });
            await fs.writeFile(join(skill, 'SKILL.md'), skillBody);
            const requests: DirectTransferExportPrepareRequest[] = [
                { t: 'prompt_asset_download_v1', path: skill },
                { t: 'prompt_registry_download_v1', kind: 'skill', sourceId: source.id, itemId: '', version },
            ];
            const prepareSkill = (request: DirectTransferExportPrepareRequest) => {
                if (!prepare) throw new Error('Missing production export registration');
                return runAddedHostedSession({ environment: { NODE_ENV: 'test', HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude') },
                    workingDirectory: home, end() {} }, () => prepare!(request));
            };
            const refused = Object.assign(new Error('Listener address already in use'), { code: 'EADDRINUSE' });
            const nativeBind = vi.spyOn(Server.prototype, 'listen');
            try {
                for (const [index, skillRequest] of requests.entries()) {
                    nativeBind.mockImplementationOnce(function (this: Server) { throw refused; });
                    await expect(prepareSkill(skillRequest)).rejects.toBe(refused);
                    expect(skillPayloadPaths).toHaveLength(index + 1);
                    await expect.soft(fs.access(skillPayloadPaths[index]!), skillRequest.t).rejects.toMatchObject({ code: 'ENOENT' });
                    expect(lifecycle.getState().publishedTransferCount).toBe(0);
                }
            } finally { nativeBind.mockRestore(); }
            const request = { t: 'plugin_ui_artifact_download_v1', request: {
                artifactFamily: 'hostedWeb', machineId: 'artifact-machine', cacheIdentity: { artifactDigest: digest },
            } };
            const zipRequest = { ...request, format: 'zip' };
            const cancellation = new AbortController();
            const originalListen = Server.prototype.listen;
            const nativeListener = vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server, ...args: unknown[]) {
                const listening = Reflect.apply(originalListen, this, args) as Server;
                // The actual OS listener starts only after publication's
                // pre-check, reproducing cancellation across its awaited start.
                cancellation.abort();
                return listening;
            });
            try {
                expect(await manager.invokeLocal(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
                    zipRequest, { signal: cancellation.signal })).toMatchObject({ success: false });
                expect(nativeListener).toHaveBeenCalled();
                expect(lifecycle.getState().publishedTransferCount).toBe(0);
            } finally { nativeListener.mockRestore(); }
            const downloadArtifact = async (artifactRequest: unknown, name: string) => {
                const raw = await manager.invokeLocal(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE, artifactRequest);
                expect(raw, JSON.stringify(raw)).toMatchObject({ success: true, name });
                if (!raw || typeof raw !== 'object' || !('transferId' in raw) || typeof raw.transferId !== 'string'
                    || !('endpointCandidates' in raw) || !Array.isArray(raw.endpointCandidates)) throw new Error('Missing prepared Artifact');
                const prepared = raw as { transferId: string; endpointCandidates: Array<{ url: string; authorizationToken: string }> };
                const candidate = prepared.endpointCandidates[0]!;
                const recipient = await createFiniteTransferRecipient();
                // Home adds the caller's admission to the Machine call; without it the prepared transfer refuses.
                const rpcContext = { callerAuthority: 'present_user' as const, verifyMachineAdmissionCurrent: async () => true,
                    machineAdmission: { machineId: 'artifact-machine', installationId: 'installation', custodianAccountId: 'owner',
                        actorAccountId: 'owner', role: 'manage' as const, encryptionMode: 'plain' as const } };
                const basePath = new URL(candidate.url).pathname;
                const call = async (method: string, suffix: string, httpMethod: 'GET' | 'POST', body?: unknown) => {
                    const result = PreparedTransferRpcResponseV1Schema.parse(await manager.invokeLocal(method, {
                        t: 'prepared_machine_transfer_v1', path: `${basePath}/${suffix}`, httpMethod,
                        authorizationToken: candidate.authorizationToken, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64,
                        ...(body === undefined ? {} : { body }),
                    }, { rpcContext }));
                    expect(result.status).toBe(200);
                    return result;
                };
                const opened = JSON.parse((await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, 'open', 'POST')).body) as Parameters<typeof openFiniteTransfer>[0]['manifest'];
                const receiver = await openFiniteTransfer({ recipient, manifest: opened, context: { homeId: 'artifact-home', accountId: 'owner',
                    transferId: prepared.transferId, grantId: prepared.transferId, direction: 'download' } });
                const chunks: Buffer[] = [];
                for (let sequence = 0; sequence < opened.totalChunks; sequence += 1) {
                    const result = await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, `chunks/${sequence}`, 'GET');
                    expect(Buffer.byteLength(result.body)).toBeLessThan(1024 * 1024);
                    const chunk = TransferChunkEnvelopeSchema.parse(JSON.parse(result.body));
                    if (chunk.kind !== 'chunk') throw new Error('Missing Artifact chunk');
                    const plaintext = Buffer.from(await receiver.openChunk(sequence, chunk.payloadBase64));
                    expect(plaintext.length).toBeLessThanOrEqual(resolveDirectPeerTransferChunkBytes());
                    chunks.push(plaintext);
                }
                expect(await manager.invokeLocal(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
                    { transferId: prepared.transferId }, { rpcContext })).toEqual({ success: true });
                expect(lifecycle.getState().publishedTransferCount).toBe(0);
                const payload = Buffer.concat(chunks);
                expect(opened.sizeBytes).toBe(payload.byteLength);
                return { payload, prepared, rpcContext };
            };
            const compressed = await downloadArtifact(zipRequest, 'plugin-ui-artifact.zip');
            expect(compressed.payload.byteLength).toBeLessThan(16 * 1024);
            const archive = await openZipEntriesV1(compressed.payload);
            try {
                expect(archive.entries.map(entry => entry.path)).toEqual([relativePath]);
                expect(Buffer.compare(Buffer.from(await archive.read(relativePath)), Buffer.from(bytes))).toBe(0);
            } finally { await archive.close(); }
            const { prepared, rpcContext, payload: legacy } = await downloadArtifact(request, 'plugin-ui-artifact.json');
            expect(legacy.byteLength).toBeGreaterThan(5_000_000);
            const payload = DaemonPluginUiArtifactBytesReadResponseSchema.parse(JSON.parse(legacy.toString('utf8')));
            expect(payload).toMatchObject({ ok: true, artifactFamily: 'hostedWeb', artifact: { digest } });
            if (!payload.ok) throw new Error('Artifact unavailable');
            expect(Buffer.compare(Buffer.from(payload.files[0]!.bytesBase64, 'base64'), Buffer.from(bytes))).toBe(0);
            expect(payloadWrites.mock.calls.some(([file]) => typeof file === 'string' && file.endsWith('plugin-ui-artifact.zip'))).toBe(true);
            await vi.waitFor(async () => {
                for (const [file] of payloadWrites.mock.calls) {
                    if (typeof file === 'string' && /plugin-ui-artifact\.(json|zip)$/.test(file)) {
                        await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' });
                    }
                }
            });
            for (const skillRequest of requests) {
                const retry = await prepareSkill(skillRequest);
                const file = skillPayloadPaths.at(-1)!;
                await expect(fs.access(file)).resolves.toBeUndefined();
                expect(lifecycle.clearPublishedTransfer(retry.transferId)).toBe(true);
                await vi.waitFor(async () => await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' }));
            }
            // The same prepared export previews a file staged for a message.
            vi.stubEnv('HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_CHUNK_BYTES', '32');
            const chunkBytes = resolveDirectPeerTransferChunkBytes();
            const staged = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlW6UYAAAAASUVORK5CYII=', 'base64');
            const stagedPath = join(configuration.happyHomeDir, 'incoming.png');
            await fs.writeFile(stagedPath, staged);
            const executionTarget = { serverId: configuration.activeServerId, machineId: 'artifact-machine' };
            const stageStore = createActiveDaemonComposerMediaStageStore(executionTarget);
            const stage = await stageStore.finalizeUpload({
                tempPath: stagedPath, sizeBytes: staged.byteLength, sha256: createHash('sha256').update(staged).digest('hex'),
                executionTarget, owner: { pluginId: 'com.example.media', localId: 'composer' },
                mediaKind: 'image', mimeType: 'image/png', name: 'camera.png' });
            if (!stage.success) throw new Error(stage.error);
            const stagedSource = await stageStore.inspectForFinalization({
                handle: stage.handle, executionTarget, owner: stage.handle.owner,
            });
            if (stagedSource.status !== 'ready') throw new Error('Missing staged Composer attachment');
            for (const { offset, maxBytes } of [{ offset: 0, maxBytes: 5 }, { offset: 19, maxBytes: chunkBytes + 5 }]) {
                fileOpens.mockClear();
                const inspection = await manager.invokeLocal(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE, {
                    t: 'composer_media_stage_inspect_v1', handle: stage.handle, offset, maxBytes,
                });
                expect(inspection).toMatchObject({ success: true, name: stage.handle.name, sizeBytes: maxBytes });
                const preview = inspection as typeof prepared & { expiresAt: number };
                const admission = { homeId: 'artifact-home', accountId: 'owner', grantId: preview.transferId };
                const carrier = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(
                    admission.grantId, new AbortController().signal, admission));
                try {
                    const envelope = bindTransferEnvelope(admission);
                    if (envelope.format === 'unavailable') throw new Error('Expected admitted Composer preview');
                    const destinationPath = join(configuration.happyHomeDir, 'preview.png');
                    const receipt = await requestDirectPeerTransferToFile({
                        transferId: preview.transferId, envelope, destinationPath,
                        endpointCandidates: [{ kind: 'http',
                            url: 'http://127.0.0.1:' + carrier.localPort + new URL(preview.endpointCandidates[0]!.url).pathname,
                            authorizationToken: preview.endpointCandidates[0]!.authorizationToken,
                            expiresAt: preview.expiresAt }],
                    });
                    const expected = staged.subarray(offset, offset + maxBytes);
                    expect(await fs.readFile(destinationPath)).toEqual(expected);
                    expect(receipt.manifestHash).toBe(`sha256:${createHash('sha256').update(expected).digest('hex')}`);
                    expect(fileOpens.mock.calls.filter(([path]) => path === stagedSource.filePath)).toHaveLength(1);
                    expect(await manager.invokeLocal(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
                        { transferId: preview.transferId }, { rpcContext })).toEqual({ success: true });
                } finally { await carrier.close(); }
            }
            expect(fixture.registry.activatedPluginIds.has(author.manifest.id)).toBe(false);
            expect(await manager.invokeLocal(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
                { ...request, request: { ...request.request, path: '/outside/artifact' } })).toMatchObject({ success: false });
        } finally {
            if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
            await registration?.dispose(); await lifecycle.stop(); await fixture.dispose();
            for (const file of skillPayloadPaths.splice(0)) {
                await fs.rm(file, { force: true });
                if (basename(file) === 'skill.json') await fs.rm(dirname(file), { recursive: true, force: true });
            }
            payloadWrites.mockRestore();
            vi.unstubAllEnvs();
        }
    });
});
