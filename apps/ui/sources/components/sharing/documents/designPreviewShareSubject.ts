import { z } from 'zod';
import type { DesignPreviewListResultSchema } from '@happier-dev/plugins-design';
import { createActionExecuteFailureError, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { StorePublishedAsV1Schema } from '@happier-dev/protocol/registries';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { PluginUiOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/ui';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { CloudDesignPreviewDestinationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DocumentPublicLinkSubject } from './useDocumentPublicLinkController';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import type { StorePublication } from '@/components/store/publish/storePublication';
import { runDesignPreviewAction } from './runDesignPreviewAction';

const publishedPreviewSchema = z.object({ ref: z.object({ serverId: z.string().min(1), artifactId: z.string().min(1) }) });

function previewActionFailure(outcome: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>) {
    return createActionExecuteFailureError({ ...outcome, errorCode: outcome.code, error: outcome.message ?? outcome.reason });
}

export async function updateDesignPreviewLink(scope: ServerAccountScope, artifactId: string, isCurrent: () => boolean,
    unsplashPhotoDelivery: DesignPreviewPhotoDeliveryV1,
    cloud?: Readonly<{ destination: CloudDesignPreviewDestinationV1; shareId: string }>,
) {
    const outcome = await runDesignPreviewAction(scope, 'previewPublish', {
        existingPreviewRef: { serverId: scope.serverId, artifactId },
        unsplashPhotoDelivery,
        ...(cloud ? { cloudDestination: cloud.destination, cloudShareId: cloud.shareId } : {}),
    }, isCurrent);
    return outcome;
}

export type DesignRepoShareIntent = Extract<PluginUiOpenResourceIntentV1, { kind: 'design_repo_work' }>;

type WorkRef = DesignRepoShareIntent['ref'] | Readonly<{ serverId: string; artifactId: string }>;

function createDesignPreviewReader(scope: ServerAccountScope, ref: WorkRef) {
    const reads = createScopedResolutionSingleFlight<z.output<typeof DesignPreviewListResultSchema>>();
    return async (isCurrent: () => boolean, destination?: CloudDesignPreviewDestinationV1) => {
        if (!isCurrent()) return [];
        const { previews, cloudPreviews } = await reads.run('previews', async signal => {
            const [{ DesignPreviewListResultSchema }, outcome] = await Promise.all([
                import('@happier-dev/plugins-design'),
                runDesignPreviewAction(scope, 'previewList', { ref }, () => !signal.aborted),
            ]);
            if (!outcome.ok) throw previewActionFailure(outcome);
            return DesignPreviewListResultSchema.parse(outcome.result);
        });
        // A destination can change while the shared source read is in flight.
        if (!isCurrent()) return [];
        if (destination) return (cloudPreviews ?? []).filter(({ cloudDestination }) => (
            cloudDestination.endpoint === destination.endpoint
            && cloudDestination.serverIdentityId === destination.serverIdentityId
            && cloudDestination.accountId === destination.accountId
        )).map(({ artifactId }) => ({ artifactId }));
        // A Home preview's time is the fallback for copies published before frozen facts were available.
        return previews.map(({ artifactId, frozenAt }) => ({ artifactId, frozen: { at: frozenAt } }));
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

export function designRepoPreviewShareSource(scope: ServerAccountScope, { ref, repoSaveBasis }: DesignRepoShareIntent) {
    const key = JSON.stringify([ref.machineId, ref.workspaceId, ref.path]);
    const list = createDesignPreviewReader(scope, ref);
    return (destination?: CloudDesignPreviewDestinationV1) => ({
        key,
        list: isCurrent => list(isCurrent, destination),
        prepare: (_request, isCurrent, unsplashPhotoDelivery) => publishDesignWorkPreview(scope, {
            ref, repoSaveBasis, unsplashPhotoDelivery, ...(destination ? { cloudDestination: destination } : {}),
        }, isCurrent),
    } satisfies DocumentPublicLinkSubject);
}

/** Work grants and signed-in links address live Work; guest links address Design's exact frozen Artifact. */
export function designWorkPreviewShareSource(scope: ServerAccountScope, artifactId: string, revision?: ArtifactRevisionV1) {
    const ref = { serverId: scope.serverId, artifactId };
    const list = createDesignPreviewReader(scope, ref);
    return (destination?: CloudDesignPreviewDestinationV1): DocumentPublicLinkSubject => ({
        ...(destination ? {} : { designSourceArtifactId: artifactId }),
        list: isCurrent => list(isCurrent, destination),
        async prepare(request, isCurrent, unsplashPhotoDelivery) {
            const expectedRevision = revision ?? ArtifactActionOutputSchemasV1['artifact.get']
                .safeParse(await request('artifact.get', { artifactId })).data?.artifact?.revision;
            if (!expectedRevision || !isCurrent()) return null;
            return publishDesignWorkPreview(scope, {
                ref, expectedRevision, unsplashPhotoDelivery, ...(destination ? { cloudDestination: destination } : {}),
            }, isCurrent, artifactId);
        },
    });
}

const designStorePreviewSchema = z.object({
    name: z.string(),
    version: z.string().min(1),
    contentBase64: z.string().min(1),
    publishedAs: z.unknown().optional(),
});

export async function prepareDesignStorePreview(scope: ServerAccountScope, source: string | DesignRepoShareIntent, signal: AbortSignal) {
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
    return { name, publication, publishedAs: StorePublishedAsV1Schema.safeParse(publishedAs).data };
}
