import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';

/**
 * Which existing Execution Run adapter owns this run.
 *
 * `retained_agent_session` keeps one Agent conversation across turns.
 * `finite_agent_session` identifies an unsupported Session capability for this scope.
 * `native_execution_run` belongs to execution-primary Agents such as native Review.
 */
export type ExecutionRunSessionAdapterSelection = import('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc').ExecutionRunRolePolicySurfaceV1;

export type ExecutionRunRetainedInteractionScope =
    | 'session_owned'
    | 'detached';

export type ExecutionRunSessionAdapterInput = Readonly<{
    /** Exact host-owned Run scope; detached Runs never inherit parent Session custody. */
    scope: ExecutionRunRetainedInteractionScope;
    /** Describes whether parent Session custody is available for Session-only facets. */
    hasParentSessionCustody: boolean;
    /** True when the selected Agent runtime exposes a Session runtime at all. */
    agentExposesSessionRuntime: boolean;
    /** The selected Agent generation's declared Session capabilities, if any. */
    sessionCapabilities: AgentSessionCapabilities | null;
}>;

/**
 * The one owner of provider-native Session retention eligibility.
 *
 * Every Session-derived Run needs an open conversation and an initial input.
 * The Run controller owns completion for finite jobs and can dispose the same
 * conversation when a job has finished.
 */
export function selectExecutionRunSessionAdapter(
    input: ExecutionRunSessionAdapterInput,
): ExecutionRunSessionAdapterSelection {
    if (!input.agentExposesSessionRuntime) return 'native_execution_run';
    const capabilities = input.sessionCapabilities;
    const retainable = capabilities !== null
        && capabilities.open.includes('create')
        && capabilities.delivery.includes('newTurn');
    if (!retainable) return 'finite_agent_session';
    if (input.scope === 'detached' && !capabilities.executionRunContext?.versions.includes(1)) {
        return 'finite_agent_session';
    }
    if (input.scope === 'session_owned' && !input.hasParentSessionCustody) {
        return 'finite_agent_session';
    }
    return 'retained_agent_session';
}
