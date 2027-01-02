import { z } from 'zod';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { WorkspaceAddressV1Schema } from '@happier-dev/plugin-sdk/actions';

import {
    decodeDesignPackageV1, mergeDesignWorkMedia, type DesignPackageAssetV1, type DesignPackageFontFaceV1,
} from '../artifacts/designPackageV1.js';
import {
    decodeDesignImageAsset, DESIGN_SVG_IMPORT_MODES, DesignUploadedImageV1Schema, importDesignImageAsset, readDesignWorkspaceImageFolder,
    readGoogleFontAssets, type DesignSvgImportDiagnostic,
} from '../artifacts/designMediaImport.js';
import { readDesignAssetImportFilesV1, type DesignAssetImportDiagnosticV1 } from '../artifacts/designAssetImportFiles.js';
import { designId } from '../artifacts/designMarkup.js';
import { openDesignSystemSnapshot } from '../artifacts/projectDesignPrompt.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import {
    addRepoImage, conflict, defineDesignAccountAction, designActionJsonSchema, designChangesAccount, designArtifactRef, designArtifactRevision, openDesignArtifact, openDesignWorkContent,
    openWork, saveDesignPackageContent,
} from './designActions.js';
import { DesignRepoCheckoutAddressSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, type DesignRepoRef } from './designRepoContracts.js';
import { addDesignRepoMedia, admitDesignRepoCheckout, type DesignRepoCheckout } from './designRepoWork.js';
import { designCheckoutAccess } from './designSourceActions.js';

type AcquiredMedia = Readonly<{
    assets: readonly DesignPackageAssetV1[];
    faces: readonly DesignPackageFontFaceV1[];
    diagnostics?: readonly ImportDiagnostic[];
}>;

type ImportDiagnostic = DesignAssetImportDiagnosticV1 | DesignSvgImportDiagnostic | Readonly<{ path: string; code: 'invalid_image' }>;

export async function addDesignPackageMedia<T>(input: Readonly<{
    snapshot: Pick<ReturnType<typeof decodeDesignPackageV1>, 'snapshot' | 'assets' | 'fontFaces'>;
    revision: ArtifactRevisionV1;
    expectedRevision: ArtifactRevisionV1;
    acquire(): Promise<AcquiredMedia>;
    save(bytes: Uint8Array): Promise<T>;
}>) {
    if (!pluginJsonValuesEqual(input.revision, input.expectedRevision)) conflict(input.expectedRevision, input.revision);
    const work = DesignWorkV1Schema.parse(JSON.parse(input.snapshot.snapshot));
    const acquired = await input.acquire();
    const { bytes, assetIds } = mergeDesignWorkMedia(work, input.snapshot, acquired);
    const result = await input.save(bytes);
    return { ...result, assetIds, ...(acquired.diagnostics?.length ? { diagnostics: acquired.diagnostics } : {}) };
}

const artifactDestination = z.strictObject({ artifactId: z.string().min(1), expectedRevision: designArtifactRevision });
const repoDestination = z.strictObject({ ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema });
const importFile = {
    path: z.string().min(1), mime: z.string().min(1),
    svgMode: z.enum(DESIGN_SVG_IMPORT_MODES).optional(),
    checkout: z.strictObject({ projectKey: designId, workspace: WorkspaceAddressV1Schema }).optional(),
};
const importFolder = { source: DesignRepoCheckoutAddressSchema.extend({ kind: z.literal('repo-folder'), path: z.string().min(1),
    svgMode: z.enum(DESIGN_SVG_IMPORT_MODES).optional() }) };
const artifactFolder = artifactDestination.extend(importFolder);
const repoFolder = repoDestination.extend(importFolder);
const importRepoFolder = z.union([artifactFolder, repoFolder]);
const importImage = z.union([
    artifactDestination.extend(importFile), artifactFolder,
    repoDestination.extend(importFile), repoFolder,
]);
type DesignFileImport = Extract<z.infer<typeof importImage>, { path: string }>;
const family = { family: z.string().min(1) };
const addFont = z.union([
    artifactDestination.extend({ ...family, system: z.strictObject({
        artifactId: z.string().min(1), revision: designArtifactRevision,
    }).optional() }),
    repoDestination.extend(family),
]);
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
        const basis = await openDesignWorkContent(context, input.artifactId, { purpose: 'edit' });
        if (!basis.artifact.access || basis.artifact.access === 'view') {
            throw new PluginError({ code: 'forbidden', message: 'The Artifact is view-only.' });
        }
        return addArtifactMedia(context, basis, input.expectedRevision, acquire);
    }
    const { ref, repoSaveBasis } = input;
    const checkout = await admitDesignRepoCheckout(context, ref, 'write');
    let diagnostics: AcquiredMedia['diagnostics'];
    const saved = await addDesignRepoMedia(checkout, ref, repoSaveBasis, async () => {
        const acquired = await acquire({ ref, checkout });
        diagnostics = acquired.diagnostics;
        return { assets: acquired.assets, fontFaces: acquired.faces };
    });
    return { ...saved, ...(diagnostics?.length ? { diagnostics } : {}) };
}

async function readDesignAssetImportMedia(
    context: PluginInvocationContext,
    input: DesignFileImport,
): Promise<AcquiredMedia> {
    const bytes = input.checkout
        ? (await context.services.worktreeEnvironment?.readFiles?.({ ...input.checkout, paths: [input.path] }))?.[0]
        : await context.services.fs.readFile({ root: 'workspace', relativePath: input.path }, { signal: context.signal });
    if (bytes === undefined) {
        throw new PluginError({ code: 'design_source_unavailable', message: 'Select an image in a checkout available to this Project and Machine.' });
    }
    const imported = await readDesignAssetImportFilesV1({ filename: input.path, mime: input.mime, bytes }, context.signal);
    const diagnostics: ImportDiagnostic[] = [...imported.diagnostics];
    const assets: DesignPackageAssetV1[] = [];
    for (const file of imported.files) {
        try {
            assets.push(importDesignImageAsset(file, input.svgMode, diagnostic => diagnostics.push(diagnostic)));
        } catch (error) {
            if (file.source === 'selected') throw error;
            if (error instanceof PluginError && error.code === 'design_package_invalid') {
                diagnostics.push({ path: file.path, code: 'invalid_image' });
                continue;
            }
            throw error;
        }
    }
    if (assets.length === 0) {
        throw new PluginError({ code: 'design_package_invalid', message: 'The selected archive has no valid supported images.' });
    }
    return { assets, faces: [], ...(diagnostics.length ? { diagnostics } : {}) };
}

const mutation = {
    execution: { target: 'daemon' },
    scopes: ['global', 'session'],
    surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
    // Choosing the files or the font in the person's own design is the answer.
    dangerLevel: 'writesLocal',
    changesAccount: designChangesAccount,
    confirmationWhen: { presentUserUi: false },
} as const;

export const designMediaActions = {
    // Own-Account write like `layers/edit`: a mounted Studio press saves directly; agents and automations are asked.
    [DESIGN_ACTION_IDS.assetsAdd]: defineDesignAccountAction(DESIGN_ACTION_IDS.assetsAdd, { key: 'plugins.design.actions.assets.add', fallback: 'Add Design image' }, addImage, true,
        async (input, context) => {
            const asset = decodeDesignImageAsset(input);
            if ('repoSaveBasis' in input) {
                return addRepoImage(context, input.ref, input.repoSaveBasis, asset);
            }
            return addArtifactMedia(context, await openWork(context, input.ref, { purpose: 'edit' }), input.expectedRevision, async () => ({ assets: [asset], faces: [] }));
        }, { invokingUi: true, editsRefArtifact: true, checkoutDestination: 'ref',
            // The question names the Design and the kind of picture; its bytes stay in the details.
            confirmationFields: [{ path: 'ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } },
                { path: 'mime', title: { key: 'plugins.design.ui.image', fallback: 'Image' },
                    valueLabels: { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'image/svg+xml': 'SVG' } }] }),
    // The Studio's selected checkout can differ from the Machine hosting the mounted page.
    [DESIGN_ACTION_IDS.assetsImportRepoFolder]: defineDesignAccountAction(
        DESIGN_ACTION_IDS.assetsImportRepoFolder, { key: 'plugins.design.actions.assets.import-repo-folder', fallback: 'Import a repository folder into Design' }, importRepoFolder, true,
        async (input, context) => await context.services.actions.execute({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.assetsImport }, input, {
            signal: context.signal, machineId: 'ref' in input ? input.ref.machineId : input.source.machineId, machineAvailability: 'current',
        }) ?? null, { invokingUi: true, surfaces: ['ui', 'agent', 'plugin'] },
    ),
    [DESIGN_ACTION_IDS.assetsImport]: {
        ...mutation, title: { key: 'plugins.design.actions.assets.import', fallback: 'Import Design assets' }, cli: { path: ['design', 'assets', 'import'] },
        confirmation: { title: { key: 'plugins.design.text.importAssetsQuestion', fallback: 'Import assets?' }, body: { key: 'plugins.design.text.saveTheSelectedMediaInThisDesign', fallback: 'Save the selected media in this Design Work.' }, confirmLabel: { key: 'plugins.design.text.import', fallback: 'Import' } },
        hostAccess: [designCheckoutAccess.id], inputSchema: designActionJsonSchema(importImage),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const input = importImage.parse(value);
            return addDaemonMedia(context, input, async destination => {
                if (!('source' in input)) {
                    return readDesignAssetImportMedia(context, input);
                }
                const { source } = input;
                const checkout = destination?.ref.workspaceId === source.workspaceId && destination.ref.machineId === source.machineId
                    ? destination.checkout : await admitDesignRepoCheckout(context, source, 'read');
                return { ...await readDesignWorkspaceImageFolder(checkout, source.path, source.svgMode), faces: [] };
            });
        },
    },
    [DESIGN_ACTION_IDS.fontsAdd]: {
        ...mutation, title: { key: 'plugins.design.actions.fonts.add', fallback: 'Add font to Design' }, cli: { path: ['design', 'fonts', 'add'] },
        confirmation: { title: { key: 'plugins.design.text.addFontQuestion', fallback: 'Add font?' }, body: { key: 'plugins.design.text.saveTheSelectedFontInThisDesign', fallback: 'Save the selected font in this Design Work.' }, confirmLabel: { key: 'bundledPlugins.shared.add', fallback: 'Add' } },
        hostAccess: [designCheckoutAccess.id], inputSchema: designActionJsonSchema(addFont),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const input = addFont.parse(value);
            return addDaemonMedia(context, input, async () => {
                const source = 'system' in input ? input.system : undefined;
                if (!source) return readGoogleFontAssets(context.services.http, input, context.signal);
                const { artifact, bytes } = await openDesignArtifact(context, source.artifactId, source.revision);
                if (artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
                    throw new PluginError({ code: 'design_content_unavailable', message: 'The Design System could not be opened.' });
                }
                const { media } = openDesignSystemSnapshot(artifact.body, bytes);
                const faces = media?.fontFaces.filter(face => face.family === input.family) ?? [];
                if (!faces.length) {
                    throw new PluginError({ code: 'design_content_unavailable', message: 'The selected font is unavailable in the Design System.' });
                }
                const ids = new Set(faces.map(face => face.assetId));
                const assets = [...(media?.assets.values() ?? [])].filter(asset => ids.has(asset.assetId));
                return { assets, faces };
            });
        },
    },
};
