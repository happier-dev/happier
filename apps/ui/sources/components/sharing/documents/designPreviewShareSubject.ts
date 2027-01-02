import { z } from 'zod';
import type { DesignPreviewListResultSchema, readDesignPreviewLinkQuestion } from '@happier-dev/plugins-design/preview-contracts';
import { DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { createActionExecuteFailureError, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { StorePublishedAsV1Schema, type StorePublishedAsV1 } from '@happier-dev/protocol/registries';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { PluginUiHostOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/ui';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { CloudDesignPreviewDestinationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { createActivePluginAccountKvClient } from '@/sync/api/plugins/data/activePluginAccountKvClient';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DocumentPublicLinkSubject } from './useDocumentPublicLinkController';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import type { StorePublication } from '@/components/store/publish/storePublication';
import { runDesignPreviewAction } from './runDesignPreviewAction';

const publishedPreviewSchema = z.object({ ref: z.object({ serverId: z.string().min(1), artifactId: z.string().min(1) }) });

const designShareAlbumSchema = z.object({
    artifactId: z.string(),
    revision: ArtifactRevisionV1Schema,
    album: z.object({ photoCount: z.number().int().positive(), reviewQuestion: z.string().optional() }).nullable(),
});

export async function resolveDesignShareAlbum(scope: ServerAccountScope, artifactId: string, revision: ArtifactRevisionV1 | undefined, signal: AbortSignal) {
    const outcome = await runDesignPreviewAction(scope, 'read', {
        ref: { serverId: scope.serverId, artifactId }, ...(revision ? { revision } : {}), reviewAlbum: true,
    }, () => !signal.aborted, signal);
    const opened = outcome.ok ? designShareAlbumSchema.safeParse(outcome.result) : undefined;
    return opened?.success && opened.data.artifactId === artifactId ? opened.data : null;
}

function previewActionFailure(outcome: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>) {
    return createActionExecuteFailureError({ ...outcome, errorCode: outcome.code, error: outcome.message ?? outcome.reason });
}

type DesignReviewQuestion = Readonly<{
    draft: () => string;
    save(isCurrent: () => boolean, expectedRevision?: ArtifactRevisionV1): Promise<
        | Readonly<{ ok: true; revision?: ArtifactRevisionV1; question: string }>
        | Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>
    >;
}>;

export async function saveDesignReviewQuestion(scope: ServerAccountScope, artifactId: string, expectedRevision: ArtifactRevisionV1,
    reviewQuestion: string, isCurrent: () => boolean) {
    const outcome = await runDesignPreviewAction(scope, 'update', {
        ref: { serverId: scope.serverId, artifactId }, expectedRevision, reviewQuestion,
    }, isCurrent);
    return outcome.ok ? { ok: true as const, revision: ArtifactActionOutputSchemasV1['artifact.update'].parse(outcome.result).revision } : outcome;
}

export async function updateDesignPreviewLink(scope: ServerAccountScope, artifactId: string, isCurrent: () => boolean,
    unsplashPhotoDelivery: DesignPreviewPhotoDeliveryV1 | undefined,
    cloud?: Readonly<{ destination: CloudDesignPreviewDestinationV1; shareId: string }>,
    sharerName?: string,
) {
    const outcome = await runDesignPreviewAction(scope, 'previewPublish', {
        existingPreviewRef: { serverId: scope.serverId, artifactId },
        ...(unsplashPhotoDelivery === undefined ? {} : { unsplashPhotoDelivery }),
        ...(sharerName ? { sharerName } : {}),
        ...(cloud ? { cloudDestination: cloud.destination, cloudShareId: cloud.shareId } : {}),
    }, isCurrent);
    return outcome;
}

export type DesignRepoShareIntent = Extract<PluginUiHostOpenResourceIntentV1, { kind: 'design_repo_work' }>;

type WorkRef = DesignRepoShareIntent['ref'] | Readonly<{ serverId: string; artifactId: string }>;

function createDesignPreviewReader(scope: ServerAccountScope, ref: WorkRef) {
    const reads = createScopedResolutionSingleFlight<z.output<typeof DesignPreviewListResultSchema>
        & Readonly<{ readQuestion: typeof readDesignPreviewLinkQuestion }>>();
    return async (isCurrent: () => boolean, destination?: CloudDesignPreviewDestinationV1): ReturnType<DocumentPublicLinkSubject['list']> => {
        if (!isCurrent()) return [];
        const { previews, cloudPreviews, readQuestion } = await reads.run('previews', async signal => {
            const [{ DesignPreviewListResultSchema, readDesignPreviewLinkQuestion }, outcome] = await Promise.all([
                import('@happier-dev/plugins-design/preview-contracts'),
                runDesignPreviewAction(scope, 'previewList', { ref }, () => !signal.aborted),
            ]);
            if (!outcome.ok) throw previewActionFailure(outcome);
            const listed = DesignPreviewListResultSchema.parse(outcome.result);
            return { ...listed, readQuestion: readDesignPreviewLinkQuestion };
        });
        // A destination can change while the shared source read is in flight.
        if (!isCurrent()) return [];
        if (destination) return (cloudPreviews ?? []).filter(({ cloudDestination }) => (
            cloudDestination.endpoint === destination.endpoint
            && cloudDestination.serverIdentityId === destination.serverIdentityId
            && cloudDestination.accountId === destination.accountId
        )).map(preview => ({ artifactId: preview.artifactId, readQuestion: served => readQuestion(preview, served) }));
        // A Home preview's time is the fallback for copies published before frozen facts were available.
        return previews.map(preview => ({ artifactId: preview.artifactId, frozen: { at: preview.frozenAt },
            readQuestion: served => readQuestion(preview, served) }));
    };
}

async function publishDesignWorkPreview(scope: ServerAccountScope, input: Parameters<typeof runDesignPreviewAction>[2],
    isCurrent: () => boolean, workArtifactId?: string): Promise<string | null> {
    const outcome = await runDesignPreviewAction(scope, 'previewPublish', input, isCurrent);
    if (!outcome.ok) {
        if (isActionApprovalDeclinedErrorCode(outcome.code)) return null;
        throw previewActionFailure(outcome);
    }
    const published = publishedPreviewSchema.safeParse(outcome.result);
    if (!published.success || published.data.ref.serverId !== scope.serverId || published.data.ref.artifactId === workArtifactId) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
    }
    return published.data.ref.artifactId;
}

export function designRepoShareKey(ref: DesignRepoShareIntent['ref']): string {
    return JSON.stringify([ref.machineId, ref.workspaceId, ref.path]);
}

export function designRepoPreviewShareSource(scope: ServerAccountScope, { ref, repoSaveBasis }: DesignRepoShareIntent, readSharerName: () => string | undefined) {
    const key = designRepoShareKey(ref);
    const list = createDesignPreviewReader(scope, ref);
    return (destination?: CloudDesignPreviewDestinationV1) => ({
        key,
        list: isCurrent => list(isCurrent, destination),
        prepare: (_request, isCurrent, unsplashPhotoDelivery) => {
            const sharerName = readSharerName();
            return publishDesignWorkPreview(scope, {
                ref, repoSaveBasis,
                ...(unsplashPhotoDelivery === undefined ? {} : { unsplashPhotoDelivery }),
                ...(sharerName ? { sharerName } : {}), ...(destination ? { cloudDestination: destination } : {}),
            }, isCurrent);
        },
    } satisfies DocumentPublicLinkSubject);
}

/** Work grants and signed-in links address live Work; guest links address Design's exact frozen Artifact. */
export function designWorkPreviewShareSource(scope: ServerAccountScope, artifactId: string, revision: ArtifactRevisionV1 | undefined,
    readSharerName: () => string | undefined, review?: DesignReviewQuestion) {
    const ref = { serverId: scope.serverId, artifactId };
    const list = createDesignPreviewReader(scope, ref);
    return (destination?: CloudDesignPreviewDestinationV1) => {
        const subject: DocumentPublicLinkSubject = {
            ...(destination ? {} : { designSourceArtifactId: artifactId }),
            list: isCurrent => list(isCurrent, destination),
            ...(review ? { reviewQuestion: review.draft } : {}),
            async prepare(request, isCurrent, unsplashPhotoDelivery, existingShare) {
                let expectedRevision = revision ?? ArtifactActionOutputSchemasV1['artifact.get']
                    .safeParse(await request('artifact.get', { artifactId })).data?.artifact?.revision;
                if (!expectedRevision || !isCurrent()) return null;
                if (review) {
                    const saved = await review.save(isCurrent, expectedRevision);
                    if (!saved.ok) {
                        if (isActionApprovalDeclinedErrorCode(saved.code)) return null;
                        throw previewActionFailure(saved);
                    }
                    expectedRevision = saved.revision ?? expectedRevision;
                }
                if (!isCurrent()) return null;
                const sharerName = readSharerName();
                return publishDesignWorkPreview(scope, {
                    ref, expectedRevision,
                    ...(unsplashPhotoDelivery === undefined ? {} : { unsplashPhotoDelivery }),
                    ...(existingShare ? { existingPreviewRef: { serverId: scope.serverId, artifactId: existingShare.subject.id } } : {}),
                    ...(sharerName ? { sharerName } : {}),
                    ...(destination ? { cloudDestination: destination, ...(existingShare ? { cloudShareId: existingShare.id } : {}) } : {}),
                }, isCurrent, artifactId);
            },
        };
        return {
            subject,
            async refresh(artifactId: string, shareId: string, isCurrent: () => boolean, photoDelivery: DesignPreviewPhotoDeliveryV1 | undefined) {
                const saved = await review?.save(isCurrent, revision);
                if (saved && !saved.ok) return saved;
                return updateDesignPreviewLink(scope, artifactId, isCurrent, photoDelivery,
                    destination ? { destination, shareId } : undefined, readSharerName());
            },
        };
    };
}

const designStorePreviewSchema = z.object({
    name: z.string(),
    version: z.string().min(1),
    contentBase64: z.string().min(1),
    publishedAs: z.unknown().optional(),
});

type PreparedDesignStorePreview = Readonly<{
    name: string;
    publication: StorePublication;
    publishedAs?: StorePublishedAsV1;
}>;

export async function prepareDesignStorePreview(scope: ServerAccountScope, source: string | DesignRepoShareIntent,
    signal: AbortSignal): Promise<PreparedDesignStorePreview> {
    const input: Parameters<typeof runDesignPreviewAction>[2] = typeof source === 'string' ? { ref: { serverId: scope.serverId, artifactId: source } }
        : { ref: source.ref, repoSaveBasis: source.repoSaveBasis };
    const outcome = await runDesignPreviewAction(scope, 'previewFreeze', input, () => !signal.aborted, signal);
    if (!outcome.ok) throw previewActionFailure(outcome);
    const parsed = designStorePreviewSchema.safeParse(outcome.result);
    if (!parsed.success) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
    const { name, version, contentBase64, publishedAs } = parsed.data;
    const publication: StorePublication = {
        registryKind: 'designTemplate', payload: { kind: 'designTemplate', version, contentBase64 },
    };
    if (typeof source === 'string') {
        return { name, publication, publishedAs: StorePublishedAsV1Schema.safeParse(publishedAs).data };
    }

    const publishedAsForSource = await openDesignRepoStoreLink(scope, source.ref).read(signal);
    return { name, publication, publishedAs: publishedAsForSource };
}

export function openDesignRepoStoreLink(scope: ServerAccountScope, ref: DesignRepoShareIntent['ref']) {
    const accountLifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    if (!accountLifetime || accountLifetime.scope.accountId !== scope.accountId) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
    }
    const storage = createActivePluginAccountKvClient({
        pluginId: DESIGN_PLUGIN_ID, accountLifetime,
        readAvailability: () => readPluginAccountAvailability(accountLifetime.scope),
    });
    const key = `store-publication:${computeSha256HexDigest(designRepoShareKey(ref))}`;
    return {
        async read(signal: AbortSignal) {
            const entry = await storage.get(key, { signal, fresh: true });
            return entry && !('deleted' in entry) ? StorePublishedAsV1Schema.parse(entry.value) : undefined;
        },
        recordPublishedAs: (receipt: StorePublishedAsV1) => storage.transaction(async transaction => {
            const previous = await transaction.get(key);
            if (previous && !('deleted' in previous)) {
                const linked = StorePublishedAsV1Schema.parse(previous.value);
                return linked.indexUrl === receipt.indexUrl && linked.listingId === receipt.listingId;
            }
            await transaction.set(key, receipt, { expectedVersion: previous?.version ?? 'absent' });
            return true;
        }),
    };
}
