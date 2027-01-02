import type { ArtifactBodyEnvelopeV1, ArtifactBodyV1 } from '../artifacts/artifactBinaryV1.js';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import type { BinaryBlobStoredContentV1 } from '../storage/binaryBlobV1.js';
import type { CloudDesignPreviewPublicationCreateV1, CloudDesignPreviewPublicationUpdateV1,
    CloudDesignPreviewPublicationV1 } from './storedContentPublicShareV1.js';

export type FrozenCloudDesign = Readonly<{
    header: Readonly<Record<string, unknown>>;
    body: ArtifactBodyV1;
    binary?: Uint8Array;
}>;

type DesignPublicationCodec = Readonly<{
    decryptHeaderRaw(ciphertext: string): Promise<Readonly<Record<string, unknown>> | null>;
    decryptBody(ciphertext: string): Promise<ArtifactBodyEnvelopeV1 | null>;
    encryptHeader(header: FrozenCloudDesign['header']): Promise<string>;
    encryptBody(body: ArtifactBodyEnvelopeV1): Promise<string>;
    sealBinary(bytes: Uint8Array): Promise<BinaryBlobStoredContentV1>;
}>;

type DesignPublicationFailure = (code: string) => Error;
type PublicationTarget = Readonly<{ artifactId: string; shareId: string }>;

/** The public Cloud copy never carries where the owner listed the preview: that address can belong to a private service. */
function publicCloudHeader({ publishedAs: _publishedAs, ...header }: FrozenCloudDesign['header']): FrozenCloudDesign['header'] {
    return header;
}

export async function sealFrozenCloudDesign(source: FrozenCloudDesign, codec: DesignPublicationCodec,
    randomBlobId: () => string, failure: DesignPublicationFailure,
): Promise<Pick<CloudDesignPreviewPublicationCreateV1, 'header' | 'body' | 'blob'>> {
    if (source.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) throw failure('artifact_kind_not_shareable');
    const header = await codec.encryptHeader(publicCloudHeader(source.header));
    if (typeof source.body === 'string') return { header, body: await codec.encryptBody({ body: source.body }) };
    if (!source.binary) throw failure('artifact_content_unavailable');
    // The destination owns its own immutable blob IDs, including on an explicit re-publish of the same source revision.
    const blobId = randomBlobId();
    const [body, content] = await Promise.all([
        codec.encryptBody({ body: { ...source.body, blobId } }),
        codec.sealBinary(source.binary),
    ]);
    if (content.t !== 'encrypted') throw failure('artifact_content_unavailable');
    return { header, body, blob: { blobId, content } };
}

export async function refreshFrozenCloudDesign({ artifactId, shareId, source, signal, read, openDataKey, update,
    createCodec, randomBlobId, failure }: PublicationTarget & Readonly<{
    source: FrozenCloudDesign;
    signal?: AbortSignal;
    read(artifactId: string, signal?: AbortSignal): Promise<CloudDesignPreviewPublicationV1 | null>;
    openDataKey(encryptedDataKey: string, signal?: AbortSignal): Promise<Uint8Array | null>;
    update(target: PublicationTarget, update: CloudDesignPreviewPublicationUpdateV1,
        signal?: AbortSignal): Promise<CloudDesignPreviewPublicationV1>;
    createCodec(dataKey: Uint8Array): DesignPublicationCodec;
    randomBlobId(): string;
    failure: DesignPublicationFailure;
}>): Promise<CloudDesignPreviewPublicationV1> {
    const current = await read(artifactId, signal);
    if (!current) throw failure('public_share_unavailable');
    if (current.publicShare.id !== shareId || current.publicShare.subject.kind !== 'artifact'
        || current.publicShare.subject.id !== artifactId) throw failure('public_share_subject_mismatch');
    const dataKey = await openDataKey(current.dataEncryptionKey, signal);
    if (!dataKey) throw failure('artifact_encryption_material_unavailable');
    try {
        if (!current.header || !current.body) throw failure('artifact_content_unavailable');
        const codec = createCodec(dataKey);
        const [headerContent, bodyContent] = await Promise.all([
            codec.decryptHeaderRaw(current.header), codec.decryptBody(current.body),
        ]);
        if (!headerContent || !bodyContent) throw failure('artifact_content_unavailable');
        // Blob IDs belong to each storage destination; every other frozen body field must match.
        const capturedBody = typeof source.body === 'object' && bodyContent.body !== null && typeof bodyContent.body === 'object'
            ? { ...source.body, blobId: bodyContent.body.blobId } : source.body;
        signal?.throwIfAborted();
        if (pluginJsonValuesEqual(headerContent, publicCloudHeader(source.header)) && pluginJsonValuesEqual(bodyContent.body, capturedBody)) return current;
        const { header, body, blob } = await sealFrozenCloudDesign(source, codec, randomBlobId, failure);
        signal?.throwIfAborted();
        return await update({ artifactId, shareId }, {
            header: { content: header, expectedVersion: current.headerVersion },
            body: { content: body, expectedVersion: current.bodyVersion }, blob: blob ?? null,
        }, signal);
    } finally {
        dataKey.fill(0);
    }
}
