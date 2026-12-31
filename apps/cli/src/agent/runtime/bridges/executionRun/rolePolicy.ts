import { supportsAgentWorkspaceWriteDenial } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { AgentStartCallerLimitsV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import type { ExecutionRunState } from './executionRunTypes';
import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { selectExecutionRunSessionAdapter, type ExecutionRunSessionAdapterInput,
    type ExecutionRunSessionAdapterSelection } from './retainedInteractionEligibility';

export type ExecutionRunRolePolicyDecision = Readonly<
    | { status: 'enforceable'; surface: ExecutionRunSessionAdapterSelection }
    | { status: 'refused'; code: 'role_policy_unenforceable'; surface: ExecutionRunSessionAdapterSelection }
>;

/** The write and tool limits a Run works under, its Session's write denial included. What its Agent starts gets no more. */
export function readExecutionRunStartLimits(run: ExecutionRunState | null | undefined, sessionMetadata?: unknown): AgentStartCallerLimitsV1 {
    const workspaceWrites = resolveWorkspaceWritesV1(run?.workspaceWrites, readSessionWorkspaceWritesV1(sessionMetadata));
    return {
        ...(workspaceWrites === undefined || workspaceWrites === 'allow' ? {} : { workspaceWrites }),
        ...(run?.launch?.unlistedTools === 'deny' ? { onlyTools: run.launch.allowedTools ?? [] } : {}),
    };
}

/** Reports the policy of the adapter Run start actually selects. Does not admit a Run. */
export function decideExecutionRunRolePolicy(input: ExecutionRunSessionAdapterInput & Readonly<{
    executionRunCapabilities: Parameters<typeof supportsAgentWorkspaceWriteDenial>[0];
    workspaceWrites: RoleWorkspaceWritesV1 | undefined;
}>): ExecutionRunRolePolicyDecision {
    const surface = selectExecutionRunSessionAdapter(input);
    const capabilities = surface === 'native_execution_run' ? input.executionRunCapabilities : input.sessionCapabilities;
    return input.workspaceWrites === 'deny' && !supportsAgentWorkspaceWriteDenial(capabilities)
        ? { status: 'refused', code: 'role_policy_unenforceable', surface }
        : { status: 'enforceable', surface };
}
