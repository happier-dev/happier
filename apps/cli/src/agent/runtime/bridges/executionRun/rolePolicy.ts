import { supportsAgentWorkspaceWriteDenial } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { AgentStartCallerLimitsV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import type { ExecutionRunState } from './executionRunTypes';
import { selectExecutionRunSessionAdapter, type ExecutionRunSessionAdapterInput,
    type ExecutionRunSessionAdapterSelection } from './retainedInteractionEligibility';

export type ExecutionRunRolePolicyDecision = Readonly<
    | { status: 'enforceable'; surface: ExecutionRunSessionAdapterSelection }
    | { status: 'refused'; code: 'role_policy_unenforceable'; surface: ExecutionRunSessionAdapterSelection }
>;

/** The write and tool limits a Run works under, its Session's write denial included. What its Agent starts gets no more. */
export function readExecutionRunStartLimits(run: ExecutionRunState | null | undefined, sessionMetadata?: unknown): AgentStartCallerLimitsV1 {
    return {
        ...(run?.workspaceWrites === 'deny' || readSessionWorkspaceWritesV1(sessionMetadata) === 'deny' ? { workspaceWrites: 'deny' } : {}),
        ...(run?.launch?.unlistedTools === 'deny' ? { onlyTools: run.launch.allowedTools ?? [] } : {}),
    };
}

/** Reports the policy of the adapter Run start actually selects. Does not admit a Run. */
export function decideExecutionRunRolePolicy(input: ExecutionRunSessionAdapterInput & Readonly<{
    executionRunCapabilities: Parameters<typeof supportsAgentWorkspaceWriteDenial>[0];
    workspaceWrites: 'allow' | 'deny' | undefined;
}>): ExecutionRunRolePolicyDecision {
    const surface = selectExecutionRunSessionAdapter(input);
    const capabilities = surface === 'native_execution_run' ? input.executionRunCapabilities : input.sessionCapabilities;
    return input.workspaceWrites === 'deny' && !supportsAgentWorkspaceWriteDenial(capabilities)
        ? { status: 'refused', code: 'role_policy_unenforceable', surface }
        : { status: 'enforceable', surface };
}
