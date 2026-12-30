import { PluginError } from '@happier-dev/plugin-sdk';
import type {
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionModelsSnapshot,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';

import type { OpenCodeActiveSkillsReaderRegistrar } from '../controls.js';
import { createOpenCodeServerRuntimeAssembly } from './assembly.js';
import { readOpenCodeServerEndpoint } from './endpoint.js';
import { createOpenCodeRuntimeContext } from './runtimeContext.js';

type OpenCodeConversationOptions = Readonly<{
  hasSelectedAccount: boolean;
  bindActiveSkillsReader?: OpenCodeActiveSkillsReaderRegistrar;
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'];
}>;

export function openOpenCodeServerConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
  options?: OpenCodeConversationOptions,
): Promise<AgentExecutionRunConversationRuntimeV1>;
export function openOpenCodeServerConversation(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  options?: OpenCodeConversationOptions,
): Promise<AgentSessionRuntime>;
export async function openOpenCodeServerConversation(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  { hasSelectedAccount, bindActiveSkillsReader, catalogConfidence }: OpenCodeConversationOptions = { hasSelectedAccount: false },
): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
  const admission = 'executionRun' in context
    ? ('runId' in request ? { kind: 'execution_run' as const, request, context } : null)
    : ('sessionId' in request ? { kind: 'session' as const, request, context } : null);
  if (!admission) throw new Error('OpenCode conversation request must match the admitted host scope');
  if (admission.kind === 'execution_run' && request.kind === 'fork') {
    throw new PluginError({ code: 'opencode_execution_run_fork_unsupported',
      message: 'OpenCode Run fork requires a provider-native checkpoint.' });
  }
  const session = admission.kind === 'session' ? admission : null;
  const sessionServices = session?.context.session?.services;
  const hostServices = admission.kind === 'execution_run' ? admission.context.executionRun.services : sessionServices;
  const ctx = createOpenCodeRuntimeContext(request, context, session?.context.workState,
    sessionServices?.subagents, sessionServices?.transcripts, hostServices?.nativeLaunch);
  const env = request.launchEnvironment?.values ?? {};
  const common = {
    ctx,
    directory: request.cwd,
    endpoint: readOpenCodeServerEndpoint(ctx, {
      env, configuration: request.configuration,
      ...(session ? { kind: session.request.kind, runtimeDescriptorV1: session.request.runtimeDescriptorV1 } : {}),
    }),
    env,
    hasSelectedAccount,
    permissionMode: request.configuration?.permissionIntent.value ?? null,
    mcpServers: request.mcpServers,
    mcpService: hostServices?.mcp,
    ...(hostServices?.inputFiles ? { inputFiles: hostServices.inputFiles } : {}),
  };
  if (admission.kind === 'execution_run') {
    const { runtime } = await createOpenCodeServerRuntimeAssembly({
      ...common, executionRunId: admission.request.runId, request: admission.request, signal: context.signal,
    });
    return runtime;
  }
  const { runtime } = await createOpenCodeServerRuntimeAssembly({
    ...common, happierSessionId: admission.request.sessionId, request: admission.request,
    ...(sessionServices ? { models: sessionServices.models, modes: sessionServices.modes } : {}),
    ...(catalogConfidence === undefined ? {} : { catalogConfidence }),
    ...(bindActiveSkillsReader ? { bindActiveSkillsReader } : {}),
  });
  return runtime;
}
