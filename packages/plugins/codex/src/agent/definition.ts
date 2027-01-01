import { CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND, CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND } from './surfaces/sessions/external/cursorKinds.js';
import { codexStateSharingDescriptor } from './auth/services/state/sharing/descriptor.js';
import { CODEX_NATIVE_HOME, CODEX_CONNECTED_SERVICE_HOME_DIRECTORY_NAME } from './nativeHome.js';
import type { PluginCustomAgentDeclaration } from '@happier-dev/plugin-sdk/agents';
import type { AgentSessionCompactionCapability } from '@happier-dev/plugin-sdk/agents/runtime';

const { providerId: _providerId, ...stateSharing } = codexStateSharingDescriptor;
export const AGENT_STATE_SHARING_DESCRIPTOR = {
  ...stateSharing,
  nativeHome: {
    ...CODEX_NATIVE_HOME,
    materializedDirectoryName: CODEX_CONNECTED_SERVICE_HOME_DIRECTORY_NAME,
    runtimeDescriptorHome: { pathField: 'homePath', scopeField: 'home', scopeValue: 'connectedService' },
  },
} as const;

// IMPORTANT: this must stay JSON-serializable (data-only).
const CODEX_AGENT_ID = 'codex';

/** The native app-server dispatches verified image blocks on both new turns and steers. */
export const CODEX_NATIVE_SESSION_MEDIA_CAPABILITIES = Object.freeze({
  acceptsImageInput: { supported: true },
} as const);

export const CODEX_NATIVE_SESSION_COMPACTION_CAPABILITIES = Object.freeze({
  events: true,
  manual: true,
  idle: { mode: 'host', defaultEnabled: false, defaultMinContextTokens: 180_000 },
} as const satisfies AgentSessionCompactionCapability);

const CODEX_RUNTIME_KIND_ALIASES = [
  { input: 'acp', runtimeKind: 'acp' },
  { input: 'appServer', runtimeKind: 'appServer' },
  // Released flat Session metadata used `mcp` for the retired MCP runtime.
  // Preserve that meaning for capability compatibility; mapping it to
  // app-server would incorrectly advertise app-server-only operations.
  { input: 'mcp', runtimeKind: 'mcp' },
  { input: 'mcp_resume', runtimeKind: 'acp' },
] as const;

const CODEX_RUNTIME_DESCRIPTOR_READER_PROJECTION = {
  providerId: 'codex',
  backendModeKey: 'backendMode',
  runtimeKind: { aliases: CODEX_RUNTIME_KIND_ALIASES },
  fields: [
    { key: 'backendMode', kind: 'runtimeKind', runtimeHandle: 'whenPresent' },
    { key: 'providerSessionId', kind: 'opaqueIdentifier', runtimeHandle: 'whenPresent' },
    { key: 'appServerEndpoint', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    { key: 'appServerTransport', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    { key: 'home', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    { key: 'connectedServiceId', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    { key: 'connectedServiceProfileId', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    { key: 'connectedServiceGroupId', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    { key: 'homePath', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
  ],
  legacy: {
    requireRuntimeKind: true,
    fields: [
      { key: 'backendMode', sourceKey: 'codexBackendMode', kind: 'runtimeKind', runtimeHandle: 'whenPresent' },
      { key: 'providerSessionId', sourceKey: 'codexSessionId', kind: 'opaqueIdentifier', runtimeHandle: 'whenPresent' },
      { key: 'appServerEndpoint', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
      { key: 'appServerTransport', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
      { key: 'home', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
      { key: 'connectedServiceId', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
      { key: 'connectedServiceProfileId', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
      { key: 'connectedServiceGroupId', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
      { key: 'homePath', kind: 'trimmedString', runtimeHandle: 'whenPresent' },
    ],
  },
} as const;

export const AGENT_DEFINITION = Object.freeze({
  id: CODEX_AGENT_ID,
  // Live/retained accounting shares response IDs. Source attribution requires the bound transcript.
  nativeUsageAccounting: { publication: 'response', source: 'bound', projectOpaqueRuntimeIdentity: false } as const,
  acpRegistryIds: ['codex-acp'] as const,
  core: {
    id: CODEX_AGENT_ID,
    cliSubcommand: 'codex',
    detectKey: 'codex',
    flavorAliases: ['codex-acp', 'codex-mcp', 'openai', 'gpt'],
    cloudConnect: { vendorKey: 'openai', status: 'wired' },
    connectedServices: {
      supportedServiceIds: ['openai-codex', 'openai'],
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
    resume: { vendorResume: 'experimental' as const, vendorResumeIdField: 'codexSessionId' },
    sessionStorage: { direct: true, persisted: true },
    nativeSandbox: { off: true as const },
    structuredOutput: { formats: ['json'] },
    sessionCapabilities: {
      stopScope: { backgroundCommands: 'ends' },
      sessionListing: 'supported',
      sessionFork: { conversation: 'supported', fromMessage: 'supported' },
      sessionRollback: { conversation: 'supported' },
      usageLimitRecovery: { checkNow: 'supported', consumeResetCredit: 'supported' },
      usageReporting: 'supported',
      compaction: CODEX_NATIVE_SESSION_COMPACTION_CAPABILITIES,
    } as const,
    runtimeKinds: {
      defaultKind: 'appServer',
      byKind: {
        mcp: {
          kind: 'mcp',
          overrides: {
            tools: { nativeCodeMode: false },
            resume: { vendorResume: 'unsupported' as const },
            sessionCapabilities: {
              sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
              sessionRollback: { conversation: 'unsupported' },
              usageLimitRecovery: { checkNow: 'unsupported', consumeResetCredit: 'unsupported' },
              usageReporting: 'unsupported',
              compaction: null,
            },
            handoff: { vendorStateTransfer: 'unsupported' },
            localControl: null,
          },
        },
        acp: {
          kind: 'acp',
          overrides: {
            tools: { nativeCodeMode: false },
            sessionCapabilities: {
              sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
              sessionRollback: { conversation: 'unsupported' },
              usageLimitRecovery: { checkNow: 'unsupported', consumeResetCredit: 'unsupported' },
              usageReporting: 'unsupported',
              compaction: null,
            },
            localControl: null,
          },
        },
        appServer: { kind: 'appServer' },
      },
    },
    handoff: { vendorStateTransfer: 'experimental', requiresExplicitSessionId: true },
    localControl: {
      supported: true,
      topology: 'shared',
      attachStrategy: 'provider_attach',
      remoteWritable: true,
    },
    tools: { delivery: 'native_mcp', support: 'supported', noTools: true, nativeCodeMode: true,
      mcpToolControl: { off: 'hidden' as const, approval: 'host' as const }, mcpToolCallIdMetaKey: 'callId' },
  },
  sessionModeDescriptor: {
    source: 'acp',
    semantics: 'policy-presets',
    runtimeSwitch: 'metadata-gating',
    // App Server uses the native collaboration mode value as its Session mode ID.
    planModeId: 'plan',
  } as const,
  sessionModesKind: 'acpPolicyPresets',
  modelConfig: {
    supportsSelection: true,
    nonAcpApplyScope: 'next_prompt',
    acpModelConfigOptionId: 'model',
    dynamicProbe: 'auto',
    defaultMode: 'default',
    allowedModes: ['default'],
  },
  commandPolicy: {
    daemonAutostartDefault: 'preferLocalTui',
  } satisfies NonNullable<PluginCustomAgentDeclaration['cli']>['commandPolicy'],
  releasedExternalTranscriptResetCursors: [
    { kind: CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND, versions: [4, 5, 6, 7] },
    { kind: CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND, versions: [3, 4, 5, 6, 7] },
  ],
  releasedFlatSessionMetadataRuntimeDescriptorReader: {
    kind: 'providerRuntimeDescriptorReader',
    providerId: 'codex',
    generatedReader: CODEX_RUNTIME_DESCRIPTOR_READER_PROJECTION,
  },
});
