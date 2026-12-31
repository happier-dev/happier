import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactDesignBuildUploadV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ArtifactDesignBuildPictureV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { decodeBinaryUploadMetadataV1, readBinaryUploadFrameV1 } from '@happier-dev/transfers';
import { z } from 'zod/mini';

import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createAccountArtifactStore } from './accountArtifactStore';

afterEach(() => { vi.restoreAllMocks(); });

const design = { artifactId: 'ledger-design', serverId: 'home' };
const sessionId = 'capture-session';
const selection = z.array(ArtifactDesignBuildPictureV1Schema);

function buildHome() {
    const row = {
        id: design.artifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: 'Ledger Design' }),
        body: encodePlainArtifactStoredContent({ body: 'Design work' }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    };
    const parentPath = `/v1/artifacts/${design.artifactId}`;
    const uploads: ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>[] = [];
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
            const index = Number(path.slice(buildsPath.length + 1)) - 1;
            return { status: 200, data: project(uploads[index]!, index) };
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
        return { status: 200, data: { number: uploads.length } };
    });
    return { uploads, blobs, parentReads };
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

it.each([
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
