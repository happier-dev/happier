import { z } from 'zod/v4';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { defineDesignAccountAction } from './designActions.js';
import { designSessionImageAccess } from './designSourceActions.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignBuildAddressV1Schema, DesignBuildManifestV1Schema, DesignBuildNumberAddressV1Schema,
    DesignBuildSaveInputV1Schema, type DesignBuildManifestV1 } from '../artifacts/designBuildManifestV1.js';

const readInput = DesignBuildNumberAddressV1Schema.extend({
    picture: z.strictObject({ viewId: designId, kind: z.enum(['reference', 'built']) }).optional(),
});

function fail(code: string): never { throw new PluginError({ code }); }

function buildHost(context: PluginAccountActionContext) {
    if (!context.services.designBuilds) fail('artifact_content_unavailable');
    return context.services.designBuilds;
}

function readManifest(value: unknown) {
    const manifest = DesignBuildManifestV1Schema.safeParse(value);
    return manifest.success ? manifest.data : fail('artifact_content_unavailable');
}

async function saveDesignBuild(input: z.infer<typeof DesignBuildSaveInputV1Schema>, context: PluginAccountActionContext) {
    const { requestId, designArtifactRef, sessionId, views, ...facts } = input;
    const viewIds = new Set(views.map(view => view.id));
    const observations = facts.observations ?? [];
    if (viewIds.size !== views.length || !views.some(view => view.reference && view.built)
        || views.some(view => (!view.reference && !view.missing?.reference) || (!view.built && !view.missing?.built))
        || observations.some(({ viewId, also }) => !viewIds.has(viewId) || also?.some(other => !viewIds.has(other.viewId)))
        || new Set(observations.map(observation => observation.id)).size !== observations.length
        || new Set(observations.map(observation => observation.number)).size !== observations.length) {
        fail('artifact_design_build_input_invalid');
    }
    const picturesToSave = views.flatMap(view => [
        ...(view.reference ? [{ image: view.reference, referenceView: view }] : []),
        ...(view.built ? [{ image: view.built, referenceView: undefined }] : []),
    ]);
    const save = buildHost(context).save;
    if (!save) return fail('artifact_content_unavailable');
    return save({
        design: designArtifactRef, requestId, sessionId, images: picturesToSave.map(({ image }) => image),
        reusableReferences(value) {
            const prior = DesignBuildManifestV1Schema.safeParse(value);
            if (!prior.success || !pluginJsonValuesEqual(prior.data.selection, facts.selection)) return [];
            const priorById = new Map(prior.data.views.map(view => [view.id, view]));
            return picturesToSave.map(({ referenceView }) => {
                if (!referenceView) return undefined;
                const view = priorById.get(referenceView.id);
                return view && view.frameId === referenceView.frameId && view.viewportId === referenceView.viewportId
                    && view.modeId === referenceView.modeId && view.state === referenceView.state ? view.reference : undefined;
            });
        },
        manifest(author, pictures) {
            let at = 0;
            return DesignBuildManifestV1Schema.parse({
                v: 1, design: designArtifactRef, author, ...facts,
                views: views.map(({ reference, built, capture, wholePage, seen, measuredViewport, ...view }) => ({
                    ...view,
                    ...(reference ? { reference: pictures[at++] } : {}),
                    ...(built ? { built: {
                        ...pictures[at++],
                        ...(capture === undefined ? {} : { capture }),
                        ...(wholePage === undefined ? {} : { wholePage }),
                        ...(seen === undefined ? {} : { seen }),
                        ...(measuredViewport === undefined ? {} : { measuredViewport }),
                    } } : {}),
                })),
            });
        },
    });
}

async function listDesignBuilds({ designArtifactRef }: z.infer<typeof DesignBuildAddressV1Schema>, context: PluginAccountActionContext) {
    const builds = await buildHost(context).list(designArtifactRef);
    return { builds: builds.map(({ number, createdAt, bytes, manifest }) => {
        const { title, author, pictureBy } = readManifest(manifest);
        return { number, createdAt, bytes, author, ...(title === undefined ? {} : { title }),
            ...(pictureBy === undefined ? {} : { pictureBy }) };
    }) };
}

export async function readDesignBuild({ designArtifactRef, number, picture }: z.infer<typeof readInput>,
    context: PluginAccountActionContext) {
    let manifest: DesignBuildManifestV1 | undefined;
    const opened = await buildHost(context).read(designArtifactRef, number, picture ? value => {
        manifest = readManifest(value);
        const selected = manifest.views.find(view => view.id === picture.viewId)?.[picture.kind];
        if (!selected) fail('artifact_design_build_picture_not_found');
        const { blobId, sha256, sizeBytes, mime } = selected;
        return { blobId, sha256, sizeBytes, mime };
    } : undefined);
    return { number, manifest: manifest ?? readManifest(opened.manifest),
        ...(opened.picture ? { picture: { data: encodeBase64(opened.picture), mime: 'image/png' as const } } : {}) };
}

export const designBuildActions = {
    [ids.builtSave]: defineDesignAccountAction(ids.builtSave, 'Save Build', DesignBuildSaveInputV1Schema, true, saveDesignBuild,
        { changesAccount: true, editsRefArtifact: 'designArtifactRef', scopes: ['global', 'session'],
            surfaces: ['cli', 'mcp', 'agent', 'plugin'],
            sessionTarget: { field: 'sessionId', cardinality: 'one' }, hostAccess: [designSessionImageAccess.id] }),
    [ids.builtList]: defineDesignAccountAction(ids.builtList, 'List Builds', DesignBuildAddressV1Schema, false, listDesignBuilds,
        { returnsContent: 'files' }),
    [ids.builtRead]: defineDesignAccountAction(ids.builtRead, 'Open Build', readInput, false, readDesignBuild,
        { returnsContent: 'files' }),
    [ids.builtDelete]: defineDesignAccountAction(ids.builtDelete, 'Delete Build', DesignBuildNumberAddressV1Schema, true,
        ({ designArtifactRef, number }, context) => buildHost(context).delete(designArtifactRef, number),
        {
            changesAccount: true,
            destructive: true,
            confirmation: {
                title: 'Delete Built',
                numberedTitle: { path: 'number', text: { key: 'plugins.design.actions.deleteBuiltNumber', fallback: 'Delete Built {number}' } },
                confirmLabel: 'Delete',
                inputFields: [{ path: 'designArtifactRef', title: 'Design' }],
            },
        }),
};
