import type { StopReason } from '@agentclientprotocol/sdk';
import { getAgentModelConfig, type AgentId } from '@happier-dev/agents';

import { permissionModeForExecutionRunPolicy } from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import type { AgentBackend, AgentMessageHandler, AgentPromptPayload, SessionId } from '@/agent/core';
import { sendAgentPromptPayload, sendAgentSteerPromptPayload } from '@/agent/core/AgentPromptPayload';
import { createCatalogAcpBackend } from '@/agent/acp/createCatalogAcpBackend';
import type { CatalogDefinedAcpBackendOptions } from './createCatalogDefinedAcpBackend';
import { makeHappierAuthoredPromptTextInert } from '@/agent/runtime/prompt/happierAuthoredPromptText';
import type { SessionConfigOption } from '@/agent/acp/AcpBackend';
import { requireCatalogEntry } from '@/backends/catalog';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';

type ConfigurableCatalogBackend = AgentBackend & Partial<{
  setSessionModel: (sessionId: SessionId, modelId: string) => Promise<void>;
  setSessionConfigOption: (
    sessionId: SessionId,
    configId: string,
    value: string | number | boolean | null,
  ) => Promise<void>;
  getSessionConfigOptionsState: () => ReadonlyArray<SessionConfigOption> | null;
}>;

export type CatalogExecutionRunBackendDefaults = CatalogDefinedAcpBackendOptions & Readonly<{
  accountSettings?: Readonly<Record<string, unknown>> | null;
}>;

export type CatalogExecutionRunBackendOptions<
  TBackendOptions extends CatalogExecutionRunBackendDefaults = CatalogExecutionRunBackendDefaults,
> = Pick<
  ExecutionRunModelOptions,
  'resolveSessionModelConfigUpdate' | 'resolveSessionConfigOptionUpdate'
> & Readonly<{
  resolveCatalogBackendOptions?: (
    options: Parameters<ExecutionRunBackendFactory>[0],
    defaults: CatalogExecutionRunBackendDefaults,
  ) => TBackendOptions;
}>;

function createLazyCatalogExecutionRunBackend<
  TBackendOptions extends CatalogExecutionRunBackendDefaults = CatalogExecutionRunBackendDefaults,
>(
  agentId: AgentId,
  options: Parameters<ExecutionRunBackendFactory>[0],
  resolveCatalogBackendOptions?: CatalogExecutionRunBackendOptions<TBackendOptions>['resolveCatalogBackendOptions'],
): ConfigurableCatalogBackend {
  const handlers = new Set<AgentMessageHandler>();
  const registeredHandlers = new Set<AgentMessageHandler>();
  let backendPromise: Promise<ConfigurableCatalogBackend> | null = null;
  let resolvedBackend: ConfigurableCatalogBackend | null = null;
  type RuntimeTurnHooks = Awaited<ReturnType<NonNullable<ReturnType<typeof requireCatalogEntry>['getAcpRuntimeTurnHooks']>>>;
  let turnHooksPromise: Promise<RuntimeTurnHooks | null> | null = null;

  const resolveTurnHooks = (): Promise<RuntimeTurnHooks | null> => {
    if (!turnHooksPromise) {
      const entry = requireCatalogEntry(agentId);
      turnHooksPromise = entry.getAcpRuntimeTurnHooks
        ? entry.getAcpRuntimeTurnHooks().then((hooks) => hooks ?? null)
        : Promise.resolve(null);
    }
    return turnHooksPromise;
  };
  let effectiveChildEnv = buildEffectiveProcessEnv(
    process.env,
    options.isolation?.env,
    options.isolation?.unsetEnv,
  );

  // Run instructions and follow-ups are written by Happier or a delegating agent, never typed by
  // the user into this Session, so quoted slash commands stay inert for an agent that runs them anywhere.
  const inert = (text: string): string => makeHappierAuthoredPromptTextInert(text, agentId);
  const inertPayload = (payload: AgentPromptPayload): AgentPromptPayload => ({ ...payload, text: inert(payload.text) });

  const resolveBackend = async (): Promise<ConfigurableCatalogBackend> => {
    if (!backendPromise) {
      backendPromise = (async () => {
        const normalizedPermissionMode = permissionModeForExecutionRunPolicy(options.permissionMode);
        const defaultCatalogOptions: CatalogExecutionRunBackendDefaults = {
          cwd: options.cwd,
          env: options.isolation?.env,
          ...(options.isolation?.unsetEnv?.length ? { unsetEnv: options.isolation.unsetEnv } : {}),
          permissionHandler: options.permissionHandler,
          cancelTurnOnPermissionDenied: options.canRequestUserInput === true,
          formElicitation: options.canRequestUserInput ? undefined : false,
          permissionMode: normalizedPermissionMode,
          accountSettings: options.accountSettings,
          mcpServers: await options.resolveMcpServers?.() ?? {},
        };
        const catalogOptions = resolveCatalogBackendOptions
          ? resolveCatalogBackendOptions(options, defaultCatalogOptions)
          : defaultCatalogOptions;
        effectiveChildEnv = buildEffectiveProcessEnv(
          process.env,
          catalogOptions.env,
          catalogOptions.unsetEnv,
        );
        return createCatalogAcpBackend(agentId, catalogOptions);
      })().then(({ backend }) => {
        const resolved = backend as ConfigurableCatalogBackend;
        resolvedBackend = resolved;
        for (const handler of handlers) {
          resolved.onMessage(handler);
          registeredHandlers.add(handler);
        }
        return resolved;
      });
    }
    return await backendPromise;
  };

  return {
    async startSession(initialPrompt, openOptions) {
      const sanitizedPrompt = typeof initialPrompt === 'string' ? inert(initialPrompt) : initialPrompt;
      return await (await resolveBackend()).startSession(sanitizedPrompt, openOptions);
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
    async cancel(sessionId) {
      await (await resolveBackend()).cancel(sessionId);
    },
    onMessage(handler) {
      handlers.add(handler);
      void backendPromise?.then((backend) => {
        if (registeredHandlers.has(handler)) return;
        backend.onMessage(handler);
        registeredHandlers.add(handler);
      }).catch(() => {});
    },
    offMessage(handler) {
      handlers.delete(handler);
      void backendPromise?.then((backend) => {
        if (!registeredHandlers.delete(handler)) return;
        backend.offMessage?.(handler);
      }).catch(() => {});
    },
    async respondToPermission(requestId, approved) {
      await (await resolveBackend()).respondToPermission?.(requestId, approved);
    },
    async waitForResponseComplete(timeoutMs) {
      return await (await resolveBackend()).waitForResponseComplete?.(timeoutMs);
    },
    async classifyAssistantTurnFailure(input) {
      const hooks = await resolveTurnHooks();
      if (!hooks?.classifyAssistantTurnFailure) return null;
      return hooks.classifyAssistantTurnFailure({
        text: input.text,
        lastMessageText: input.lastMessageText ?? '',
        turnText: input.turnText ?? '',
        processEnv: effectiveChildEnv,
        stopReason: (input.stopReason ?? null) as StopReason | null,
        providerSessionId: input.providerSessionId ?? null,
      });
    },
    async probeTurnLiveness(sessionId) {
      return await (await resolveBackend()).probeTurnLiveness?.(sessionId) ?? { active: false };
    },
    async setSessionModel(sessionId, modelId) {
      await (await resolveBackend()).setSessionModel?.(sessionId, modelId);
    },
    async setSessionConfigOption(sessionId, configId, value) {
      await (await resolveBackend()).setSessionConfigOption?.(sessionId, configId, value);
    },
    // Model options apply after the session opened, so the backend has resolved by then.
    getSessionConfigOptionsState() {
      return resolvedBackend?.getSessionConfigOptionsState?.() ?? null;
    },
    async dispose() {
      await (await backendPromise?.catch(() => null))?.dispose();
    },
  };
}

type ExecutionRunModelOptions = Parameters<typeof withExecutionRunBackendModelOptions>[1];

/** `modelControls` is the provider's runtime model adapter, so runs map saved model ids as sessions do. */
export function createCatalogDefinedExecutionRunBackendFactory<
  TBackendOptions extends CatalogExecutionRunBackendDefaults = CatalogExecutionRunBackendDefaults,
>(
  agentId: AgentId,
  modelControls: CatalogExecutionRunBackendOptions<TBackendOptions> = {},
): ExecutionRunBackendFactory {
  const modelConfig = getAgentModelConfig(agentId);
  const { resolveCatalogBackendOptions, ...modelOptionControls } = modelControls;
  return (options) => withExecutionRunBackendModelOptions(
    createLazyCatalogExecutionRunBackend(agentId, options, resolveCatalogBackendOptions),
    {
      ...(options.modelId ? { modelId: options.modelId } : {}),
      modelApply: {
        method: modelConfig.acpModelSetMethod ?? 'set_model',
        ...(modelConfig.acpModelConfigOptionId ? { configOptionId: modelConfig.acpModelConfigOptionId } : {}),
      },
      ...(options.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: options.sessionConfigOptionOverrides }
        : {}),
      ...modelOptionControls,
    },
  );
}
