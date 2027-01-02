import { computeSha256HexDigest, type JsonValue } from '@happier-dev/plugin-sdk';
import {
    EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
    isExternalActionResultWithinResponseEnvelopeLimitV1,
    measureExternalActionResultResponseEnvelopeUtf8BytesV1,
} from '@happier-dev/plugin-sdk/actions';
import { decodeBase64, encodeBase64, readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import { isPortableRelativePath } from '@happier-dev/plugin-sdk/protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod';

import { designId } from '../artifacts/designMarkup.js';
import { DesignPackageFontFacesV1Schema, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import { DesignRepoManifestSchema } from '../artifacts/designRepoFormat.js';
import { DesignBreakpointProjectionSchema, DesignTokenModesV1Schema } from '../artifacts/designSystemV1.js';
import { DesignFrameV1Schema, DesignLayerEditBatchV1Schema, DesignLayerEditV1Schema, DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DesignBulkRowOutcomesSchema } from './designBulkApplyResult.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';

export const DESIGN_REPO_DIRECTORY = '.happier/designs';
export const DESIGN_REPO_MANIFEST = 'work.json';
export const DESIGN_REPO_MANIFEST_PATH_PATTERN = `${DESIGN_REPO_DIRECTORY}/*/${DESIGN_REPO_MANIFEST}`;
const workspaceAddress = { workspaceId: designId, machineId: designId };
export const DesignRepoCheckoutAddressSchema = z.strictObject(workspaceAddress);
const repoPath = z.string().refine(path => {
    if (!isPortableRelativePath(path) || !path.startsWith(`${DESIGN_REPO_DIRECTORY}/`)) return false;
    const [slug, manifest, ...suffix] = path.slice(DESIGN_REPO_DIRECTORY.length + 1).split('/');
    return !!slug && manifest === DESIGN_REPO_MANIFEST && suffix.length === 0;
}, { message: `Must be ${DESIGN_REPO_DIRECTORY}/<id>/${DESIGN_REPO_MANIFEST}` });
export const DesignRepoRefSchema = z.strictObject({ kind: z.literal('repo'), ...workspaceAddress, path: repoPath });
export type DesignRepoRef = z.infer<typeof DesignRepoRefSchema>;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const operandPath = z.string().refine(path => /^(?:frames|assets)\/[^/]+$/u.test(path) && isPortableRelativePath(path),
    { message: 'Must be a portable relative path under frames/ or assets/' });
const checkoutPath = z.string().refine(isPortableRelativePath, { message: 'Keys must be portable relative checkout paths' });
export const DesignRepoSaveBasisSchema = z.strictObject({
    manifestHash: sha256, files: z.record(operandPath, sha256),
    systemFiles: z.record(checkoutPath, sha256.nullable()).optional(),
    assetFiles: z.record(designId, operandPath.refine(path => path.startsWith('assets/'), { message: 'Must be under assets/' })).optional(),
});
export type DesignRepoSaveBasis = z.infer<typeof DesignRepoSaveBasisSchema>;

const repoBulkPin = { ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema };
const DesignRepoBulkWorkSchema = z.strictObject({ ...repoBulkPin, title: z.string(),
    frames: z.array(z.strictObject({ frameId: designId, sourceFrameId: designId, rowIndex: z.number(), frameRevision: z.number(),
        viewportId: z.optional(designId), modeId: z.optional(designId) })) });
export const DesignBulkOutputRowsSchema = z.array(DesignBulkRowOutcomesSchema.element.or(z.strictObject({
    ...repoBulkPin, status: z.literal('created'), rowIndex: z.number().int().nonnegative(), title: z.string().min(1),
})));
export type DesignBulkOutputRow = z.infer<typeof DesignBulkOutputRowsSchema.element>;
export const DesignRepoBulkCreatedSchema = z.strictObject({ works: z.array(DesignRepoBulkWorkSchema), outcomes: DesignBulkOutputRowsSchema });
export const DesignRepoAssetDemandSchema = z.union([
    z.boolean(), z.literal('scene'), z.strictObject({ recover: z.array(designId) }),
]);
export type DesignRepoAssetDemand = z.infer<typeof DesignRepoAssetDemandSchema>;

export const DesignRepoMarkupConfirmationSchema = z.union([z.boolean(), z.array(operandPath)]);
export type DesignRepoMarkupConfirmation = z.infer<typeof DesignRepoMarkupConfirmationSchema>;
export const DesignRepoMarkupDiagnosticSchema = z.strictObject({
    code: z.literal('unsupported_markup'), file: operandPath, frameId: z.optional(designId), line: z.number().int().positive(), message: z.string(),
});
export type DesignRepoMarkupDiagnostic = z.infer<typeof DesignRepoMarkupDiagnosticSchema>;

const DesignRepoInlineAssetSchema = z.strictObject({
    assetId: designId,
    mime: z.string(),
    base64: z.string().refine(value => readPaddedBase64DecodedLength(value) !== null),
});
const DesignRepoDeferredAssetSchema = z.strictObject({
    assetId: designId,
    mime: z.string(),
    transfer: z.strictObject({
        kind: z.literal('repo_asset_chunks'),
        sizeBytes: z.number().int().nonnegative(),
        sha256,
        chunkBytes: z.number().int().positive(),
    }),
});
export const DesignRepoActionMediaSchema = z.strictObject({
    assets: z.array(z.union([DesignRepoInlineAssetSchema, DesignRepoDeferredAssetSchema])),
    fontFaces: DesignPackageFontFacesV1Schema.optional(),
    transfer: z.strictObject({ id: z.string(), paths: z.record(designId, z.string()) }).optional(),
});
export type DesignRepoActionMedia = z.infer<typeof DesignRepoActionMediaSchema>;

export const DesignRepoAssetChunkRequestSchema = z.strictObject({
    assetId: designId,
    transferId: z.string(),
    path: z.string(),
    mime: z.string(),
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive(),
    expectedHash: sha256,
});
export type DesignRepoAssetChunkRequest = z.infer<typeof DesignRepoAssetChunkRequestSchema>;

export const DesignRepoAssetChunkResultSchema = z.strictObject({
    assetId: designId,
    mime: z.string(),
    offset: z.number().int().nonnegative(),
    sizeBytes: z.number().int().nonnegative(),
    sha256,
    base64: z.string().refine(value => readPaddedBase64DecodedLength(value) !== null),
});
export type DesignRepoAssetChunkResult = z.infer<typeof DesignRepoAssetChunkResultSchema>;

/** Derived directly from the shared public Action response ceiling (1 MiB envelope headroom, 3-byte aligned). */
export const DESIGN_REPO_MEDIA_CHUNK_BYTES = Math.floor(
    Math.floor(((EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - 1_048_576) * 3) / 4) / 3,
) * 3;

export function encodeDesignRepoActionMedia(media: Readonly<{
    assets: Iterable<DesignPackageAssetV1>; fontFaces?: readonly DesignPackageFontFaceV1[];
}>): DesignRepoActionMedia {
    return { assets: Array.from(media.assets, ({ assetId, mime, bytes }) => ({ assetId, mime, base64: encodeBase64(bytes) })),
        ...(media.fontFaces === undefined ? {} : { fontFaces: [...media.fontFaces] }) };
}

/**
 * Encodes repo media inline while the complete Action response fits within the
 * shared public response envelope ceiling, switching oversized assets to the
 * transfer-backed chunked carrier without inventing a smaller local image cap.
 */
export function encodeDesignRepoActionMediaForEnvelope(
    envelopeWithoutMedia: Readonly<Record<string, JsonValue>>,
    media: Readonly<{ assets: Iterable<DesignPackageAssetV1 & { sha256?: string }>; fontFaces?: readonly DesignPackageFontFaceV1[];
        transfer?: DesignRepoActionMedia['transfer'] }>,
    deferred: readonly z.infer<typeof DesignRepoDeferredAssetSchema>[] = [],
): DesignRepoActionMedia {
    const assets: DesignRepoActionMedia['assets'] = [...deferred];
    const fontFaces = media.fontFaces === undefined ? undefined : [...media.fontFaces];
    const packed = { assets, ...(fontFaces === undefined ? {} : { fontFaces }), ...(media.transfer ? { transfer: media.transfer } : {}) };
    const emptyArrayEnvelopeBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1([]);
    const entryBytes = (entry: DesignRepoActionMedia['assets'][number]) =>
        measureExternalActionResultResponseEnvelopeUtf8BytesV1([entry]) - emptyArrayEnvelopeBytes;
    let envelopeBytes: number;
    try {
        envelopeBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1({ ...envelopeWithoutMedia, media: packed });
    } catch {
        envelopeBytes = Infinity; // The strict JSON owner will refuse this envelope.
    }
    const candidates = Array.from(media.assets, ({ assetId, mime, bytes, sha256 }, index) => {
        const inline = { assetId, mime, base64: '' };
        const deferred = {
            assetId,
            mime,
            transfer: {
                kind: 'repo_asset_chunks' as const,
                sizeBytes: bytes.length,
                sha256: sha256 ?? '0'.repeat(64),
                chunkBytes: DESIGN_REPO_MEDIA_CHUNK_BYTES,
            },
        };
        // Padded Base64 is unescaped ASCII inside the already measured JSON string.
        const inlineBytes = entryBytes(inline) + Math.ceil(bytes.length / 3) * 4;
        const deferredBytes = entryBytes(deferred);
        envelopeBytes += Math.min(inlineBytes, deferredBytes) + (index + assets.length > 0 ? 1 : 0);
        return { inline, deferred, inlineCost: Math.max(0, inlineBytes - deferredBytes), bytes, sha256 };
    });
    // Reserve the smallest encoding of every asset before spending bytes on an inline prefix.
    for (const { inline, deferred, inlineCost, bytes, sha256 } of candidates) {
        if (inlineCost === 0 || envelopeBytes + inlineCost <= EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) {
            assets.push({ ...inline, base64: encodeBase64(bytes) });
            envelopeBytes += inlineCost;
        } else {
            deferred.transfer.sha256 = sha256 ?? computeSha256HexDigest(bytes);
            assets.push(deferred);
        }
    }
    return packed;
}

export function fitDesignRepoActionMediaForEnvelope(envelope: Readonly<Record<string, JsonValue>>, media: DesignRepoActionMedia) {
    if (isExternalActionResultWithinResponseEnvelopeLimitV1({ ...envelope, media })) return media;
    return encodeDesignRepoActionMediaForEnvelope(envelope, {
        assets: media.assets.flatMap(entry => 'base64' in entry
            ? [{ assetId: entry.assetId, mime: entry.mime, bytes: decodeBase64(entry.base64) }] : []),
        fontFaces: media.fontFaces,
        transfer: media.transfer,
    }, media.assets.filter(entry => 'transfer' in entry));
}

export function decodeDesignRepoActionMedia(media: DesignRepoActionMedia) {
    return {
        assets: new Map(media.assets.map(entry => {
            if (!('base64' in entry)) {
                throw new PluginError({
                    code: 'design_content_unavailable',
                    message: 'A large repository media asset requires transfer resolution before decoding.',
                });
            }
            return [entry.assetId, { assetId: entry.assetId, mime: entry.mime, bytes: decodeBase64(entry.base64) }] as const;
        })),
        fontFaces: media.fontFaces ?? [],
    };
}

export async function resolveDesignRepoActionMedia(
    media: DesignRepoActionMedia,
    readChunk: (request: DesignRepoAssetChunkRequest) => Promise<DesignRepoAssetChunkResult>,
    closeTransfer: (id: string) => Promise<void>,
): Promise<{ assets: Map<string, DesignPackageAssetV1>; fontFaces: DesignPackageFontFaceV1[] }> {
    const assets = new Map<string, DesignPackageAssetV1>();
    try {
        for (const entry of media.assets) {
            if ('base64' in entry) {
                assets.set(entry.assetId, { assetId: entry.assetId, mime: entry.mime, bytes: decodeBase64(entry.base64) });
                continue;
            }
            const { sizeBytes, sha256: expectedHash, chunkBytes } = entry.transfer;
            const transferId = media.transfer?.id;
            const path = media.transfer?.paths[entry.assetId];
            if (!transferId || !path) throw new PluginError({ code: 'source_unavailable', message: 'Reopen this Design with a matching Machine build.' });
            let assembled: Uint8Array | undefined;
            let offset = 0;
            while (offset < sizeBytes) {
                const length = Math.min(chunkBytes, DESIGN_REPO_MEDIA_CHUNK_BYTES, sizeBytes - offset);
                const chunk = await readChunk({ assetId: entry.assetId, transferId, path, mime: entry.mime, offset, length, expectedHash });
                const decoded = decodeBase64(chunk.base64);
                if (chunk.assetId !== entry.assetId || chunk.mime !== entry.mime || chunk.offset !== offset
                    || chunk.sizeBytes !== sizeBytes || chunk.sha256 !== expectedHash || decoded.length !== length) {
                    throw new PluginError({
                        code: 'design_content_unavailable',
                        message: 'The repository media transfer returned an unexpected chunk.',
                    });
                }
                (assembled ??= new Uint8Array(sizeBytes)).set(decoded, offset);
                offset += decoded.length;
            }
            const bytes = assembled ?? new Uint8Array(0);
            if (computeSha256HexDigest(bytes) !== expectedHash) {
                throw new PluginError({
                    code: 'version_mismatch',
                    message: 'The repository media asset changed during transfer. Refresh to open the current version.',
                });
            }
            assets.set(entry.assetId, { assetId: entry.assetId, mime: entry.mime, bytes });
        }
        return { assets, fontFaces: media.fontFaces ?? [] };
    } finally {
        // A failed release cannot hide the transfer's typed failure or completed media.
        if (media.transfer) {
            try { await closeTransfer(media.transfer.id); }
            catch { console.warn('Repository media transfer cleanup failed'); }
        }
    }
}

const repoWorkSummary = { ref: DesignRepoRefSchema, title: z.string() };
export const DesignRepoReadResultSchema = z.strictObject({
    ...repoWorkSummary,
    work: DesignWorkV1Schema,
    diagnostics: z.array(DesignRepoMarkupDiagnosticSchema),
    repoSaveBasis: DesignRepoSaveBasisSchema,
    designSystemRef: DesignRepoManifestSchema.shape.designSystemRef,
    repoTokenModes: DesignTokenModesV1Schema.optional(),
    media: DesignRepoActionMediaSchema.optional(),
    assetMimes: z.record(designId, DesignRepoManifestSchema.shape.assets.valueType.shape.mime).optional(),
});
export const DesignReadRenderTargetSchema = z.strictObject({ frameId: designId });
export const DesignRepoRenderTargetSchema = DesignReadRenderTargetSchema.extend({
    ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema,
    frameRevision: z.number().int().positive(), viewportId: designId, modeId: designId,
});

export const DesignRepoWorkReadResultSchema = DesignRepoReadResultSchema.extend({
    header: z.strictObject({ title: z.string(), kind: DesignWorkV1Schema.shape.kind }),
    breakpoints: z.array(z.number().positive()),
    breakpointProjection: DesignBreakpointProjectionSchema.optional(),
    renderTarget: DesignRepoRenderTargetSchema.optional(),
});
export const DesignRepoSaveResultSchema = z.strictObject({
    repoSaveBasis: DesignRepoSaveBasisSchema,
    frameRevisions: z.record(designId, z.number().int().positive()),
    workspaceFileWrite: z.strictObject({ workspaceId: designId, path: checkoutPath, hash: sha256 }).optional(),
});
export type DesignRepoSaveResult = z.output<typeof DesignRepoSaveResultSchema>;

export const designWorkPages = { roots: DesignWorkV1Schema.shape.roots, nodes: DesignWorkV1Schema.shape.nodes };
export const DesignRepoPagesInputSchema = z.strictObject({
    ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema,
    confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional(), pages: z.strictObject(designWorkPages),
});
export const DesignRepoPagesResultSchema = DesignRepoSaveResultSchema.extend({
    work: DesignWorkV1Schema,
    diagnostics: DesignRepoReadResultSchema.shape.diagnostics.optional(),
});

export const DesignRepoAddImageInputSchema = z.strictObject({
    ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema, image: DesignRepoActionMediaSchema,
});

export const DesignRepoAddImageResultSchema = DesignRepoSaveResultSchema.extend({
    assetIds: z.array(designId),
});

const { frameRevision } = DesignFrameV1Schema.shape;
export const DesignRepoFrameEditInputSchema = z.strictObject({
    ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema,
    confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional(),
    edit: z.strictObject({ frameId: designId, expectedFrameRevision: frameRevision,
        operations: DesignLayerEditBatchV1Schema, allowLocked: z.boolean().optional() }),
});

export const DesignRepoFrameEditResultSchema = DesignRepoSaveResultSchema.extend({
    frameRevision, result: z.strictObject({ inverse: z.array(DesignLayerEditV1Schema) }),
    designCheck: z.strictObject({ action: z.literal(DESIGN_ACTION_IDS.lint), input: z.strictObject({
        ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema, frameId: designId,
        frameRevision, viewportId: designId, modeId: designId,
    }) }).optional(),
    designCheckRead: z.strictObject({ action: z.literal(DESIGN_ACTION_IDS.read), input: z.strictObject({
        ref: DesignRepoRefSchema, includeAssets: z.literal('scene'), renderTarget: DesignReadRenderTargetSchema,
    }) }).optional(),
});

export const DesignRepoListResultSchema = z.strictObject({ works: z.array(z.union([
    z.strictObject(repoWorkSummary),
    z.strictObject({ ref: DesignRepoRefSchema, errorCode: z.literal('design_repo_file_invalid') }),
])) });
export type DesignRepoListResult = z.output<typeof DesignRepoListResultSchema>;
