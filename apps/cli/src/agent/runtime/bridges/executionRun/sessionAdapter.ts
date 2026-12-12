import {
  createExecutionRunHostBackendFromConversationRuntime,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntime,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';

export type AgentExecutionRunSessionAdapterOptions = Readonly<{
  request: AgentExecutionRunOpenRequest;
  fork?: Pick<Extract<AgentSessionOpenRequest, { kind: 'fork' }>, 'source' | 'runtimeDescriptorV1'>;
  sessionId: string;
  openSession(
    request: AgentSessionOpenRequest,
  ): AgentSessionRuntime | Promise<AgentSessionRuntime>;
  readCheckpointId?: (event: AgentSessionRuntimeEvent) => string | null;
  observeSessionUsage?: (
    event: Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' | 'skill-usage' }>,
  ) => void;
}>;

/** Session identity and opening belong to the host; Run lifecycle stays in the SDK. */
export async function createExecutionRunHostBackendFromSessionRuntime(
  options: AgentExecutionRunSessionAdapterOptions,
): Promise<AgentExecutionRunRuntime> {
  const { request, sessionId } = options;
  const common = {
    sessionId,
    cwd: request.cwd,
    ...(request.launchEnvironment ? { launchEnvironment: request.launchEnvironment } : {}),
    ...(request.configuration ? { configuration: request.configuration } : {}),
    ...(request.providerBinding ? { providerBinding: request.providerBinding } : {}),
    ...(request.stateSharing ? { stateSharing: request.stateSharing } : {}),
    ...(request.mcpServers ? { mcpServers: request.mcpServers } : {}),
    ...(request.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: request.mcpServersStrictMode } : {}),
    ...(request.mcpToolPolicy ? { mcpToolPolicy: request.mcpToolPolicy } : {}),
    ...(request.skills ? { skills: request.skills } : {}),
  };
  const sessionRequest: AgentSessionOpenRequest = request.kind === 'resume'
    ? { ...common, kind: 'resume', providerSessionId: request.checkpointId }
    : request.kind === 'fork' && options.fork
      ? { ...common, kind: 'fork', ...options.fork }
      : { ...common, kind: 'create' };
  return await createExecutionRunHostBackendFromConversationRuntime<AgentSessionRuntimeEvent>({
    request,
    openConversation: async () => {
      const session = await options.openSession(sessionRequest);
      return {
        send: session.send.bind(session),
        ...(session.cancel ? { cancel: session.cancel.bind(session) } : {}),
        watch(listener) {
          return session.watch(event => {
            if (event.sessionId === sessionId) listener(event);
          });
        },
        dispose: session.dispose.bind(session),
      };
    },
    ...(options.readCheckpointId ? { readCheckpointId: options.readCheckpointId } : {}),
    ...(options.observeSessionUsage ? { observeUsage: options.observeSessionUsage } : {}),
  });
}
