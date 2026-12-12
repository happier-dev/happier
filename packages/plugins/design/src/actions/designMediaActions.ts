import { z } from 'zod/v4';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { WorkspaceAddressV1Schema } from '@happier-dev/plugin-sdk/actions';

import {
    decodeDesignPackageV1, includeDesignWorkAssetIds, mergeDesignWorkMedia, type DesignPackageAssetV1, type DesignPackageFontFaceV1,
} from '../artifacts/designPackageV1.js';
import {
    decodeDesignImageAsset, DesignUploadedImageV1Schema, readDesignWorkspaceImage, readDesignWorkspaceImageFolder, readGoogleFontAssets,
} from '../artifacts/designMediaImport.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import {
    conflict, defineDesignAccountAction, designActionJsonSchema, designArtifactRef, designArtifactRevision, openDesignWorkContent,
    openWork, readMutation, save, saveDesignPackageContent,
} from './designActions.js';
import { DesignRepoCheckoutAddressSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, type DesignRepoRef } from './designRepoContracts.js';
import { admitDesignRepoCheckout, openDesignRepoWork, saveDesignRepoWork, type DesignRepoCheckout } from './designRepoWork.js';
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

const artifactDestination = z.strictObject({ artifactId: z.string().min(1), expectedRevision: designArtifactRevision });
const repoDestination = z.strictObject({ ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema });
const importFile = {
    path: z.string().min(1), mime: z.string().min(1),
    checkout: z.strictObject({ projectKey: designId, workspace: WorkspaceAddressV1Schema }).optional(),
};
const importFolder = { source: DesignRepoCheckoutAddressSchema.extend({ kind: z.literal('repo-folder'), path: z.string().min(1) }) };
const artifactFolder = artifactDestination.extend(importFolder);
const repoFolder = repoDestination.extend(importFolder);
const importRepoFolder = z.union([artifactFolder, repoFolder]);
const importImage = z.union([
    artifactDestination.extend(importFile), artifactFolder,
    repoDestination.extend(importFile), repoFolder,
]);
const family = { family: z.string().min(1) };
const addFont = z.union([artifactDestination.extend(family), repoDestination.extend(family)]);
const addImage = z.union([
    z.strictObject({ ref: designArtifactRef, expectedRevision: designArtifactRevision, ...DesignUploadedImageV1Schema.shape }),
    repoDestination.extend(DesignUploadedImageV1Schema.shape),
]);

function addArtifactMedia(
    context: Parameters<typeof openDesignWorkContent>[0],
    { artifact, work, media }: Awaited<ReturnType<typeof openDesignWorkContent>>,
    expectedRevision: ArtifactRevisionV1,
    acquire: () => Promise<AcquiredMedia>,
) {
    return addDesignPackageMedia({
        snapshot: media ?? { snapshot: JSON.stringify(work), assets: new Map(), fontFaces: [] },
        revision: artifact.revision, expectedRevision, acquire,
        save: bytes => saveDesignPackageContent(context, artifact, bytes),
    });
}

type MediaDestination = z.infer<typeof artifactDestination> | z.infer<typeof repoDestination>;
type OpenRepoDestination = Readonly<{ ref: DesignRepoRef; checkout: DesignRepoCheckout }>;

async function addDaemonMedia(context: PluginInvocationContext, input: MediaDestination,
    acquire: (destination?: OpenRepoDestination) => Promise<AcquiredMedia>) {
    if ('artifactId' in input) {
        const basis = await openDesignWorkContent(context, input.artifactId);
        if (!basis.artifact.access || basis.artifact.access === 'view') {
            throw new PluginError({ code: 'forbidden', message: 'The Artifact is view-only.' });
        }
        return addArtifactMedia(context, basis, input.expectedRevision, acquire);
    }
    const { ref, repoSaveBasis } = input;
    const checkout = await admitDesignRepoCheckout(context, ref, 'write');
    const { work: before } = await openDesignRepoWork(checkout, ref, {
        includeAssets: false,
        repoSaveBasis: {
            manifestHash: repoSaveBasis.manifestHash,
            files: {},
            ...(repoSaveBasis.systemFiles ? { systemFiles: repoSaveBasis.systemFiles } : {}),
        },
    });
    const { assets, faces } = await acquire({ ref, checkout });
    const assetIds = [...new Set(assets.map(asset => asset.assetId))];
    const saved = await saveDesignRepoWork(checkout, { ref, repoSaveBasis, before, work: includeDesignWorkAssetIds(before, assetIds),
        media: { assets, fontFaces: faces } });
    return { ...saved, assetIds };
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
            const asset = decodeDesignImageAsset(input);
            if ('repoSaveBasis' in input) {
                const basis = await readMutation(context, input, { includeAssets: false });
                const work = includeDesignWorkAssetIds(basis.work, [asset.assetId]);
                const saved = await save(context, basis, work, undefined, { assets: new Map([[asset.assetId, asset]]), fontFaces: [] });
                return { ...saved, assetIds: [asset.assetId] };
            }
            return addArtifactMedia(context, await openWork(context, input.ref), input.expectedRevision, async () => ({ assets: [asset], faces: [] }));
        }),
    // The Studio's selected checkout can differ from the Machine hosting the mounted page.
    [DESIGN_ACTION_IDS.assetsImportRepoFolder]: defineDesignAccountAction(
        DESIGN_ACTION_IDS.assetsImportRepoFolder, 'Import a repository folder into Design', importRepoFolder, true,
        async (input, context) => await context.services.actions.execute({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.assetsImport }, input, {
            signal: context.signal, machineId: 'ref' in input ? input.ref.machineId : input.source.machineId, machineAvailability: 'current',
        }) ?? null, { surfaces: ['ui'] },
    ),
    [DESIGN_ACTION_IDS.assetsImport]: {
        ...mutation, title: 'Import Design image', cli: { path: ['design', 'assets', 'import'] },
        confirmation: { title: 'Import image?', body: 'Save the selected image in this Design Work.', confirmLabel: 'Import' },
        hostAccess: [designCheckoutAccess.id], inputSchema: designActionJsonSchema(importImage),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const input = importImage.parse(value);
            return addDaemonMedia(context, input, async destination => {
                if (!('source' in input)) {
                    return { assets: [await readDesignWorkspaceImage(context.services, input, context.signal)], faces: [] };
                }
                const { source } = input;
                const checkout = destination?.ref.workspaceId === source.workspaceId && destination.ref.machineId === source.machineId
                    ? destination.checkout : await admitDesignRepoCheckout(context, source, 'read');
                return { assets: await readDesignWorkspaceImageFolder(checkout, source.path), faces: [] };
            });
        },
    },
    [DESIGN_ACTION_IDS.fontsAdd]: {
        ...mutation, title: 'Add Google Font to Design', cli: { path: ['design', 'fonts', 'add'] },
        confirmation: { title: 'Add font?', body: 'Save the selected font in this Design Work.', confirmLabel: 'Add' },
        hostAccess: [designCheckoutAccess.id], inputSchema: designActionJsonSchema(addFont),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const input = addFont.parse(value);
            return addDaemonMedia(context, input, () => readGoogleFontAssets(context.services.http, input, context.signal));
        },
    },
};
