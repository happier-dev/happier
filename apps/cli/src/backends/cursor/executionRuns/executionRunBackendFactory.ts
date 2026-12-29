import { getAgentModelConfig } from '@happier-dev/agents';

import type { SessionConfigOption } from '@/agent/acp/AcpBackend';
import type { AgentBackend, AgentMessageHandler, AgentPromptPayload, SessionId } from '@/agent/core';
import { sendAgentPromptPayload, sendAgentSteerPromptPayload } from '@/agent/core/AgentPromptPayload';
import { permissionModeForExecutionRunPolicy } from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import type {
  ExecutionRunBackendFactory,
  ExecutionRunBackendFactoryOptions,
} from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import { makeHappierAuthoredPromptTextInert } from '@/agent/runtime/prompt/happierAuthoredPromptText';
import {
  CURSOR_ACP_MODE_CONFIG_OPTION_ID,
  createCursorBackend,
  resolveCursorInitialAcpModeId,
  type CursorInitialAcpModeId,
} from '@/backends/cursor/acp/backend';
import {
  resolveCursorSessionConfigOptionUpdate,
  resolveCursorSessionModelConfigUpdate,
} from '@/backends/cursor/acp/cursorModelConfig';
import { isCursorModeConfigOption } from '@/backends/cursor/acp/cursorModelConfigLookup';
import { logger } from '@/ui/logger';

type ConfigurableCursorBackend = AgentBackend & Partial<{
  setSessionMode: (sessionId: SessionId, modeId: string) => Promise<void>;
  setSessionModel: (sessionId: SessionId, modelId: string) => Promise<void>;
  setSessionConfigOption: (
    sessionId: SessionId,
    configId: string,
    value: string | number | boolean | null,
  ) => Promise<void>;
  getSessionConfigOptionsState: () => ReadonlyArray<SessionConfigOption> | null;
}>;

type LazyCursorExecutionRunBackend = ConfigurableCursorBackend & Readonly<{
  dispatchDeferredInitialPrompt: (sessionId: SessionId, initialPrompt: string) => void;
}>;

const CURSOR_MODEL_CONFIG = getAgentModelConfig('cursor');

function isCursorModeConfigOptionTarget(
  configId: string,
  configOptions: ReadonlyArray<SessionConfigOption> | null,
): boolean {
  const normalized = configId.trim().toLowerCase();
  if (normalized === CURSOR_ACP_MODE_CONFIG_OPTION_ID.trim().toLowerCase()) {
    return true;
  }
  return configOptions?.some(
    (option) =>
      (option.id === configId || option.id.trim().toLowerCase() === normalized)
      && isCursorModeConfigOption(option),
  ) ?? false;
}

function createLazyCursorExecutionRunBackend(
  options: ExecutionRunBackendFactoryOptions,
  enforcedInitialAcpModeId: CursorInitialAcpModeId | null,
): LazyCursorExecutionRunBackend {
  const handlers = new Set<AgentMessageHandler>();
  const registeredHandlers = new Set<AgentMessageHandler>();
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  let backendPromise: Promise<ConfigurableCursorBackend> | null = null;
  let resolvedBackend: ConfigurableCursorBackend | null = null;
  let deferredInitialPromptError: unknown = null;
  let hasDeferredInitialPromptError = false;

  const inert = (text: string): string => makeHappierAuthoredPromptTextInert(text, 'cursor');
  const inertPayload = (payload: AgentPromptPayload): AgentPromptPayload => ({ ...payload, text: inert(payload.text) });

  const clearDeferredInitialPromptError = (): void => {
    deferredInitialPromptError = null;
    hasDeferredInitialPromptError = false;
  };

  const ensureBackend = async (): Promise<ConfigurableCursorBackend> => {
    if (disposed) {
      throw new Error('Cursor execution-run backend has been disposed');
    }
    if (!backendPromise) {
      backendPromise = (async () => {
        const mcpServers = await options.resolveMcpServers?.() ?? {};
        if (disposed) {
          throw new Error('Cursor execution-run backend has been disposed');
        }
        const resolved = createCursorBackend({
          cwd: options.cwd,
          env: options.isolation?.env,
          permissionHandler: options.permissionHandler,
          permissionMode: permissionModeForExecutionRunPolicy(options.permissionMode),
          accountSettings: options.accountSettings,
          mcpServers,
          trustWorkspace: true,
          awaitAvailableModelsOnSessionOpen: false,
        }) as ConfigurableCursorBackend;
        if (disposed) {
          await resolved.dispose().catch(() => undefined);
          throw new Error('Cursor execution-run backend has been disposed');
        }
        resolvedBackend = resolved;
        for (const handler of handlers) {
          resolved.onMessage(handler);
          registeredHandlers.add(handler);
        }
        return resolved;
      })();
    }
    return await backendPromise;
  };

  return {
    async startSession(initialPrompt, openOptions) {
      clearDeferredInitialPromptError();
      const sanitizedPrompt = typeof initialPrompt === 'string' ? inert(initialPrompt) : initialPrompt;
      return await (await ensureBackend()).startSession(sanitizedPrompt, openOptions);
    },
    async loadSession(sessionId, openOptions) {
      clearDeferredInitialPromptError();
      const backend = await ensureBackend();
      if (!backend.loadSession) throw new Error("Agent 'cursor' does not support session resume");
      return await backend.loadSession(sessionId, openOptions);
    },
    async loadSessionWithReplayCapture(sessionId, loadOptions) {
      clearDeferredInitialPromptError();
      const backend = await ensureBackend();
      if (backend.loadSessionWithReplayCapture) {
        return await backend.loadSessionWithReplayCapture(sessionId, loadOptions);
      }
      if (!backend.loadSession) throw new Error("Agent 'cursor' does not support session resume");
      return { ...(await backend.loadSession(sessionId)), replay: [] };
    },
    sendPrompt(sessionId, prompt) {
      clearDeferredInitialPromptError();
      try {
        const sanitizedPrompt = inert(prompt);
        if (resolvedBackend) {
          return Promise.resolve(resolvedBackend.sendPrompt(sessionId, sanitizedPrompt));
        }
        return ensureBackend().then((backend) => backend.sendPrompt(sessionId, sanitizedPrompt));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    async sendPromptPayload(sessionId: SessionId, payload: AgentPromptPayload) {
      clearDeferredInitialPromptError();
      await sendAgentPromptPayload(await ensureBackend(), sessionId, inertPayload(payload));
    },
    async sendSteerPrompt(sessionId, prompt) {
      const backend = await ensureBackend();
      if (!backend.sendSteerPrompt) throw new Error("Agent 'cursor' does not support steering");
      await backend.sendSteerPrompt(sessionId, inert(prompt));
    },
    async sendSteerPromptPayload(sessionId: SessionId, payload: AgentPromptPayload) {
      await sendAgentSteerPromptPayload(await ensureBackend(), sessionId, inertPayload(payload));
    },
    async cancel(sessionId, cancelOptions?: Parameters<AgentBackend['cancel']>[1]) {
      await (await ensureBackend()).cancel(sessionId, cancelOptions);
    },
    onMessage(handler) {
      if (disposed) return;
      handlers.add(handler);
      void backendPromise?.then((backend) => {
        if (disposed || !handlers.has(handler) || registeredHandlers.has(handler)) return;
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
      await (await ensureBackend()).respondToPermission?.(requestId, approved);
    },
    waitForResponseComplete(timeoutMs) {
      if (hasDeferredInitialPromptError) {
        const error = deferredInitialPromptError;
        clearDeferredInitialPromptError();
        return Promise.reject(error);
      }
      try {
        const waitPromise = resolvedBackend
          ? Promise.resolve(resolvedBackend.waitForResponseComplete?.(timeoutMs))
          : ensureBackend().then((backend) => backend.waitForResponseComplete?.(timeoutMs));
        return waitPromise.then(() => {
          if (hasDeferredInitialPromptError) {
            const error = deferredInitialPromptError;
            clearDeferredInitialPromptError();
            throw error;
          }
        });
      } catch (error) {
        return Promise.reject(error);
      }
    },
    async probeTurnLiveness(sessionId) {
      return await (await ensureBackend()).probeTurnLiveness?.(sessionId) ?? { active: false };
    },
    async setSessionMode(sessionId, modeId) {
      if (enforcedInitialAcpModeId && modeId.trim().toLowerCase() !== enforcedInitialAcpModeId) {
        logger.debug('[cursor] Ignoring setSessionMode override for restrictive execution run', {
          sessionId,
          requestedModeId: modeId,
          enforcedModeId: enforcedInitialAcpModeId,
        });
        return;
      }
      await (await ensureBackend()).setSessionMode?.(sessionId, modeId);
    },
    async setSessionModel(sessionId, modelId) {
      await (await ensureBackend()).setSessionModel?.(sessionId, modelId);
    },
    async setSessionConfigOption(sessionId, configId, value) {
      const backend = await ensureBackend();
      if (
        enforcedInitialAcpModeId
        && isCursorModeConfigOptionTarget(configId, backend.getSessionConfigOptionsState?.() ?? null)
        && String(value ?? '').trim().toLowerCase() !== enforcedInitialAcpModeId
      ) {
        logger.debug('[cursor] Ignoring setSessionConfigOption mode override for restrictive execution run', {
          sessionId,
          configId,
          requestedValue: value,
          enforcedModeId: enforcedInitialAcpModeId,
        });
        return;
      }
      await backend.setSessionConfigOption?.(sessionId, configId, value);
    },
    getSessionConfigOptionsState() {
      return resolvedBackend?.getSessionConfigOptionsState?.() ?? null;
    },
    dispatchDeferredInitialPrompt(sessionId, initialPrompt) {
      if (disposed) return;
      const backend = resolvedBackend;
      if (!backend) return;
      clearDeferredInitialPromptError();
      const sanitizedPrompt = inert(initialPrompt);
      let emittedErrorDuringDispatch = false;
      const errorObserver: AgentMessageHandler = (message) => {
        if (message.type === 'status' && message.status === 'error') {
          emittedErrorDuringDispatch = true;
        }
      };
      backend.onMessage(errorObserver);
      const handleFailure = (error: unknown): void => {
        backend.offMessage?.(errorObserver);
        logger.warnFile('[cursor] Deferred initial prompt failed after applying execution-run options', {
          sessionId,
          error,
        });
        if (!emittedErrorDuringDispatch) {
          deferredInitialPromptError = error;
          hasDeferredInitialPromptError = true;
          if (!disposed) {
            const detail = error instanceof Error ? error.message : String(error);
            for (const handler of Array.from(handlers)) {
              handler({ type: 'status', status: 'error', detail, error });
            }
          }
        }
      };
      try {
        void Promise.resolve(backend.sendPrompt(sessionId, sanitizedPrompt)).then(
          () => {
            backend.offMessage?.(errorObserver);
          },
          handleFailure,
        );
      } catch (error) {
        handleFailure(error);
      }
    },
    async dispose() {
      if (disposePromise) return await disposePromise;
      disposed = true;
      clearDeferredInitialPromptError();
      handlers.clear();
      registeredHandlers.clear();
      disposePromise = (async () => {
        const pending = backendPromise;
        const backend = resolvedBackend ?? (pending ? await pending.catch(() => null) : null);
        resolvedBackend = null;
        await backend?.dispose();
      })();
      return await disposePromise;
    },
  };
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (options) => {
  const enforcedInitialAcpModeId = resolveCursorInitialAcpModeId(
    permissionModeForExecutionRunPolicy(options.permissionMode),
  );
  const lazyBackend = createLazyCursorExecutionRunBackend(options, enforcedInitialAcpModeId);
  const configuredBackend = withExecutionRunBackendModelOptions(
    lazyBackend,
    {
      ...(options.modelId ? { modelId: options.modelId } : {}),
      modelApply: {
        method: CURSOR_MODEL_CONFIG.acpModelSetMethod ?? 'set_model',
        ...(CURSOR_MODEL_CONFIG.acpModelConfigOptionId
          ? { configOptionId: CURSOR_MODEL_CONFIG.acpModelConfigOptionId }
          : {}),
      },
      ...(options.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: options.sessionConfigOptionOverrides }
        : {}),
      resolveSessionModelConfigUpdate: (params) => {
        const resolved = resolveCursorSessionModelConfigUpdate(params);
        if (!resolved || !enforcedInitialAcpModeId || !resolved.configUpdates?.length) {
          return resolved;
        }
        return {
          ...resolved,
          configUpdates: resolved.configUpdates.filter(
            (update) => !isCursorModeConfigOptionTarget(update.configId, params.configOptions),
          ),
        };
      },
      resolveSessionConfigOptionUpdate: (params) => {
        const resolved = resolveCursorSessionConfigOptionUpdate(params);
        if (!resolved) return null;
        if (
          enforcedInitialAcpModeId
          && 'configId' in resolved
          && isCursorModeConfigOptionTarget(resolved.configId, params.configOptions)
        ) {
          logger.debug(
            '[cursor] Ignoring sessionConfigOptionOverrides mode update for restrictive execution run',
            {
              requestedConfigId: params.configId,
              resolvedConfigId: resolved.configId,
              requestedValue: resolved.value,
              enforcedModeId: enforcedInitialAcpModeId,
            },
          );
          return null;
        }
        return resolved;
      },
    },
  );

  // Open without initialPrompt, apply model/config options, then dispatch initialPrompt so
  // the first turn never runs before configured model/config options are active while keeping
  // startSession non-blocking for turn completion.
  const startConfiguredSession = configuredBackend.startSession.bind(configuredBackend);
  configuredBackend.startSession = async (initialPrompt, openOptions) => {
    const started = await startConfiguredSession(undefined, openOptions);
    if (!initialPrompt || openOptions?.signal?.aborted) {
      return started;
    }
    lazyBackend.dispatchDeferredInitialPrompt(started.sessionId, initialPrompt);
    return started;
  };

  return configuredBackend;
};
