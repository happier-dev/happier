import {
  AgentRuntimeJsonValueSchema,
  type AgentSessionOpenRequest,
  type AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { array as zArray, object as zObject, string as zString } from 'zod/mini';
import type { ClaudeNativeCommand } from '../../../transcripts/nativeCommands.js';
import { ClaudeNativeCommandSchema } from '../../providerEvents.js';
import { readClaudeSessionNativeCatalog } from '../../skillCatalog.js';
import { resolveClaudeUnifiedTerminalResponseLocations } from '@happier-dev/plugin-sdk/settings';
import type { TerminalHostPreference } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY,
  CLAUDE_CODE_MODE_SETTING_KEY,
} from '../../../../agentSettings/definition.js';
import {
  normalizeClaudeUnifiedTerminalHost,
  normalizeClaudeUnifiedTerminalWorkspaceTrustPolicy,
} from '../../../../protocol/remoteSettings.js';

import { isolateClaudeRuntimeAuthCredentials } from '../../../auth/services/runtime/env.js';
import {
  createClaudeNativeAgentSdkContext,
  createClaudeNativeGoalWorkStatePublisher,
  createClaudeTodoWriteObserver,
} from '../../nativeServices.js';
import {
  DEFAULT_CLAUDE_UNIFIED_RESUME_CHOICE,
  normalizeClaudeUnifiedResumeChoice,
} from './resumeChoice/types.js';
import {
  createClaudeUnifiedTerminalTurnOperations,
  type ClaudeUnifiedTerminalContext,
} from './turnOperations.js';
import {
  resolveClaudeNativeBaseLaunchEnvironment,
  resolveClaudeNativeLaunchSettings,
  resolveClaudeUnifiedTerminalLaunchEnvironment,
} from '../../launchSettings.js';
import {
  isClaudeUltracodeSupportedModelId,
  resolveClaudeEffortForModel,
} from '../../reasoningEffort.js';
import { resolveClaudeResumeModelOverride } from '../../ownModelAfterProvider.js';
import { explicitlySelectedClaudeDefault, readClaudeRuntimeConfigModelUpdate } from '../../shared/runtimeHelpers.js';
import { readClaudeTerminalRuntimeSelection } from './selection.js';
import { CLAUDE_CODE_MODE_ENV, resolveClaudeCodeModeEligibility } from '../../codeModeEligibility.js';

const CLAUDE_UNIFIED_TERMINAL_HOST_SETTING_KEY = 'claudeUnifiedTerminalHost';
const CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE_SETTING_KEY = 'claudeUnifiedTerminalResumeChoice';
const CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_SETTING_KEY = 'claudeUnifiedTerminalWorkspaceTrust';

async function readSetting(context: AgentSessionRuntimeContext, key: string): Promise<unknown> {
  try {
    return await context.services.settings.forScope({ kind: 'account' }).get(key);
  } catch {
    return null;
  }
}

function readHostPreference(value: unknown): TerminalHostPreference {
  return normalizeClaudeUnifiedTerminalHost(value) ?? 'auto';
}

function createClaudeNativeUnifiedTerminalContext(
  context: AgentSessionRuntimeContext,
): ClaudeUnifiedTerminalContext {
  const terminalHost = context.session.services.terminalHost;
  if (!terminalHost) {
    throw new Error('Claude Unified Terminal requires the host terminal service.');
  }
  const sdkContext = createClaudeNativeAgentSdkContext(context);
  return {
    logger: sdkContext.logger,
    features: context.session.services.features,
    storage: {
      daemonSession: {
        async get<T = unknown>(key: string): Promise<T | null> {
          return await context.services.storage.daemonSession.get(key) as T | null;
        },
        async set(key, value) {
          await context.services.storage.daemonSession.set(key, AgentRuntimeJsonValueSchema.parse(value));
        },
      },
    },
    agentRuntime: {
      terminalHost,
      sessionHooks: sdkContext.agentRuntime.sessionHooks,
      ...(sdkContext.agentRuntime.awaitTurnPublication ? { awaitTurnPublication: sdkContext.agentRuntime.awaitTurnPublication } : {}),
      transcripts: sdkContext.agentRuntime.transcripts,
      accountUsage: sdkContext.agentRuntime.accountUsage,
      ...(sdkContext.agentRuntime.nativeHome ? { nativeHome: sdkContext.agentRuntime.nativeHome } : {}),
      toolExecution: sdkContext.agentRuntime.toolExecution,
      modes: sdkContext.agentRuntime.modes,
    },
    sessions: sdkContext.sessions,
  };
}

type ClaudeNativeUnifiedTerminalSessionInput = Readonly<{
  request: AgentSessionOpenRequest;
  context: AgentSessionRuntimeContext;
  supportsEffort?: boolean;
  supportsSystemPromptSnapshotOff?: boolean;
}>;

const terminalCatalogKey = 'claude-terminal-native-commands';
const terminalCatalogSchema = zObject({ attachmentId: zString(), commands: zArray(ClaudeNativeCommandSchema) });
const terminalCatalogReads = new Map<string, Promise<ClaudeNativeCommand[] | undefined>>();

function createTerminalCatalogReader({ request, context }: ClaudeNativeUnifiedTerminalSessionInput) {
  const { daemonSession } = context.services.storage;
  const readProbe = async () => (await readClaudeSessionNativeCatalog(request, context, context.signal)).native.commands;
  return (attachmentId: string | undefined) => {
    if (!attachmentId) return readProbe();
    const inFlight = terminalCatalogReads.get(attachmentId);
    if (inFlight) return inFlight;
    const pending = (async () => {
      const saved = terminalCatalogSchema.safeParse(await daemonSession.get(terminalCatalogKey).catch(() => null));
      if (saved.success && saved.data.attachmentId === attachmentId) return saved.data.commands;
      const commands = await readProbe();
      if (commands) {
        await daemonSession.set(terminalCatalogKey, { attachmentId, commands })
          .catch(() => context.services.logger.warn('[ClaudeUnifiedTerminal] Could not retain native command discovery'));
      }
      return commands;
    })().finally(() => terminalCatalogReads.delete(attachmentId));
    terminalCatalogReads.set(attachmentId, pending);
    return pending;
  };
}

export async function openClaudeNativeUnifiedTerminalSession(
  input: ClaudeNativeUnifiedTerminalSessionInput,
) {
  if (input.request.kind === 'fork') {
    throw new Error(`Claude Unified Terminal native ${input.request.kind} opening is not yet available.`);
  }
  const [hostSetting, resumeChoiceSetting, workspaceTrustSetting, questionLocation, permissionLocation, codeModeSetting] = await Promise.all([
    readSetting(input.context, CLAUDE_UNIFIED_TERMINAL_HOST_SETTING_KEY),
    readSetting(input.context, CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE_SETTING_KEY),
    readSetting(input.context, CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_SETTING_KEY),
    readSetting(input.context, 'claudeUnifiedTerminalQuestionResponseLocation'),
    readSetting(input.context, 'claudeUnifiedTerminalPermissionResponseLocation'),
    readSetting(input.context, CLAUDE_CODE_MODE_SETTING_KEY),
  ]);
  const launchSettings = await resolveClaudeNativeLaunchSettings({
    settings: input.context.services.settings.forScope({ kind: 'account' }),
    launchEnv: isolateClaudeRuntimeAuthCredentials(resolveClaudeNativeBaseLaunchEnvironment({
      launchEnvironment: input.request.launchEnvironment,
      exec: input.context.services.exec,
    })),
    includeAdvancedOptions: false,
    idleCompaction: input.request.idleCompaction,
    request: input.request,
  });
  const codeMode = resolveClaudeCodeModeEligibility({
    unlistedTools: input.request.configuration?.unlistedTools,
    resumeDescriptor: input.request.kind === 'resume' ? input.request.runtimeDescriptorV1 : undefined,
    sessionsCodeModeEnabled: input.context.session.services.features.isEnabled('sessions.codeMode'),
    runtimeKind: 'unifiedTerminal',
    launchEnv: launchSettings.launchEnv,
    claudeCodeModeEnabled: codeModeSetting === true,
  });
  const launchEnv = resolveClaudeUnifiedTerminalLaunchEnvironment({
    ...launchSettings.launchEnv,
    [CLAUDE_CODE_MODE_ENV]: codeMode.active ? '1' : '0',
  });
  const initialModelId = input.request.providerBinding?.model.id
    ?? readClaudeRuntimeConfigModelUpdate(input.request.configuration?.model.value)
    ?? null;
  const providerModel = input.request.providerBinding?.model;
  const initialResetToDefault = !providerModel && explicitlySelectedClaudeDefault(input.request.configuration?.model);
  const requestedEffort = input.request.configuration?.options.reasoning_effort?.value;
  const initialEffort = input.supportsEffort === true ? resolveClaudeEffortForModel({
    modelId: initialModelId,
    effort: requestedEffort,
    ...(providerModel ? { providerModel } : {}),
  }) : null;
  const requestedUltracode = input.request.configuration?.options.ultracode?.value;
  const initialUltracode = input.supportsEffort === true
    && (requestedUltracode === true || requestedUltracode === 'true')
    && isClaudeUltracodeSupportedModelId(initialModelId, providerModel);
  const operations = createClaudeUnifiedTerminalTurnOperations({
    ctx: createClaudeNativeUnifiedTerminalContext(
      input.context,
    ),
    activeInput: input.context.session.services.activeInput,
    readNativeUsageLimitWaiting: input.context.session.services.readNativeUsageLimitWaiting,
    readNativeCommands: createTerminalCatalogReader(input),
    directory: input.request.cwd,
    happierSessionId: input.request.sessionId,
    hostPreference: readClaudeTerminalRuntimeSelection(input.request.runtimeDescriptorV1)?.host
      ?? readHostPreference(hostSetting),
    launchEnv,
    nativeArgs: input.request.nativeArgs,
    idleCompaction: input.request.idleCompaction,
    skills: input.request.skills,
    mcpToolPolicy: input.request.mcpToolPolicy,
    mcpServers: input.request.mcpServers,
    providerSettingsEnv: launchSettings.providerSettingsEnv,
    settingSources: launchSettings.settingSources,
    localPermissionBridgeTimeoutSeconds: launchSettings.localPermissionBridgeTimeoutSeconds,
    supportsEffort: input.supportsEffort === true,
    supportsSystemPromptSnapshotOff: input.supportsSystemPromptSnapshotOff === true,
    ...(input.request.startupInstructions
      ? { startupInstructions: input.request.startupInstructions.instructions } : {}),
    initialModelId,
    initialModelOverride: await resolveClaudeResumeModelOverride({
      providerSessionId: input.request.kind === 'resume' ? input.request.providerSessionId : null,
      selectedModelId: initialModelId, resetToDefault: initialResetToDefault, directory: input.request.cwd,
      settingSources: launchSettings.settingSources, launchEnv, signal: input.context.signal,
    }),
    ...(initialEffort ? { initialEffort } : {}),
    ...(initialUltracode ? { initialUltracode: true } : {}),
    ...(input.request.providerBinding
      ? { providerModel: input.request.providerBinding.model }
      : {}),
    permissionMode: input.request.configuration?.permissionIntent.value ?? null,
    agentModeId: input.request.configuration?.mode.value,
    machineAllowedPermissionIntents: input.request.machineAllowedPermissionIntents,
    responseLocations: resolveClaudeUnifiedTerminalResponseLocations({
      claudeUnifiedTerminalQuestionResponseLocation: questionLocation,
      claudeUnifiedTerminalPermissionResponseLocation: permissionLocation,
    }),
    allowedTools: input.request.configuration?.allowedTools,
    unlistedTools: input.request.configuration?.unlistedTools,
    workspaceWrites: input.request.configuration?.workspaceWrites,
    nativeSandbox: input.request.configuration?.nativeSandbox,
    // The authenticated provider hook or statusline supplies the native transcript path.
    launchIntent: input.request.kind === 'resume'
      ? { kind: 'resume_native', providerSessionId: input.request.providerSessionId }
      : { kind: 'new_session' },
    resumeChoice: normalizeClaudeUnifiedResumeChoice(resumeChoiceSetting)
      ?? DEFAULT_CLAUDE_UNIFIED_RESUME_CHOICE,
    workspaceTrustPolicy: normalizeClaudeUnifiedTerminalWorkspaceTrustPolicy(workspaceTrustSetting)
      ?? DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY,
    publishGoalWorkState: createClaudeNativeGoalWorkStatePublisher(input.context),
    observeTodoWrite: createClaudeTodoWriteObserver(input.context),
  });
  return { ...operations, codeModeActive: codeMode.active };
}
