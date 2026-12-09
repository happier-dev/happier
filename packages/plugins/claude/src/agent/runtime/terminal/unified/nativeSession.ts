import {
  AgentRuntimeJsonValueSchema,
  compareVersions,
  type AgentSessionOpenRequest,
  type AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveClaudeUnifiedTerminalResponseLocations } from '@happier-dev/plugin-sdk/settings';
import type { TerminalHostPreference } from '@happier-dev/plugin-sdk/agents/runtime';
import { join } from 'node:path';
import {
  DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY,
  CLAUDE_CODE_MODE_SETTING_KEY,
} from '../../../../agentSettings/definition.js';
import {
  normalizeClaudeUnifiedTerminalHost,
  normalizeClaudeUnifiedTerminalWorkspaceTrustPolicy,
} from '../../../../protocol/remoteSettings.js';

import { isolateClaudeRuntimeAuthEnv } from '../../../auth/services/runtime/env.js';
import { getClaudeProjectPath } from '../../../surfaces/sessions/handoff/path.js';
import {
  createClaudeNativeAgentSdkContext,
  createClaudeNativeGoalWorkStatePublisher,
  createClaudeTodoWriteObserver,
} from '../../nativeServices.js';
import { resolveClaudePermissionModeFromRuntimeMode } from '../../permissionMode.js';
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
import { readClaudeTerminalRuntimeSelection } from './selection.js';
import { CLAUDE_CODE_MODE_ENV, resolveClaudeCodeModeEligibility } from '../../codeModeEligibility.js';
import { AGENT_DEFINITION } from '../../../definition.js';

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

function resolvePermissionMode(input: ClaudeNativeUnifiedTerminalSessionInput) {
  const permissionMode = input.request.configuration?.permissionIntent.value ?? null;
  const agentModeId = input.request.configuration?.mode.value ?? null;
  if (permissionMode === null && agentModeId === null) return null;
  return resolveClaudePermissionModeFromRuntimeMode({
    permissionMode: permissionMode ?? 'default',
    agentModeId,
  });
}

export function resolveClaudeNativeUnifiedResume(input: Readonly<{
  request: AgentSessionOpenRequest;
  launchEnv: Readonly<Record<string, string>>;
}>): Readonly<{
  knownProviderSession: Readonly<{
    providerSessionId: string;
    transcriptPath: string;
  }> | null;
  launchIntent:
    | Readonly<{ kind: 'new_session' }>
    | Readonly<{ kind: 'resume_native'; providerSessionId: string }>;
}> {
  if (input.request.kind !== 'resume') {
    return {
      knownProviderSession: null,
      launchIntent: { kind: 'new_session' },
    };
  }
  const providerSessionId = input.request.providerSessionId;
  return {
    knownProviderSession: {
      providerSessionId,
      transcriptPath: join(
        getClaudeProjectPath(
          input.request.cwd,
          undefined,
          input.launchEnv,
        ),
        `${providerSessionId}.jsonl`,
      ),
    },
    launchIntent: {
      kind: 'resume_native',
      providerSessionId,
    },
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
    launchEnv: isolateClaudeRuntimeAuthEnv(resolveClaudeNativeBaseLaunchEnvironment({
      launchEnvironment: input.request.launchEnvironment,
      exec: input.context.services.exec,
    })),
    includeAdvancedOptions: false,
    idleCompaction: input.request.idleCompaction,
    providerBinding: input.request.providerBinding,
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
    ?? input.request.configuration?.model.value
    ?? null;
  const providerModel = input.request.providerBinding?.model;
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
  const resume = resolveClaudeNativeUnifiedResume({
    request: input.request,
    launchEnv,
  });
  const operations = createClaudeUnifiedTerminalTurnOperations({
    ctx: createClaudeNativeUnifiedTerminalContext(
      input.context,
    ),
    activeInput: input.context.session.services.activeInput,
    directory: input.request.cwd,
    happierSessionId: input.request.sessionId,
    hostPreference: readClaudeTerminalRuntimeSelection(input.request.runtimeDescriptorV1)?.host
      ?? readHostPreference(hostSetting),
    launchEnv,
    tuiControl: {
      async readInFlightSettingsSupport() {
        try {
          const readiness = await input.context.services.exec.agentCli.checkReadiness({
            candidates: [AGENT_DEFINITION.id],
            requirement: 'all',
            includeVersion: true,
            cwd: input.request.cwd,
            signal: input.context.signal,
          });
          const version = readiness.launchable[0]?.version;
          // Claude Code 2.1.73 made /effort executable during a response, matching /model.
          return typeof version === 'string' && compareVersions(version, '2.1.73') >= 0;
        } catch {
          return false;
        }
      },
    },
    idleCompaction: input.request.idleCompaction,
    skills: input.request.skills,
    mcpToolPolicy: input.request.mcpToolPolicy,
    mcpServers: input.request.mcpServers,
    providerSettingsEnv: launchSettings.providerSettingsEnv,
    settingSources: launchSettings.settingSources,
    supportsEffort: input.supportsEffort === true,
    supportsSystemPromptSnapshotOff: input.supportsSystemPromptSnapshotOff === true,
    ...(input.request.startupInstructions
      ? { startupInstructions: input.request.startupInstructions.instructions } : {}),
    initialModelId,
    ...(initialEffort ? { initialEffort } : {}),
    ...(initialUltracode ? { initialUltracode: true } : {}),
    ...(input.request.providerBinding
      ? { providerModel: input.request.providerBinding.model }
      : {}),
    permissionMode: resolvePermissionMode(input),
    machineAllowedPermissionIntents: input.request.machineAllowedPermissionIntents,
    responseLocations: resolveClaudeUnifiedTerminalResponseLocations({
      claudeUnifiedTerminalQuestionResponseLocation: questionLocation,
      claudeUnifiedTerminalPermissionResponseLocation: permissionLocation,
    }),
    allowedTools: input.request.configuration?.allowedTools,
    unlistedTools: input.request.configuration?.unlistedTools,
    workspaceWrites: input.request.configuration?.workspaceWrites,
    nativeSandbox: input.request.configuration?.nativeSandbox,
    knownProviderSession: resume.knownProviderSession,
    launchIntent: resume.launchIntent,
    resumeChoice: normalizeClaudeUnifiedResumeChoice(resumeChoiceSetting)
      ?? DEFAULT_CLAUDE_UNIFIED_RESUME_CHOICE,
    workspaceTrustPolicy: normalizeClaudeUnifiedTerminalWorkspaceTrustPolicy(workspaceTrustSetting)
      ?? DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY,
    publishGoalWorkState: createClaudeNativeGoalWorkStatePublisher(input.context),
    observeTodoWrite: createClaudeTodoWriteObserver(input.context),
  });
  return { ...operations, codeModeActive: codeMode.active };
}
