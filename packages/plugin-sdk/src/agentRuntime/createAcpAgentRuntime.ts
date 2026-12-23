import { PluginError } from '../errors.js';
import type { AgentAcpRuntimeComposer, AgentAcpRuntimeOptions } from './acp.js';
import type { AgentSessionRuntimeContext } from './context.js';
import type { AgentSessionRuntimeFactory } from './controls.js';
import type { AgentRuntime } from './runtime.js';
import type {
  AgentConversationOpener,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
} from './executionRun.js';
import type { AgentSessionDisposeReason, AgentSessionOpenRequest, AgentSessionRuntime } from './session.js';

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

type AcpConversationRequest = AgentSessionOpenRequest | AgentExecutionRunOpenRequest;
type AcpConversationContext = AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1;
type AcpConversationRuntime = AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1;

/** What an Agent says about starting its ACP process. The opener does the rest for a Session and a Run. */
export type AgentAcpConversationLaunch = Readonly<{
  options: AgentAcpRuntimeOptions;
  /** Open fields the Agent prepared. Everything else stays as the host admitted it. */
  request?: Partial<Pick<AgentSessionOpenRequest, 'launchEnvironment' | 'configuration' | 'mcpServers'>>;
  /** Members of the opened conversation the Agent answers itself. */
  overrides?(conversation: AcpConversationRuntime): Partial<AgentSessionRuntime> | Partial<AgentExecutionRunConversationRuntimeV1>;
  /** The Agent's own error for an open its process refused; return the given error to keep it. */
  projectOpenError?(error: unknown): unknown;
  /** Releases what the launch prepared, once the process is closed or did not open. */
  dispose?(): void | Promise<void>;
}>;

type OpenCloudSession = (
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  descriptor: NonNullable<AgentSessionOpenRequest['runtimeDescriptorV1']>,
) => AgentSessionRuntime | Promise<AgentSessionRuntime>;

/** ACP handles are frozen and answer through live getters, so members are added without reading the others. */
function composeLaunched<Runtime extends AcpConversationRuntime>(runtime: Runtime, launch: AgentAcpConversationLaunch): Runtime {
  const { overrides, dispose } = launch;
  if (!overrides && !dispose) return runtime;
  return Object.create(Object.getPrototypeOf(runtime), {
    ...Object.getOwnPropertyDescriptors(runtime),
    ...(overrides ? Object.getOwnPropertyDescriptors(overrides(runtime)) : {}),
    ...(dispose ? { dispose: { enumerable: true, async value(reason?: AgentSessionDisposeReason) {
      try { await runtime.dispose(reason); } finally { await dispose(); }
    } } } : {}),
  });
}

/** One opener for Sessions and Runs of an Agent that speaks ACP over the host protocol. */
export function createAcpConversationOpener(
  prepare: (
    request: AcpConversationRequest,
    context: AcpConversationContext,
  ) => AgentAcpConversationLaunch | Promise<AgentAcpConversationLaunch>,
  options: Readonly<{ openCloudSession?: OpenCloudSession }> = {},
): AgentConversationOpener {
  async function launched<Request extends AcpConversationRequest, Runtime extends AcpConversationRuntime>(
    request: Request,
    context: AcpConversationContext,
    open: (request: Request, options: AgentAcpRuntimeOptions) => Promise<Runtime>,
  ): Promise<Runtime> {
    const launch = await prepare(request, context);
    try {
      return composeLaunched(await open({ ...request, ...launch.request }, launch.options), launch);
    } catch (error) {
      try { await launch.dispose?.(); } catch { context.services.logger.warn('Could not release what the refused start had prepared'); }
      throw launch.projectOpenError ? launch.projectOpenError(error) : error;
    }
  }
  function open(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): Promise<AgentSessionRuntime>;
  function open(request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1>;
  async function open(request: AcpConversationRequest, context: AcpConversationContext): Promise<AcpConversationRuntime> {
    if ('runId' in request) return await launched(request, context, requireAcpExecutionRunConversation(context.protocols.acp));
    if (options.openCloudSession && context.session && request.runtimeDescriptorV1?.agent.source === 'cloud') {
      return await options.openCloudSession(request, context, request.runtimeDescriptorV1);
    }
    return await launched(request, context, (prepared, runtimeOptions) => context.protocols.acp.open(prepared, runtimeOptions));
  }
  return Object.assign(open, { acceptsExecutionRunContextV1: true as const });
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
