import { createAcpAgentRuntime, type AgentAcpRuntimeOptions, type AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { KIRO_ACP_COMMAND } from '../acp/preflight.js';
import { KIRO_ACP_RUNTIME_DEFINITION } from '../acp/runtimeDefinition.js';

export { kiroExternalSessionsContribution } from '../externalSessions/contribution.js';

const options: AgentAcpRuntimeOptions = {
  transport: {
    kind: 'stdio',
    executable: { kind: 'systemTool', id: KIRO_ACP_COMMAND.toolId },
    args: KIRO_ACP_COMMAND.args,
  },
  definition: KIRO_ACP_RUNTIME_DEFINITION,
};

export const createKiroAgentRuntime: AgentRuntimeFactory = () =>
  createAcpAgentRuntime(options, { executionRunContextV1: true });
