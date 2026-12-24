import { openFiniteConversationFixture } from '../../../../../../packages/plugin-sdk/src/testing/finiteConversationFixture.js';
import {
  type AgentAcpRuntimeOptions,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';

import {
  createPublicAcpExecutionRunConversation,
  type PublicAcpComposerDependencies,
} from '../runtime/publicSession/createPublicAcpSession';

export function createFiniteAcpRunFixture(
  request: AgentExecutionRunOpenRequest,
  options: AgentAcpRuntimeOptions,
  dependencies: PublicAcpComposerDependencies,
): Promise<AgentExecutionRunRuntime> {
  return openFiniteConversationFixture({
    request,
    open: () => createPublicAcpExecutionRunConversation(request, options, dependencies),
    readCheckpointId: event => event.kind === 'provider-session-id' ? event.providerSessionId : null,
  });
}
