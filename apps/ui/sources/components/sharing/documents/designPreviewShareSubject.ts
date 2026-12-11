import { z } from 'zod';
import { createActionExecuteFailureError, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { PluginUiOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/ui';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { PluginSurfaceActionDispatchOutcome } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DocumentPublicLinkSubject } from './useDocumentPublicLinkController';
import { runDesignPreviewAction } from './runDesignPreviewAction';

const previewsSchema = z.object({ previews: z.array(z.object({ artifactId: z.string().min(1) })) });
const publishedPreviewSchema = z.object({ ref: z.object({ serverId: z.string().min(1), artifactId: z.string().min(1) }) });

function previewActionFailure(outcome: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>) {
    return createActionExecuteFailureError({ ...outcome, errorCode: outcome.code, error: outcome.message ?? outcome.reason });
}

export function updateDesignPreviewLink(scope: ServerAccountScope, artifactId: string, isCurrent: () => boolean) {
    return runDesignPreviewAction(scope, 'previewPublish', { existingPreviewRef: { serverId: scope.serverId, artifactId } }, isCurrent);
}

export type DesignRepoShareIntent = Extract<PluginUiOpenResourceIntentV1, { kind: 'design_repo_work' }>;

type WorkRef = DesignRepoShareIntent['ref'] | Readonly<{ serverId: string; artifactId: string }>;

async function listDesignWorkPreviews(scope: ServerAccountScope, ref: WorkRef, isCurrent: () => boolean) {
    const outcome = await runDesignPreviewAction(scope, 'previewList', { ref }, isCurrent);
    if (!outcome.ok) throw previewActionFailure(outcome);
    return previewsSchema.parse(outcome.result).previews.map(preview => preview.artifactId);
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

export function designRepoPreviewShareSubject(scope: ServerAccountScope, { ref, repoSaveBasis }: DesignRepoShareIntent) {
    const key = JSON.stringify([ref.machineId, ref.workspaceId, ref.path]);
    return {
        key,
        list: isCurrent => listDesignWorkPreviews(scope, ref, isCurrent),
        prepare: (_request, isCurrent) => publishDesignWorkPreview(scope, { ref, repoSaveBasis }, isCurrent),
    } satisfies DocumentPublicLinkSubject;
}

/** Work grants and signed-in links address live Work; guest links address Design's exact frozen Artifact. */
export function designWorkPreviewShareSubject(scope: ServerAccountScope, artifactId: string,
    revision?: ArtifactRevisionV1): DocumentPublicLinkSubject {
    const ref = { serverId: scope.serverId, artifactId };
    return {
        list: isCurrent => listDesignWorkPreviews(scope, ref, isCurrent),
        async prepare(request, isCurrent) {
            const expectedRevision = revision ?? ArtifactActionOutputSchemasV1['artifact.get']
                .safeParse(await request('artifact.get', { artifactId })).data?.artifact?.revision;
            if (!expectedRevision || !isCurrent()) return null;
            return publishDesignWorkPreview(scope, { ref, expectedRevision }, isCurrent, artifactId);
        },
    };
}
