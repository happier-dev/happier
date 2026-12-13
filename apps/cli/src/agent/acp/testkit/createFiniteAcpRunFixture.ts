import {
  createExecutionRunHostBackendFromConversationRuntime,
  type AgentAcpRuntimeOptions,
  type AgentExecutionRunOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';

import {
  createPublicAcpExecutionRunConversation,
  type PublicAcpComposerDependencies,
} from '../runtime/publicSession/createPublicAcpSession';

export function createFiniteAcpRunFixture(
  request: AgentExecutionRunOpenRequest,
  options: AgentAcpRuntimeOptions,
  dependencies: PublicAcpComposerDependencies,
) {
  return createExecutionRunHostBackendFromConversationRuntime({
    request,
    openConversation: () => createPublicAcpExecutionRunConversation(request, options, dependencies),
    readCheckpointId: event => event.kind === 'provider-session-id' ? event.providerSessionId : null,
  });
}
