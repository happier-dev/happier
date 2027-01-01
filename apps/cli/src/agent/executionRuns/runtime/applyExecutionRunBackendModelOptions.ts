import {
  readSpawnConfigOptionOverrideValue,
  type AcpConfigOptionOverridesV1,
} from '@happier-dev/protocol';

import type { AgentBackend, SessionId, StartSessionResult } from '@/agent/core/AgentBackend';
import type { SessionConfigOption } from '@/agent/acp/AcpBackend';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';
import { applyAcpModelSelection, type AcpModelApply, type AcpModelSelectableBackend } from '@/agent/acp/applyAcpModelSelection';

/**
 * Canonical, provider-agnostic apply-options seam for execution-run backends.
 *
 * A run's `modelId` and canonical config-option overrides (e.g. `reasoning_effort`) are part of the
 * execution-run contract, but the ONLY place a backend can safely apply them is after the (new or
 * resumed) session id is known. This wrapper defers option application to exactly that point by
 * wrapping `startSession` / `loadSession` / `loadSessionWithReplayCapture`.
 *
 * It is capability-driven, not provider-name-driven: options are applied only when the backend
 * exposes the corresponding setter (`setSessionModel` / `setSessionConfigOption`). Backends that
 * cannot apply an option (e.g. the Codex MCP transport, which bakes the model in at construction)
 * are returned untouched — the wrapper is a no-op rather than a hard failure.
 */

type ModelConfigurableBackend = AcpModelSelectableBackend;

export function withExecutionRunBackendModelOptions(
  backend: AgentBackend,
  options: Readonly<{
    modelId?: string;
    configureBeforeReady?: boolean;
    modelApply?: AcpModelApply;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
    resolveSessionModelConfigUpdate?: (params: Readonly<{
      modelId: string;
      configOptions: ReadonlyArray<SessionConfigOption> | null;
    }>) => Readonly<{
      modelId: string;
      configUpdates?: ReadonlyArray<Readonly<{
        configId: string;
        value: string | number | boolean | null;
      }>>;
    }> | null;
    resolveSessionConfigOptionUpdate?: (params: Readonly<{
      configId: string;
      value: string | number | boolean | null;
      configOptions: ReadonlyArray<SessionConfigOption> | null;
    }>) => Readonly<{ modelId: string }> | Readonly<{
      configId: string;
      value: string | number | boolean | null;
    }> | null;
  }>,
): AgentBackend {
  const modelId = readNonBlankSessionControlIdentifier(options.modelId) ?? '';
  const overrides = options.sessionConfigOptionOverrides?.overrides ?? null;
  const overrideEntries = overrides
    ? Object.keys(overrides)
      .filter((configId) => readNonBlankSessionControlIdentifier(configId) !== null)
      .flatMap((configId) => {
        const value = readSpawnConfigOptionOverrideValue(options.sessionConfigOptionOverrides, configId);
        return value === undefined || value === null ? [] : [[configId, value] as const];
      })
    : [];
  if (!modelId && overrideEntries.length === 0) return backend;

  const target = backend as ModelConfigurableBackend;

  const applyOptions = async (sessionId: SessionId): Promise<void> => {
    const readConfigOptions = () => target.getSessionConfigOptionsState?.() ?? null;
    const applyModel = async (requestedModelId: string): Promise<void> => {
      const providerResolved = options.resolveSessionModelConfigUpdate?.({
        modelId: requestedModelId,
        configOptions: readConfigOptions(),
      });
      const resolved = providerResolved === undefined ? { modelId: requestedModelId } : providerResolved;
      if (!resolved) return;
      const resolvedModelId = readNonBlankSessionControlIdentifier(resolved.modelId) ?? '';
      if (!resolvedModelId) return;
      await applyAcpModelSelection(target, sessionId, resolvedModelId, options.modelApply);
      if (typeof target.setSessionConfigOption === 'function') {
        for (const update of resolved.configUpdates ?? []) {
          await target.setSessionConfigOption(sessionId, update.configId, update.value);
        }
      }
    };
    if (
      modelId
      && (typeof target.setSessionConfigOption === 'function' || typeof target.setSessionModel === 'function')
    ) {
      await applyModel(modelId);
    }
    if (overrideEntries.length > 0 && typeof target.setSessionConfigOption === 'function') {
      for (const [configId, value] of overrideEntries) {
        const providerResolved = options.resolveSessionConfigOptionUpdate?.({
          configId,
          value,
          configOptions: readConfigOptions(),
        });
        const resolved = providerResolved === undefined ? { configId, value } : providerResolved;
        if (!resolved) continue;
        if ('modelId' in resolved) {
          await applyModel(resolved.modelId);
        } else {
          await target.setSessionConfigOption(sessionId, resolved.configId, resolved.value);
        }
      }
    }
  };

  const originalStartSession = backend.startSession.bind(backend);
  target.startSession = async (initialPrompt, openOptions) => {
    if (options.configureBeforeReady) {
      return await originalStartSession(initialPrompt, {
        ...openOptions,
        beforeReady: async (sessionId) => {
          await applyOptions(sessionId);
          await openOptions?.beforeReady?.(sessionId);
        },
      });
    }
    const started = await originalStartSession(initialPrompt, openOptions);
    await applyOptions(started.sessionId);
    return started;
  };

  if (typeof backend.loadSession === 'function') {
    const originalLoadSession = backend.loadSession.bind(backend);
    target.loadSession = async (existingSessionId, openOptions) => {
      const loaded = await originalLoadSession(existingSessionId, openOptions);
      await applyOptions(loaded.sessionId);
      return loaded;
    };
  }

  if (typeof backend.loadSessionWithReplayCapture === 'function') {
    const originalLoadReplay = backend.loadSessionWithReplayCapture.bind(backend);
    target.loadSessionWithReplayCapture = async (
      existingSessionId: SessionId,
      options?: Readonly<{ historyRequired?: boolean }>,
    ): Promise<StartSessionResult & { replay: unknown[] }> => {
      const loaded = await originalLoadReplay(existingSessionId, options);
      await applyOptions(loaded.sessionId);
      return loaded;
    };
  }

  return backend;
}
