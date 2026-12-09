import { createAcpAgentRuntime, type AgentAcpRuntimeOptions, type AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';

// The selected Account definition is admitted and materialized by the host ACP
// launch owner. This reference never selects an executable from plugin services.
const OPTIONS: AgentAcpRuntimeOptions = Object.freeze({
  transport: Object.freeze({
    kind: 'stdio',
    executable: Object.freeze({ kind: 'systemTool', id: 'configured-acp' }),
  }),
  definition: Object.freeze({ mcp: Object.freeze({ policy: 'pass_through' }) }),
});

export function createCustomAcpAgentRuntime(): AgentRuntime {
  return createAcpAgentRuntime(OPTIONS, { executionRunContextV1: true });
}
