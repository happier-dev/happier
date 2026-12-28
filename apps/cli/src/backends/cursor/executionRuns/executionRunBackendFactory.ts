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
import { createCursorBackend } from '@/backends/cursor/acp/backend';
import {
  resolveCursorSessionConfigOptionUpdate,
  resolveCursorSessionModelConfigUpdate,
} from '@/backends/cursor/acp/cursorModelConfig';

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

const CURSOR_MODEL_CONFIG = getAgentModelConfig('cursor');

function createLazyCursorExecutionRunBackend(
  options: ExecutionRunBackendFactoryOptions,
): ConfigurableCursorBackend {
  const handlers = new Set<AgentMessageHandler>();
  const registeredHandlers = new Set<AgentMessageHandler>();
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  let backendPromise: Promise<ConfigurableCursorBackend> | null = null;
  let resolvedBackend: ConfigurableCursorBackend | null = null;

  const inert = (text: string): string => makeHappierAuthoredPromptTextInert(text, 'cursor');
  const inertPayload = (payload: AgentPromptPayload): AgentPromptPayload => ({ ...payload, text: inert(payload.text) });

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
      const sanitizedPrompt = typeof initialPrompt === 'string' ? inert(initialPrompt) : initialPrompt;
      return await (await ensureBackend()).startSession(sanitizedPrompt, openOptions);
    },
    async loadSession(sessionId, openOptions) {
      const backend = await ensureBackend();
      if (!backend.loadSession) throw new Error("Agent 'cursor' does not support session resume");
      return await backend.loadSession(sessionId, openOptions);
    },
    async loadSessionWithReplayCapture(sessionId, loadOptions) {
      const backend = await ensureBackend();
      if (backend.loadSessionWithReplayCapture) {
        return await backend.loadSessionWithReplayCapture(sessionId, loadOptions);
      }
      if (!backend.loadSession) throw new Error("Agent 'cursor' does not support session resume");
      return { ...(await backend.loadSession(sessionId)), replay: [] };
    },
    async sendPrompt(sessionId, prompt) {
      await (await ensureBackend()).sendPrompt(sessionId, inert(prompt));
    },
    async sendPromptPayload(sessionId: SessionId, payload: AgentPromptPayload) {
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
    async waitForResponseComplete(timeoutMs) {
      await (await ensureBackend()).waitForResponseComplete?.(timeoutMs);
    },
    async probeTurnLiveness(sessionId) {
      return await (await ensureBackend()).probeTurnLiveness?.(sessionId) ?? { active: false };
    },
    async setSessionMode(sessionId, modeId) {
      await (await ensureBackend()).setSessionMode?.(sessionId, modeId);
    },
    async setSessionModel(sessionId, modelId) {
      await (await ensureBackend()).setSessionModel?.(sessionId, modelId);
    },
    async setSessionConfigOption(sessionId, configId, value) {
      await (await ensureBackend()).setSessionConfigOption?.(sessionId, configId, value);
    },
    getSessionConfigOptionsState() {
      return resolvedBackend?.getSessionConfigOptionsState?.() ?? null;
    },
    async dispose() {
      if (disposePromise) return await disposePromise;
      disposed = true;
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

export const executionRunBackendFactory: ExecutionRunBackendFactory = (options) =>
  withExecutionRunBackendModelOptions(
    createLazyCursorExecutionRunBackend(options),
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
      resolveSessionModelConfigUpdate: resolveCursorSessionModelConfigUpdate,
      resolveSessionConfigOptionUpdate: resolveCursorSessionConfigOptionUpdate,
    },
  );
