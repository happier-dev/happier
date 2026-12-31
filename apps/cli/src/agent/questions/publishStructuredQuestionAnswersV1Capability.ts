import type { AgentState } from '@/api/types';

export function publishStructuredQuestionAnswersV1Capability(state: AgentState): AgentState {
    const capabilities = state.capabilities;
    if (capabilities?.structuredQuestionAnswersV1Supported === true
        && capabilities.delegatedQuestionAnswersV1Supported === true) return state;
    return {
        ...state,
        capabilities: {
            ...capabilities,
            structuredQuestionAnswersV1Supported: true,
            delegatedQuestionAnswersV1Supported: true,
        },
    };
}
