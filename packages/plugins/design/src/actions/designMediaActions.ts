import { z } from 'zod/v4';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { decodeBase64, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { WorkspaceAddressV1Schema } from '@happier-dev/plugin-sdk/actions';

import {
    createDesignPackageAssetV1, decodeDesignPackageV1, mergeDesignWorkMedia, type DesignPackageAssetV1, type DesignPackageFontFaceV1,
} from '../artifacts/designPackageV1.js';
import { readDesignWorkspaceImage, readGoogleFontAssets } from '../artifacts/designMediaImport.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import {
    conflict, defineDesignAccountAction, designActionJsonSchema, designArtifactRef, designArtifactRevision, openDesignWorkContent,
    openWork, saveDesignPackageContent,
} from './designActions.js';
import { designCheckoutAccess } from './designSourceActions.js';

type AcquiredMedia = Readonly<{
    assets: readonly DesignPackageAssetV1[];
    faces: readonly DesignPackageFontFaceV1[];
}>;

export async function addDesignPackageMedia<T>(input: Readonly<{
    snapshot: Pick<ReturnType<typeof decodeDesignPackageV1>, 'snapshot' | 'assets' | 'fontFaces'>;
    revision: ArtifactRevisionV1;
    expectedRevision: ArtifactRevisionV1;
    acquire(): Promise<AcquiredMedia>;
    save(bytes: Uint8Array): Promise<T>;
}>) {
    if (!pluginJsonValuesEqual(input.revision, input.expectedRevision)) conflict(input.expectedRevision, input.revision);
    const work = DesignWorkV1Schema.parse(JSON.parse(input.snapshot.snapshot));
    const { bytes, assetIds } = mergeDesignWorkMedia(work, input.snapshot, await input.acquire());
    const result = await input.save(bytes);
    return { ...result, assetIds };
}

const destination = { artifactId: z.string().min(1), expectedRevision: designArtifactRevision };
const importImage = z.strictObject({
    ...destination, path: z.string().min(1), mime: z.string().min(1),
    checkout: z.strictObject({ projectKey: designId, workspace: WorkspaceAddressV1Schema }).optional(),
});
const addFont = z.strictObject({ ...destination, family: z.string().min(1) });
/** A raster image the person chose in Studio, as base64 bytes. SVG enters a Work as sanitized markup, never as an asset. */
const addImage = z.strictObject({
    ref: designArtifactRef, expectedRevision: designArtifactRevision,
    mime: z.enum(['image/png', 'image/jpeg', 'image/webp']), data: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/u),
});

function isRasterImage(mime: z.infer<typeof addImage>['mime'], bytes: Uint8Array): boolean {
    const matches = (signature: readonly number[], offset = 0) => signature.every((byte, index) => bytes[index + offset] === byte);
    if (mime === 'image/png') return matches([137, 80, 78, 71, 13, 10, 26, 10]);
    if (mime === 'image/jpeg') return matches([255, 216, 255]);
    return matches([82, 73, 70, 70]) && matches([87, 69, 66, 80], 8);
}

async function addMedia(
    context: PluginInvocationContext,
    input: Pick<z.infer<typeof addFont>, 'artifactId' | 'expectedRevision'>,
    acquire: () => Promise<AcquiredMedia>,
) {
    const { artifact, work, media } = await openDesignWorkContent(context, input.artifactId);
    if (!artifact.access || artifact.access === 'view') {
        throw new PluginError({ code: 'forbidden', message: 'The Artifact is view-only.' });
    }
    return addDesignPackageMedia({
        snapshot: media ?? { snapshot: JSON.stringify(work), assets: new Map(), fontFaces: [] },
        revision: artifact.revision, expectedRevision: input.expectedRevision, acquire,
        save: bytes => saveDesignPackageContent(context, artifact, bytes),
    });
}

const mutation = {
    execution: { target: 'daemon' },
    scopes: ['global', 'session'],
    surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
    dangerLevel: 'writesRemote',
} as const;

export const designMediaActions = {
    // Own-Account write like `layers/edit`: a mounted Studio press saves directly; agents and automations are asked.
    [DESIGN_ACTION_IDS.assetsAdd]: defineDesignAccountAction(DESIGN_ACTION_IDS.assetsAdd, 'Add Design image', addImage, true,
        async (input, context) => {
            const bytes = decodeBase64(input.data);
            if (!isRasterImage(input.mime, bytes)) {
                throw new PluginError({ code: 'design_package_invalid', message: 'The image does not match its file type.' });
            }
            const { artifact, work, media } = await openWork(context, input.ref);
            return addDesignPackageMedia({
                snapshot: media ?? { snapshot: JSON.stringify(work), assets: new Map(), fontFaces: [] },
                revision: artifact.revision, expectedRevision: input.expectedRevision,
                acquire: async () => ({ assets: [createDesignPackageAssetV1(input.mime, bytes)], faces: [] }),
                save: saved => saveDesignPackageContent(context, artifact, saved),
            });
        }),
    [DESIGN_ACTION_IDS.assetsImport]: {
        ...mutation, title: 'Import Design image', cli: { path: ['design', 'assets', 'import'] },
        confirmation: { title: 'Import image?', body: 'Save the selected image in this Design Work.', confirmLabel: 'Import' },
        hostAccess: [designCheckoutAccess.id], inputSchema: designActionJsonSchema(importImage),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const input = importImage.parse(value);
            return addMedia(context, input, async () => ({
                assets: [await readDesignWorkspaceImage(context.services, input, context.signal)], faces: [],
            }));
        },
    },
    [DESIGN_ACTION_IDS.fontsAdd]: {
        ...mutation, title: 'Add Google Font to Design', cli: { path: ['design', 'fonts', 'add'] },
        confirmation: { title: 'Add font?', body: 'Save the selected font in this Design Work.', confirmLabel: 'Add' },
        inputSchema: designActionJsonSchema(addFont),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const input = addFont.parse(value);
            return addMedia(context, input, () => readGoogleFontAssets(context.services.http, input, context.signal));
        },
    },
};
