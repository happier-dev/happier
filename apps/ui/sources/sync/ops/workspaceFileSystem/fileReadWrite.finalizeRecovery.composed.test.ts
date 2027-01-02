import { readFile } from 'node:fs/promises';
import { openZipEntriesV1, writeZipEntriesV1 } from '@happier-dev/protocol/archives/zipEntriesV1';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { OpenableContentSaveResultV1Schema, type OpenableContentRefV1 } from '@happier-dev/protocol/plugins/openableContent';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createWorkspaceFileDownloadHarness } from '@/dev/testkit/harness/workspaceFileDownloadHarness';
import { Modal } from '@/modal';
import type { IModal } from '@/modal';
import { TransferFinalizeRecoveryModal } from '@/components/transfers/recovery/TransferFinalizeRecoveryModal';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { workspaceReadFile, workspaceWriteFile } from './fileReadWrite';

type ModalShowInput = Parameters<IModal['show']>[0];
let harness: Awaited<ReturnType<typeof createWorkspaceFileDownloadHarness>> | undefined;

function requireModalProps(input: ModalShowInput | undefined): NonNullable<ModalShowInput['props']> {
    if (!input?.props) throw new Error('Expected workspace finalize recovery modal props');
    return input.props;
}

afterEach(async () => {
    await harness?.reset();
    harness = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it('transfers all editor bytes above both the preview and inline limits', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const bytes = new TextEncoder().encode('abcdefghijklm\n');
    harness = await createWorkspaceFileDownloadHarness({ bytes, downloadChunkSizeBytes: 3 });

    await expect(workspaceReadFile(harness.scope, 'large.txt', { maxBytes: 10 })).resolves.toMatchObject({
        success: false, errorCode: 'file_too_large',
    });
    await expect(workspaceReadFile(harness.scope, 'large.txt', { wholeFile: true })).resolves.toMatchObject({
        success: true, content: Buffer.from(bytes).toString('base64'), sizeBytes: bytes.length,
    });
});

it('reuses the preview size observation and enforces the limit on the prepared file', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const bytes = new TextEncoder().encode('abcdefghijklm\n');
    harness = await createWorkspaceFileDownloadHarness({ bytes, downloadChunkSizeBytes: 3 });

    await expect(workspaceReadFile(harness.scope, 'large.txt', { maxBytes: 20, knownSizeBytes: bytes.length })).resolves.toMatchObject({
        success: true, content: Buffer.from(bytes).toString('base64'),
    });
    expect(harness.rpcRequests.filter(request => request.method === RPC_METHODS.STAT_FILE)).toHaveLength(0);

    await expect(workspaceReadFile(harness.scope, 'large.txt', { maxBytes: 10, knownSizeBytes: 8 })).resolves.toMatchObject({
        success: false,
    });
});

it('carries the managed checkout into both the full download and the guarded upload', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const bytes = new TextEncoder().encode('abcdefghijklm\n');
    harness = await createWorkspaceFileDownloadHarness({ bytes });
    const workspace: Extract<WorkspaceAddressV2, { kind: 'managed' }> = { v: 2, kind: 'managed', serverId: harness.scope.serverId,
        workspaceId: 'managed-project', managedId: 'guest', rootPath: '/guest',
        controller: { machineId: harness.scope.machineId, installationId: 'controller-installation' } };
    const target = { kind: 'managed', workspace } as const;

    await expect(workspaceReadFile(target, 'large.txt', { wholeFile: true })).resolves.toMatchObject({
        success: true, content: Buffer.from(bytes).toString('base64'),
    });
    expect(harness.rpcRequests).toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.download',
        payload: expect.objectContaining({ input: expect.objectContaining({ workspace, path: '/guest/large.txt' }) }) }));
    const expectedHash = 'a'.repeat(64);
    await expect(workspaceWriteFile(target, 'large.txt', 'edited in guest', expectedHash)).resolves.toMatchObject({ success: true });
    expect(harness.uploads[0]?.input).toMatchObject({ workspace, path: '/guest/large.txt', expectedHash });
});

describe('workspaceWriteFile finalize recovery composition', () => {
    it.each(['a'.repeat(64), null])('uploads a large guarded save with expectation %s intact', async expectedHash => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
        harness = await createWorkspaceFileDownloadHarness();
        expect(await workspaceWriteFile(harness.scope, 'large.txt', 'hello', expectedHash)).toMatchObject({ success: true });
        expect(harness.uploads[0]?.input).toMatchObject({ expectedHash, overwrite: expectedHash !== null });
        expect(harness.uploads[0]?.bytes).toEqual(new TextEncoder().encode('hello'));
    });

    it('uses the editor confirmation for a single prepared upload with the reviewed hash', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
        const boundary = harness = await createWorkspaceFileDownloadHarness();
        await boundary.homes.requireActionApproval(boundary.scope.serverId, 'daemon.filesystem.writeFile', 'ui');
        const expectedHash = 'a'.repeat(64);
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);

        await expect(workspaceWriteFile(boundary.scope, 'large.txt', 'reviewed upload', expectedHash, { confirmed: true }))
            .resolves.toMatchObject({ success: true });
        expect(confirm).not.toHaveBeenCalled();
        expect(boundary.uploads).toEqual([expect.objectContaining({
            input: expect.objectContaining({ expectedHash, overwrite: true }),
            bytes: new TextEncoder().encode('reviewed upload'),
            finalizeAttempts: 1,
        })]);
    });

    it('shows the Machine limit for an over-limit guarded save', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
        harness = await createWorkspaceFileDownloadHarness({ uploadMaxBytes: 16 });
        const response = await workspaceWriteFile(harness.scope, 'large.txt', 'x'.repeat(17), 'a'.repeat(64));
        const message = t('files.transfers.failureReasons.tooLargeWithLimit', { limit: '16\u00a0B' });
        expect(response).toMatchObject({ success: false, errorCode: 'request_too_large' });
        expect(resolveActionExecutionFailureMessage({ ...response, ok: false }, '')).toBe(message);
        expect(harness.uploads).toEqual([]);
    });

    it('calls a large save the person discarded failed, not a Machine that is away', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
        harness = await createWorkspaceFileDownloadHarness();
        harness.requireNextUploadFinalizeRecovery();
        const originalShow = Modal.show;
        const prompts: ModalShowInput[] = [];
        vi.spyOn(Modal, 'show').mockImplementation(config => {
            if (config.component !== TransferFinalizeRecoveryModal) return originalShow(config);
            prompts.push(config);
            return 'workspace-finalize-recovery';
        });
        const result = workspaceWriteFile(harness.scope, 'large.txt', 'hello');
        await vi.waitFor(() => expect(prompts).toHaveLength(1));
        requireModalProps(prompts[0]).onResolve('discard_staged');
        const response = await result;
        expect(response).toMatchObject({ success: false, kind: 'failed', error: t('transferRecovery.discarded') });
        // The editor's words for it are the cause itself, not a general failure.
        expect(resolveActionExecutionFailureMessage({ ...response, ok: false }, t('transferRecovery.discarded'))).toBe(t('transferRecovery.discarded'));
    });

    it('waits for explicit same-session retries and re-presents an indeterminate finalize until terminal success', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
        harness = await createWorkspaceFileDownloadHarness();
        harness.requireNextUploadFinalizeRecovery();
        const boundary = harness;
        const prompts: ModalShowInput[] = [];
        const originalShow = Modal.show;
        vi.spyOn(Modal, 'show').mockImplementation(config => {
            if (config.component !== TransferFinalizeRecoveryModal) return originalShow(config);
            prompts.push(config);
            return 'workspace-finalize-recovery';
        });

        const result = workspaceWriteFile(boundary.scope, 'large.txt', 'hello');
        const prepareRequests = () => boundary.rpcRequests.filter(request => request.method === 'daemon.filesystem.upload');
        const transferRequests = () => boundary.requests.filter(request => new URL(request.url).pathname.startsWith('/machine-transfers/direct/imports/'));
        const finalizeRequests = () => transferRequests().filter(request => request.url.endsWith('/finalize'));
        const chunkRequests = () => transferRequests().filter(request => request.url.endsWith('/chunks/0'));
        const abortRequests = () => boundary.rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_ABORT
            || request.method === 'daemon.filesystem.transfer.cancel');

        await vi.waitFor(() => expect(prompts).toHaveLength(1));
        expect(finalizeRequests()).toHaveLength(1);
        expect(prepareRequests()).toHaveLength(1);
        expect(chunkRequests()).toHaveLength(1);
        expect(boundary.uploads[0]).toMatchObject({ bytes: new TextEncoder().encode('hello'), finalized: false, finalizeAttempts: 1 });

        boundary.interruptNextUploadFinalize();
        requireModalProps(prompts[0]).onResolve('retry_finalize');
        await vi.waitFor(() => expect(prompts).toHaveLength(2));
        expect(finalizeRequests()).toHaveLength(2);
        expect(prepareRequests()).toHaveLength(1);
        expect(chunkRequests()).toHaveLength(1);
        await Promise.resolve();
        expect(finalizeRequests()).toHaveLength(2);
        expect(abortRequests()).toEqual([]);

        requireModalProps(prompts[1]).onResolve('retry_finalize');
        // The canonical HTTP boundary hashes the bytes that actually arrived.
        await expect(result).resolves.toEqual({ success: true, hash: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' });
        expect(finalizeRequests()).toHaveLength(3);
        expect(prompts).toHaveLength(2);
        expect(prepareRequests()).toHaveLength(1);
        expect(boundary.uploads).toHaveLength(1);
        expect(boundary.uploads[0]).toMatchObject({ finalized: true, aborted: false, finalizeAttempts: 3 });
        expect(abortRequests()).toEqual([]);
        const baseUrl = chunkRequests()[0]!.url.slice(0, -'/chunks/0'.length);
        expect(new URL(baseUrl).pathname).toBe(`/machine-transfers/direct/imports/${boundary.uploads[0]!.uploadId}`);
        expect(transferRequests().map(({ method, url }) => ({ method, url }))).toEqual([
            { method: 'PUT', url: `${baseUrl}/chunks/0` },
            { method: 'POST', url: `${baseUrl}/finalize` },
            { method: 'POST', url: `${baseUrl}/finalize` },
            { method: 'POST', url: `${baseUrl}/finalize` },
        ]);

        requireModalProps(prompts[1]).onResolve('retry_finalize');
        await Promise.resolve();
        expect(finalizeRequests()).toHaveLength(3);
        expect(prompts).toHaveLength(2);
    });
});

it('saves staged openable bytes using the mounted revision, and refuses a foreign ref', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    harness = await createWorkspaceFileDownloadHarness();
    const { createWorkspaceFileOpenableContentBinding, createPluginSurfaceOpenableContentHandlers } =
        await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
    const oldHash = 'a'.repeat(64);
    harness.setStatResponse({ success: true, exists: true, kind: 'file', sizeBytes: 5, modifiedMs: 1, contentHash: oldHash });
    const binding = createWorkspaceFileOpenableContentBinding({ target: harness.scope, filePath: 'selected.docx' });
    const opened = await binding.stat();
    expect(opened.status).toBe('ready');
    if (opened.status !== 'ready') throw new Error('Expected to open the selected file');
    const surfaceContext: PluginUiSurfaceContextV1 = {
        pluginId: 'acme.viewer', contributionId: 'viewer', surfaceId: 'surface:save',
        placement: 'sessionPane', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
    };
    const host = createPluginSurfaceHostApi({
        surfaceContext, handlers: createPluginSurfaceOpenableContentHandlers({ binding }),
    });
    const payload = { expectedRevision: opened.revision, base64: 'aGVsbG8=', as: 'replace' } as const;
    const foreign = createWorkspaceFileOpenableContentBinding({ target: harness.scope, filePath: 'other.docx' });
    const save = async (ref: typeof binding.ref) => host.handleRequest({
        version: 1, requestId: 'save', surface: surfaceContext, method: 'saveOpenableContent', payload: { ...payload, ref },
    });
    await expect(save(binding.ref)).resolves.toMatchObject({
        status: 'saved', revision: 'workspace-file:5:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    });
    await expect(save(foreign.ref)).resolves.toEqual({ status: 'unsupported' });
    expect(harness.uploads).toHaveLength(1);
    expect(harness.uploads[0]?.input).toMatchObject({ expectedHash: oldHash, overwrite: true });
    expect(harness.uploads[0]?.bytes).toEqual(new TextEncoder().encode('hello'));
});

it.each(['none', 'before', 'after', 'competing'] as const)('pins kept editions and continues from the returned handle (lost reply: %s)', async loss => {
    harness = await createWorkspaceFileDownloadHarness();
    const { homes, accountScope: { serverId, accountId } } = harness;
    const { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } = await import('@happier-dev/transfers');
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } =
        await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { ArtifactBlobReferenceV1Schema, readArtifactBodyEditionFactsV1 } = await import('@happier-dev/protocol/artifacts/artifactBinaryV1');
    const { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } =
        await import('@happier-dev/protocol/artifacts/artifactRevisionDetailsV1');
    const { hashArtifactBinaryContent } = await import('@/sync/domains/artifacts/artifactBinaryContent');
    const { createArtifactOpenableContentBinding, createPluginSurfaceOpenableContentHandlers } =
        await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
    const artifactId = 'c427278d-880b-4910-9f48-211c473d66b9';
    const name = 'Report.pptx';
    const facts = loss === 'before' ? {} : { previousPictureMayRemain: true as const };
    const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const openedBytes = fileBytes('original');
    const revision = { headerVersion: 2, bodyVersion: 3 };
    const reference = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime, sizeBytes: openedBytes.byteLength,
        sha256: hashArtifactBinaryContent(openedBytes) };
    const artifacts = homes.artifacts(serverId);
    artifacts.replaceStoredRow({
        id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: name }), body: encodePlainArtifactStoredContent({ body: reference }),
        ...revision, seq: 3, createdAt: 1, updatedAt: 3,
        provenance: encodeArtifactRevisionDetailsFrameV1('plain',
            buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion: revision.bodyVersion, provenance: facts })),
    });
    const retainEdition = (id: string, sizeBytes: number) => {
        const row = artifacts.read(id);
        if (!row) throw new Error('Expected the Home to have committed the edition');
        homes.answer(serverId, `/v1/artifacts/${id}/revisions/${row.bodyVersion}`, {
            body: { bodyVersion: row.bodyVersion, body: row.body, createdAt: row.updatedAt, sizeBytes },
        });
    };
    retainEdition(artifactId, openedBytes.byteLength);
    const blobPath = `/v1/artifacts/${artifactId}/blobs/${reference.blobId}`;
    homes.answer(serverId, blobPath, { body: { blobId: reference.blobId, content: { t: 'plain', v: Buffer.from(openedBytes).toString('base64') } } });
    const received: Array<{ artifactId: string; bytes: Uint8Array; title: string }> = [];
    let uploadAttempts = 0;
    let interrupt: (() => Promise<never>) | undefined;
    let interruptAfter = loss === 'after';
    homes.answer(serverId, `POST ${ARTIFACT_UPLOAD_PATH_V1}`, { async select(_input, { init }) {
        uploadAttempts += 1;
        const body = init?.body;
        const frame = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer());
        const separator = frame.indexOf(10);
        const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, separator));
        if (metadata.t !== 'plain' || (metadata.kind !== 'create' && metadata.kind !== 'update')) {
            return { status: 400, body: { error: 'invalid_parameters' } };
        }
        const { artifactId, header, body: storedBody } = metadata;
        const request = metadata.kind === 'create'
            ? { path: '/v1/artifacts', body: { id: artifactId, header, body: storedBody,
                dataEncryptionKey: metadata.dataEncryptionKey, provenance: metadata.provenance } }
            : { path: `/v1/artifacts/${artifactId}`, body: { header, body: storedBody, provenance: metadata.provenance,
                expectedHeaderVersion: metadata.expectedHeaderVersion, expectedBodyVersion: metadata.expectedBodyVersion,
                updateOperationId: metadata.updateOperationId } };
        if (interrupt) {
            const loseReply = interrupt;
            interrupt = undefined;
            await loseReply();
        }
        const response = await artifacts.handle(request.path, { method: 'POST', body: JSON.stringify(request.body) });
        if (!response) throw new Error('Artifact fixture did not recognize the write');
        if (response.ok) {
            const bytes = frame.subarray(separator + 1);
            const stored = decodePlainArtifactStoredContent(storedBody);
            const blob = ArtifactBlobReferenceV1Schema.parse(stored && typeof stored === 'object' && 'body' in stored ? stored.body : undefined);
            homes.answer(serverId, `/v1/artifacts/${artifactId}/blobs/${blob.blobId}`, {
                body: { blobId: blob.blobId, content: { t: 'plain', v: Buffer.from(bytes).toString('base64') } },
            });
            const storedHeader = header === undefined ? undefined : decodePlainArtifactStoredContent(header);
            const title = storedHeader && typeof storedHeader === 'object' && 'title' in storedHeader ? String(storedHeader.title) : name;
            received.push({ artifactId, bytes, title });
            retainEdition(artifactId, bytes.byteLength);
            if (interruptAfter) {
                interruptAfter = false;
                throw new TypeError('Network request failed');
            }
        }
        return { status: response.status, body: await response.json() };
    } });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const scope = { serverId, accountId };
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const opened = await readArtifactViewThroughAction(artifactId, scope, new AbortController().signal);
    expect(opened?.artifact.body).toEqual(reference);
    const openedFacts = readArtifactBodyEditionFactsV1(opened?.artifact.provenance);
    expect(openedFacts).toEqual(facts);

    const makePage = async (
        serverAccount: typeof scope | typeof account,
        edition = { revision, reference, ...openedFacts },
        canSave = true,
    ) => {
        const binding = createArtifactOpenableContentBinding({
            artifactId, name, bodyVersion: edition.revision.bodyVersion, reference: edition.reference,
            ...readArtifactBodyEditionFactsV1(edition),
            ...(canSave ? { save: { revision: edition.revision, account: serverAccount } } : {}),
            readBytes: (id, blob, signal) => account.readArtifactBinary(id, blob, signal),
        });
        const stat = await binding.stat();
        if (stat.status !== 'ready') throw new Error('Expected to open the retained edition');
        const surfaceContext: PluginUiSurfaceContextV1 = {
            pluginId: 'acme.viewer', contributionId: 'viewer', surfaceId: 'surface:save-kept',
            placement: 'sessionPane', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
        };
        const host = createPluginSurfaceHostApi({ surfaceContext, handlers: createPluginSurfaceOpenableContentHandlers({ binding }) });
        const request = (method: 'statOpenableContent' | 'readOpenableContent' | 'saveOpenableContent', payload: Record<string, string | OpenableContentRefV1>) => host.handleRequest({
            version: 1, requestId: method, surface: surfaceContext, method, payload,
        });
        return {
            ref: binding.ref,
            revision: stat.revision,
            stat: (ref: OpenableContentRefV1) => request('statOpenableContent', { ref }),
            read: (ref: OpenableContentRefV1, expectedRevision: string) => request('readOpenableContent', { ref, expectedRevision }),
            save: (bytes: Uint8Array, as: 'replace' | 'copy' = 'replace', ref = binding.ref, expectedRevision = stat.revision,
                copyNameSuffix?: ', with changes') =>
                request('saveOpenableContent', { ref, expectedRevision, base64: Buffer.from(bytes).toString('base64'), as,
                    ...(copyNameSuffix ? { copyNameSuffix } : {}),
                }),
        };
    };
    const firstPage = await makePage(scope);
    const stalePage = await makePage(account);
    const savedBytes = fileBytes('new edition');
    const secondRevision = `artifact:${revision.bodyVersion + 1}:${hashArtifactBinaryContent(savedBytes)}`;
    if (loss === 'before') {
        interrupt = async () => { throw new TypeError('Network request failed'); };
        await expect(firstPage.save(savedBytes)).resolves.toEqual({ status: 'unconfirmed', current: 'original', canApplyAgain: false });
        expect(received).toHaveLength(0);
    }
    let savedRef: OpenableContentRefV1;
    if (loss === 'competing') {
        interrupt = async () => {
            await expect(stalePage.save(savedBytes)).resolves.toMatchObject({ status: 'saved' });
            throw new TypeError('Network request failed');
        };
        const lost = OpenableContentSaveResultV1Schema.parse(await firstPage.save(fileBytes('did not win')));
        expect(lost).toMatchObject({ status: 'changed', latest: { kind: 'artifact' } });
        if (lost.status !== 'changed' || !lost.latest) throw new Error('Expected the competing edition');
        savedRef = lost.latest;
        const attemptsBeforeRepeat = uploadAttempts;
        await expect(firstPage.save(fileBytes('did not win'))).resolves.toEqual(lost);
        expect(uploadAttempts).toBe(attemptsBeforeRepeat);
    } else {
        const firstSave = OpenableContentSaveResultV1Schema.parse(await firstPage.save(savedBytes));
        expect(firstSave).toMatchObject({ status: 'saved', revision: secondRevision, latest: { kind: 'artifact' } });
        if (firstSave.status !== 'saved' || !firstSave.latest) {
            throw new Error('Expected the saved Document handle');
        }
        savedRef = firstSave.latest;
    }
    expect(savedRef).toEqual(firstPage.ref);
    expect(stalePage.ref).not.toEqual(firstPage.ref);
    await expect(firstPage.read(savedRef, secondRevision)).resolves.toMatchObject({
        status: 'ready', content: { kind: 'base64', base64: Buffer.from(savedBytes).toString('base64') },
    });
    const attemptsBeforeRepeat = uploadAttempts;
    await expect(firstPage.save(savedBytes)).resolves.toEqual({ status: 'changed', latest: savedRef });
    expect(uploadAttempts).toBe(attemptsBeforeRepeat);
    await expect(firstPage.save(fileBytes('wrong handle'), 'replace', stalePage.ref, secondRevision))
        .resolves.toEqual({ status: 'unsupported' });
    expect(uploadAttempts).toBe(attemptsBeforeRepeat);
    const conflict = await stalePage.save(fileBytes('stale'));
    expect(conflict).toMatchObject({ status: 'changed', latest: { kind: 'artifact', handle: expect.any(String) } });
    const changed = OpenableContentSaveResultV1Schema.parse(conflict);
    const latest = changed.status === 'changed' ? changed.latest : undefined;
    if (!latest) throw new Error('Expected the competing edition under the same Document handle');
    expect(latest).toEqual(stalePage.ref);
    await expect(firstPage.stat(latest)).resolves.toEqual({ status: 'unsupported' });
    await expect(stalePage.stat(latest)).resolves.toMatchObject({ status: 'ready', revision: secondRevision });
    await expect(stalePage.read(latest, secondRevision)).resolves.toMatchObject({
        status: 'ready', content: { kind: 'base64', base64: Buffer.from(savedBytes).toString('base64') },
    });
    const thirdBytes = fileBytes('reapplied to the second edition');
    const thirdRevision = `artifact:${revision.bodyVersion + 2}:${hashArtifactBinaryContent(thirdBytes)}`;
    const third = OpenableContentSaveResultV1Schema.parse(await stalePage.save(thirdBytes, 'replace', latest, secondRevision));
    expect(third).toMatchObject({ status: 'saved', revision: thirdRevision, latest: { kind: 'artifact' } });
    if (third.status !== 'saved' || !third.latest) throw new Error('Expected the saved Document handle');
    expect(third.latest).toEqual(stalePage.ref);
    await expect(stalePage.read(stalePage.ref, thirdRevision)).resolves.toMatchObject({
        status: 'ready', content: { kind: 'base64', base64: Buffer.from(thirdBytes).toString('base64') },
    });
    for (const [bodyVersion, expectedRevision, bytes] of [
        [revision.bodyVersion, stalePage.revision, openedBytes],
        [revision.bodyVersion + 1, secondRevision, savedBytes],
    ] as const) {
        await expect(stalePage.read(stalePage.ref, expectedRevision)).resolves.toEqual({ status: 'changed' });
        const view = await readArtifactViewThroughAction(artifactId, scope, new AbortController().signal, { bodyVersion });
        if (!view) throw new Error('Expected History to open the retained edition');
        const historyPage = await makePage(scope, {
            revision: { headerVersion: view.artifact.headerVersion, bodyVersion },
            reference: ArtifactBlobReferenceV1Schema.parse(view.artifact.body),
            ...readArtifactBodyEditionFactsV1(view.artifact.provenance),
        }, false);
        expect(historyPage.ref).not.toEqual(stalePage.ref);
        expect(historyPage.revision).toBe(expectedRevision);
        await expect(historyPage.read(historyPage.ref, expectedRevision)).resolves.toMatchObject({
            status: 'ready', content: { kind: 'base64', base64: Buffer.from(bytes).toString('base64') },
        });
        expect(await historyPage.save(thirdBytes)).toMatchObject({ code: 'unsupported_method' });
    }
    const persisted = await readArtifactViewThroughAction(artifactId, scope, new AbortController().signal);
    if (!persisted?.artifact || persisted.artifact.bodyVersion === undefined) throw new Error('Expected the newest edition to reopen');
    const reopened = await makePage(scope, {
        revision: { headerVersion: persisted.artifact.headerVersion, bodyVersion: persisted.artifact.bodyVersion },
        reference: ArtifactBlobReferenceV1Schema.parse(persisted.artifact.body),
        ...readArtifactBodyEditionFactsV1(persisted.artifact.provenance),
    });
    expect(readArtifactBodyEditionFactsV1(persisted.artifact.provenance)).toEqual(facts);
    expect(reopened.revision).toBe(thirdRevision);
    await expect(reopened.read(reopened.ref, reopened.revision)).resolves.toMatchObject({
        status: 'ready', content: { kind: 'base64', base64: Buffer.from(thirdBytes).toString('base64') },
    });
    const copyBytes = fileBytes('new copy');
    await expect(stalePage.save(copyBytes, 'copy', stalePage.ref, stalePage.revision, ', with changes'))
        .resolves.toMatchObject({ status: 'saved', name: 'Report, with changes.pptx' });
    expect(received).toEqual([
        { artifactId, bytes: savedBytes, title: name }, { artifactId, bytes: thirdBytes, title: name },
        { artifactId: expect.any(String), bytes: copyBytes, title: 'Report, with changes.pptx' },
    ]);
    const copiedId = received[2]!.artifactId;
    expect(copiedId).not.toBe(artifactId);
    const copy = await readArtifactViewThroughAction(copiedId, scope, new AbortController().signal);
    expect(copy?.artifact.bodyVersion).toBe(1);
    expect(readArtifactBodyEditionFactsV1(copy?.artifact.provenance)).toEqual(facts);

    // The App's own page learns which Document its copy became, also when the answer was lost on the way.
    const own = createArtifactOpenableContentBinding({ artifactId, name, bodyVersion: revision.bodyVersion, reference, ...facts,
        save: { revision, account: scope }, readBytes: (id, blob, signal) => account.readArtifactBinary(id, blob, signal) });
    interruptAfter = loss === 'after';
    const onArtifactCopy = vi.fn<(artifactId: string) => void>();
    await expect(own.save!({ ref: own.ref, expectedRevision: `artifact:${revision.bodyVersion}:${reference.sha256}`,
        base64: Buffer.from(copyBytes).toString('base64'), as: 'copy' }, { onArtifactCopy }))
        .resolves.toMatchObject({ status: 'saved', name: 'Report copy.pptx' });
    expect(onArtifactCopy.mock.calls).toEqual([[received.at(-1)!.artifactId]]);
    expect(harness.rpcRequests).toEqual([]);
});

async function openTestWorkspaceFile(target: NonNullable<typeof harness>['scope'], filePath = 'selected.docx') {
    const { createWorkspaceFileOpenableContentBinding, createPluginSurfaceOpenableContentHandlers } =
        await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
    const binding = createWorkspaceFileOpenableContentBinding({ target, filePath });
    const opened = await binding.stat();
    if (opened.status !== 'ready') throw new Error('Expected to open the selected file');
    const surfaceContext: PluginUiSurfaceContextV1 = {
        pluginId: 'acme.viewer', contributionId: 'viewer', surfaceId: 'surface:save',
        placement: 'sessionPane', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
    };
    const host = createPluginSurfaceHostApi({ surfaceContext, handlers: createPluginSurfaceOpenableContentHandlers({ binding }) });
    return (base64: string, as: 'replace' | 'copy' = 'replace', expectedRevision: string = opened.revision,
        copyNameSuffix?: ', with changes') => host.handleRequest({
        version: 1, requestId: 'save', surface: surfaceContext, method: 'saveOpenableContent',
        payload: { ref: binding.ref, expectedRevision, base64, as, ...(copyNameSuffix ? { copyNameSuffix } : {}) },
    });
}

const selectedPath = '/repo/selected.docx';
const fileBytes = (text: string) => new TextEncoder().encode(text);

it('saves inline bytes and creates a uniquely named copy without displacing its siblings', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '16');
    const occupied = '/repo/selected, with changes.docx';
    const files = new Map([[selectedPath, fileBytes('original')], [occupied, fileBytes('sibling')]]);
    harness = await createWorkspaceFileDownloadHarness({ files });
    const save = await openTestWorkspaceFile(harness.scope);
    harness.rpcRequests.length = 0;
    await expect(save('aGVsbG8=')).resolves.toMatchObject({ status: 'saved' });
    await expect(save('Y29weQ==', 'copy', undefined, ', with changes'))
        .resolves.toMatchObject({ status: 'saved', name: 'selected (2), with changes.docx' });
    expect(harness.rpcRequests.filter(request => request.method === RPC_METHODS.STAT_FILE)).toEqual([]);
    expect(files.get(selectedPath)).toEqual(fileBytes('hello'));
    expect(files.get(occupied)).toEqual(fileBytes('sibling'));
    expect(files.get('/repo/selected (2), with changes.docx')).toEqual(fileBytes('copy'));
    expect(harness.uploads).toEqual([]);
});

it('says that a read-only file may not be changed, and puts its copy into the top folder', async () => {
    const locked = '/repo/locked/selected.docx';
    const files = new Map([[locked, fileBytes('original')], ['/repo/selected (copy).docx', fileBytes('sibling')]]);
    harness = await createWorkspaceFileDownloadHarness({ files, readOnlyFolder: '/repo/locked/' });
    const save = await openTestWorkspaceFile(harness.scope, 'locked/selected.docx');
    await expect(save('aGVsbG8=')).resolves.toEqual({ status: 'refused', errorCode: 'permission_denied' });
    await expect(save('aGVsbG8=', 'copy')).resolves.toMatchObject({ status: 'saved', name: 'selected (copy 2).docx', topFolder: true });
    expect(files.get(locked)).toEqual(fileBytes('original'));
    expect(files.get('/repo/selected (copy 2).docx')).toEqual(fileBytes('hello'));

    harness.reset();
    harness = await createWorkspaceFileDownloadHarness({ files: new Map([[locked, fileBytes('original')]]), readOnlyFolder: '/repo/' });
    const nowhere = await openTestWorkspaceFile(harness.scope, 'locked/selected.docx');
    await expect(nowhere('aGVsbG8=', 'copy')).resolves.toEqual({ status: 'refused', errorCode: 'permission_denied' });
});

it('creates separate copies when two pages choose the same Workspace sibling', async () => {
    const files = new Map([[selectedPath, fileBytes('original')]]);
    harness = await createWorkspaceFileDownloadHarness({ files });
    const first = await openTestWorkspaceFile(harness.scope);
    const second = await openTestWorkspaceFile(harness.scope);
    const results = await Promise.all([first('Zmlyc3Q=', 'copy'), second('c2Vjb25k', 'copy')]);
    expect(results).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: 'saved', name: 'selected (copy).docx' }),
        expect.objectContaining({ status: 'saved', name: 'selected (copy 2).docx' }),
    ]));
    expect([...files.values()].map(bytes => new TextDecoder().decode(bytes)).sort()).toEqual(['first', 'original', 'second']);
});

it('keeps bytes from a second writer that saves after the page opens', async () => {
    const files = new Map([[selectedPath, fileBytes('original')]]);
    harness = await createWorkspaceFileDownloadHarness({ files });
    const save = await openTestWorkspaceFile(harness.scope);
    await expect(workspaceWriteFile(harness.scope, selectedPath, 'other writer')).resolves.toMatchObject({ success: true });
    await expect(save('c3RhbGU=')).resolves.toEqual({ status: 'changed' });
    expect(files.get(selectedPath)).toEqual(fileBytes('other writer'));
});

it('opens the connected editor on the bytes the page saved, and on the old ones after a refusal', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const files = new Map([[selectedPath, fileBytes('original')]]);
    harness = await createWorkspaceFileDownloadHarness({ files, bytes: fileBytes('original') });
    const { createWorkspaceFileOpenableContentBinding } = await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const binding = createWorkspaceFileOpenableContentBinding({ target: harness.scope, filePath: 'selected.docx', retainOpenedEdition: true });
    const stat = await binding.stat();
    if (stat.status !== 'ready') throw new Error('Expected to open the selected file');
    const { ref } = binding;
    await expect(binding.read({ ref, expectedRevision: stat.revision, maxBytes: 100 })).resolves.toMatchObject({ status: 'ready' });
    binding.recordOpenedPictureNotice!(binding.readOpenedEdition!()!.sha256, { previousPictureMayRemain: true });
    const announced: Array<string | undefined> = [];
    binding.watchOpenedEdition?.(() => { announced.push(binding.readOpenedEdition?.()?.sha256); });
    const save = (text: string, as: 'replace' | 'copy', expectedRevision: string) =>
        binding.save!({ ref, expectedRevision, base64: Buffer.from(text).toString('base64'), as });

    await expect(save('copied', 'copy', stat.revision)).resolves.toMatchObject({ status: 'saved' });
    expect(binding.readOpenedEdition?.()?.bytes).toEqual(fileBytes('original'));

    const saved = await save('hello', 'replace', stat.revision);
    if (saved.status !== 'saved') throw new Error('Expected the page to save');
    const savedDigest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    expect(binding.readOpenedEdition?.()).toMatchObject({
        bytes: fileBytes('hello'), sha256: savedDigest, previousPictureMayRemain: true, pictureInspectionSettled: true,
    });
    expect(announced).toEqual([savedDigest]);

    await expect(workspaceWriteFile(harness.scope, selectedPath, 'other writer')).resolves.toMatchObject({ success: true });
    await expect(save('stale', 'replace', saved.revision)).resolves.toEqual({ status: 'changed' });
    expect(binding.readOpenedEdition?.()?.sha256).toBe(savedDigest);
    expect(announced).toEqual([savedDigest]);
});

async function largePricesWorkbook(edition: 'before' | 'after') {
    const fixture = new URL(`../../../../../../packages/plugins/document-previews/test/fixtures/office/workbook-review-${edition}.xlsx`, import.meta.url);
    const archive = await openZipEntriesV1(await readFile(fixture));
    try {
        const entries = await Promise.all(archive.entries.filter(entry => !entry.directory).map(async entry => {
            const bytes = await entry.read();
            if (entry.path !== 'xl/worksheets/sheet1.xml') return { path: entry.path, bytes };
            // Store a real populated worksheet above the App's default inline ceiling.
            const rows = Array.from({ length: 6000 }, (_, index) => {
                const row = index + 11;
                return `<row r="${row}"><c r="A${row}" t="n"><v>${row}</v></c></row>`;
            }).join('');
            const xml = new TextDecoder().decode(bytes)
                .replace(/<dimension ref="[^"]+" \/>/, '<dimension ref="A1:D6010" />')
                .replace('</sheetData>', `${rows}</sheetData>`);
            return { path: entry.path, bytes: fileBytes(xml) };
        }));
        return await writeZipEntriesV1(entries);
    } finally {
        await archive.close();
    }
}

it.each(['before', 'after'] as const)(
    'stages a real Prices workbook and leaves the generic recovery window closed when finalize reply is lost %s the write',
    async loss => {
        const filename = 'prices.xlsx';
        const path = `/repo/${filename}`;
        const [original, prepared] = await Promise.all([largePricesWorkbook('before'), largePricesWorkbook('after')]);
        const files = new Map([[path, original]]);
        harness = await createWorkspaceFileDownloadHarness({ files });
        const save = await openTestWorkspaceFile(harness.scope, filename);
        harness.interruptNextUploadFinalize(loss === 'after');
        const showModal = vi.spyOn(Modal, 'show');

        const result = await save(Buffer.from(prepared).toString('base64'));

        expect(harness.uploads).toHaveLength(1);
        const upload = harness.uploads[0]!;
        expect(upload).toMatchObject({ finalized: loss === 'after', finalizeAttempts: 1 });
        expect(Buffer.compare(upload.bytes, prepared)).toBe(0);
        const actual = files.get(path);
        if (!actual) throw new Error('Expected to retain the selected Workbook');
        expect(Buffer.compare(actual, loss === 'after' ? prepared : original)).toBe(0);
        if (loss === 'after') {
            expect(result).toMatchObject({ status: 'saved' });
        } else {
            expect(result).toEqual({ status: 'unconfirmed', current: 'original', canApplyAgain: false });
        }
        expect(showModal).not.toHaveBeenCalled();
    },
);

it('reports the original after a lost finalize reply and leaves the generic window closed', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const files = new Map([[selectedPath, fileBytes('original')]]);
    harness = await createWorkspaceFileDownloadHarness({ files });
    const save = await openTestWorkspaceFile(harness.scope);
    harness.interruptNextUploadFinalize(false);
    const showModal = vi.spyOn(Modal, 'show');
    await expect(save('aGVsbG8=')).resolves.toEqual({ status: 'unconfirmed', current: 'original', canApplyAgain: false });
    expect(files.get(selectedPath)).toEqual(fileBytes('original'));
    expect(harness.uploads[0]?.finalizeAttempts).toBe(1);
    expect(showModal).not.toHaveBeenCalled();
});

it.each([['replace', selectedPath], ['copy', '/repo/selected (copy).docx']] as const)(
    'finds a %s that landed although its reply was lost, and the next save goes on from it', async (as, path) => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
        const files = new Map([[selectedPath, fileBytes('original')]]);
        harness = await createWorkspaceFileDownloadHarness({ files });
        const save = await openTestWorkspaceFile(harness.scope);
        harness.interruptNextUploadFinalize(true);
        const found = OpenableContentSaveResultV1Schema.parse(await save('aGVsbG8=', as));
        expect(found).toMatchObject({ status: 'saved', ...(as === 'copy' ? { name: 'selected (copy).docx' } : {}) });
        if (found.status !== 'saved') throw new Error('Expected the landed bytes to count as saved');
        expect(files.get(path)).toEqual(fileBytes('hello'));
        await expect(save('YWdhaW4=', 'replace', as === 'copy' ? undefined : found.revision)).resolves.toMatchObject({ status: 'saved' });
        expect(files.get(selectedPath)).toEqual(fileBytes('again'));
        expect(harness.uploads).toHaveLength(2);
    },
);

it('reports changed when a different Workspace edition is observed after a lost reply', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const files = new Map([[selectedPath, fileBytes('original')]]);
    harness = await createWorkspaceFileDownloadHarness({ files });
    const save = await openTestWorkspaceFile(harness.scope);
    harness.interruptNextUploadFinalize(false);
    const preparation = harness.deferNextUploadPreparation();

    const saving = save('aGVsbG8=');
    await preparation.entered;
    files.set(selectedPath, fileBytes('other writer'));
    preparation.release();

    await expect(saving).resolves.toEqual({ status: 'changed' });
    expect(files.get(selectedPath)).toEqual(fileBytes('other writer'));
    expect(harness.uploads[0]?.finalizeAttempts).toBe(1);
});

it('applies again only when asked and sends the existing guarded finalize', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SESSION_FILE_INLINE_MAX_BYTES', '4');
    const files = new Map([[selectedPath, fileBytes('original')]]);
    harness = await createWorkspaceFileDownloadHarness({ files });
    const save = await openTestWorkspaceFile(harness.scope);
    harness.requireNextUploadFinalizeRecovery();
    const showModal = vi.spyOn(Modal, 'show');
    await expect(save('aGVsbG8=')).resolves.toEqual({ status: 'unconfirmed', current: 'original', canApplyAgain: true });
    expect(harness.uploads[0]?.finalizeAttempts).toBe(1);
    expect(files.get(selectedPath)).toEqual(fileBytes('original'));
    await expect(save('aGVsbG8=')).resolves.toMatchObject({ status: 'saved' });
    expect(harness.uploads).toHaveLength(1);
    expect(harness.uploads[0]?.finalizeAttempts).toBe(2);
    expect(files.get(selectedPath)).toEqual(fileBytes('hello'));
    expect(showModal).not.toHaveBeenCalled();
});
