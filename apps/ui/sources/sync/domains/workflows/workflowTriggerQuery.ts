import type { WorkflowTriggerListRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { isWorkflowTriggerUnavailableAccountSourceV1, WorkflowTriggerListRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { readManagedMachineTriggerAction } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';

/** The same identity owns hook demand, list publication and store membership. */
export function workflowTriggerQueryKey(request: WorkflowTriggerListRequestV1): string {
    if ('automationId' in request) return Object.keys(request).length === 1 ? `automation:${request.automationId}` : '';
    if ('homeViewCheckSource' in request) return `home-view-check:${createCanonicalJsonSigningInput(request)}`;
    if ('lifetimeSession' in request) return `session:${request.lifetimeSession.sessionId}`;
    if ('subject' in request || 'actionId' in request || 'automationIds' in request) return `selected:${createCanonicalJsonSigningInput(request)}`;
    if ('healthSource' in request) return `health:${createCanonicalJsonSigningInput(request)}`;
    if ('deploymentPreviewEnrollment' in request) return `preview-enrollment:${createCanonicalJsonSigningInput(request)}`;
    if ('workflow' in request) return `workflow:${request.workflow}`;
    if ('managedTarget' in request) return `managed:${JSON.stringify([request.managedTarget.homeId, request.managedTarget.managedId])}`;
    if ('scope' in request) return request.scope;
    return '';
}

export function workflowTriggerRequestForQueryKey(queryKey: string): WorkflowTriggerListRequestV1 | null {
    if (queryKey.startsWith('automation:')) return { automationId: queryKey.slice('automation:'.length) };
    if (queryKey.startsWith('home-view-check:')) return WorkflowTriggerListRequestV1Schema.parse(JSON.parse(queryKey.slice('home-view-check:'.length)));
    if (queryKey.startsWith('session:')) return { lifetimeSession: { sessionId: queryKey.slice('session:'.length) } };
    if (queryKey.startsWith('selected:')) return WorkflowTriggerListRequestV1Schema.parse(JSON.parse(queryKey.slice('selected:'.length)));
    if (queryKey.startsWith('health:')) return WorkflowTriggerListRequestV1Schema.parse(JSON.parse(queryKey.slice('health:'.length)));
    if (queryKey.startsWith('preview-enrollment:')) return WorkflowTriggerListRequestV1Schema.parse(JSON.parse(queryKey.slice('preview-enrollment:'.length)));
    if (queryKey.startsWith('workflow:')) return { workflow: queryKey.slice('workflow:'.length) };
    if (queryKey.startsWith('managed:')) {
        const [homeId, managedId]: [string, string] = JSON.parse(queryKey.slice('managed:'.length));
        return { managedTarget: { homeId, managedId } };
    }
    return queryKey === 'account_all' || queryKey === 'account_inline' || queryKey === 'account_source_unavailable' ? { scope: queryKey } : null;
}

/** Undefined means an unavailable private source supplies no new target authority. */
export function matchesWorkflowTriggerQuery(queryKey: string, set: WorkflowTriggerSetV1 | undefined): boolean | undefined {
    if (queryKey.startsWith('automation:')) return set?.automationId === queryKey.slice('automation:'.length);
    if (queryKey.startsWith('home-view-check:')) {
        const request = workflowTriggerRequestForQueryKey(queryKey);
        if (!request || !('homeViewCheckSource' in request) || !set) return undefined;
        const { automationId, triggerId } = request.homeViewCheckSource;
        return set.triggers.some(trigger => trigger.kind === 'pluginEvent'
            && trigger.homeViewCheck?.automationId === automationId && trigger.homeViewCheck.triggerId === triggerId);
    }
    // Only the selected query producer admits membership; a local write supplies no such decision.
    if (queryKey.startsWith('selected:') || queryKey.startsWith('health:') || queryKey.startsWith('preview-enrollment:')) return undefined;
    if (queryKey === 'account_source_unavailable') return set !== undefined && !set.scopeSessionId && isWorkflowTriggerUnavailableAccountSourceV1(set);
    if (queryKey.startsWith('managed:')) {
        if (!set?.target) return undefined;
        const managed = readManagedMachineTriggerAction(set.target);
        return managed !== null && queryKey === workflowTriggerQueryKey({ managedTarget: managed.input });
    }
    if (queryKey !== 'account_inline' && !queryKey.startsWith('workflow:')) return true;
    const target = set?.target;
    return target ? queryKey === (target.kind === 'workflow' ? `workflow:${target.ref}` : 'account_inline') : undefined;
}

/**
 * The `{ workflow }` list returns every set that targets the Workflow, Session-lifetime sets included.
 * A surface that speaks for the Account (the Account editor, the Account triggers section, a Store
 * publication) keeps only the Account's own sets: scope is part of a set's identity.
 */
export function accountWorkflowTriggerSets<T extends Pick<WorkflowTriggerSetV1, 'scopeSessionId'>>(sets: readonly T[]): readonly T[] {
    return sets.filter(set => !set.scopeSessionId);
}

/**
 * A repository Workflow is named by its path alone, so its list also holds the sets of the same path in the
 * person's other checkouts and computers. A checkout's own set is the one that starts there. The file is read from
 * the opened target: an encrypted Account's list can't be narrowed by a path its Home never sees. A set whose
 * computer or file went away names no checkout, so an editor that already shows one keeps it by its id.
 */
export function repositoryWorkflowTriggerSet<T extends Pick<WorkflowTriggerSetV1, 'automationId' | 'health' | 'scopeSessionId' | 'project' | 'target'>>(
    sets: readonly T[], workflow: string, checkout: Readonly<{ machineId?: string; workspaceRefId?: string }> | null,
    shownId?: string,
): T | null {
    if (!checkout?.workspaceRefId) return null;
    return accountWorkflowTriggerSets(sets).find(({ project, target }) => target?.kind === 'workflow' && target.ref === workflow
        && project?.machineId === checkout.machineId
        && project?.workspaceRefId === checkout.workspaceRefId)
        ?? sets.find(set => set.automationId === shownId && set.health === 'source_unavailable') ?? null;
}
