import { PluginError } from '../errors.js';
import type { AgentAcpRuntimeComposer, AgentAcpRuntimeOptions } from './acp.js';
import type { AgentSessionRuntimeContext } from './context.js';
import type { AgentSessionRuntimeFactory } from './controls.js';
import type { AgentRuntime } from './runtime.js';
import type { AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1 } from './executionRun.js';
import type { AgentSessionOpenRequest } from './session.js';

export function requireAcpExecutionRunConversation(
  acp: AgentAcpRuntimeComposer,
): NonNullable<AgentAcpRuntimeComposer['openExecutionRunConversationV1']> {
  const open = acp.openExecutionRunConversationV1;
  if (!open) {
    throw new PluginError({
      code: 'execution_run_protocol_unsupported',
      message: 'This host does not support retained detached ACP conversations.',
    });
  }
  return open.bind(acp);
}

/** Compose a Session runtime from vendor ACP options using the host protocol. */
export function createAcpAgentRuntime(
  runtime: AgentAcpRuntimeOptions | ((
    context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
    request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  ) => AgentAcpRuntimeOptions | Promise<AgentAcpRuntimeOptions>),
  options: Readonly<{ executionRunContextV1: boolean }>,
): AgentRuntime {
  const resolveRuntime = typeof runtime === 'function' ? runtime : () => runtime;
  const sessions: AgentSessionRuntimeFactory = {
    open: async (request, context) => context.protocols.acp.open(request, await resolveRuntime(context, request)),
  };
  if (!options.executionRunContextV1) return Object.freeze({ sessions: Object.freeze(sessions) });

  const executionRunContextV1: NonNullable<AgentSessionRuntimeFactory['executionRunContextV1']> = {
    openConversation: async (request, context) =>
      requireAcpExecutionRunConversation(context.protocols.acp)(request, await resolveRuntime(context, request)),
  };
  return Object.freeze({
    sessions: Object.freeze({ ...sessions, executionRunContextV1: Object.freeze(executionRunContextV1) }),
  });
}
