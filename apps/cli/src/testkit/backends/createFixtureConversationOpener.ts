import type {
    AgentConversationOpener,
    AgentExecutionRunConversationRuntimeV1,
    AgentExecutionRunOpenRequest,
    AgentExecutionRunRuntimeContextV1,
    AgentSessionOpenRequest,
    AgentSessionRuntime,
    AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';

export function createFixtureConversationOpener(
    openRun: (request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1) =>
        AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>,
    openSession?: (request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext) =>
        AgentSessionRuntime | Promise<AgentSessionRuntime>,
): AgentConversationOpener {
    function open(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): AgentSessionRuntime | Promise<AgentSessionRuntime>;
    function open(request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1):
        AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>;
    function open(
        request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
        context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
    ) {
        if ('runId' in request && 'executionRun' in context) return openRun(request, context);
        if (!('runId' in request) && context.session && openSession) return openSession(request, context);
        throw new Error('Fixture received an unexpected conversation scope');
    }
    return open;
}
