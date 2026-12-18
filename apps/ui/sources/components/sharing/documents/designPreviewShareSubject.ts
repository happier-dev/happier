import { z } from 'zod';
import { createActionExecuteFailureError, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { PluginUiOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/ui';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { DesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { CloudDesignPreviewDestinationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DocumentPublicLinkSubject } from './useDocumentPublicLinkController';
import { runDesignPreviewAction } from './runDesignPreviewAction';

const publishedPreviewSchema = z.object({ ref: z.object({ serverId: z.string().min(1), artifactId: z.string().min(1) }) });

function previewActionFailure(outcome: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>) {
    return createActionExecuteFailureError({ ...outcome, errorCode: outcome.code, error: outcome.message ?? outcome.reason });
}

export async function updateDesignPreviewLink(scope: ServerAccountScope, artifactId: string, isCurrent: () => boolean,
    unsplashPhotoDelivery: DesignPreviewPhotoDeliveryV1,
    cloud?: Readonly<{ destination: CloudDesignPreviewDestinationV1; uploadPreview: (artifactId: string) => Promise<void> }>,
) {
    const outcome = await runDesignPreviewAction(scope, 'previewPublish', {
        existingPreviewRef: { serverId: scope.serverId, artifactId },
        unsplashPhotoDelivery,
        ...(cloud ? { cloudDestination: cloud.destination } : {}),
    }, isCurrent);
    if (outcome.ok && cloud && isCurrent()) {
        const published = publishedPreviewSchema.safeParse(outcome.result);
        if (!published.success || published.data.ref.serverId !== scope.serverId || published.data.ref.artifactId !== artifactId) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
        }
        await cloud.uploadPreview(artifactId);
    }
    return outcome;
}

export type DesignRepoShareIntent = Extract<PluginUiOpenResourceIntentV1, { kind: 'design_repo_work' }>;

type WorkRef = DesignRepoShareIntent['ref'] | Readonly<{ serverId: string; artifactId: string }>;

async function listDesignWorkPreviews(scope: ServerAccountScope, ref: WorkRef, isCurrent: () => boolean,
    destination?: CloudDesignPreviewDestinationV1,
) {
    const [{ DesignPreviewListResultSchema }, outcome] = await Promise.all([
        import('@happier-dev/plugins-design'),
        runDesignPreviewAction(scope, 'previewList', { ref }, isCurrent),
    ]);
    if (!outcome.ok) throw previewActionFailure(outcome);
    const { previews, cloudPreviews } = DesignPreviewListResultSchema.parse(outcome.result);
    // Each link reads its served copy's own facts; a Home preview's time stands in for a copy frozen before they existed.
    if (destination) return (cloudPreviews ?? []).filter(({ cloudDestination }) => (
        cloudDestination.endpoint === destination.endpoint
        && cloudDestination.serverIdentityId === destination.serverIdentityId
        && cloudDestination.accountId === destination.accountId
    )).map(({ artifactId }) => ({ artifactId }));
    return previews.map(({ artifactId, frozenAt }) => ({ artifactId, frozen: { at: frozenAt } }));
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

export function designRepoPreviewShareSubject(scope: ServerAccountScope, { ref, repoSaveBasis }: DesignRepoShareIntent,
    destination?: CloudDesignPreviewDestinationV1,
) {
    const key = JSON.stringify([ref.machineId, ref.workspaceId, ref.path]);
    return {
        key,
        list: isCurrent => listDesignWorkPreviews(scope, ref, isCurrent, destination),
        prepare: (_request, isCurrent, unsplashPhotoDelivery) => publishDesignWorkPreview(scope, {
            ref, repoSaveBasis, unsplashPhotoDelivery, ...(destination ? { cloudDestination: destination } : {}),
        }, isCurrent),
    } satisfies DocumentPublicLinkSubject;
}

/** Work grants and signed-in links address live Work; guest links address Design's exact frozen Artifact. */
export function designWorkPreviewShareSubject(scope: ServerAccountScope, artifactId: string,
    revision?: ArtifactRevisionV1, destination?: CloudDesignPreviewDestinationV1): DocumentPublicLinkSubject {
    const ref = { serverId: scope.serverId, artifactId };
    return {
        list: isCurrent => listDesignWorkPreviews(scope, ref, isCurrent, destination),
        async prepare(request, isCurrent, unsplashPhotoDelivery) {
            const expectedRevision = revision ?? ArtifactActionOutputSchemasV1['artifact.get']
                .safeParse(await request('artifact.get', { artifactId })).data?.artifact?.revision;
            if (!expectedRevision || !isCurrent()) return null;
            return publishDesignWorkPreview(scope, {
                ref, expectedRevision, unsplashPhotoDelivery, ...(destination ? { cloudDestination: destination } : {}),
            }, isCurrent, artifactId);
        },
    };
}
