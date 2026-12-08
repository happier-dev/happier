import { decodeBase64, encodeBase64, readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import { isPortableRelativePath } from '@happier-dev/plugin-sdk/protocol';
import { z } from 'zod/v4';

import { designId } from '../artifacts/designMarkup.js';
import { DesignPackageFontFacesV1Schema, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import { DesignRepoManifestSchema } from '../artifacts/designRepoFormat.js';
import { DesignTokenModesV1Schema } from '../artifacts/designSystemV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';

export const DESIGN_REPO_DIRECTORY = '.happier/designs';
export const DESIGN_REPO_MANIFEST = 'work.json';
export const DESIGN_REPO_MANIFEST_PATH_PATTERN = `${DESIGN_REPO_DIRECTORY}/*/${DESIGN_REPO_MANIFEST}`;
const workspaceAddress = { workspaceId: designId, machineId: designId };
export const DesignRepoCheckoutAddressSchema = z.strictObject(workspaceAddress);
const repoPath = z.string().refine(path => {
    if (!isPortableRelativePath(path) || !path.startsWith(`${DESIGN_REPO_DIRECTORY}/`)) return false;
    const [slug, manifest, ...suffix] = path.slice(DESIGN_REPO_DIRECTORY.length + 1).split('/');
    return !!slug && manifest === DESIGN_REPO_MANIFEST && suffix.length === 0;
});
export const DesignRepoRefSchema = z.strictObject({ kind: z.literal('repo'), ...workspaceAddress, path: repoPath });
export type DesignRepoRef = z.infer<typeof DesignRepoRefSchema>;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const operandPath = z.string().regex(/^(?:frames|assets)\/[^/]+$/u).refine(isPortableRelativePath);
const checkoutPath = z.string().refine(isPortableRelativePath);
export const DesignRepoSaveBasisSchema = z.strictObject({
    manifestHash: sha256, files: z.record(operandPath, sha256),
    systemFiles: z.record(checkoutPath, sha256.nullable()).optional(),
});
export type DesignRepoSaveBasis = z.infer<typeof DesignRepoSaveBasisSchema>;
export const DesignRepoAssetDemandSchema = z.union([z.boolean(), z.literal('scene')]);
export type DesignRepoAssetDemand = z.infer<typeof DesignRepoAssetDemandSchema>;

export const DesignRepoMarkupDiagnosticSchema = z.strictObject({
    code: z.literal('unsupported_markup'), file: operandPath, line: z.number().int().positive(), message: z.string(),
});
export type DesignRepoMarkupDiagnostic = z.infer<typeof DesignRepoMarkupDiagnosticSchema>;

export const DesignRepoActionMediaSchema = z.strictObject({
    assets: z.array(z.strictObject({ assetId: designId, mime: z.string(),
        base64: z.string().refine(value => readPaddedBase64DecodedLength(value) !== null) })),
    fontFaces: DesignPackageFontFacesV1Schema.optional(),
});
type DesignRepoActionMedia = z.infer<typeof DesignRepoActionMediaSchema>;

export function encodeDesignRepoActionMedia(media: Readonly<{
    assets: Iterable<DesignPackageAssetV1>; fontFaces?: readonly DesignPackageFontFaceV1[];
}>): DesignRepoActionMedia {
    return { assets: Array.from(media.assets, ({ assetId, mime, bytes }) => ({ assetId, mime, base64: encodeBase64(bytes) })),
        ...(media.fontFaces === undefined ? {} : { fontFaces: [...media.fontFaces] }) };
}

export function decodeDesignRepoActionMedia(media: DesignRepoActionMedia) {
    return {
        assets: new Map(media.assets.map(({ assetId, mime, base64 }) => [assetId, { assetId, mime, bytes: decodeBase64(base64) }])),
        fontFaces: media.fontFaces ?? [],
    };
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
});
export const DesignRepoWorkReadResultSchema = DesignRepoReadResultSchema.extend({
    header: z.strictObject({ title: z.string(), kind: DesignWorkV1Schema.shape.kind }),
    breakpoints: z.array(z.number().positive()),
    breakpointProjection: z.strictObject({ breakpoints: z.array(z.number().positive()), personalBreakpoints: z.array(z.number().positive()) }).optional(),
});
export const DesignRepoSaveResultSchema = z.strictObject({
    repoSaveBasis: DesignRepoSaveBasisSchema,
    frameRevisions: z.record(designId, z.number().int().positive()),
    workspaceFileWrite: z.strictObject({ workspaceId: designId, path: checkoutPath, hash: sha256 }).optional(),
});
export type DesignRepoSaveResult = z.output<typeof DesignRepoSaveResultSchema>;

export const DesignRepoListResultSchema = z.strictObject({ works: z.array(z.strictObject(repoWorkSummary)) });
