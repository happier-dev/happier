import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { x25519 } from '@noble/curves/ed25519';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_ACTION_IDS } from '@happier-dev/plugins-design/action-ids';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactDesignBuildUploadV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ArtifactDesignBuildPictureV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { decodeBinaryUploadMetadataV1, readBinaryUploadFrameV1 } from '@happier-dev/transfers';
import { z } from 'zod/mini';

import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { sealResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { artifactReadResponse, storedDocumentHeaderRow } from '@/testkit/http/artifactHome';
import { designBuildActions } from '../../../../../packages/plugins/design/src/actions/designBuildActions';
import { DesignBuildManifestV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designBuildManifestV1';
import { createAccountArtifactStore } from './accountArtifactStore';

afterEach(() => { vi.restoreAllMocks(); });

const design = { artifactId: 'ledger-design', serverId: 'home' };
const sessionId = 'capture-session';
const selection = z.array(ArtifactDesignBuildPictureV1Schema);

function buildHome(options?: Readonly<{ extraReplyFields: boolean }>) {
    const row = {
        id: design.artifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: 'Ledger Design' }),
        body: encodePlainArtifactStoredContent({ body: 'Design work' }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    };
    const parentPath = `/v1/artifacts/${design.artifactId}`;
    const uploads: ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>[] = [];
    const deleted = new Set<number>();
    const blobs = new Map<string, Uint8Array>();
    const parentReads: string[] = [];
    const buildsPath = `${parentPath}/design-builds`;
    const project = (upload: typeof uploads[number], index: number) => ({
        number: index + 1, createdAt: 1, bytes: 42, manifest: upload.manifest,
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path === parentPath) {
            parentReads.push('body');
            return { status: 200, data: row };
        }
        if (path === buildsPath) return { status: 200, data: { builds: uploads.map(project).reverse() } };
        if (path.startsWith(`${buildsPath}/`)) {
            const number = Number(path.slice(buildsPath.length + 1));
            if (deleted.has(number)) return { status: 410, data: { error: 'artifact_design_build_deleted' } };
            const upload = uploads[number - 1];
            return upload ? { status: 200, data: project(upload, number - 1) }
                : { status: 404, data: { error: 'artifact_design_build_not_found' } };
        }
        const blobId = path.slice(`${parentPath}/blobs/`.length);
        const bytes = blobs.get(blobId);
        if (!bytes) throw new Error(`Unexpected GET ${path}`);
        return { status: 200, data: { blobId, content: { t: 'plain', v: Buffer.from(bytes).toString('base64') } } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        const path = new URL(url).pathname;
        if (path === '/v1/artifacts/read') {
            parentReads.push('header');
            return artifactReadResponse(body, id => id === row.id ? row : null);
        }
        if (path !== buildsPath || !Buffer.isBuffer(body)) throw new Error(`Unexpected POST ${path}`);
        let uploadedIds: string[] = [];
        const upload = await readBinaryUploadFrameV1(Readable.from([body]), {
            metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
            decodeMetadata: frame => ArtifactDesignBuildUploadV1Schema.parse(decodeBinaryUploadMetadataV1(frame)),
            onMetadata: async ({ blobs: metadata }) => {
                const uploaded = metadata.flatMap(({ blobId, upload }) => upload ? [{ blobId, ...upload }] : []);
                uploadedIds = uploaded.map(({ blobId }) => blobId);
                return uploaded;
            },
            onSegment: async (index, chunks) => {
                const bytes = [];
                for await (const chunk of chunks) bytes.push(chunk);
                blobs.set(uploadedIds[index]!, Buffer.concat(bytes));
            },
        });
        uploads.push(upload);
        return { status: 200, data: { number: uploads.length, ...(options?.extraReplyFields ? { futureField: true } : {}) } };
    });
    return { uploads, blobs, parentReads, deleted };
}

const image = (path: string, bytes: Uint8Array) => ({
    mediaId: path, mediaKind: 'image' as const, width: 1, height: 1, sizeBytes: bytes.byteLength,
    file: { path, storage: 'session' as const, sessionId, mimeType: 'image/png' as const,
        sha256: createHash('sha256').update(bytes).digest('hex') },
});

function buildService(images: Map<string, Uint8Array>) {
    return createAccountArtifactStore({
        credentials: { token: 'owner', encryption: null },
        getAccountEncryptionMode: async () => 'plain',
    }).bindDesignBuilds({
        signal: new AbortController().signal,
        savedBy: { kind: 'person', accountId: 'owner' },
        sessionId,
        verifyHome: async () => {},
        readOriginalImage: async ({ file }) => images.get(file.path)!,
    });
}

const save = (service: ReturnType<typeof buildService>, images: Map<string, Uint8Array>) => {
    const input = {
        design, requestId: randomUUID(), sessionId,
        images: [...images].map(([path, bytes]) => image(path, bytes)),
        manifest: (_author: unknown, pictures: readonly z.infer<typeof ArtifactDesignBuildPictureV1Schema>[]) => [...pictures],
        reusableReferences: (prior: unknown) => [selection.parse(prior)[0], undefined],
    };
    return service.save(input);
};

it('reads an empty history without fetching the Design and opens a selected picture with only its parent header', async () => {
    const { parentReads } = buildHome();
    const original = Buffer.from('Reference PNG bytes');
    const images = new Map([['reference.png', original], ['captured.png', Buffer.from('Captured PNG bytes')]]);
    const service = buildService(images);
    await expect(service.list(design)).resolves.toEqual([]);
    expect(parentReads).toEqual([]);

    await expect(save(service, images)).resolves.toEqual({ number: 1 });
    parentReads.length = 0;
    const opened = await service.read(design, 1, manifest => {
        const { width: _width, height: _height, ...reference } = selection.parse(manifest)[0]!;
        return ArtifactBlobReferenceV1Schema.parse(reference);
    });
    expect(opened.number).toBe(1);
    expect(opened.picture && Buffer.from(opened.picture)).toEqual(original);
    expect(parentReads).toEqual(['header']);
});

it('reuses the newest retained matching reference bytes and still uploads fresh captures and changed references', async () => {
    const { uploads, blobs } = buildHome();
    const images = new Map([['reference.png', Buffer.from('Reference PNG bytes')], ['captured.png', Buffer.from('Captured PNG bytes')]]);
    const service = buildService(images);
    await expect(save(service, images)).resolves.toEqual({ number: 1 });
    await expect(save(service, images)).resolves.toEqual({ number: 2 });

    const [reference, capture] = uploads[0]!.blobs;
    const [reused, fresh] = uploads[1]!.blobs;
    expect(reused).toEqual({ blobId: reference!.blobId });
    expect(fresh).toMatchObject({ upload: { t: 'plain' } });
    expect(fresh?.blobId).not.toBe(capture?.blobId);
    expect(blobs.size).toBe(3);

    images.set('reference.png', Buffer.from('Replaced PNG bytes!'));
    await expect(save(service, images)).resolves.toEqual({ number: 3 });
    expect(uploads[2]!.blobs[0]).toMatchObject({ upload: { t: 'plain' } });
    expect(blobs.size).toBe(5);
});

it('saves a numbered Build when the Home adds a field to the upload reply', async () => {
    buildHome({ extraReplyFields: true });
    const images = new Map([['reference.png', Buffer.from('Reference PNG bytes')]]);
    await expect(save(buildService(images), images)).resolves.toEqual({ number: 1 });
});

it.each([
    { response: { futureField: true, builds: [{ number: 3, createdAt: 1, bytes: 42, futureField: true }] }, newest: 3 },
    { response: { newestBuildNumber: 20, builds: [] }, newest: 20 },
    { response: { builds: [{ number: 2, createdAt: 1, bytes: 42 }] }, newest: 2 },
    { response: { newestBuildNumber: null, builds: [] }, newest: undefined },
])('asks for one newest number and handles a Home returning summaries', async ({ response, newest }) => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: response });
    const post = vi.spyOn(axios, 'post');
    await expect(buildService(new Map()).newestNumber(design)).resolves.toBe(newest);
    expect(get).toHaveBeenCalledOnce();
    expect(new URL(get.mock.calls[0]![0]).pathname).toBe(`/v1/artifacts/${design.artifactId}/design-builds/summaries`);
    expect(new URL(get.mock.calls[0]![0]).searchParams.get('projection')).toBe('newest');
    expect(post).not.toHaveBeenCalled();
});

it('reads the CLI Build picture by number, view and side even when old input names another kept blob', async () => {
    const { deleted } = buildHome();
    const first = Buffer.from('Reference from the first Build');
    const firstBuilt = Buffer.from('Capture from the first Build');
    const second = Buffer.from('Reference from the second Build');
    const secondBuilt = Buffer.from('Capture from the second Build');
    const kept = Buffer.from('Picture of an unrelated view');
    const images = new Map([['first.png', first], ['first-built.png', firstBuilt], ['second.png', second],
        ['second-built.png', secondBuilt], ['kept.png', kept]]);
    const service = buildService(images);
    const saveBuild = (viewId: string, paths: readonly string[], retained?: z.infer<typeof ArtifactDesignBuildPictureV1Schema>) => service.save({
        design, requestId: randomUUID(), sessionId,
        images: paths.map(path => image(path, images.get(path)!)),
        ...(retained ? { reusableReferences: () => [undefined, undefined, undefined, retained] } : {}),
        manifest: (author, [reference, built, other, reused]) => ({
            v: 1, design, author, selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
            views: [
                { id: viewId, frameId: 'ledger', viewportId: viewId, modeId: 'light', reference: reference!, built: built! },
                ...[other].flatMap(built => built ? [{ id: 'unrelated', frameId: 'ledger', viewportId: 'other', modeId: 'light', built: { ...built } }] : []),
                ...[reused].flatMap(built => built ? [{ id: 'retained', frameId: 'ledger', viewportId: 'retained', modeId: 'light', built: { ...built } }] : []),
            ],
        }),
    });
    await expect(saveBuild('phone', ['first.png', 'first-built.png'])).resolves.toEqual({ number: 1 });
    const retained = DesignBuildManifestV1Schema.parse((await service.read(design, 1)).manifest).views[0]!.built!;
    await expect(saveBuild('desktop', ['second.png', 'second-built.png', 'kept.png', 'first-built.png'], retained)).resolves.toEqual({ number: 2 });

    const context = { services: { designBuilds: service } } as unknown as PluginAccountActionContext;
    const action = designBuildActions[DESIGN_ACTION_IDS.builtRead];
    const read = async (number: number, viewId: string, kind: 'reference' | 'built', legacy?: z.infer<typeof ArtifactBlobReferenceV1Schema>) => {
        const reference = legacy && { blobId: legacy.blobId, sha256: legacy.sha256, sizeBytes: legacy.sizeBytes, mime: legacy.mime };
        return action.run({ designArtifactRef: design, number, picture: { viewId, kind, ...(reference ? { reference } : {}) } }, context);
    };
    const picture = (bytes: Buffer) => ({ picture: { data: bytes.toString('base64'), mime: 'image/png' } });
    for (const [number, viewId, reference, built] of [[1, 'phone', first, firstBuilt], [2, 'desktop', second, secondBuilt]] as const) {
        await expect(read(number, viewId, 'reference')).resolves.toMatchObject(picture(reference));
        await expect(read(number, viewId, 'built')).resolves.toMatchObject(picture(built));
    }
    const secondManifest = DesignBuildManifestV1Schema.parse((await service.read(design, 2)).manifest);
    const foreign = secondManifest.views[1]!.built!;
    await expect.soft(read(1, 'phone', 'built', foreign)).resolves.toMatchObject(picture(firstBuilt));
    await expect.soft(read(1, 'desktop', 'built', foreign)).rejects.toMatchObject({ code: 'artifact_design_build_picture_not_found' });
    await expect.soft(read(2, 'unrelated', 'reference', foreign)).rejects.toMatchObject({ code: 'artifact_design_build_picture_not_found' });
    deleted.add(1);
    await expect.soft(read(1, 'phone', 'built', retained)).rejects.toMatchObject({ code: 'artifact_design_build_deleted' });
    await expect(read(2, 'unrelated', 'built')).resolves.toMatchObject(picture(kept));
    await expect(read(2, 'retained', 'built')).resolves.toMatchObject(picture(firstBuilt));

    vi.mocked(axios.get).mockResolvedValueOnce({ status: 403, data: { error: 'artifact_access_forbidden' } });
    await expect(read(2, 'desktop', 'built', foreign)).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
});

it.each(['plain', 'e2ee'] as const)('verifies a %s picture selected from the numbered Build', async mode => {
    const machineKey = mode === 'e2ee' ? randomBytes(32) : null;
    const credentials = { token: 'owner', encryption: machineKey
        ? { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) }
        : null };
    const { row, dataKey } = await storedDocumentHeaderRow({ id: design.artifactId, ownerAccountId: 'owner', mode, credentials });
    const bytes = new TextEncoder().encode('Stored PNG bytes');
    const reference = ArtifactBlobReferenceV1Schema.parse({
        blobId: randomUUID(), mime: 'image/png', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const buildPath = `/v1/artifacts/${design.artifactId}/design-builds/1`;
    const blobPath = `/v1/artifacts/${design.artifactId}/blobs/${reference.blobId}`;
    const content = await sealResourceBinaryContent({ mode, dataKey }, bytes);
    let storedReference = reference;
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path === buildPath) {
            const manifest = dataKey ? { t: 'encrypted', c: encodeBase64(encryptWithDataKey(storedReference, dataKey), 'base64') }
                : { t: 'plain', v: storedReference };
            return { status: 200, data: { number: 1, bytes: bytes.length, createdAt: 1, manifest } };
        }
        if (path === blobPath) return { status: 200, data: { blobId: reference.blobId, content } };
        throw new Error(`Unexpected GET ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (new URL(url).pathname !== '/v1/artifacts/read') throw new Error(`Unexpected POST ${url}`);
        return artifactReadResponse(body, id => id === row.id ? row : null);
    });
    const service = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode }).bindDesignBuilds({
        signal: new AbortController().signal,
        async verifyHome(serverId) { expect(serverId).toBe(design.serverId); },
        async readOriginalImage() { throw new Error('Expected only a stored picture'); },
    });

    const read = () => service.read(design, 1, manifest => ArtifactBlobReferenceV1Schema.parse(manifest));
    await expect(read()).resolves.toMatchObject({ picture: bytes });
    expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([buildPath, blobPath]);
    storedReference = { ...reference, sizeBytes: bytes.length + 1 };
    await expect(read()).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    storedReference = { ...reference, sha256: '0'.repeat(64) };
    await expect(read()).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
});
