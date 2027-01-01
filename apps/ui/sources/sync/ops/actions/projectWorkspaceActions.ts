import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { ProjectWorkspaceForgetOutputV1Schema, ProjectWorkspaceUpdateOutputV1Schema,
    type ProjectWorkspaceUpdateInputV1, type ProjectWorkspaceForgetInputV1 } from '@happier-dev/protocol/projects/projectWorkspaceActionsV1';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';
import { ProjectOrganizationUpdateOutputV1Schema, type ProjectOrganizationUpdateInputV1 } from '@happier-dev/protocol/projects/projectOrganizationV1';
import { ProjectServicesPinOutputV1Schema, type ProjectServicesPinInputV1 } from '@happier-dev/protocol/projects/projectServicesActionsV1';

/** UI intents enter Action admission; its captured Account adapter owns row effects. */
export async function updateProjectWorkspace(input: ProjectWorkspaceUpdateInputV1,
    lifetime = captureActiveServerAccountScopeLifetime()) {
    return invokeProjectAction('projects.workspace.update', input, lifetime, ProjectWorkspaceUpdateOutputV1Schema);
}

export async function forgetProjectWorkspace(input: ProjectWorkspaceForgetInputV1,
    lifetime = captureActiveServerAccountScopeLifetime()) {
    return invokeProjectAction('projects.workspace.forget', input, lifetime, ProjectWorkspaceForgetOutputV1Schema);
}

/** Pin or unpin a service in the person's Services column (projects.services.pin). */
export async function pinProjectService(input: ProjectServicesPinInputV1,
    lifetime = captureActiveServerAccountScopeLifetime()) {
    return invokeProjectAction('projects.services.pin', input, lifetime, ProjectServicesPinOutputV1Schema);
}

export async function updateProjectOrganization(input: ProjectOrganizationUpdateInputV1,
    lifetime = captureActiveServerAccountScopeLifetime()) {
    return invokeProjectAction('projects.organization.update', input, lifetime, ProjectOrganizationUpdateOutputV1Schema);
}

async function invokeProjectAction<T>(actionId: 'projects.workspace.update' | 'projects.workspace.forget' | 'projects.organization.update' | 'projects.services.pin',
    input: ProjectWorkspaceUpdateInputV1 | ProjectWorkspaceForgetInputV1 | ProjectOrganizationUpdateInputV1 | ProjectServicesPinInputV1, lifetime: ActiveServerAccountScopeLifetime | null,
    schema: Readonly<{ parse(value: unknown): T }>) {
    const retired = { ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
    const serverId = 'projectRef' in input ? input.projectRef.serverId : input.serverId;
    if (!lifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(serverId, lifetime.scope.serverId)) return retired;
    try {
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        if (!lifetime.isCurrent()) return retired;
        const outcome = await createFrontDoorActionExecute(createDefaultActionExecutor())(actionId, input, {
            surface: 'ui', serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
        });
        if (!lifetime.isCurrent()) return retired;
        const deferred = outcome.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result) : null;
        if (deferred?.success) return { ok: true as const, ...deferred.data };
        return outcome.ok ? schema.parse(outcome.result) : outcome;
    } catch {
        return { ok: false as const, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    }
}
