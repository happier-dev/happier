import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, type DesignPackageReadOptionsV1 } from './designPackageV1.js';
import { DesignWorkV1Schema } from './designWorkV1.js';

function fail(code: string, message: string): never {
    throw new PluginError({ code, message });
}

function decodeSnapshot(snapshot: string) {
    let value: unknown;
    try { value = JSON.parse(snapshot); }
    catch { fail('design_invalid_snapshot', 'The Design snapshot is not valid JSON.'); }
    const result = DesignWorkV1Schema.safeParse(value);
    if (!result.success) fail('design_invalid_snapshot', 'The Design snapshot has an invalid scene or references.');
    return result.data;
}

export function decodeDesignWorkContent<T extends Readonly<{
    header: Readonly<Record<string, unknown>>;
    body: unknown;
}>>(artifact: T, bytes?: Uint8Array, options?: DesignPackageReadOptionsV1 & Readonly<{
    /** A frozen preview carries a Work snapshot too; only a viewer admits it, so no writer ever opens one as a Work. */
    admit?: 'work' | 'work-or-preview';
}>) {
    const kind = artifact.header.kind;
    if (kind !== DESIGN_WORK_ARTIFACT_KIND_V1 && !(options?.admit === 'work-or-preview' && kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1)) {
        fail('design_invalid_snapshot', 'The selected Artifact is not a Design work.');
    }
    if (typeof artifact.body === 'string') {
        return { artifact, work: decodeSnapshot(artifact.body), media: undefined, snapshot: artifact.body };
    }
    if (!artifact.body || typeof artifact.body !== 'object' || !('mime' in artifact.body)
        || artifact.body.mime !== DESIGN_PACKAGE_MIME_V1 || !bytes) {
        fail('design_content_unavailable', 'The Design package could not be opened.');
    }
    const packageContent = decodeDesignPackageV1(bytes, options);
    const work = decodeSnapshot(packageContent.snapshot);
    if (work.assets.some(id => !packageContent.mimeByAssetId.has(id))) {
        fail('design_invalid_snapshot', 'The Design package is missing a referenced asset.');
    }
    return { artifact, work, media: options?.includeAssets === false && !packageContent.rewriteSnapshot ? undefined : packageContent,
        snapshot: packageContent.snapshot };
}
