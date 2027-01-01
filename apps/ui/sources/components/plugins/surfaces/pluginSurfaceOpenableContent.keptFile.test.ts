import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { expect, it, onTestFinished } from 'vitest';
import { PluginUiHostApiRequestEnvelopeV1Schema, type PluginHostedWebBridgeEnvelopeV1, type PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';

it('serves the retained file over the Account host and reports when it has been trimmed', async () => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'viewer-account';
    const serverId = await homes.addHome({ name: 'Viewer Home', serverUrl: 'https://kept-file-viewer.test', accountId, currentAccount: true });
    const artifactId = 'kept-result';
    const name = 'Report.docx';
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const olderBytes = new Uint8Array([0x50, 0x4b, 3, 4, 2]);
    const newerBytes = new Uint8Array([0x50, 0x4b, 3, 4, 3]);
    const older = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime, sizeBytes: olderBytes.length, sha256: hashArtifactBinaryContent(olderBytes) };
    const newer = { blobId: 'b6f2914d-6d3e-4128-aee1-4f842ed1efae', mime, sizeBytes: newerBytes.length, sha256: hashArtifactBinaryContent(newerBytes) };
    homes.artifacts(serverId).replaceStoredRow({
        id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: name }), body: encodePlainArtifactStoredContent({ body: newer }),
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3,
    });
    const path = `/v1/artifacts/${artifactId}`;
    const oldBlob = `${path}/blobs/${older.blobId}`;
    const newBlob = `${path}/blobs/${newer.blobId}`;
    homes.answer(serverId, `${path}/revisions/2`, {
        body: { bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: older }), createdAt: 2, sizeBytes: older.sizeBytes },
    });
    homes.answer(serverId, oldBlob, { body: { blobId: older.blobId, content: { t: 'plain', v: encodeBase64(olderBytes) } } });
    homes.answer(serverId, newBlob, { body: { blobId: newer.blobId, content: { t: 'plain', v: encodeBase64(newerBytes) } } });

    const { createArtifactOpenableContentBinding, createPluginSurfaceOpenableContentHandlers } = await import('./pluginSurfaceOpenableContent');
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const openVersion = async (version: number) => await readArtifactViewThroughAction(
        artifactId, { serverId, accountId }, new AbortController().signal, { bodyVersion: version },
    );
    const opened = await openVersion(2);
    expect(opened?.artifact.body).toEqual(older);
    const { readArtifactBinaryForAccount } = await import('@/sync/ops/actions/actionAccountContext');
    await homes.addHome({ name: 'Other Home', serverUrl: 'https://other-kept-file-viewer.test',
        accountId: 'other-account', currentAccount: true });
    const readBytes: typeof import('@/sync/sync').sync.fetchArtifactBinary = (id, blob, signal) =>
        readArtifactBinaryForAccount({ serverId, accountId }, id, blob, signal);
    const binding = createArtifactOpenableContentBinding({
        artifactId, bodyVersion: 2, name, reference: older,
        readBytes,
    });
    const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
    const invoke = (method: 'statOpenableContent' | 'readOpenableContent', payload: object) => handlers[method]!(
        PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: method, method, payload, surface: {
            pluginId: 'example.viewer', contributionId: 'docx', surfaceId: 'viewer', placement: 'sessionPane', platform: 'web',
            channel: 'internal', resourceScope: [], diagnostics: [],
        } }),
    );
    expect(binding.ref).toEqual({ kind: 'artifact', handle: expect.stringMatching(/^artifact_/) });
    await expect(invoke('statOpenableContent', { ref: { kind: 'artifact', handle: 'artifact_other' } })).resolves.toEqual({ status: 'unsupported' });
    expect(homes.requestsFor(oldBlob)).toHaveLength(0);
    const stat = await invoke('statOpenableContent', { ref: binding.ref });
    expect(stat).toEqual({ status: 'ready', sizeBytes: older.sizeBytes, contentClass: 'binary', mimeType: mime, extension: '.docx', revision: `artifact:2:${older.sha256}` });
    expect(homes.requestsFor(oldBlob)).toHaveLength(1);
    const read = (expectedRevision: string, maxBytes: number) => invoke('readOpenableContent', { ref: binding.ref, expectedRevision, maxBytes });
    await expect(read('different', older.sizeBytes)).resolves.toEqual({ status: 'changed' });
    await expect(read(`artifact:2:${older.sha256}`, 1)).resolves.toEqual({ status: 'tooLarge', sizeBytes: older.sizeBytes });
    await expect(read(`artifact:2:${older.sha256}`, older.sizeBytes)).resolves.toEqual({
        status: 'ready', revision: `artifact:2:${older.sha256}`, content: { kind: 'base64', base64: encodeBase64(olderBytes) },
    });
    homes.answer(serverId, `${path}/revisions/2`, { status: 404 });
    const afterTrim = createArtifactOpenableContentBinding({
        artifactId, bodyVersion: 2, name, reference: older,
        readBytes: async (id, blob, signal) => {
            const exact = await openVersion(2);
            if (!exact) throw new Error('Version is gone');
            return readBytes(id, blob, signal);
        },
    });
    await expect(afterTrim.stat()).resolves.toEqual({ status: 'unavailable', errorCode: 'artifact_revision_unavailable' });
    expect(homes.requestsFor(oldBlob)).toHaveLength(1);
    expect(homes.requestsFor(newBlob)).toHaveLength(0);

    // Try again asks the Home again.
    homes.answer(serverId, `${path}/revisions/2`, {
        body: { bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: older }), createdAt: 2, sizeBytes: older.sizeBytes },
    });
    await expect(afterTrim.stat()).resolves.toMatchObject({ status: 'ready', revision: `artifact:2:${older.sha256}` });
});

it.each([
    { saver: { kind: 'person', accountId: 'sam-account' }, displayName: 'Sam', by: 'Sam' },
    { saver: { kind: 'agent', accountId: 'sam-account' }, displayName: 'Sam', by: undefined },
    { saver: { kind: 'person', accountId: 'typing-account' }, displayName: null, by: undefined },
    { saver: { kind: 'person', accountId: 'other-account' }, displayName: undefined, by: undefined },
] as const)('reports only a disclosed human writer in a kept-file conflict ($saver.accountId, $saver.kind)', async ({ saver, displayName, by }) => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'typing-account';
    const serverId = await homes.addHome({ name: 'Editing Home', serverUrl: 'https://kept-file-author.test', accountId, currentAccount: true });
    const artifactId = 'kept-result';
    const name = 'Report.docx';
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const edition = (blobId: string, value: string) => {
        const bytes = new TextEncoder().encode(value);
        return { blobId, mime, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) };
    };
    const opened = edition('4a294370-7575-4e56-9220-ea2c06025f32', 'opened bytes');
    const latest = edition('b6f2914d-6d3e-4128-aee1-4f842ed1efae', 'competing bytes');
    const path = `/v1/artifacts/${artifactId}`;
    const replace = (body: typeof opened, version: number) => homes.artifacts(serverId).replaceStoredRow({
        id: artifactId, owner: { kind: 'team', teamId: 'docs-team' },
        access: 'edit', canManageGrants: false, canDelete: false, encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: name }),
        body: encodePlainArtifactStoredContent({ body }),
        provenance: version === 3 ? encodeArtifactRevisionDetailsFrameV1('plain',
            buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion: version, provenance: { savedBy: saver } })) : null,
        headerVersion: 1, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version,
    });
    replace(opened, 2);
    homes.artifacts(serverId).seedAccountGrant(artifactId, accountId, 'edit');
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const account = { serverId, accountId };
    const view = await readArtifactViewThroughAction(artifactId, account, new AbortController().signal);
    expect(view?.artifact.body).toEqual(opened);

    const { createArtifactOpenableContentBinding, createPluginSurfaceOpenableContentHandlers } = await import('./pluginSurfaceOpenableContent');
    const { createPluginSurfaceHostApi } = await import('./createPluginSurfaceHostApi');
    const binding = createArtifactOpenableContentBinding({
        artifactId, bodyVersion: 2, name, reference: opened,
        save: { revision: { headerVersion: 1, bodyVersion: 2 }, account },
        readBytes: async () => new TextEncoder().encode('opened bytes'),
    });
    const surfaceContext: PluginUiSurfaceContextV1 = {
        pluginId: 'example.viewer', contributionId: 'docx', surfaceId: 'viewer', placement: 'sessionPane',
        platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
    };
    const host = createPluginSurfaceHostApi({ surfaceContext, handlers: createPluginSurfaceOpenableContentHandlers({ binding }) });
    replace(latest, 3);
    homes.answer(serverId, `${path}/revisions?projection=headers`, {
        body: { retentionCount: 10, revisions: [], historyWriters: displayName === undefined ? [] : [
            { bodyVersion: 2, displayName: 'Previous writer' }, { bodyVersion: 3, displayName },
        ] },
    });
    const { createPluginHostedWebHostApiBridgeHandler } = await import('../hostApi/hostedWebAdapter');
    const { createPluginUiHostApiClientFromTransport } = await import('../../../../../../packages/plugin-sdk/src/ui/clientTransport');
    const identity = { instanceId: 'office', mountNonce: 'kept-file' };
    const handler = createPluginHostedWebHostApiBridgeHandler({
        surface: surfaceContext, identity, requestIdPrefix: 'kept-file', handleRequest: host.handleRequest,
        canonicalHostApi: {
            identity, methods: host.installedMethods,
            surface: {
                mount: { kind: 'destination', destination: { pluginId: surfaceContext.pluginId, localId: surfaceContext.contributionId }, container: 'rightPane' },
                target: { kind: 'session', sessionId: 'session-1' },
                platform: 'web', locale: 'en', direction: 'ltr', colorScheme: 'light', contrast: 'normal',
                textScale: 1, reducedMotion: false, screenReaderEnabled: false,
                safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }, translations: {},
            },
        },
    });
    let sequence = 1;
    const send = (kind: PluginHostedWebBridgeEnvelopeV1['kind'], payload: PluginHostedWebBridgeEnvelopeV1['payload']) =>
        handler({ version: 1, identity, sequence: sequence++, kind, payload });
    let receive: ((value: unknown) => void) | undefined;
    const lifetime = new AbortController();
    onTestFinished(() => { lifetime.abort(); handler.dispose(); });
    await send('ready', { ready: true });
    const api = await createPluginUiHostApiClientFromTransport({
        identity, signal: lifetime.signal,
        transport: {
            subscribe: listener => { receive = listener; return { dispose: () => { receive = undefined; } }; },
            send: async message => {
                const response = await send('hostApi', message);
                if (response.kind === 'result') receive?.(response.payload);
            },
        },
    });
    const save = { ref: binding.ref, expectedRevision: `artifact:2:${opened.sha256}`, base64: 'dHlwZWQgYnl0ZXM=', as: 'replace' } as const;
    const conflict = { status: 'changed', latest: { kind: 'artifact', handle: expect.any(String) } };
    const response = await api.saveOpenableContent!(save);
    expect(response).toEqual({ ...conflict, ...(by ? { by } : {}) });
});
