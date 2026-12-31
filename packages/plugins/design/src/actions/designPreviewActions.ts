import {
    CloudDesignPreviewDestinationV1ProtocolSchema, CloudDesignPreviewDestinationV1Schema,
    DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_PREVIEW_PHOTO_DELIVERY_V1, readDesignPreviewPhotoDeliveryV1,
    type CloudDesignPreviewDestinationV1,
} from '@happier-dev/plugin-sdk/resources';
import { isPluginError, PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import {
    defineAccountCollection,
    PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
    PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1,
} from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, encodeBase64, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage, type PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { z } from 'zod/v4';

import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { freezeDesignPreview } from '../artifacts/freezeDesignPreview.js';
import { freezePublishedDesignTemplateV1 } from '../artifacts/publishedDesignContentV1.js';
import { designWorkWithEffectiveTokens } from '../render/resolveDesignRenderScene.js';
import { designWorkWithEffectiveViewports } from '../ui/editor/designWorkProjection.js';
import { DESIGN_COLLECTION_MIGRATIONS, DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID } from '../collectionMigrations.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import type { DesignPreviewListResult } from './designPreviewContracts.js';
import {
    completed, createDesignSnapshotArtifact, defineDesignAccountAction, designArtifactRef, designArtifactRevision,
    designRepoSaveBasis, designRepoWorkRef, type DesignWorkRefV1,
    openDesignArtifact, openWork, readDesignSettings, readMutation, readWorkBreakpoints, saveDesignPackageContent, saveDesignSnapshotContent,
} from './designActions.js';

const previewReadOptions = { verifyAllObserved: true, includeAssets: true, repoAssetDemand: 'scene' } as const;
const freezeInput = z.union([
    z.strictObject({ ref: designArtifactRef }),
    z.strictObject({ ref: designRepoWorkRef, repoSaveBasis: designRepoSaveBasis }),
]);
const publishOptions = {
    cloudDestination: z.optional(CloudDesignPreviewDestinationV1Schema),
    cloudShareId: z.string().min(1).optional(),
    sharerName: z.string().min(1).optional(),
    unsplashPhotoDelivery: z.enum(DESIGN_PREVIEW_PHOTO_DELIVERY_V1).optional(),
};
const publishInput = z.union([
    z.strictObject({ ref: designArtifactRef, expectedRevision: designArtifactRevision, existingPreviewRef: designArtifactRef.optional(), ...publishOptions }),
    z.strictObject({ ref: designRepoWorkRef, repoSaveBasis: designRepoSaveBasis, existingPreviewRef: designArtifactRef.optional(), ...publishOptions }),
    z.strictObject({ existingPreviewRef: designArtifactRef, ...publishOptions }),
]);

const id = defineProtocolString({ minLength: 1 });
const repoSource = defineProtocolObject({ kind: defineProtocolLiteral('repo'), workspaceId: id, machineId: id, path: id }, { policy: 'closed' });
export const designPreviewSources = defineAccountCollection({
    id: 'preview-sources', schemaVersion: 3, readableSchemaVersions: [1, 2], rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    schema: defineProtocolObject({ id, workArtifactId: id.optional(), repo: repoSource.optional(),
        cloudDestination: CloudDesignPreviewDestinationV1ProtocolSchema.optional() }, { policy: 'closed' }),
    migrations: DESIGN_COLLECTION_MIGRATIONS['preview-sources'],
    migrationArtifact: { artifactId: DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID, exportName: 'collectionMigrations' },
});

function unavailableSource(): never {
    throw new PluginError({ code: 'design_preview_source_unavailable', message: 'The source Work for this preview is unavailable.' });
}

function sameSource(left: DesignWorkRefV1, right: DesignWorkRefV1): boolean {
    return left.kind === 'repo' || right.kind === 'repo' ? pluginJsonValuesEqual(left, right)
        : left.serverId === right.serverId && left.artifactId === right.artifactId;
}

function associatedWork({ repo, workArtifactId }: Readonly<{ repo?: unknown; workArtifactId?: string }>, serverId: string): DesignWorkRefV1 | undefined {
    if (repo && workArtifactId) return undefined;
    if (repo) return designRepoWorkRef.parse(repo);
    if (workArtifactId) return { serverId, artifactId: workArtifactId };
}

export async function readHomeDesignPreviewWorkArtifactId(
    storage: Pick<PluginAccountStorageScope, 'collection'>,
    preview: Readonly<{ serverId: string; artifactId: string }>,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const association = await storage.collection(designPreviewSources).get(preview.artifactId, { signal });
    if (!association || association.value.cloudDestination) return undefined;
    const work = associatedWork(association.value, preview.serverId);
    return work && 'artifactId' in work ? work.artifactId : undefined;
}

type PreviewWork = Awaited<ReturnType<typeof openWork>>;

function ownedPreviewSource(basis: PreviewWork) {
    const artifact = 'artifact' in basis ? basis.artifact : undefined;
    // Publishing a frozen copy belongs to the source owner. Copying a Team grant must not confer it.
    if (artifact && artifact.access !== 'owner') {
        throw new PluginError({ code: 'forbidden', message: 'Only the Design Work owner can publish a frozen public preview.' });
    }
    const header = 'artifact' in basis ? basis.artifact.header : basis.header;
    return {
        title: typeof header.title === 'string' ? header.title : 'Design preview',
        sourceVersion: artifact?.revision.bodyVersion,
        publishedAs: artifact?.header.publishedAs,
    };
}

async function effectivePreviewWork(context: PluginAccountActionContext, serverId: string, basis: PreviewWork,
    preferences: ReturnType<typeof readDesignSettings>) {
    const viewports = await readWorkBreakpoints(context, serverId, basis, preferences);
    return designWorkWithEffectiveTokens(
        designWorkWithEffectiveViewports(basis.work, viewports),
        'repoSaveBasis' in basis ? basis.repoTokenModes : undefined,
    );
}

export const designPreviewActions = {
    // Store review consumes the public bytes from the preview owner without saving a preview.
    [ids.previewFreeze]: defineDesignAccountAction(ids.previewFreeze,
        { key: 'plugins.design.actions.work.read', fallback: 'Read Design work' }, freezeInput, false, async (input, context) => {
            const serverId = context.accountScope?.serverId;
            if (!serverId) unavailableSource();
            const preferences = readDesignSettings(context);
            void preferences.catch(() => undefined);
            const basis = 'repoSaveBasis' in input ? await readMutation(context, input, previewReadOptions)
                : await openWork(context, input.ref, previewReadOptions);
            const { title, sourceVersion, publishedAs } = ownedPreviewSource(basis);
            const work = await effectivePreviewWork(context, serverId, basis, preferences);
            const bytes = freezePublishedDesignTemplateV1(work, basis.media);
            return {
                name: title,
                version: String(sourceVersion ?? 1),
                contentBase64: encodeBase64(bytes),
                ...(publishedAs === undefined ? {} : { publishedAs }),
            };
        }, { invokingUi: true, settings: true, surfaces: ['ui', 'agent', 'plugin'], returnsContent: 'files',
            description: 'Returns the file that publishing this Design would contain, as base64, without publishing it. To look at a Design, use work/read.' }),
    /** The frozen previews published from one Work, newest first: the association lives only in `preview-sources`. */
    [ids.previewList]: defineDesignAccountAction(ids.previewList, { key: 'plugins.design.actions.preview.list', fallback: 'List Design previews' }, z.strictObject({ ref: z.union([designArtifactRef, designRepoWorkRef]) }), false,
        async ({ ref }, context): Promise<DesignPreviewListResult> => {
            const serverId = context.accountScope?.serverId;
            if (!serverId || ('serverId' in ref && ref.serverId !== serverId)) unavailableSource();
            const { signal } = context;
            const sources = requireAccountStorage(context, {
                code: 'design_preview_source_unavailable', message: 'Preview sources need Account storage.',
            }).collection(designPreviewSources);
            const matching = new Map<string, CloudDesignPreviewDestinationV1 | undefined>();
            let sourceCursor: string | undefined;
            do {
                const page = await sources.query({
                    index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1,
                    order: 'desc',
                    limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
                    ...(sourceCursor ? { cursor: sourceCursor } : {}),
                }, { signal });
                for (const row of page.rows) {
                    const source = associatedWork(row.value, serverId);
                    if (source && sameSource(ref, source)) matching.set(row.value.id, row.value.cloudDestination);
                }
                sourceCursor = page.nextCursor;
            } while (sourceCursor);
            if (matching.size === 0) return { previews: [] };
            const { items } = completed(await context.services.actions.execute('artifact.list', {
                artifactIds: [...matching.keys()],
            }, { signal }));
            const homePreviews: DesignPreviewListResult['previews'][number][] = [];
            const cloudPreviews: NonNullable<DesignPreviewListResult['cloudPreviews']>[number][] = [];
            for (const { artifactId, header, updatedAt } of [...items].sort((left, right) => right.updatedAt - left.updatedAt)) {
                if (header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) continue;
                const destination = matching.get(artifactId);
                const { reviewQuestion: text, frozenAt: at } = header;
                const question = typeof text === 'string' && typeof at === 'number' ? { question: { text, at } } : {};
                if (destination) cloudPreviews.push({ artifactId, cloudDestination: destination, ...question });
                else homePreviews.push({ artifactId, frozenAt: updatedAt, ...question });
            }
            return { previews: homePreviews, ...(cloudPreviews.length ? { cloudPreviews } : {}) };
        }, { invokingUi: true }),
    [ids.previewPublish]: {
        ...defineDesignAccountAction(ids.previewPublish, { key: 'plugins.design.actions.preview.publish', fallback: 'Publish Design preview' }, publishInput, true, async (input, context) => {
            const { existingPreviewRef, cloudDestination, cloudShareId } = input;
            const serverId = context.accountScope?.serverId;
            if (!serverId) unavailableSource();
            const { signal } = context;
            const sources = requireAccountStorage(context, {
                code: 'design_preview_source_unavailable', message: 'Preview sources need Account storage.',
            }).collection(designPreviewSources);
            let sourceRef = 'ref' in input ? input.ref : undefined;
            if (existingPreviewRef) {
                if (existingPreviewRef.serverId !== serverId) unavailableSource();
                const association = await sources.get(existingPreviewRef.artifactId, { signal });
                if (!association) unavailableSource();
                if (!pluginJsonValuesEqual(association.value.cloudDestination ?? null, cloudDestination ?? null)) unavailableSource();
                const associatedRef = associatedWork(association.value, serverId);
                if (!associatedRef || (sourceRef && !sameSource(sourceRef, associatedRef))) unavailableSource();
                sourceRef = associatedRef;
            }
            if (!sourceRef) unavailableSource();
            const previewRead = existingPreviewRef ? openDesignArtifact(context, existingPreviewRef.artifactId, undefined, { purpose: 'edit' }) : undefined;
            const basisRead = 'ref' in input ? readMutation(context, input, { ...previewReadOptions, purpose: 'read' })
                : openWork(context, sourceRef, previewReadOptions);
            // Both reads use the verified association. Preserve the existing preview's refusal if both fail.
            void basisRead.catch(() => undefined);
            const preview = previewRead && await previewRead;
            if (preview) {
                if (preview.artifact.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) unavailableSource();
                if (preview.artifact.access !== 'owner') throw new PluginError({ code: 'forbidden' });
            }
            const preferences = readDesignSettings(context);
            void preferences.catch(() => undefined);
            const basis = await basisRead;
            // The Work version this freezes, so the owner can tell how far the Work has moved on since.
            const { title, sourceVersion } = ownedPreviewSource(basis);
            const unsplashPhotoDelivery = input.unsplashPhotoDelivery
                ?? (preview && readDesignPreviewPhotoDeliveryV1(preview.artifact.header)) ?? 'embedded';
            const reviewQuestion = 'artifact' in basis ? basis.artifact.header.reviewQuestion : undefined;
            const previousName = preview?.artifact.header.sharerName;
            const sharerName = input.sharerName ?? (typeof previousName === 'string' ? previousName : undefined);
            const asked: { reviewQuestion?: string } = typeof reviewQuestion === 'string' && reviewQuestion.trim() ? { reviewQuestion } : {};
            const facts = {
                kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title, unsplashPhotoDelivery,
                ...(sourceVersion === undefined ? {} : { sourceVersion }), ...asked,
                ...(sharerName === undefined ? {} : { sharerName }),
            };
            // The copy carries when it was frozen, so a destination serving an older copy reports that copy's facts.
            const header = { ...facts, frozenAt: Date.now() };
            const frozen = { at: header.frozenAt, ...(sourceVersion === undefined ? {} : { version: sourceVersion }) };
            const effectiveWork = await effectivePreviewWork(context, serverId, basis, preferences);
            const { snapshot, media } = freezeDesignPreview(effectiveWork, basis.media);
            if (preview) {
                const current = preview.artifact;
                const wasPackaged = current.body && typeof current.body === 'object' && 'mime' in current.body
                    && current.body.mime === DESIGN_PACKAGE_MIME_V1;
                const bytes = media || wasPackaged ? encodeDesignPackageV1({
                    snapshot, assets: [...media?.assets.values() ?? []], fontFaces: media?.fontFaces,
                }) : undefined;
                const sameContent = bytes === undefined ? current.body === snapshot
                    : preview.bytes?.length === bytes.length && preview.bytes.every((byte, index) => byte === bytes[index]);
                const opened = { ...current, header };
                // An identical refresh keeps the copy and its stamp; a copy frozen before stamps existed gains one.
                const { frozenAt: stamp, ...currentFacts } = current.header;
                const retainedStamp = sameContent && typeof stamp === 'number' && pluginJsonValuesEqual(currentFacts, facts) ? stamp : undefined;
                const saved = retainedStamp !== undefined ? current
                    : bytes ? await saveDesignPackageContent(context, opened, bytes)
                        : await saveDesignSnapshotContent(context, opened, snapshot);
                const home = { ref: { serverId, artifactId: current.artifactId }, revision: saved.revision };
                if (cloudDestination) {
                    try {
                        if (!cloudShareId) throw new PluginError({ code: 'cloud_link_destination_unavailable' });
                        const { publishedVersion, frozen } = completed(await context.services.actions.execute('artifact.public_link.update', {
                            artifactId: current.artifactId, shareId: cloudShareId, cloudDestination, refreshContent: true,
                        }, { signal }));
                        if (!publishedVersion) throw new PluginError({ code: 'invalid_action_output' });
                        return { ...home, publishedVersion, ...(frozen ? { frozen } : {}), ...asked };
                    } catch (error) {
                        const failure = isPluginError(error) ? error : new PluginError({
                            // Read the nested Action's settlement code separately from its diagnostic cause.
                            code: projectActionFailureCauseV1({ cause: error }).errorCode ?? 'action_failed',
                            failureCause: projectActionFailureCauseV1(error),
                        });
                        throw new PluginError({ ...failure.data, code: failure.code,
                            message: 'The Home preview is saved, but its Cloud copy could not refresh.',
                            effectAttempted: saved !== current ? true : failure.data.effectAttempted,
                            details: { ...(failure.details && typeof failure.details === 'object' && !Array.isArray(failure.details)
                                ? failure.details : failure.details === undefined ? {} : { cloud: failure.details }), home },
                        }, { cause: error });
                    }
                }
                return { ...home, frozen: { ...frozen, at: retainedStamp ?? frozen.at }, ...asked };
            }
            const artifactId = globalThis.crypto.randomUUID();
            await sources.put({ id: artifactId, ...('artifact' in basis ? { workArtifactId: basis.artifact.artifactId } : { repo: basis.ref }),
                ...(cloudDestination ? { cloudDestination } : {}) },
                { expectedRevision: 'absent', signal });
            const created = await createDesignSnapshotArtifact(context, header, snapshot, media, artifactId);
            return { ref: { serverId, artifactId: created.artifactId }, revision: created.revision, frozen };
        }, { invokingUi: true, settings: true, changesAccount: true }),
        confirmVerb: { key: 'plugins.design.text.publish', fallback: 'Publish' },
        confirmation: { title: { key: 'plugins.design.text.publishThisDesignPreviewQuestion', fallback: 'Publish this Design preview?' }, body: { key: 'plugins.design.text.saveAFrozenCopyOfThisVersion', fallback: 'Save a frozen copy of this version so you can create a public link.' },
            confirmLabel: { key: 'plugins.design.text.publish', fallback: 'Publish' }, variant: { when: { op: 'truthy' as const, path: 'existingPreviewRef.artifactId' },
                title: { key: 'plugins.design.text.updateLinkToLatestQuestion', fallback: 'Update link to latest?' }, body: { key: 'plugins.design.text.anyoneWithTheCurrentLinkWillSee', fallback: 'Anyone with the current link will see the latest saved version of this design.' },
                confirmLabel: { key: 'plugins.design.text.updateLink', fallback: 'Update link' } } },
    },
};
