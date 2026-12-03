import { WorkflowRunSourceV1Schema, type WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { DiscussionAddressV1Schema, type DiscussionAddressV1 } from '@happier-dev/protocol/discussions';
import type { DetailsTab } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storeRepositoryWorkflowTargetSeed } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { t } from '@/text';

export type WorkflowStartSource = Extract<WorkflowRunStartRequestV1['source'], { kind: 'saved' | 'catalog' | 'repo' }>;
type AccountWorkflowStartSource = Exclude<WorkflowStartSource, { kind: 'repo' }>;
export type WorkflowStartOrigin = Readonly<{ kind: 'discussion'; discussion: DiscussionAddressV1 }>;
export type WorkflowStartResource = Readonly<{ kind: 'workflowStart'; origin?: WorkflowStartOrigin }> & (
    | Readonly<{ source: AccountWorkflowStartSource; repositorySeedId?: never }>
    | Readonly<{ source?: never; repositorySeedId: string }>
);

/** Details stores only a qualified definition reference; authored content belongs to its mounted body. */
export function createWorkflowStartDetailsTab(source: AccountWorkflowStartSource, title?: string, origin?: WorkflowStartOrigin): DetailsTab {
    return { key: `workflowStart:${JSON.stringify([source, origin ?? null])}`, kind: 'workflowStart',
        title: title ?? t('workflows.start.workflow'), resource: { kind: 'workflowStart', source, ...(origin ? { origin } : {}) } };
}

export function createRepositoryWorkflowStartDetailsTab(source: Extract<WorkflowStartSource, { kind: 'repo' }>,
    project: WorkflowProjectTargetV1, lifetime: ServerAccountScopeLifetime, origin?: WorkflowStartOrigin): DetailsTab {
    const repositorySeedId = storeRepositoryWorkflowTargetSeed({ workflow: source.workflow, project }, lifetime);
    return { key: `workflowStart:${repositorySeedId}`, kind: 'workflowStart', title: t('workflows.destination.repository.title'),
        resource: { kind: 'workflowStart', repositorySeedId, ...(origin ? { origin } : {}) } satisfies WorkflowStartResource };
}

export function isWorkflowStartResource(value: unknown): value is WorkflowStartResource {
    if (value === null || typeof value !== 'object' || !('kind' in value) || value.kind !== 'workflowStart') return false;
    if ('repositorySeedId' in value && value.repositorySeedId !== undefined) {
        if (typeof value.repositorySeedId !== 'string' || value.repositorySeedId.length === 0 || ('source' in value && value.source !== undefined)) return false;
    } else {
        const source = WorkflowRunSourceV1Schema.safeParse('source' in value ? value.source : null);
        if (!source.success || (source.data.kind !== 'saved' && source.data.kind !== 'catalog')) return false;
    }
    if (!('origin' in value) || value.origin === undefined) return true;
    const origin = value.origin;
    return origin !== null && typeof origin === 'object' && 'kind' in origin && origin.kind === 'discussion'
        && 'discussion' in origin && DiscussionAddressV1Schema.safeParse(origin.discussion).success;
}

