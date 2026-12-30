import { getAgentModelConfig, type AgentId } from '@happier-dev/agents';

import { permissionModeForExecutionRunPolicy } from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import type { AgentBackend, AgentMessageHandler, AgentPromptPayload, SessionId } from '@/agent/core';
import { sendAgentPromptPayload, sendAgentSteerPromptPayload } from '@/agent/core/AgentPromptPayload';
import { createCatalogAcpBackend } from '@/agent/acp/createCatalogAcpBackend';
import { makeHappierAuthoredPromptTextInert } from '@/agent/runtime/prompt/happierAuthoredPromptText';
import type { SessionConfigOption } from '@/agent/acp/AcpBackend';

type ConfigurableCatalogBackend = AgentBackend & Partial<{
  setSessionMode: (sessionId: SessionId, modeId: string) => Promise<void>;
  setSessionModel: (sessionId: SessionId, modelId: string) => Promise<void>;
  setSessionConfigOption: (
    sessionId: SessionId,
    configId: string,
    value: string | number | boolean | null,
  ) => Promise<void>;
  getSessionConfigOptionsState: () => ReadonlyArray<SessionConfigOption> | null;
}>;

function createLazyCatalogExecutionRunBackend(
  agentId: AgentId,
  options: Parameters<ExecutionRunBackendFactory>[0],
  providerOptions: Readonly<Record<string, unknown>>,
): ConfigurableCatalogBackend {
  const handlers = new Set<AgentMessageHandler>();
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  let backendPromise: Promise<ConfigurableCatalogBackend> | null = null;
  let resolvedBackend: ConfigurableCatalogBackend | null = null;

  // Run instructions and follow-ups are written by Happier or a delegating agent, never typed by
  // the user into this Session, so quoted slash commands stay inert for an agent that runs them anywhere.
  const inert = (text: string): string => makeHappierAuthoredPromptTextInert(text, agentId);
  const inertPayload = (payload: AgentPromptPayload): AgentPromptPayload => ({ ...payload, text: inert(payload.text) });

  const assertActive = () => {
    if (disposed) throw new Error(`Agent '${agentId}' execution-run backend has been disposed`);
  };

  const resolveBackend = async (): Promise<ConfigurableCatalogBackend> => {
    assertActive();
    if (!backendPromise) {
      backendPromise = (async () => {
        const mcpServers = await options.resolveMcpServers?.() ?? {};
        assertActive();
        const { backend } = await createCatalogAcpBackend(agentId, {
          ...providerOptions,
          cwd: options.cwd,
          env: options.isolation?.env,
          permissionHandler: options.permissionHandler,
          permissionMode: permissionModeForExecutionRunPolicy(options.permissionMode),
          accountSettings: options.accountSettings,
          mcpServers,
        });
        resolvedBackend = backend as ConfigurableCatalogBackend;
        for (const handler of handlers) resolvedBackend.onMessage(handler);
        return resolvedBackend;
      })();
    }
    const backend = await backendPromise;
    assertActive();
    return backend;
  };

  return {
    async startSession(initialPrompt, openOptions) {
      return await (await resolveBackend()).startSession(initialPrompt === undefined ? undefined : inert(initialPrompt), openOptions);
    },
    async loadSession(sessionId, openOptions) {
      const backend = await resolveBackend();
      if (!backend.loadSession) throw new Error(`Agent '${agentId}' does not support session resume`);
      return await backend.loadSession(sessionId, openOptions);
    },
    async loadSessionWithReplayCapture(sessionId, options) {
      const backend = await resolveBackend();
      if (backend.loadSessionWithReplayCapture) return await backend.loadSessionWithReplayCapture(sessionId, options);
      if (!backend.loadSession) throw new Error(`Agent '${agentId}' does not support session resume`);
      return { ...(await backend.loadSession(sessionId)), replay: [] };
    },
    async sendPrompt(sessionId, prompt) {
      await (await resolveBackend()).sendPrompt(sessionId, inert(prompt));
    },
    async sendPromptPayload(sessionId: SessionId, payload: AgentPromptPayload) {
      await sendAgentPromptPayload(await resolveBackend(), sessionId, inertPayload(payload));
    },
    async sendSteerPrompt(sessionId, prompt) {
      const backend = await resolveBackend();
      if (!backend.sendSteerPrompt) throw new Error(`Agent '${agentId}' does not support steering`);
      await backend.sendSteerPrompt(sessionId, inert(prompt));
    },
    async sendSteerPromptPayload(sessionId: SessionId, payload: AgentPromptPayload) {
      await sendAgentSteerPromptPayload(await resolveBackend(), sessionId, inertPayload(payload));
    },
    async cancel(sessionId, cancelOptions) {
      await (await resolveBackend()).cancel(sessionId, cancelOptions);
    },
    onMessage(handler) {
      if (disposed || handlers.has(handler)) return;
      handlers.add(handler);
      resolvedBackend?.onMessage(handler);
    },
    offMessage(handler) {
      if (handlers.delete(handler)) resolvedBackend?.offMessage?.(handler);
    },
    async respondToPermission(requestId, approved) {
      await (await resolveBackend()).respondToPermission?.(requestId, approved);
    },
    async waitForResponseComplete(timeoutMs) {
      await (await resolveBackend()).waitForResponseComplete?.(timeoutMs);
    },
    async probeTurnLiveness(sessionId) {
      return await (await resolveBackend()).probeTurnLiveness?.(sessionId) ?? { active: false };
    },
    async setSessionMode(sessionId, modeId) {
      await (await resolveBackend()).setSessionMode?.(sessionId, modeId);
    },
    async setSessionModel(sessionId, modelId) {
      await (await resolveBackend()).setSessionModel?.(sessionId, modelId);
    },
    async setSessionConfigOption(sessionId, configId, value) {
      await (await resolveBackend()).setSessionConfigOption?.(sessionId, configId, value);
    },
    getSessionConfigOptionsState() {
      return resolvedBackend?.getSessionConfigOptionsState?.() ?? null;
    },
    async dispose() {
      if (!disposePromise) {
        disposed = true;
        handlers.clear();
        disposePromise = (async () => {
          const backend = await backendPromise?.catch(() => null);
          resolvedBackend = null;
          await backend?.dispose();
        })();
      }
      await disposePromise;
    },
  };
}

type ExecutionRunModelOptions = Parameters<typeof withExecutionRunBackendModelOptions>[1];

/** `modelControls` is the provider's runtime model adapter, so runs map saved model ids as sessions do. */
export function createCatalogDefinedExecutionRunBackendFactory(
  agentId: AgentId,
  modelControls: Pick<ExecutionRunModelOptions, 'resolveSessionModelConfigUpdate' | 'resolveSessionConfigOptionUpdate'> = {},
  providerOptions: Readonly<Record<string, unknown>> = {},
): ExecutionRunBackendFactory {
  const modelConfig = getAgentModelConfig(agentId);
  return (options) => withExecutionRunBackendModelOptions(
    createLazyCatalogExecutionRunBackend(agentId, options, providerOptions),
    {
      configureBeforeReady: true,
      ...(options.modelId ? { modelId: options.modelId } : {}),
      modelApply: {
        method: modelConfig.acpModelSetMethod ?? 'set_model',
        ...(modelConfig.acpModelConfigOptionId ? { configOptionId: modelConfig.acpModelConfigOptionId } : {}),
      },
      ...(options.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: options.sessionConfigOptionOverrides }
        : {}),
      ...modelControls,
    },
  );
}
