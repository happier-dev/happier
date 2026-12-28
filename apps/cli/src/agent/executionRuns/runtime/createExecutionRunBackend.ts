import type { AgentBackend, McpServerConfig } from '@/agent/core/AgentBackend';
import { applyAcpModelSelection, type AcpModelSelectableBackend } from '@/agent/acp/applyAcpModelSelection';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { AgentPromptPayload } from '@/agent/core/AgentPromptPayload';
import type { SessionEventMessage } from '@/api/session/sessionMessageTypes';
import type { AgentId } from '@happier-dev/agents';
import type { AcpConfigOptionOverridesV1, BackendTargetRefV1 } from '@happier-dev/protocol';

import { sendAgentPromptPayload, sendAgentSteerPromptPayload } from '@/agent/core/AgentPromptPayload';
import { createConfiguredAcpBackend } from '@/agent/acp/catalog/configured/createConfiguredAcpBackend';
import { materializeConfiguredAcpEnvironment } from '@/agent/acp/catalog/configured/materializeConfiguredAcpEnvironment';
import { resolveConfiguredAcpBackendFromAccountSettings } from '@/agent/acp/catalog/configured/resolveConfiguredAcpBackendFromAccountSettings';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { getExecutionRunBackendDescriptor } from '@/agent/executionRuns/registry/executionRunBackendRegistry';
import { resolveCustomHappierToolsContext } from '@/agent/tools/happierTools/customMcp/resolveCustomHappierToolsContext';
import { resolveBackendIsolationBundle } from '@/runtime/isolation/resolveBackendIsolationBundle';
import { applyEnvVarOverrides, normalizeEnvVarKeyForPlatform } from '@/runtime/isolation/effectiveProcessEnv';
import type { BackendIsolationBundle, BackendIsolationRequest, BackendIsolationScope } from '@/runtime/isolation/types';
import { stripInheritedConnectedServiceEnvironmentWithRemovedKeys } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { readCredentials, readSettings } from '@/persistence';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { assertBackendEnabledByAccountSettings } from '@/settings/backendEnabled';
import { createRunScopedExecutionPermissionHandler } from './runScopedExecutionPermissionHandler';

export { createRunScopedExecutionPermissionHandler } from './runScopedExecutionPermissionHandler';

export { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';

function startBestEffortConstructionCleanup(cleanup: (() => void | Promise<void>) | null): void {
  if (!cleanup) return;
  try {
    void Promise.resolve(cleanup()).catch(() => {});
  } catch {
    // Construction must preserve its original error even when cleanup itself throws synchronously.
  }
}

function normalizeNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeAccountSettings(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Readonly<Record<string, unknown>>;
}

function resolveExecutionRunAccountSettings(params: Readonly<{
  backendTarget?: BackendTargetRefV1;
  accountSettings?: unknown;
}>): Readonly<Record<string, unknown>> | null {
  const explicitSettings = normalizeAccountSettings(params.accountSettings);
  if (explicitSettings) return explicitSettings;
  if (params.backendTarget?.kind === 'configuredAcpBackend') {
    return null;
  }
  return normalizeAccountSettings(getActiveAccountSettingsSnapshot()?.settings ?? null);
}

type ExecutionRunMcpResolutionContext = Readonly<{
  credentials?: Awaited<ReturnType<typeof readCredentials>> | null;
  accountSettings?: Readonly<Record<string, unknown>> | null;
}>;

function createExecutionRunMcpServersResolver(opts: Readonly<{
  cwd: string;
  backendTarget?: BackendTargetRefV1;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  onMaterialized: (cleanup: () => void) => void;
}>): (context?: ExecutionRunMcpResolutionContext) => Promise<Record<string, McpServerConfig>> {
  let resolution: Promise<Record<string, McpServerConfig>> | null = null;
  return (context = {}) => {
    if (!resolution) {
      resolution = (async () => {
        const credentials = context.credentials ?? await readCredentials();
        if (!credentials) return {};
        const accountSettings = context.accountSettings
          ?? opts.accountSettings
          ?? normalizeAccountSettings((await bootstrapAccountSettingsContext({
            credentials,
            ...(opts.backendTarget ? { backendTarget: opts.backendTarget } : {}),
            mode: 'fast',
          })).settings);
        if (!accountSettings) return {};
        const machineId = normalizeNonEmptyString((await readSettings()).machineId);
        if (!machineId) return {};
        const materialized = await resolveCustomHappierToolsContext({
          credentials,
          accountSettings,
          machineId,
          directory: opts.cwd,
        });
        opts.onMaterialized(materialized.cleanup);
        return materialized.mcpServers;
      })();
    }
    return resolution;
  };
}

function createLazyConfiguredAcpExecutionRunBackend(opts: Readonly<{
  cwd: string;
  backendTarget: BackendTargetRefV1;
  modelId?: string;
  permissionMode: string;
  runId?: string;
  credentials?: Awaited<ReturnType<typeof readCredentials>> | null;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  resolveMcpServers: (context?: ExecutionRunMcpResolutionContext) => Promise<Record<string, McpServerConfig>>;
  cleanupMcpMaterial: () => void;
  interactivePermissionHandler?: AcpPermissionHandler;
  isolationScope?: BackendIsolationScope;
}>): AgentBackend {
  const configuredBackendId = opts.backendTarget.kind === 'configuredAcpBackend'
    ? opts.backendTarget.backendId
    : '';
  const runId = normalizeNonEmptyString(opts.runId);
  const runPermissionScope = opts.interactivePermissionHandler && runId
    ? createRunScopedExecutionPermissionHandler({ runId, handler: opts.interactivePermissionHandler })
    : null;
  const permissionHandler = createExecutionRunPermissionHandler({
    backendId: configuredBackendId || 'customAcp',
    permissionMode: opts.permissionMode,
    interactiveHandler: runPermissionScope?.handler,
  });
  const handlers = new Set<Parameters<AgentBackend['onMessage']>[0]>();
  const registeredHandlers = new Set<Parameters<AgentBackend['onMessage']>[0]>();
  let resolvedBackendPromise: Promise<AgentBackend> | null = null;
  const selectedModelId = normalizeNonEmptyString(opts.modelId);
  let resolvedSessionModelId: string | undefined;

  const resolveBackend = async (): Promise<AgentBackend> => {
    if (resolvedBackendPromise) return await resolvedBackendPromise;
    resolvedBackendPromise = (async () => {
      if (opts.backendTarget.kind !== 'configuredAcpBackend') {
        throw new Error(`Unsupported execution-run backend: customAcp`);
      }
      const credentials = opts.credentials ?? await readCredentials();
      if (!credentials) {
        throw new Error('Missing credentials for configured ACP execution run');
      }
      const settings = opts.accountSettings ?? (await bootstrapAccountSettingsContext({
        credentials,
        backendTarget: opts.backendTarget,
      })).settings;
      const backendDefinition = resolveConfiguredAcpBackendFromAccountSettings(settings, opts.backendTarget.backendId);
      if (!backendDefinition) {
        throw new Error(`Unknown configured ACP backend: ${opts.backendTarget.backendId}`);
      }
      resolvedSessionModelId = selectedModelId ?? normalizeNonEmptyString(backendDefinition.defaultModel);

      const launchEnv = materializeConfiguredAcpEnvironment({
        backend: backendDefinition,
        accountSettings: settings,
        credentials,
      });
      const unsetEnv = (() => {
        if (opts.isolationScope === 'ephemeral_task') return undefined;
        const stripped = stripInheritedConnectedServiceEnvironmentWithRemovedKeys(process.env);
        const presentProcessKeys = new Set(
          Object.keys(process.env)
            .filter((key) => typeof process.env[key] === 'string')
            .map((key) => normalizeEnvVarKeyForPlatform(key)),
        );
        const hasInheritedConnectedServiceEnv = stripped.removedKeys.some((key) =>
          presentProcessKeys.has(normalizeEnvVarKeyForPlatform(key)),
        );
        if (!hasInheritedConnectedServiceEnv) return undefined;
        const launchKeys = new Set(Object.keys(launchEnv).map((key) => normalizeEnvVarKeyForPlatform(key)));
        const filtered = stripped.removedKeys.filter((key) => !launchKeys.has(normalizeEnvVarKeyForPlatform(key)));
        return filtered.length > 0 ? filtered : undefined;
      })();
      const resolvedMcpServers = await opts.resolveMcpServers({ credentials, accountSettings: settings });
      const backend = createConfiguredAcpBackend({
        cwd: opts.cwd,
        backend: backendDefinition,
        launchEnv,
        ...(unsetEnv ? { unsetEnv } : {}),
        mcpServers: resolvedMcpServers,
        permissionHandler,
      });
      for (const handler of handlers) {
        if (!registeredHandlers.has(handler)) {
          backend.onMessage(handler);
          registeredHandlers.add(handler);
        }
      }
      return backend;
    })();
    return await resolvedBackendPromise;
  };

  const applySelectedModelId = async (backend: AgentBackend, sessionId: string): Promise<void> => {
    if (!resolvedSessionModelId) return;
    await applyAcpModelSelection(backend as AcpModelSelectableBackend, sessionId, resolvedSessionModelId);
  };

  return {
    async startSession(initialPrompt) {
      const backend = await resolveBackend();
      const started = await backend.startSession(initialPrompt);
      await applySelectedModelId(backend, started.sessionId);
      return started;
    },
    async sendPrompt(sessionId, prompt) {
      const backend = await resolveBackend();
      await backend.sendPrompt(sessionId, prompt);
    },
    async sendPromptPayload(sessionId: string, payload: AgentPromptPayload) {
      const backend = await resolveBackend();
      await sendAgentPromptPayload(backend, sessionId, payload);
    },
    async sendSteerPrompt(sessionId, prompt) {
      const backend = await resolveBackend();
      if (typeof backend.sendSteerPrompt !== 'function') {
        throw new Error('Backend does not support steering');
      }
      await backend.sendSteerPrompt(sessionId, prompt);
    },
    async sendSteerPromptPayload(sessionId: string, payload: AgentPromptPayload) {
      const backend = await resolveBackend();
      await sendAgentSteerPromptPayload(backend, sessionId, payload);
    },
    async cancel(sessionId) {
      const backend = await resolveBackend();
      await backend.cancel(sessionId);
    },
    onMessage(handler) {
      handlers.add(handler);
      void resolvedBackendPromise?.then((backend) => {
        if (!registeredHandlers.has(handler)) {
          backend.onMessage(handler);
          registeredHandlers.add(handler);
        }
      }).catch(() => {});
    },
    offMessage(handler) {
      handlers.delete(handler);
      registeredHandlers.delete(handler);
      void resolvedBackendPromise?.then((backend) => {
        backend.offMessage?.(handler);
      }).catch(() => {});
    },
    async respondToPermission(requestId, approved) {
      const backend = await resolveBackend();
      if (typeof backend.respondToPermission !== 'function') return;
      await backend.respondToPermission(requestId, approved);
    },
    async waitForResponseComplete(timeoutMs) {
      const backend = await resolveBackend();
      if (typeof backend.waitForResponseComplete !== 'function') return;
      return await backend.waitForResponseComplete(timeoutMs);
    },
    async dispose() {
      runPermissionScope?.dispose('Execution run disposed');
      const backend = await resolvedBackendPromise?.catch(() => null);
      try {
        await backend?.dispose();
      } finally {
        opts.cleanupMcpMaterial();
      }
    },
  };
}

export function createExecutionRunBackend(opts: Readonly<{
  cwd: string;
  runId?: string;
  backendId: string;
  backendTarget?: BackendTargetRefV1;
  modelId?: string;
  /**
   * Optional canonical config-option overrides for the run (e.g. `reasoning_effort`), SAME shape as
   * session spawn. Threaded to the backend factory so providers apply run options exactly like a
   * spawned session. Absent keeps the backend's configured defaults.
   */
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  permissionMode: string;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  start?: Readonly<{ intentInput?: unknown; retentionPolicy?: string; intent?: string }> | null;
  /**
   * `ephemeral_task`: a one-off helper run on its session's behalf (commit message), which keeps the
   * session's own connected account. Execution runs (default) get theirs from the daemon materializer.
   */
  isolationScope?: BackendIsolationScope;
  /**
   * Provider-agnostic connected-service environment for this run, already materialized by the daemon
   * run-materialization bridge (e.g. `CODEX_HOME`/`CLAUDE_CONFIG_DIR`). Merged into the isolation
   * bundle BEFORE the per-backend `resolveIsolation` so runs use CS accounts/pools exactly like
   * sessions. No provider knowledge lives here — the keys come from the daemon materializer.
   */
  connectedServicesEnv?: Readonly<Record<string, string>> | null;
  /**
   * Idempotent run-end release for the daemon-side CS registration + run-scoped materialized root.
   * Invoked on backend dispose (run end / stop) regardless of retention policy — the materialized
   * root is run-scoped, so a later resume re-materializes rather than reusing a stale root.
   */
  connectedServicesCleanup?: (() => Promise<void>) | null;
  interactivePermissionHandler?: AcpPermissionHandler;
  sendSessionEvent?: (event: SessionEventMessage) => void;
}>): AgentBackend {
  const connectedServicesCleanup = opts.connectedServicesCleanup ?? null;
  const mcpMaterialCleanups: Array<() => void> = [];
  let mcpMaterialDisposed = false;
  const cleanupMcpMaterial = () => {
    mcpMaterialDisposed = true;
    for (const cleanup of mcpMaterialCleanups.splice(0)) cleanup();
  };
  let acquiredIsolationCleanup: BackendIsolationBundle['cleanup'] | null = null;
  try {
    const backendId = String(opts.backendId ?? '').trim();
    const accountSettings = resolveExecutionRunAccountSettings({
      backendTarget: opts.backendTarget,
      accountSettings: opts.accountSettings,
    });
    const resolveMcpServers = createExecutionRunMcpServersResolver({
      cwd: opts.cwd,
      ...(opts.backendTarget ? { backendTarget: opts.backendTarget } : {}),
      accountSettings,
      onMaterialized: (cleanup) => {
        if (mcpMaterialDisposed) cleanup();
        else mcpMaterialCleanups.push(cleanup);
      },
    });
    if (accountSettings && opts.backendTarget?.kind === 'builtInAgent') {
      assertBackendEnabledByAccountSettings({
        agentId: opts.backendTarget.agentId as AgentId,
        backendTarget: opts.backendTarget,
        settings: accountSettings,
      });
    }
    if (accountSettings && opts.backendTarget?.kind === 'configuredAcpBackend') {
      assertBackendEnabledByAccountSettings({
        backendTarget: opts.backendTarget,
        settings: accountSettings,
      });
    }
    if (backendId === 'customAcp' && opts.backendTarget?.kind === 'configuredAcpBackend') {
      const runId = normalizeNonEmptyString(opts.runId);
      return createLazyConfiguredAcpExecutionRunBackend({
        cwd: opts.cwd,
        backendTarget: opts.backendTarget,
        modelId: opts.modelId,
        permissionMode: opts.permissionMode,
        ...(runId ? { runId } : {}),
        credentials: null,
        accountSettings,
        resolveMcpServers,
        cleanupMcpMaterial,
        interactivePermissionHandler: opts.interactivePermissionHandler,
        isolationScope: opts.isolationScope,
      });
    }
    const runId = normalizeNonEmptyString(opts.runId);
    const runPermissionScope = opts.interactivePermissionHandler && runId
      ? createRunScopedExecutionPermissionHandler({ runId, handler: opts.interactivePermissionHandler })
      : null;
    const permissionHandler = createExecutionRunPermissionHandler({
      backendId,
      permissionMode: opts.permissionMode,
      interactiveHandler: runPermissionScope?.handler,
    });
    const descriptor = getExecutionRunBackendDescriptor(backendId);
    if (!descriptor) {
      throw new Error(`Unsupported execution-run backend: ${backendId}`);
    }

    const connectedServicesEnv = opts.connectedServicesEnv && typeof opts.connectedServicesEnv === 'object'
      ? opts.connectedServicesEnv
      : null;
    const hasConnectedServicesEnv = connectedServicesEnv !== null && Object.keys(connectedServicesEnv).length > 0;

    const retentionPolicy = String(opts.start?.retentionPolicy ?? '').trim();
    const shouldCleanupIsolation = retentionPolicy === 'ephemeral';
    const shouldIsolate = shouldCleanupIsolation
      || String(opts.runId ?? '').trim().length > 0
      || hasConnectedServicesEnv;
    const intent = (() => {
      const raw = String(opts.start?.intent ?? '').trim();
      return raw.length > 0 ? raw : undefined;
    })();

    const isolationId = shouldIsolate ? (String(opts.runId ?? '').trim() || `run_${backendId}_${Date.now()}`) : '';
    const isolationRequest: BackendIsolationRequest = {
      backendId,
      isolationId,
      scope: opts.isolationScope ?? 'execution_run',
      ...(intent ? { intent } : {}),
      cwd: opts.cwd,
      ephemeral: shouldCleanupIsolation,
    };
    const resolvedBaseBundle = shouldIsolate ? resolveBackendIsolationBundle(isolationRequest) : null;
    if (shouldCleanupIsolation) {
      acquiredIsolationCleanup = resolvedBaseBundle?.cleanup ?? null;
    }

    // Generic, pre-descriptor CS env merge (design pin: the isolation-bundle choke point). Provider env
    // keys (e.g. `CODEX_HOME`) come from the daemon materializer and take precedence over the base
    // isolation env so the run reads the materialized CS home instead of the runner's inherited account.
    const connectedKeysNormalized = hasConnectedServicesEnv && connectedServicesEnv
      ? new Set(Object.keys(connectedServicesEnv).map((key) => normalizeEnvVarKeyForPlatform(key)))
      : null;
    const baseBundle = resolvedBaseBundle && hasConnectedServicesEnv && connectedServicesEnv
      ? {
          ...resolvedBaseBundle,
          env: applyEnvVarOverrides({ ...resolvedBaseBundle.env }, connectedServicesEnv) as Record<string, string>,
          ...(resolvedBaseBundle.unsetEnv
            ? {
                unsetEnv: resolvedBaseBundle.unsetEnv.filter(
                  (key) => !connectedKeysNormalized!.has(normalizeEnvVarKeyForPlatform(key)),
                ),
              }
            : {}),
        }
      : resolvedBaseBundle;

    // The backend's contribution may add env and cleanup, or refuse an ephemeral run it cannot isolate.
    const bundle = baseBundle && descriptor.resolveIsolation
      ? descriptor.resolveIsolation(isolationRequest, baseBundle)
      : baseBundle;
    if (shouldCleanupIsolation) {
      acquiredIsolationCleanup = bundle?.cleanup ?? acquiredIsolationCleanup;
    }

    const shouldCleanupBundleOnDispose = shouldCleanupIsolation && Boolean(bundle?.cleanup);
    const backend = descriptor.factory({
      cwd: opts.cwd,
      backendId,
      modelId: opts.modelId,
      ...(opts.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides } : {}),
      permissionMode: opts.permissionMode,
      accountSettings,
      resolveMcpServers,
      permissionHandler,
      ...(opts.sendSessionEvent ? { sendSessionEvent: opts.sendSessionEvent } : {}),
      start: opts.start ?? null,
      ...(bundle
        ? {
            isolation: {
              env: bundle.env,
              ...(bundle.unsetEnv?.length ? { unsetEnv: bundle.unsetEnv } : {}),
              settingsPath: bundle.settingsPath,
            },
          }
        : {}),
    });

    // The native sessions an ephemeral run opened, handed to its isolation cleanup to discard.
    const nativeSessionIds: string[] = [];
    if (shouldCleanupBundleOnDispose) {
      const startSession = backend.startSession.bind(backend);
      backend.startSession = async (...args) => {
        const started = await startSession(...args);
        nativeSessionIds.push(started.sessionId);
        return started;
      };
    }

    const originalDispose = backend.dispose.bind(backend);
    let disposal: Promise<void> | null = null;
    backend.dispose = () => {
      if (!disposal) {
        disposal = (async () => {
          runPermissionScope?.dispose('Execution run disposed');
          try {
            await originalDispose();
          } finally {
            try {
              cleanupMcpMaterial();
            } finally {
              try {
                if (shouldCleanupBundleOnDispose) {
                  await bundle?.cleanup?.({ nativeSessionIds });
                }
              } finally {
                // Run-end ER-CS release (idempotent, best-effort inside the callback itself).
                await connectedServicesCleanup?.();
              }
            }
          }
        })();
      }
      return disposal;
    };

    return backend;
  } catch (error) {
    // Connected-service materialization and every synchronous backend-construction stage are one
    // acquisition boundary. Start both best-effort cleanups, but never replace the construction
    // error with a cleanup failure. The connected callback itself owns its shared once-promise.
    const isolationCleanup = acquiredIsolationCleanup;
    startBestEffortConstructionCleanup(isolationCleanup ? () => isolationCleanup({ nativeSessionIds: [] }) : null);
    startBestEffortConstructionCleanup(connectedServicesCleanup);
    throw error;
  }
}
