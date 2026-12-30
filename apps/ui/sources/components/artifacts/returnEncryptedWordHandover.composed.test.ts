import { expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { AttachOpenableContentToSessionResultV1Schema } from '@happier-dev/protocol/plugins/openableContent';
import { PluginUiHostApiRequestEnvelopeV1Schema, type PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';

import { readPluginSurfaceHostApiErrorPayload } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineReadBatchResponseFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

it('returns a Word edit from a requester-owned encrypted Session on a colleague’s computer to the original encrypted Artifact', async ({ onTestFinished }) => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://encrypted-word-return.test/' });
    const network = await installSessionOpsNetworkBoundary();
    onTestFinished(async () => { await network.dispose(); browser.restore(); });
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const previous = storage.getState();
    const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    onTestFinished(async () => { await disconnectActiveServerConnection(); storage.setState(previous, true); });
    const requester = 'word-requester';
    const custodian = 'word-colleague';
    const machineId = 'colleague-computer';
    const sessionId = 'approved-session';
    const artifactId = '4c294370-7575-4e56-9220-ea2c06025f32';
    const revision = '2';
    const sessionTitle = 'Letter review';
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const before = new TextEncoder().encode('private original Word bytes');
    const after = new TextEncoder().encode('private edited Word bytes');
    const beforeSha256 = hashArtifactBinaryContent(before);
    const afterSha256 = hashArtifactBinaryContent(after);

    const secret = new Uint8Array(32).fill(27);
    const account = await Encryption.create(secret);
    const credentials = { token: createAccountTokenForTests(requester, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const homeId = 'srv_word_return';
    const home = await network.addHome('https://encrypted-word-return.test', requester, { encryptionMode: 'e2ee', credentials, serverIdentityId: homeId });
    const sealCurrentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: requester, homeId, secret });
    const sessionKey = new Uint8Array(32).fill(17);
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self',
        dataKey: sessionKey, contentRoot: deriveAccountContentRootV2(secret), randomBytes: length => new Uint8Array(length).fill(3) }), 'base64');
    await account.initializeSessions(new Map([[sessionId, sessionKey]]));
    const daemon = account.getSessionEncryption(sessionId);
    if (!daemon) throw new Error('Expected the opened Session cipher');
    const metadata = await daemon.encryptRaw({ path: '/repo', host: 'devbox', machineId, workspaceId: 'letter-workspace', name: sessionTitle });
    const session = { id: sessionId, createdAt: 1, updatedAt: 2, seq: 0, active: true, activeAt: 2,
        ownerAccountId: requester, encryptionMode: 'e2ee', dataEncryptionKey, metadataVersion: 1, metadata,
        agentStateVersion: 0, agentState: null, share: null };

    const artifactKey = new Uint8Array(32).fill(36);
    const cipher = new ArtifactEncryption(artifactKey);
    const reference = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', sha256: beforeSha256, sizeBytes: before.byteLength, mime };
    const beforeCiphertext = await cipher.encryptBytes(before);
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => requester, encryptionMode: 'e2ee' });
    artifacts.replaceStoredRow({ id: artifactId, ownerAccountId: requester, access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: encodeBase64(await account.encryptEncryptionKey(artifactKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
        header: await cipher.encryptHeader({ title: 'Letter', kind: 'file' }),
        body: await cipher.encryptBody({ body: reference }),
        headerVersion: 3, bodyVersion: 2, seq: 3, createdAt: 1, updatedAt: 3 });
    const machine = createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: custodian });
    let savedBlob: string | null = null;
    network.setHttpResponder(async (input, init) => {
        const { pathname: path, search } = new URL(String(input));
        if (path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
            return Response.json(sealCurrentness);
        }
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machineId ? machine : null);
        if (path === `/v2/sessions/${sessionId}`) return Response.json({ session });
        if (path === `/v1/artifacts/${artifactId}/blobs/${reference.blobId}`) {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
            return Response.json({ blobId: reference.blobId, content: { t: 'encrypted', c: beforeCiphertext } });
        }
        if (path !== ARTIFACT_UPLOAD_PATH_V1) return artifacts.handle(path + search, init);
        // Model the external Home upload endpoint, handing its real guarded row write to the shared store boundary.
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
        const body = init?.body;
        const wire = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer());
        const separator = wire.indexOf(10);
        const upload = decodeArtifactUploadMetadataV1(wire.subarray(0, separator));
        expect(upload).toMatchObject({ kind: 'update', t: 'encrypted', artifactId, expectedHeaderVersion: 3, expectedBodyVersion: 2 });
        if (upload.kind !== 'update') throw new Error('Expected a guarded Artifact replacement');
        const response = await artifacts.handle(`/v1/artifacts/${artifactId}`, {
            ...init, method: 'POST', body: JSON.stringify({ ...upload, kind: upload.artifactKind }),
        });
        expect(response?.ok).toBe(true);
        savedBlob = encodeBase64(wire.subarray(separator + 1), 'base64');
        return response;
    });
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    await setActiveServerId(home.id);
    await restoreConnectionToActiveServer(credentials);
    const { sync } = await import('@/sync/sync');
    await sync.awaitBootstrapForegroundAcquisition();
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = getActiveServerAccountScope();
    expect(scope?.accountId).toBe(requester);
    if (!scope) throw new Error('Expected the requester’s applied Account scope');
    const { getAttachmentDraftsSnapshotForKey, loadAttachmentDraftsForKey, retainAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
    const { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
    const draftKey = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({ ...scope, sessionId }));
    onTestFinished(retainAttachmentDraftsForKey(draftKey));
    await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId: scope.serverId, hydrateMessages: false });
    expect(storage.getState().sessions[sessionId]?.metadata).toMatchObject({ machineId, name: sessionTitle });
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
        workspaceRefs: [{ id: 'letter-workspace', projectKey: 'letter-project', serverId: scope.serverId, machineId, rootPath: '/repo', createdAtMs: 0 }],
        relationships: [], organizations: [], revisionsByPhysicalKey: {} });

    // The test replaces the remote daemon transport, using the Session's real encryption at that boundary.
    const content = { mode: 'e2ee' as const, cipher: daemon };
    const attachmentHandle = { v: 1, id: '2c792fde-08bf-44ab-ad81-ac4f3d9b40f7', sessionId } as const;
    const path = '.happier/attachments/Letter.docx';
    let fileBytes: Uint8Array = new Uint8Array();
    network.setRpcAckResponder(async request => {
        expect(request.token).toBe(credentials.token);
        expect(request.targetId).toBe(sessionId);
        expect(typeof request.payload).toBe('string');
        const { params, callId } = await socketRpcCodec.decodeRequestParams(content, request.payload, `${sessionId}:${request.method}`);
        let result;
        switch (request.method) {
            case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT:
                expect(params).toMatchObject({ sessionId, uploadLocation: 'workspace', fileName: 'Letter.docx', sizeBytes: before.byteLength });
                result = { success: true, uploadId: 'word-upload', chunkSizeBytes: 1024 };
                break;
            case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK:
                expect(params).toMatchObject({ uploadId: 'word-upload', index: 0, contentBase64: encodeBase64(before, 'base64') });
                if (!params || typeof params !== 'object' || !('contentBase64' in params)
                    || typeof params.contentBase64 !== 'string') throw new Error('Expected the transferred document');
                fileBytes = decodeBase64(params.contentBase64);
                result = { success: true };
                break;
            case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE:
                expect(params).toEqual({ uploadId: 'word-upload' });
                result = { success: true, path, sizeBytes: fileBytes.byteLength, sha256: hashArtifactBinaryContent(fileBytes), attachmentHandle };
                break;
            default:
                throw new Error(`Unexpected Word transfer ${request.method}`);
        }
        const response = await socketRpcCodec.encodeResponse(content, result, callId);
        expect(typeof response).toBe('string');
        return { ok: true, result: response };
    });

    const { createAttachOpenableContentToSessionHandler } = await import('@/components/plugins/surfaces/attachOpenableContentToSession');
    const { createArtifactOpenableContentBinding } = await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const { readArtifactBinaryForAccount } = await import('@/sync/ops/actions/actionAccountContext');
    const binding = createArtifactOpenableContentBinding({ artifactId, bodyVersion: 2, name: 'Letter.docx', reference,
        readBytes: (id, blob, signal) => readArtifactBinaryForAccount(scope, id, blob, signal) });
    const attach = createAttachOpenableContentToSessionHandler({ scope,
        binding,
        confirmCopy: async target => {
            expect(target).toMatchObject({ sessionId, machineId, sessionTitle });
            expect(network.requests).toHaveLength(0);
            return true;
        },
    });
    const attached = AttachOpenableContentToSessionResultV1Schema.parse(await attach(PluginUiHostApiRequestEnvelopeV1Schema.parse({
        version: 1, requestId: 'encrypted-word-send', method: 'attachOpenableContentToSession',
        surface: { pluginId: 'happier.document-previews', contributionId: 'office-docx-kept', surfaceId: 'word-letter',
            placement: 'appSurface', platform: 'web', channel: 'internal' },
        payload: { ref: binding.ref, sessionId, name: 'Letter.docx', sha256: beforeSha256, expectedRevision: `artifact:${revision}:${beforeSha256}` },
    })));
    if (attached.status !== 'attached') {
        // If the local browser port refused, reveal the original fixture failure to the test runner.
        await loadAttachmentDraftsForKey(draftKey);
        const endpoints = network.httpRequests.map(({ method, url }) => `${method} ${new URL(url).pathname}`);
        const transferMethods = network.requests.map(request => request.method);
        throw new Error(`The handover returned ${JSON.stringify(attached)}, with transfer calls ${transferMethods.join(', ')} and Home endpoints ${[...new Set(endpoints)].join(', ')}`);
    }
    expect(attached).toEqual({ status: 'attached', workspaceId: 'letter-workspace', machineId, path, sha256: beforeSha256 });
    expect(fileBytes).toEqual(before);
    expect(getAttachmentDraftsSnapshotForKey(draftKey)).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: 'uploaded', attachmentHandle }),
    ]));
    // Handing the copy over leaves the letter as it was, so the page that is open on it stays open.
    expect(artifacts.read(artifactId)).toMatchObject({ headerVersion: 3, bodyVersion: 2 });

    // The colleague's computer edits the ordinary upload, and its review names the letter the copy was made from.
    fileBytes = after;
    const changeId = 'a1b2c3d4-1234-4321-8765-123456789abc';
    const file = { workspaceId: 'letter-workspace', machineId, path };
    // The copy was corrected before: this change starts from that correction, not from the letter.
    const correctedSha256 = 'c'.repeat(64);
    const reviewOf = (keptFrom: { artifactId: string; revision: string }, state: 'prepared' | 'changed') => ({ kind: 'review', state, change: { changeId,
        source: { kind: 'workspaceFile', ...file, keptFrom: { ...keptFrom, sha256: beforeSha256 } }, before: { sha256: correctedSha256 }, after: { sha256: afterSha256 },
        changes: [], consequences: [], notices: [] } });
    const copy: PluginSurfaceOpenableContentBinding = {
        ref: { kind: 'workspaceFile', handle: 'opened_copy' },
        stat: async () => ({ status: 'ready', mimeType: mime, contentClass: 'binary', sizeBytes: fileBytes.byteLength, revision: 'copy-2' }),
        read: async () => ({ status: 'ready', revision: 'copy-2', content: { kind: 'base64', base64: encodeBase64(fileBytes, 'base64') } }),
    };
    const { createWordCopyReturn } = await import('./wordCopyReturn');
    const { router } = await import('expo-router');
    const { artifactResourceRoute } = await import('@/utils/url/resourceRoute');
    const open = vi.spyOn(router, 'push');
    const request = (input: PluginUiJsonValueV1) => PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: 'copy', method: 'executeAction',
        surface: { pluginId: 'happier.document-previews', contributionId: 'office-docx', surfaceId: 'word-copy',
            placement: 'sessionPane', platform: 'web', channel: 'internal' }, payload: { action: 'office.edit', input } });
    const keep = request({ changeId, operation: { kind: 'keep' } });
    const settled = vi.fn(async () => ({ kind: 'kept' }));
    const openCopy = async (keptFrom: { artifactId: string; revision: string }, state: 'prepared' | 'changed' = 'prepared') => {
        const page = createWordCopyReturn({ file, content: copy, scope, isCurrent: () => true });
        const review = reviewOf(keptFrom, state);
        await expect(page(request({ source: { kind: 'workspaceFile', ...file } }), undefined, async () => review)).resolves.toEqual(review);
        return page;
    };
    // Looking at the change saves nothing, and an edition the copy wasn't made from is refused before anything is sent.
    const other = await openCopy({ artifactId, revision: '1' });
    expect(readPluginSurfaceHostApiErrorPayload(await other(keep, undefined, settled))).toMatchObject({ code: 'version_mismatch' });
    expect(settled).not.toHaveBeenCalled();
    expect(artifacts.read(artifactId)).toMatchObject({ headerVersion: 3, bodyVersion: 2 });
    expect(open).not.toHaveBeenCalled();

    // OK under "Somebody changed this file since" puts the note away and leaves the letter alone.
    await expect((await openCopy({ artifactId, revision }, 'changed'))(keep, undefined, settled)).resolves.toEqual({ kind: 'kept' });
    expect(settled).toHaveBeenCalledOnce();
    settled.mockClear();
    expect(artifacts.read(artifactId)).toMatchObject({ headerVersion: 3, bodyVersion: 2 });
    expect(open).not.toHaveBeenCalled();

    const page = await openCopy({ artifactId, revision });
    await expect(page(keep, undefined, settled)).resolves.toEqual({ kind: 'kept' });
    expect(settled).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(artifactResourceRoute({ kind: 'artifact', artifactId }, scope.serverId));
    const stored = artifacts.read(artifactId);
    expect(stored).toMatchObject({ bodyVersion: 3 });
    if (!stored || !stored.body) throw new Error('Expected the guarded Artifact replacement to be stored');
    await expect(cipher.decryptBody(stored.body)).resolves.toMatchObject({ body: { sha256: afterSha256, sizeBytes: after.byteLength, mime } });
    // Every reader of the letter gets its header: it says nothing about the Session, the computer or the change.
    await expect(cipher.decryptHeaderRaw(stored.header)).resolves.toEqual({ sealedFor: expect.anything(), title: 'Letter', kind: 'file' });
    // The answer got lost: pressing Keep again finds the letter saved and saves nothing twice.
    await expect((await openCopy({ artifactId, revision }))(keep, undefined, settled)).resolves.toEqual({ kind: 'kept' });
    expect(artifacts.read(artifactId)).toMatchObject({ bodyVersion: 3 });
    if (!savedBlob) throw new Error('Expected the returned bytes at the encrypted Home upload boundary');
    await expect(cipher.decryptBytes(savedBlob)).resolves.toEqual(after);
    expect(fileBytes).toEqual(after);
    expect(getAttachmentDraftsSnapshotForKey(draftKey)).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: 'uploaded', attachmentHandle }),
    ]));

    const wireCalls = network.socketBoundaries.flatMap(boundary => boundary.socket.emitWithAck.mock.calls)
        .filter(([event]) => event === SOCKET_RPC_EVENTS.CALL);
    expect(wireCalls).toEqual(expect.arrayContaining([
        [SOCKET_RPC_EVENTS.CALL, expect.objectContaining({ method: `${sessionId}:${RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT}`,
            params: expect.any(String), transferRouting: expect.objectContaining({ sessionId, machineId }) })],
    ]));
});
