import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { z } from 'zod/v4';

import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { freezeDesignPreview } from '../artifacts/freezeDesignPreview.js';
import { designWorkWithEffectiveTokens } from '../render/resolveDesignRenderScene.js';
import { designWorkWithEffectiveViewports } from '../ui/editor/designWorkProjection.js';
import { DESIGN_COLLECTION_MIGRATIONS, DESIGN_COLLECTION_MIGRATIONS_ARTIFACT_ID } from '../collectionMigrations.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import {
    completed, createDesignSnapshotArtifact, defineDesignAccountAction, designArtifactRef, designArtifactRevision,
    designRepoSaveBasis, designRepoWorkRef, type DesignWorkRefV1,
    openDesignArtifact, openWork, readMutation, readWorkBreakpoints, saveDesignPackageContent, saveDesignSnapshotContent,
} from './designActions.js';

const publishInput = z.union([
    z.strictObject({ ref: designArtifactRef, expectedRevision: designArtifactRevision, existingPreviewRef: designArtifactRef.optional() }),
    z.strictObject({ ref: designRepoWorkRef, repoSaveBasis: designRepoSaveBasis, existingPreviewRef: designArtifactRef.optional() }),
    z.strictObject({ existingPreviewRef: designArtifactRef }),
]);

const id = defineProtocolString({ minLength: 1 });
const repoSource = defineProtocolObject({ kind: defineProtocolLiteral('repo'), workspaceId: id, machineId: id, path: id }, { policy: 'closed' });
export const designPreviewSources = defineAccountCollection({
    id: 'preview-sources', schemaVersion: 2, readableSchemaVersions: [1], rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    schema: defineProtocolObject({ id, workArtifactId: id.optional(), repo: repoSource.optional() }, { policy: 'closed' }),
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

const previewPage = z.object({
    items: z.array(z.object({ artifactId: z.string().min(1), updatedAt: z.number() })),
    nextCursor: z.string().min(1).optional(),
});

const DESIGN_PREVIEW_SOURCE_READ_CONCURRENCY = 6;

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
    signal?: AbortSignal,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            signal?.throwIfAborted();
            const index = nextIndex;
            if (index >= items.length) return;
            nextIndex = index + 1;
            results[index] = await worker(items[index]!);
        }
    }));
    return results;
}

export const designPreviewActions = {
    /** The frozen previews published from one Work, newest first: the association lives only in `preview-sources`. */
    [ids.previewList]: defineDesignAccountAction(ids.previewList, 'List Design previews', z.strictObject({ ref: designArtifactRef }), false,
        async ({ ref }, context) => {
            if (ref.serverId !== context.accountScope?.serverId) unavailableSource();
            const { signal } = context;
            const sources = requireAccountStorage(context, {
                code: 'design_preview_source_unavailable', message: 'Preview sources need Account storage.',
            }).collection(designPreviewSources);
            const previews: { artifactId: string; updatedAt: number }[] = [];
            let cursor: string | undefined;
            do {
                const page = previewPage.parse(completed(await context.services.actions.execute('artifact.list', {
                    kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, ...(cursor ? { cursor } : {}),
                }, { signal })));
                const associations = await mapWithConcurrency(
                    page.items,
                    DESIGN_PREVIEW_SOURCE_READ_CONCURRENCY,
                    (item) => sources.get(item.artifactId, { signal }),
                    signal,
                );
                for (let index = 0; index < page.items.length; index += 1) {
                    if (associations[index]?.value.workArtifactId === ref.artifactId) previews.push(page.items[index]!);
                }
                cursor = page.nextCursor;
            } while (cursor);
            return { previews: previews.sort((left, right) => right.updatedAt - left.updatedAt).map(({ artifactId }) => ({ artifactId })) };
        }),
    [ids.previewPublish]: {
        ...defineDesignAccountAction(ids.previewPublish, 'Publish Design preview', publishInput, true, async (input, context) => {
            const { existingPreviewRef } = input;
            const serverId = context.accountScope?.serverId;
            if (!serverId) unavailableSource();
            const { signal } = context;
            const sources = requireAccountStorage(context, {
                code: 'design_preview_source_unavailable', message: 'Preview sources need Account storage.',
            }).collection(designPreviewSources);
            let preview;
            let sourceRef = 'ref' in input ? input.ref : undefined;
            if (existingPreviewRef) {
                if (existingPreviewRef.serverId !== serverId) unavailableSource();
                const association = await sources.get(existingPreviewRef.artifactId, { signal });
                if (!association) unavailableSource();
                const { repo, workArtifactId } = association.value;
                if (repo && workArtifactId) unavailableSource();
                const associatedRef = repo ? designRepoWorkRef.parse(repo) : workArtifactId ? { serverId, artifactId: workArtifactId } : undefined;
                if (!associatedRef || (sourceRef && !sameSource(sourceRef, associatedRef))) unavailableSource();
                sourceRef = associatedRef;
                preview = await openDesignArtifact(context, existingPreviewRef.artifactId);
                if (preview.artifact.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) unavailableSource();
                if (preview.artifact.access !== 'owner') throw new PluginError({ code: 'forbidden' });
            }
            if (!sourceRef) unavailableSource();
            const basis = 'ref' in input ? await readMutation(context, input, { verifyAllObserved: true, includeAssets: true })
                : await openWork(context, sourceRef);
            const { work } = basis;
            // Anonymous Artifact publishing belongs to the source owner. Copying a Team grant must not confer it.
            if ('artifact' in basis && basis.artifact.access !== 'owner') throw new PluginError({ code: 'forbidden', message: 'Only the Design Work owner can publish a frozen public preview.' });
            const sourceHeader = 'artifact' in basis ? basis.artifact.header : basis.header;
            const title = typeof sourceHeader.title === 'string' ? sourceHeader.title : 'Design preview';
            const header = { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title };
            const viewports = await readWorkBreakpoints(context, serverId, basis);
            const effectiveWork = designWorkWithEffectiveTokens(
                designWorkWithEffectiveViewports(work, viewports),
                'repoSaveBasis' in basis ? basis.repoTokenModes : undefined,
            );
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
                const saved = sameContent && pluginJsonValuesEqual(current.header, header) ? current
                    : bytes ? await saveDesignPackageContent(context, opened, bytes)
                        : await saveDesignSnapshotContent(context, opened, snapshot);
                return { ref: { serverId, artifactId: current.artifactId }, revision: saved.revision };
            }
            const artifactId = globalThis.crypto.randomUUID();
            await sources.put({ id: artifactId, ...('artifact' in basis ? { workArtifactId: basis.artifact.artifactId } : { repo: basis.ref }) },
                { expectedRevision: 'absent', signal });
            const created = await createDesignSnapshotArtifact(context, header, snapshot, media, artifactId);
            return { ref: { serverId, artifactId: created.artifactId }, revision: created.revision };
        }, { personOnly: true, settings: true }),
        confirmVerb: 'Publish',
        confirmation: { title: 'Publish this Design preview?', body: 'Save a frozen copy of this version so you can create a public link.',
            confirmLabel: 'Publish', variant: { when: { op: 'truthy' as const, path: 'existingPreviewRef.artifactId' },
                title: 'Update link to latest?', body: 'Anyone with the current link will see the latest saved version of this Work.',
                confirmLabel: 'Update link' } },
    },
};
