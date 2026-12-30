import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, type DesignPackageReadOptionsV1 } from './designPackageV1.js';
import { type DesignWorkV1, DesignWorkV1Schema, findMissingDesignParameterDefaults } from './designWorkV1.js';

function fail(code: string, message: string): never {
    throw new PluginError({ code, message });
}

function decodeSnapshot(snapshot: string) {
    let value: unknown;
    try { value = JSON.parse(snapshot); }
    catch { fail('design_invalid_snapshot', 'The Design snapshot is not valid JSON.'); }
    let result = DesignWorkV1Schema.safeParse(value);
    if (!result.success && result.error.issues.every(({ code, path: [root, , field] }) => code === 'custom' && root === 'parameters'
        && (field === 'defaultAssetId' || field === 'defaultModeId'))) {
        // The rest of the scene is sound: a field whose default is gone opens without one.
        const work = value as DesignWorkV1;
        for (const { index, field } of findMissingDesignParameterDefaults(work)) Reflect.deleteProperty(work.parameters![index]!, field);
        snapshot = JSON.stringify(work);
        result = DesignWorkV1Schema.safeParse(work);
    }
    if (!result.success) fail('design_invalid_snapshot', 'The Design snapshot has an invalid scene or references.');
    return { work: result.data, snapshot };
}

type PackageContent = ReturnType<typeof decodeDesignPackageV1>;
type DecodedDesignWork<T> = Readonly<{
    artifact: T;
    work: DesignWorkV1;
    snapshot: string;
    media?: PackageContent;
}> & Partial<Pick<PackageContent, 'mimeByAssetId' | 'sha256ByImageId' | 'fontFaces'>>;

export function decodeDesignWorkContent<T extends Readonly<{
    header: Readonly<Record<string, unknown>>;
    body: unknown;
}>>(artifact: T, bytes?: Uint8Array, options?: DesignPackageReadOptionsV1 & Readonly<{
    /** A frozen preview carries a Work snapshot too; only a viewer admits it, so no writer ever opens one as a Work. */
    admit?: 'work' | 'work-or-preview';
}>): DecodedDesignWork<T> {
    const kind = artifact.header.kind;
    if (kind !== DESIGN_WORK_ARTIFACT_KIND_V1 && !(options?.admit === 'work-or-preview' && kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1)) {
        fail('design_invalid_snapshot', 'The selected Artifact is not a Design work.');
    }
    if (typeof artifact.body === 'string') {
        return { artifact, ...decodeSnapshot(artifact.body), media: undefined, sha256ByImageId: undefined };
    }
    if (!artifact.body || typeof artifact.body !== 'object' || !('mime' in artifact.body)
        || artifact.body.mime !== DESIGN_PACKAGE_MIME_V1 || !bytes) {
        fail('design_content_unavailable', 'The Design package could not be opened.');
    }
    const opened = decodeDesignPackageV1(bytes, options);
    const { work, snapshot } = decodeSnapshot(opened.snapshot);
    const packageContent = { ...opened, snapshot };
    if (work.assets.some(id => !packageContent.mimeByAssetId.has(id))) {
        fail('design_invalid_snapshot', 'The Design package is missing a referenced asset.');
    }
    return { artifact, work, snapshot, mimeByAssetId: opened.mimeByAssetId,
        sha256ByImageId: opened.sha256ByImageId, fontFaces: opened.fontFaces,
        media: options?.includeAssets === false && !packageContent.rewriteSnapshot ? undefined : packageContent };
}
