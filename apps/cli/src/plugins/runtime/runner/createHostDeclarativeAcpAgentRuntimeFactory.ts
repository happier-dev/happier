import { createAcpAgentRuntime, type AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import type { NormalizedPluginDeclarativeAcpRuntime } from '@/agent/acp/runtime/definition/plugin';

export function createHostDeclarativeAcpAgentRuntimeFactory(
    runtime: NormalizedPluginDeclarativeAcpRuntime,
    options: Readonly<{ executionRunContextV1: boolean }>,
): AgentRuntimeFactory {
    return async () => createAcpAgentRuntime(runtime, options);
}
