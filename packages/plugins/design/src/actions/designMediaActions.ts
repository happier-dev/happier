import { z } from 'zod/v4';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import {
    decodeDesignPackageV1, encodeDesignPackageV1, type DesignPackageAssetV1, type DesignPackageFontFaceV1,
} from '../artifacts/designPackageV1.js';
import { readDesignWorkspaceImage, readGoogleFontAssets } from '../artifacts/designMediaImport.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import {
    conflict, designActionJsonSchema, designArtifactRevision, openDesignWorkContent, saveDesignPackageContent,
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
    if (!sameStrictJsonValue(input.revision, input.expectedRevision)) conflict(input.expectedRevision, input.revision);
    const work = DesignWorkV1Schema.parse(JSON.parse(input.snapshot.snapshot));
    const added = await input.acquire();
    const assets = new Map(input.snapshot.assets);
    for (const asset of added.assets) assets.set(asset.assetId, asset);
    if (work.assets.some(id => !assets.has(id))) {
        throw new PluginError({ code: 'design_invalid_snapshot', message: 'Import the missing Design assets before saving the package.' });
    }
    const faces = [...input.snapshot.fontFaces];
    for (const face of added.faces) {
        if (!faces.some(existing => sameStrictJsonValue(existing, face))) faces.push(face);
    }
    const assetIds = [...new Set(added.assets.map(asset => asset.assetId))];
    const snapshot = JSON.stringify({ ...work, assets: [...new Set([...work.assets, ...assetIds])] });
    const result = await input.save(encodeDesignPackageV1({ snapshot, assets: [...assets.values()], fontFaces: faces }));
    return { ...result, assetIds };
}

const destination = { artifactId: z.string().min(1), expectedRevision: designArtifactRevision };
const importImage = z.strictObject({
    ...destination, path: z.string().min(1), mime: z.string().min(1),
    checkout: z.strictObject({ projectKey: designId, workspace: WorkspaceAddressV1Schema }).optional(),
});
const addFont = z.strictObject({ ...destination, family: z.string().min(1) });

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
