import type { AgentModelConfig } from '@happier-dev/plugin-sdk/agents';

import { CLAUDE_AGENT_MODEL_CONFIG } from './models.js';
import { INTERNAL_CLAUDE_EVENT_TYPES } from './transcripts/internalEventTypes.js';
import { claudeAuthStateSharingDescriptor } from './auth/services/stateSharing.js';
import { CLAUDE_CONFIG_DIR_ENV_KEYS, CLAUDE_NATIVE_CONFIG_DIR_ENV_KEY } from './environment.js';
import { CLAUDE_NATIVE_PERMISSION_MODES } from './permissionModes.js';
import { CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE, CLAUDE_LOCAL_PERMISSION_BRIDGE_STOPPED_REASON } from './permissions/requestSource.js';

const { providerId: _providerId, ...stateSharing } = claudeAuthStateSharingDescriptor;
export const AGENT_STATE_SHARING_DESCRIPTOR = {
  ...stateSharing,
  nativeHome: {
    environmentKey: CLAUDE_CONFIG_DIR_ENV_KEYS[0], defaultRelativePath: '.claude',
    fallbackEnvironmentKeys: CLAUDE_CONFIG_DIR_ENV_KEYS.slice(1),
    sourceEnvironmentKey: CLAUDE_NATIVE_CONFIG_DIR_ENV_KEY,
    materializedDirectoryName: 'claude-config',
  },
} as const;

function defineAgentWithPublicModelConfig<TDefinition extends Readonly<Record<string, unknown>>>(
  definition: TDefinition,
  modelConfig: AgentModelConfig,
): Readonly<TDefinition & { modelConfig: AgentModelConfig }> {
  return Object.freeze({ ...definition, modelConfig });
}

const CLAUDE_AGENT_ID = 'claude';
const CLAUDE_NATIVE_COMPACTION_CAPABILITY = {
  events: true,
  manual: true,
  idle: { mode: 'native', defaultEnabled: true, defaultMinContextTokens: 200000, nativeHonorsMinimum: true },
} as const;
const CLAUDE_SDK_COMPACTION_CAPABILITY = {
  events: true,
  manual: true,
  idle: { mode: 'host', defaultEnabled: true, defaultMinContextTokens: 200000 },
} as const;

// IMPORTANT: this must stay JSON-serializable (data-only).
export const AGENT_DEFINITION = defineAgentWithPublicModelConfig({
  id: CLAUDE_AGENT_ID,
  // Home's existing replay lookup addresses this Agent's transcript record ID.
  nativeUsageAccounting: { replayPublication: 'transcriptRecord' } as const,
  acpRegistryIds: ['claude-acp'] as const,
  core: {
    id: CLAUDE_AGENT_ID,
    cliSubcommand: CLAUDE_AGENT_ID,
    detectKey: CLAUDE_AGENT_ID,
    flavorAliases: [],
    cloudConnect: { vendorKey: 'anthropic', status: 'wired' },
    connectedServices: {
      supportedServiceIds: ['claude-subscription', 'anthropic'],
      providerStateSharing: {
        config: {
          supported: true,
          modes: ['linked', 'copied', 'isolated'],
        },
        state: {
          supported: true,
          modes: ['isolated', 'shared'],
          sharedStatePrivacyRiskAcknowledgementRequired: true,
        },
      },
    },
    resume: {
      vendorResume: 'supported' as const,
      vendorResumeIdField: 'claudeSessionId',
      vendorResumeContinuityProofField: 'claudeTranscriptPath',
      terminalRecovery: { agentName: 'Claude', arguments: '--continue' },
    },
    sessionStorage: { direct: true, persisted: true },
    nativeSandbox: { off: true as const },
    structuredOutput: { formats: ['json'] },
    sessionCapabilities: {
      stopScope: { smallHelpers: 'ends', backgroundCommands: 'ends' },
      sessionListing: 'supported',
      sessionFork: { conversation: 'supported', fromMessage: 'supported' },
      sessionRollback: { conversation: 'unsupported' },
      usageLimitRecovery: { checkNow: 'unsupported' },
      usageReporting: 'supported',
      compaction: CLAUDE_NATIVE_COMPACTION_CAPABILITY,
    },
    runtimeKinds: {
      defaultKind: 'agentSdk',
      byKind: {
        agentSdk: { kind: 'agentSdk', overrides: { sessionCapabilities: { compaction: CLAUDE_SDK_COMPACTION_CAPABILITY } } },
        unifiedTerminal: { kind: 'unifiedTerminal', overrides: { tools: { nativeCodeMode: true }, sessionCapabilities: {
          compaction: CLAUDE_NATIVE_COMPACTION_CAPABILITY,
          sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        } } },
      },
    },
    handoff: { vendorStateTransfer: 'supported' },
    localControl: {
      supported: true,
      topology: 'exclusive',
      attachStrategy: 'terminal_host',
    },
    runtimeInput: {
      inFlightSteerSupported: true,
      terminalPromptInjectionSupported: true,
      inFlightSteerReplyBoundary: 'final_message',
    },
    tools: { delivery: 'native_mcp', support: 'supported', noTools: true, nativeCodeMode: false, mcpToolControl: { off: 'hidden', approval: 'host' }, mcpToolCallIdMetaKey: 'claudecode/toolUseId' },
  },
  sessionModeDescriptor: {
    source: 'provider-native',
    semantics: 'agent-modes',
    runtimeSwitch: 'provider-native',
    planModeId: 'plan',
  },
  sessionModesKind: 'staticAgentModes',
  nativePermissionModes: CLAUDE_NATIVE_PERMISSION_MODES,
  requestCoverage: {
    equivalentSources: [CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE],
    equivalentCompletedStatuses: ['canceled'],
    equivalentCompletedReasons: [CLAUDE_LOCAL_PERMISSION_BRIDGE_STOPPED_REASON],
  },
  releasedOutputTranscriptRecordReader: {
    nonTranscriptRecordTypes: [...INTERNAL_CLAUDE_EVENT_TYPES],
  },
} as const, CLAUDE_AGENT_MODEL_CONFIG);
