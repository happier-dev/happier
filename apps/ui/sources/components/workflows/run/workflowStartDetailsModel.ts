import { WorkflowRunSourceV1Schema, type WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { DiscussionAddressV1Schema, type DiscussionAddressV1 } from '@happier-dev/protocol/discussions';
import type { DetailsTab } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import { WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export type WorkflowStartSource = Extract<WorkflowRunStartRequestV1['source'], { kind: 'saved' | 'catalog' | 'repo' }>;
type AccountWorkflowStartSource = Exclude<WorkflowStartSource, { kind: 'repo' }>;
export type WorkflowStartOrigin = Readonly<{ kind: 'discussion'; discussion: DiscussionAddressV1 }>;
export type WorkflowStartResource = Readonly<{ kind: 'workflowStart' }> & (
    | Readonly<{ source: AccountWorkflowStartSource; origin?: WorkflowStartOrigin; repository?: never }>
    | Readonly<{ source: Extract<WorkflowStartSource, { kind: 'repo' }>; origin?: never;
        repository: Readonly<{ project: WorkflowProjectTargetV1; scope: ServerAccountScope }> }>
);

/** Details retains the definition address; authored content belongs to its mounted body. */
export function createWorkflowStartDetailsTab(source: AccountWorkflowStartSource, title?: string, origin?: WorkflowStartOrigin): DetailsTab {
    return { key: `workflowStart:${JSON.stringify([source, origin ?? null])}`, kind: 'workflowStart',
        title: title ?? t('workflows.start.workflow'), resource: { kind: 'workflowStart', source, ...(origin ? { origin } : {}) } };
}

export function createRepositoryWorkflowStartDetailsTab(source: Extract<WorkflowStartSource, { kind: 'repo' }>,
    project: WorkflowProjectTargetV1, scope: ServerAccountScope): DetailsTab {
    return { key: `workflowStart:${JSON.stringify([source, scope, project])}`, kind: 'workflowStart',
        title: t('workflows.destination.repository.title'),
        resource: { kind: 'workflowStart', source, repository: { project, scope } } satisfies WorkflowStartResource };
}

export function isWorkflowStartResource(value: unknown): value is WorkflowStartResource {
    if (value === null || typeof value !== 'object' || !('kind' in value) || value.kind !== 'workflowStart') return false;
    const source = WorkflowRunSourceV1Schema.safeParse('source' in value ? value.source : null);
    if (!source.success) return false;
    const repository = 'repository' in value ? value.repository : undefined;
    if (source.data.kind === 'repo') {
        if (!repository || typeof repository !== 'object' || !('project' in repository)
            || !WorkflowProjectTargetV1Schema.safeParse(repository.project).success || !('scope' in repository)) return false;
        const scope = repository.scope;
        return scope !== null && typeof scope === 'object' && 'serverId' in scope && 'accountId' in scope
            && createServerAccountScope(scope.serverId, scope.accountId) !== null
            && (!('origin' in value) || value.origin === undefined);
    }
    if (repository !== undefined || (source.data.kind !== 'saved' && source.data.kind !== 'catalog')) return false;
    if (!('origin' in value) || value.origin === undefined) return true;
    const origin = value.origin;
    return origin !== null && typeof origin === 'object' && 'kind' in origin && origin.kind === 'discussion'
        && 'discussion' in origin && DiscussionAddressV1Schema.safeParse(origin.discussion).success;
}

