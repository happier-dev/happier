import { getAgentSessionModeDescriptor, normalizeCursorApiEndpoint } from '@happier-dev/agents';

import { AcpBackend, type AcpBackendOptions, type AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { readAcpConfigModelEvidence, type AcpSessionModelObservation } from '@/agent/acp/runtime/sessionModelsState';
import type {
  AgentBackend,
  AgentFactoryOptions,
  AgentMessage,
  AgentMessageHandler,
  McpServerConfig,
  SessionId,
  StartSessionResult,
} from '@/agent/core';
import { normalizePermissionModeToIntent } from '@/agent/runtime/permission/permissionModeCanonical';
import type { PermissionMode } from '@/api/types';
import { buildCursorExtensionHandlers } from '@/backends/cursor/acp/extensions';
import {
  CursorAvailableModelsContribution,
  projectCursorAvailableModels,
  type CursorAvailableModel,
} from '@/backends/cursor/acp/models';
import { buildCursorSessionModelsFromConfigOptions } from '@/backends/cursor/acp/cursorModelConfig';
import { findCursorModelConfigOption } from '@/backends/cursor/acp/cursorModelConfigLookup';
import { cursorTransport } from '@/backends/cursor/acp/transport';
import { buildCursorAccountSettingsEnv } from '@/backends/cursor/utils/cursorRuntimeEnv';
import { ProviderCliNotFoundError } from '@/runtime/managedTools/requireProviderCliCommand';
import {
  requireProviderCliLaunchSpec,
  type ProviderCliLaunchSpec,
} from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { logger } from '@/ui/logger';

const CURSOR_READ_ONLY_ACP_MODE_ID = 'ask';
const CURSOR_PLAN_ACP_MODE_ID = 'plan';
export const CURSOR_ACP_MODE_CONFIG_OPTION_ID = getAgentSessionModeDescriptor('cursor').acpModeConfigOptionId ?? 'mode';

export type CursorInitialAcpModeId = typeof CURSOR_READ_ONLY_ACP_MODE_ID | typeof CURSOR_PLAN_ACP_MODE_ID;

export interface CursorBackendOptions extends AgentFactoryOptions {
  mcpServers?: Record<string, McpServerConfig>;
  permissionHandler?: AcpPermissionHandler;
  permissionMode?: PermissionMode;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  /**
   * Pass `--trust` for non-force permission modes so headless launches in the parent session's
   * workspace satisfy Cursor's Workspace Trust check without passing `--force`.
   *
   * `--trust` only satisfies workspace trust; it does not grant tool permissions. Because
   * `cursor-agent acp` ignores CLI `--mode`, restrictive modes (`read-only` -> `'ask'`,
   * `plan` -> `'plan'`) are enforced post-start via ACP `session/set_config_option` (`configId: 'mode'`).
   */
  trustWorkspace?: boolean;
  /**
   * Whether `startSession` / `loadSession` awaits optional `cursor/list_available_models`
   * discovery before resolving. Defaults to `true` for interactive sessions and preflight probes,
   * and is disabled (`false`) by headless execution runs so optional discovery never holds the
   * first turn.
   */
  awaitAvailableModelsOnSessionOpen?: boolean;
}

class CursorAccountSettingsCliNotFoundError extends ProviderCliNotFoundError {
  override readonly cause: unknown;

  constructor(
    opts: Readonly<{ processEnv?: NodeJS.ProcessEnv }>,
    cursorBinaryPath: string,
    cause: unknown,
  ) {
    super('cursor', opts);
    this.message =
      `Cursor CLI (cursor) is unavailable because accountSettings.cursorBinaryPath ` +
      `(${cursorBinaryPath}) does not point to a supported CLI entrypoint. ` +
      `Fix or clear accountSettings.cursorBinaryPath.`;
    this.cause = cause;
  }
}

export function resolveCursorInitialAcpModeId(
  permissionMode?: PermissionMode,
): CursorInitialAcpModeId | null {
  const intent = normalizePermissionModeToIntent(permissionMode ?? 'default') ?? 'default';
  switch (intent) {
    case 'read-only':
      return CURSOR_READ_ONLY_ACP_MODE_ID;
    case 'plan':
      return CURSOR_PLAN_ACP_MODE_ID;
    default:
      return null;
  }
}

export class CursorAcpBackend extends AcpBackend {
  private readonly cursorListeners: AgentMessageHandler[] = [];
  private readonly permissionMode: PermissionMode | undefined;
  private readonly initialAcpModeId: CursorInitialAcpModeId | null;
  private readonly awaitAvailableModelsOnSessionOpen: boolean;
  private suppressIdleDuringInitialModeApply = false;
  private heldInitialIdleMessage: AgentMessage | null = null;
  private readonly availableModelsContribution = new CursorAvailableModelsContribution({
    onChange: () => this.emitProjectedModels('options_ack'),
  });

  constructor(options: CursorBackendOptions) {
    const extensionMessageRelay: { emit: (message: AgentMessage) => void } = {
      emit: () => undefined,
    };
    super(buildCursorAcpBackendOptions(options, extensionMessageRelay));
    this.permissionMode = options.permissionMode;
    this.initialAcpModeId = resolveCursorInitialAcpModeId(options.permissionMode);
    this.awaitAvailableModelsOnSessionOpen = options.awaitAvailableModelsOnSessionOpen ?? true;
    extensionMessageRelay.emit = (message) => this.emitCursorMessage(message);
    super.onMessage(this.forwardBaseMessage);
  }

  override onMessage(handler: AgentMessageHandler): void {
    this.cursorListeners.push(handler);
  }

  override offMessage(handler: AgentMessageHandler): void {
    const index = this.cursorListeners.indexOf(handler);
    if (index >= 0) this.cursorListeners.splice(index, 1);
  }

  override async startSession(initialPrompt?: string): Promise<StartSessionResult> {
    const generation = this.availableModelsContribution.beginGeneration();
    const shouldEnforceInitialMode = this.initialAcpModeId !== null;
    let result: StartSessionResult;
    if (shouldEnforceInitialMode) {
      this.suppressIdleDuringInitialModeApply = true;
      this.heldInitialIdleMessage = null;
    }
    try {
      // Defer initialPrompt until after restrictive ACP session/set_config_option (`configId: 'mode'`)
      // enforcement settles so a read-only or plan prompt can never execute in Cursor's default `'agent'` mode.
      result = await super.startSession(undefined);
    } catch (error) {
      if (shouldEnforceInitialMode) {
        this.suppressIdleDuringInitialModeApply = false;
        this.heldInitialIdleMessage = null;
      }
      throw error;
    }
    if (shouldEnforceInitialMode) {
      let heldInitialIdleMessage: AgentMessage | null = null;
      try {
        await this.applyInitialSessionMode(result.sessionId);
        heldInitialIdleMessage = this.heldInitialIdleMessage;
      } catch (error) {
        this.emitCursorMessage({
          type: 'status',
          status: 'error',
          detail: error instanceof Error ? error.message : String(error),
          error,
        });
        await this.dispose().catch(() => undefined);
        throw error;
      } finally {
        this.suppressIdleDuringInitialModeApply = false;
        this.heldInitialIdleMessage = null;
      }
      this.emitCursorMessage(heldInitialIdleMessage ?? { type: 'status', status: 'idle' });
    }
    if (initialPrompt) {
      let emittedErrorDuringDispatch = false;
      const errorObserver: AgentMessageHandler = (message) => {
        if (message.type === 'status' && message.status === 'error') {
          emittedErrorDuringDispatch = true;
        }
      };
      this.onMessage(errorObserver);
      this.sendPrompt(result.sessionId, initialPrompt).then(
        () => {
          this.offMessage(errorObserver);
        },
        (error) => {
          this.offMessage(errorObserver);
          logger.debug('[CursorAcpBackend] Error sending initial prompt:', error);
          if (!emittedErrorDuringDispatch) {
            this.emitCursorMessage({ type: 'status', status: 'error', detail: String(error), error });
          }
        },
      );
      this.startAvailableModelsDiscovery(generation);
      return result;
    }
    if (this.awaitAvailableModelsOnSessionOpen) {
      await this.discoverAvailableModels(generation);
    } else {
      this.startAvailableModelsDiscovery(generation);
    }
    return result;
  }

  // ACP's loadSessionWithReplayCapture path calls this same loadSession override.
  override async loadSession(sessionId: SessionId): Promise<StartSessionResult> {
    const generation = this.availableModelsContribution.beginGeneration();
    const result = await this.loadAcpSession(sessionId, async (loadedSessionId) => {
      await this.applyInitialSessionMode(loadedSessionId);
    });
    if (this.awaitAvailableModelsOnSessionOpen) {
      await this.discoverAvailableModels(generation);
    } else {
      this.startAvailableModelsDiscovery(generation);
    }
    return result;
  }

  override async dispose(options?: Readonly<{ preserveProviderSession: boolean }>): Promise<void> {
    this.cursorListeners.length = 0;
    this.availableModelsContribution.invalidate();
    await super.dispose(options);
  }

  getCursorAvailableModelsContribution(): ReadonlyArray<CursorAvailableModel> | null {
    return this.availableModelsContribution.current();
  }

  private async applyInitialSessionMode(sessionId: SessionId): Promise<void> {
    if (!this.initialAcpModeId) return;
    try {
      await super.setSessionConfigOption(sessionId, CURSOR_ACP_MODE_CONFIG_OPTION_ID, this.initialAcpModeId);
    } catch (error) {
      // Fail closed: never allow a restrictive read-only/plan session to fall back to `'agent'`.
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to apply Cursor ACP session mode '${this.initialAcpModeId}' via config option ` +
        `'${CURSOR_ACP_MODE_CONFIG_OPTION_ID}' for permissionMode ` +
        `'${this.permissionMode ?? 'default'}': ${detail}`,
        { cause: error },
      );
    }
  }

  private readonly forwardBaseMessage = (message: AgentMessage): void => {
    if (this.suppressIdleDuringInitialModeApply && message.type === 'status' && message.status === 'idle') {
      this.heldInitialIdleMessage = message;
      return;
    }
    this.emitCursorMessage(message);
    if (message.type === 'event'
      && (message.name === 'config_options_state' || message.name === 'config_options_update')) {
      const options = super.getSessionConfigOptionsState() ?? [];
      this.emitProjectedModels(readAcpConfigModelEvidence(message.payload, findCursorModelConfigOption(options)?.id));
    }
  };

  private startAvailableModelsDiscovery(generation: number): void {
    void this.discoverAvailableModels(generation).catch((error) => {
      logger.debug('[CursorAcpBackend] Optional available-models discovery failed:', error);
    });
  }

  private async discoverAvailableModels(generation: number): Promise<void> {
    await this.availableModelsContribution.discover(
      generation,
      this.requestExtension.bind(this),
    );
  }

  private emitProjectedModels(modelEvidence: AcpSessionModelObservation['modelEvidence']): void {
    const standardProjection = buildCursorSessionModelsFromConfigOptions(
      super.getSessionConfigOptionsState(),
    );
    const projected = projectCursorAvailableModels({
      proprietaryModels: this.availableModelsContribution.current() ?? [],
      standardProjection,
    });
    if (!projected) return;
    this.emitCursorMessage({ type: 'event', name: 'session_models_state', payload: {
      ...projected,
      // The merged picker can select an advertised row when no current row is available.
      modelEvidence: projected.currentModelId === standardProjection?.currentModelId ? modelEvidence : 'options_ack',
    } });
  }

  private emitCursorMessage(message: AgentMessage): void {
    for (const listener of this.cursorListeners) listener(message);
  }
}

function buildCursorAcpArgs(
  baseArgs: readonly string[],
  processEnv: NodeJS.ProcessEnv,
  permissionMode: PermissionMode | undefined,
  trustWorkspace: boolean | undefined,
): string[] {
  const cursorApiEndpoint = normalizeCursorApiEndpoint(processEnv.HAPPIER_CURSOR_API_ENDPOINT);
  return [
    ...baseArgs,
    ...(cursorApiEndpoint ? ['-e', cursorApiEndpoint] : []),
    ...buildCursorPermissionModeArgs(permissionMode, trustWorkspace),
    'acp',
  ];
}

function buildCursorPermissionModeArgs(
  permissionMode: PermissionMode | undefined,
  trustWorkspace = false,
): string[] {
  const intent = normalizePermissionModeToIntent(permissionMode ?? 'default') ?? 'default';
  switch (intent) {
    case 'safe-yolo':
      return ['--force', '--sandbox', 'enabled'];
    case 'yolo':
      return ['--force'];
    default:
      // `--trust` only satisfies Cursor's headless Workspace Trust check; it does not grant
      // tool permissions. `cursor-agent acp` ignores CLI `--mode`, so restrictive modes
      // (`read-only` -> `'ask'`, `plan` -> `'plan'`) are enforced post-start via ACP
      // `session/set_config_option` (`configId: 'mode'`), while omitting `--force` keeps tool calls
      // routed through Happier's `permissionHandler`.
      return trustWorkspace ? ['--trust'] : [];
  }
}

function resolveCursorLaunchSpec(
  processEnv: NodeJS.ProcessEnv,
  accountSettingsCursorBinaryPath: string | undefined,
): ProviderCliLaunchSpec {
  try {
    return requireProviderCliLaunchSpec('cursor', { processEnv });
  } catch (error) {
    if (accountSettingsCursorBinaryPath && error instanceof ProviderCliNotFoundError) {
      throw new CursorAccountSettingsCliNotFoundError(
        { processEnv },
        accountSettingsCursorBinaryPath,
        error,
      );
    }
    throw error;
  }
}

export function buildCursorAcpBackendOptions(
  options: CursorBackendOptions,
  extensionMessageRelay?: Readonly<{ emit: (message: AgentMessage) => void }>,
): AcpBackendOptions {
  const accountSettingsEnv = buildCursorAccountSettingsEnv(options.accountSettings);
  // Preserve process.env < options.env < accountSettings precedence so user settings win over ambient env.
  const mergedEnv: NodeJS.ProcessEnv = {
    ...options.env,
    ...accountSettingsEnv,
  };
  const processEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...mergedEnv,
  };
  const launch = resolveCursorLaunchSpec(processEnv, accountSettingsEnv.HAPPIER_CURSOR_PATH);

  return {
    agentName: 'cursor',
    cwd: options.cwd,
    command: launch.command,
    args: buildCursorAcpArgs(launch.args, processEnv, options.permissionMode, options.trustWorkspace),
    env: mergedEnv,
    authentication: { kind: 'static', methodId: 'cursor_login' },
    // Cursor otherwise exposes only its default variant, which can force Fast on.
    initializeClientCapabilitiesMeta: { parameterizedModelPicker: true },
    mcpServers: options.mcpServers,
    permissionHandler: options.permissionHandler,
    transportHandler: cursorTransport,
    ...(options.permissionHandler
      ? {
          extensionHandlers: buildCursorExtensionHandlers({
            permissionHandler: options.permissionHandler,
            emitAgentMessage: extensionMessageRelay
              ? (message) => extensionMessageRelay.emit(message)
              : undefined,
          }),
        }
      : {}),
  };
}

export function createCursorBackend(options: CursorBackendOptions): AgentBackend {
  return new CursorAcpBackend(options);
}
