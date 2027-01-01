import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { readArtifactSavedByV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1';
import { expect, it, onTestFinished } from 'vitest';
import { PluginUiHostApiRequestEnvelopeV1Schema, type PluginHostedWebBridgeEnvelopeV1, type PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';

import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';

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
    // Words typed on the older version meet the newer one again, also now that the page's file has moved on to it.
    expect(response).toMatchObject({ latest: binding.ref });
    await expect(api.saveOpenableContent!(save)).resolves.toEqual({ ...conflict, ...(by ? { by } : {}) });
});

it.each([
    { title: 'another person already saved these bytes', moment: 'before', status: 'changed', finalVersion: 3 },
    { title: 'another person wins the guarded write with these bytes', moment: 'race', status: 'changed', finalVersion: 3 },
    { title: 'the Home drops the reply to a plain save', moment: 'lost', status: 'saved', finalVersion: 3 },
    { title: 'the Home drops the reply to an encrypted save', moment: 'lost', encrypted: true, status: 'saved', finalVersion: 3 },
    { title: 'only its name was changed after opening', moment: 'renamed', status: 'saved', finalVersion: 3 },
    { title: 'a different edit follows the save with a lost reply', moment: 'later', status: 'changed', finalVersion: 4 },
    { title: 'the same bytes return two editions after opening', moment: 'laterEqual', status: 'changed', finalVersion: 4 },
    { title: 'another person wrote the equal successor when the reply was lost', moment: 'other', status: 'changed', finalVersion: 3 },
    { title: 'an Agent wrote the equal successor when the reply was lost', moment: 'agent', status: 'changed', finalVersion: 3 },
] as const)('settles a kept-file replacement when $title', async (scenario) => {
    const { moment, status, finalVersion } = scenario;
    const encrypted = 'encrypted' in scenario;
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'typing-account';
    const homeId = 'srv_kept_file_save';
    const secret = new Uint8Array(32).fill(27);
    const credentials = encrypted ? { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(secret, 'base64url') } : undefined;
    const serverId = await homes.addHome({ name: 'Editing Home', serverUrl: 'https://kept-file-save.test', serverIdentityId: homeId,
        accountId, currentAccount: true, accountEncryptionMode: encrypted ? 'e2ee' : 'plain', credentials });
    if (encrypted) {
        homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, {
            body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId, secret }),
        });
    }

    const artifactId = 'kept-result';
    const name = 'Report.docx';
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const bytes = (value: string) => new TextEncoder().encode(value);
    const prepared = bytes('typed bytes');
    const reference = (blobId: string, value: Uint8Array) =>
        ({ blobId, mime, sizeBytes: value.length, sha256: hashArtifactBinaryContent(value) });
    const opened = reference('4a294370-7575-4e56-9220-ea2c06025f32', bytes('opened bytes'));
    const external = reference('b6f2914d-6d3e-4128-aee1-4f842ed1efae', moment === 'later' ? bytes('different bytes') : prepared);
    const artifacts = homes.artifacts(serverId);
    const artifactKey = new Uint8Array(32).fill(36);
    const cipher = encrypted ? new ArtifactEncryption(artifactKey) : undefined;
    const header = { title: name, kind: 'file' as const };
    const row = {
        id: artifactId, ownerAccountId: accountId, access: 'owner' as const, encryptionMode: encrypted ? 'e2ee' as const : 'plain' as const,
        dataEncryptionKey: cipher ? encodeBase64(await (await Encryption.create(secret)).encryptEncryptionKey(artifactKey,
            { suite: 'legacy', purpose: 'artifact' }), 'base64') : ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: cipher ? await cipher.encryptHeader(header) : encodePlainArtifactStoredContent(header),
        body: cipher ? await cipher.encryptBody({ body: opened }) : encodePlainArtifactStoredContent({ body: opened }),
        headerVersion: 1, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2,
    };
    artifacts.replaceStoredRow(row);
    function saveFromElsewhere() {
        const savedBy = moment === 'agent' ? { kind: 'agent' as const, accountId }
            : { kind: 'person' as const, accountId: moment === 'laterEqual' ? accountId : 'other-account' };
        artifacts.replaceStoredRow({ ...row, bodyVersion: finalVersion, seq: finalVersion, updatedAt: finalVersion,
            body: encodePlainArtifactStoredContent({ body: external }),
            provenance: encodeArtifactRevisionDetailsFrameV1('plain',
                buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion: finalVersion, provenance: { savedBy } })),
        });
    }

    const path = `/v1/artifacts/${artifactId}`;
    const uploadReplies: unknown[] = [];
    homes.answer(serverId, `POST ${ARTIFACT_UPLOAD_PATH_V1}`, { select: async (_input, { init }) => {
        // Adapt the external binary endpoint to the shared Home CAS test store.
        const body = init?.body;
        const frame = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer());
        const separator = frame.indexOf(10);
        const upload = decodeArtifactUploadMetadataV1(frame.subarray(0, separator));
        expect(upload).toMatchObject({ kind: 'update', artifactId, expectedBodyVersion: 2, t: encrypted ? 'encrypted' : 'plain' });
        if (upload.kind !== 'update') throw new Error('Expected a guarded Artifact replacement');
        const uploadedBytes = frame.subarray(separator + 1);
        expect(cipher ? await cipher.decryptBytes(encodeBase64(uploadedBytes)) : uploadedBytes).toEqual(prepared);
        if (moment === 'race' || moment === 'other' || moment === 'agent') saveFromElsewhere();
        const response = await artifacts.handle(path, { ...init, method: 'POST', body: JSON.stringify({ ...upload, kind: upload.artifactKind }) });
        const reply: unknown = await response?.json();
        uploadReplies.push(reply);
        if (moment === 'race' || moment === 'renamed') return { status: response?.status, body: reply };
        if (moment === 'later' || moment === 'laterEqual') saveFromElsewhere();
        return { dispatchThenFail: true };
    } });

    const account = { serverId, accountId };
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const read = () => readArtifactViewThroughAction(artifactId, account, new AbortController().signal);
    expect((await read())?.artifact.body).toEqual(opened);
    const { createArtifactOpenableContentBinding } = await import('./pluginSurfaceOpenableContent');
    const binding = createArtifactOpenableContentBinding({ artifactId, bodyVersion: 2, name, reference: opened,
        save: { revision: { headerVersion: 1, bodyVersion: 2 }, account },
        readBytes: async () => bytes('opened bytes'),
    });
    if (moment === 'before') saveFromElsewhere();
    if (moment === 'renamed') {
        const renamed = { ...header, title: 'Letter.docx' };
        artifacts.replaceStoredRow({ ...row, header: encodePlainArtifactStoredContent(renamed), headerVersion: 2, seq: 3, updatedAt: 3 });
        expect(binding.follow({ revision: { headerVersion: 2, bodyVersion: 2 }, reference: opened, name: renamed.title })).toBe(true);
    }
    const result = await binding.save!({ ref: binding.ref, expectedRevision: `artifact:2:${opened.sha256}`, base64: encodeBase64(prepared), as: 'replace' });

    expect(homes.requestsFor(ARTIFACT_UPLOAD_PATH_V1)).toHaveLength(moment === 'before' ? 0 : 1);
    expect(uploadReplies).toEqual(moment === 'before' ? [] : [expect.objectContaining(
        moment === 'race' || moment === 'other' || moment === 'agent'
            ? { success: false, error: 'version-mismatch' } : { success: true, bodyVersion: 3 },
    )]);
    const current = (await read())?.artifact;
    if (moment === 'renamed') expect(current).toMatchObject({ title: 'Letter.docx' });
    expect(current).toMatchObject({ bodyVersion: finalVersion, body: { sha256: status === 'saved' ? hashArtifactBinaryContent(prepared) : external.sha256 } });
    if (encrypted && current) {
        expect(current.isDecrypted).toBe(true);
        expect(readArtifactSavedByV1(current, { accountId, accountMode: 'e2ee' })).toBeUndefined();
    }
    if (status === 'saved') {
        expect(result).toEqual({ status, revision: `artifact:3:${hashArtifactBinaryContent(prepared)}`, latest: { kind: 'artifact', handle: expect.any(String) } });
    } else {
        expect(result).toMatchObject({ status, latest: { kind: 'artifact', handle: expect.any(String) } });
    }
});

it('opens later versions of one Document under the ref its page was given, and saves from the version the words were typed on', async () => {
    const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const edition = (bodyVersion: number, blobId: string) => {
        const bytes = new TextEncoder().encode(`version ${bodyVersion}`);
        return { bytes, revision: { headerVersion: bodyVersion, bodyVersion }, name: 'Slides.pptx',
            reference: { blobId, mime, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) } };
    };
    const first = edition(2, '4a294370-7575-4e56-9220-ea2c06025f32');
    const second = edition(3, 'b6f2914d-6d3e-4128-aee1-4f842ed1efae');
    const third = edition(4, 'c6f2914d-6d3e-4128-aee1-4f842ed1efae');
    const slow = createDeferred<void>();
    let thirdAnswers = false;
    const { createArtifactOpenableContentBinding } = await import('./pluginSurfaceOpenableContent');
    const binding = createArtifactOpenableContentBinding({ artifactId: 'slides', bodyVersion: 2, name: first.name, reference: first.reference,
        readBytes: async (id, reference) => {
            expect(id).toBe('slides');
            if (reference.blobId === second.reference.blobId) await slow.promise;
            if (reference.blobId === third.reference.blobId && !thirdAnswers) throw new Error('The Home is away');
            return [first, second, third].find(candidate => candidate.reference.blobId === reference.blobId)!.bytes;
        } });
    const named = (shown: typeof first) => `artifact:${shown.revision.bodyVersion}:${shown.reference.sha256}`;
    await expect(binding.stat()).resolves.toMatchObject({ status: 'ready', revision: named(first) });
    // Nobody watches: whoever shows this version needs a page of its own for the next one. The same version is no news.
    expect(binding.follow(first)).toBe(true);

    let told = 0;
    const stop = binding.watch!(() => { told += 1; });
    expect(binding.follow(second)).toBe(true);
    const late = binding.stat();
    expect(binding.follow(third)).toBe(true);
    expect(binding.follow(second)).toBe(true);
    expect(told).toBe(2);
    slow.resolve();
    // The older version answered last and is not what the page hears.
    await expect(late).resolves.toMatchObject({ status: 'unavailable' });
    thirdAnswers = true;
    await expect(binding.stat()).resolves.toMatchObject({ status: 'ready', revision: named(third) });
    await expect(binding.read({ ref: binding.ref, expectedRevision: named(second), maxBytes: 1_000 })).resolves.toEqual({ status: 'changed' });
    await expect(binding.read({ ref: binding.ref, expectedRevision: named(third), maxBytes: 1_000 })).resolves.toMatchObject({
        status: 'ready', revision: named(third), content: { base64: encodeBase64(third.bytes) },
    });
    stop();
    expect(binding.follow(edition(5, 'd6f2914d-6d3e-4128-aee1-4f842ed1efae'))).toBe(false);
});
