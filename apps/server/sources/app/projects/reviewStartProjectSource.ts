import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveSessionProjectContextSourceV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { Tx } from '@/storage/inTx';
import { listProjectAccountRowsInTx } from './projectAccountRowService';

/** The Project a plain Review starts in: the one its target names, or that of its folder. Resolved from the person's own Projects. */
export async function readReviewStartProjectSourceIdInTx(tx: Tx, input: Readonly<{
    accountId: string; serverIdentityId: string; machineId: string;
    target: ExternalActionExecutionAuthorizationBindingV1['target']; reviewInput: unknown;
}>): Promise<string | undefined> {
    const project = input.target.kind === 'machine' ? input.target.project : undefined;
    const path = project?.directory ?? ReviewStartInputSchema.safeParse(input.reviewInput).data?.cwd;
    if (!path && !project) return undefined;
    const rows = await listProjectAccountRowsInTx(tx, { accountId: input.accountId, kinds: ['workspace-ref'] });
    const workspaceRefs = rows.status === 'listed' ? rows.rows.flatMap(({ content }) =>
        content?.t === 'plain' && 'rootPath' in content.v.value ? [content.v.value] : []) : [];
    const source = resolveSessionProjectContextSourceV1({ workspaceRefs,
        resolution: resolveSessionProjectKeyV1({ machineId: project?.machineId ?? input.machineId, path,
            ...(project && 'workspaceRefId' in project ? { workspaceId: project.workspaceRefId } : {}) }, input.serverIdentityId, workspaceRefs) });
    return source.kind === 'source' ? source.sourceId : undefined;
}
