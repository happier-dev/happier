import { isRestrictedProjectScriptBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { randomUUID } from 'node:crypto';
import type { ProjectDefinitionWorkspace } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { projectRuntimeAccountRowsInput, type ProjectRuntimeAccountAccess } from '@/workspaces/projectAccountRows';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { readProjectAsMember } from '@/workspaces/activation/memberProjectInspection';
import { createProjectDotenvPreparation } from './projectDotenv';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { isRequesterOwnWorkPlacedOnDaemonForHost, resolveHostRequesterAgentPlacementForHost } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ProjectFiniteActionRuntime } from './projectFiniteAction';
import type { ProjectScriptReportAccess } from './projectScriptReport';
import { resolveProjectSetupAcceptedWorkspace } from './projectSetupAcceptedWorkspace';

/** A requester separated from the Machine's people keeps its Project checkout private to its
 * member user wherever the placement owner does not place its work on the daemon (owner ruling
 * 2026-11-23: isolation off). Such a checkout is read only through the member workspace source. */
export function isProjectCheckoutReadAsMember(
    runtime: Pick<ProjectFiniteActionRuntime, 'requesterIdentity' | 'agentIsolation' | 'accountAuthorization'>,
): boolean {
    const identity = runtime.requesterIdentity;
    if (identity?.kind !== 'isolated' || !identity.separationRequired) return false;
    const binding = runtime.accountAuthorization?.binding;
    if (binding && isRestrictedProjectScriptBindingV1(binding)) {
        return !isRequesterOwnWorkPlacedOnDaemonForHost(identity, () => runtime.agentIsolation?.read());
    }
    return resolveHostRequesterAgentPlacementForHost({ identity, snapshot: runtime.agentIsolation?.read() }) !== 'daemon';
}

/** The requester Account supplies the accepted checkout: only a WorkspaceRef in the requester's
 * own Account rows is read. `placement: 'daemon'` is the placement owner's decision for this
 * requester's own Project (isolation off); otherwise the native member invocation reads it.
 * `accepted` is a ref the containing owner already resolved from those same rows. */
export async function withProjectMemberWorkspaceSource<T>(input: Readonly<{
    runtime: ProjectRuntimeAccountAccess & Pick<ProjectFiniteActionRuntime, 'serverId' | 'serverHttpBaseUrl' | 'requesterIdentity' | 'agentIsolation'> & Readonly<{
        nativeOperationRuntime?: Pick<NonNullable<ProjectFiniteActionRuntime['nativeOperationRuntime']>, 'prepareNativeOperation'>;
    }>;
    ingress: RpcHandlerContext; workspace: ProjectDefinitionWorkspace;
    context: ActionExecutorContext; read(root: string, scriptReport?: ProjectScriptReportAccess): Promise<T>;
    observeScriptReport?: true;
    placement?: 'daemon';
    accepted?: WorkspaceRefV1;
    /** The native operation the caller already prepared for this requester; the caller retires it. */
    native?: Pick<Awaited<ReturnType<NonNullable<ProjectFiniteActionRuntime['nativeOperationRuntime']>['prepareNativeOperation']>>,
        'memberIdentity' | 'agentIsolation'>;
}>): Promise<T> {
    // A typed refusal before any effect: the Action executor carries it as this code, never a generic failure.
    const unavailable = (code = 'project_workspace_unavailable'): never => {
        throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
    };
    const identity = input.runtime.requesterIdentity;
    const nativeRuntime = input.runtime.nativeOperationRuntime;
    if (identity?.kind !== 'isolated' || !nativeRuntime && !input.native && input.placement !== 'daemon') return unavailable('agent_isolation_unavailable');
    const signal = input.context.signal ? AbortSignal.any([input.ingress.signal, input.context.signal]) : input.ingress.signal;
    const accepted = input.accepted ? { workspace: input.accepted } : await resolveProjectSetupAcceptedWorkspace({ address: input.workspace,
        ...projectRuntimeAccountRowsInput(input.runtime), serverId: input.runtime.serverId,
        serverHttpBaseUrl: input.runtime.serverHttpBaseUrl, signal, allowUnassociated: true, allowProjectless: true });
    if (!accepted || accepted.workspace.machineId !== identity.requester.machineId) return unavailable();
    if (input.placement === 'daemon') {
        if (!canonicalAbsolutePathsEqual(accepted.workspace.rootPath, input.workspace.rootPath)) return unavailable();
        return await input.read(accepted.workspace.rootPath);
    }
    // A reader without its caller's native operation holds its own runtime-home lease: one request may
    // open several readers (its admission, a dotenv snapshot), and a retire must end only its own.
    const material = Object.freeze({ materializationKey: randomUUID(),
        environment: Object.freeze({}), selectedMaterials: Object.freeze([]) });
    const prepared = input.native || !nativeRuntime ? undefined : await nativeRuntime.prepareNativeOperation({ requesterIdentity: identity,
        ingress: input.ingress, signal, readMaterial: () => material, allowMemberPreparation: false });
    const native = input.native ?? prepared;
    if (!native) return unavailable('agent_isolation_unavailable');
    try {
        // A requester's checkout is its own member workspace: an Open private checkout or a repository
        // its Session registered there. The member reader re-checks this placement through realpath.
        if (!native.memberIdentity || accepted.workspace.machineId !== identity.requester.machineId
            || !isCanonicalAbsolutePathInsideRoot(native.memberIdentity.workspaceRoot, accepted.workspace.rootPath)) return unavailable();
        return await readProjectAsMember({ agentIsolation: native.agentIsolation, requesterIdentity: identity,
            workspaceRoot: native.memberIdentity.workspaceRoot, root: accepted.workspace.rootPath, signal,
            ...(input.observeScriptReport ? { observeScriptReport: true } : {}),
            read: scriptReport => input.read(accepted.workspace.rootPath, scriptReport) });
    } finally { await prepared?.dispose(); }
}

/** A lazy dotenv snapshot owns its member reader until the complete file family settles. */
export function createProjectRuntimeDotenvPreparation(input: Readonly<Pick<Parameters<typeof withProjectMemberWorkspaceSource>[0],
    'runtime' | 'ingress' | 'context'> & { workspace: ProjectDefinitionWorkspace | WorkspaceRefV1; originalEnvironment: ProcessEnvInput }>) {
    const workspace = 'id' in input.workspace ? workspaceAddressFromRefV1(input.workspace) : input.workspace;
    return createProjectDotenvPreparation(workspace.rootPath, input.originalEnvironment,
        isProjectCheckoutReadAsMember(input.runtime) ? read => withProjectMemberWorkspaceSource({ ...input, workspace, read }) : undefined);
}
