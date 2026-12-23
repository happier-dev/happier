import { PluginError } from '@happier-dev/plugin-sdk';
import {
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunRuntimeContextV1,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { createOpenCodeServerRuntimeAssembly } from './assembly.js';
import { readOpenCodeServerEndpoint } from './endpoint.js';
import { createOpenCodeRuntimeContext } from './runtimeContext.js';

export async function openOpenCodeServerExecutionRunConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1> {
  if (request.kind === 'fork') {
    throw new PluginError({
      code: 'opencode_execution_run_fork_unsupported',
      message: 'OpenCode detached execution cannot fork without a provider-native checkpoint.',
    });
  }
  const runtimeContext = createOpenCodeRuntimeContext(
    request, context, undefined, undefined, undefined, context.executionRun.services.nativeLaunch,
  );
  const env = request.launchEnvironment?.values ?? {};
  const assembly = await createOpenCodeServerRuntimeAssembly({
    ctx: runtimeContext,
    directory: request.cwd,
    executionRunId: request.runId,
    endpoint: readOpenCodeServerEndpoint(runtimeContext, { env, configuration: request.configuration }),
    env,
    permissionMode: request.configuration?.permissionIntent.value ?? null,
    mcpServers: request.mcpServers,
    mcpService: context.executionRun.services.mcp,
    ...(context.executionRun.services.inputFiles ? { inputFiles: context.executionRun.services.inputFiles } : {}),
    request,
    signal: context.signal,
  });
  const delivery = request.skills ? { skillsDelivered: false } : {};
  return { ...assembly.runtime, ...delivery };
}
