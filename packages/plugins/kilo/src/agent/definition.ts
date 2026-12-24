const KILO_AGENT_ID = 'kilo';

export const AGENT_STATE_SHARING_DESCRIPTOR = {
  nativeHome: {
    environmentKey: 'XDG_DATA_HOME',
    defaultRelativePath: '.local/share',
    requesterEnvironment: {
      paths: { HOME: '.', USERPROFILE: '.', XDG_CONFIG_HOME: 'config' },
      values: { KILO_DISABLE_PROJECT_CONFIG: '1', KILO_DISABLE_EXTERNAL_SKILLS: '1' },
    },
  },
  providerSupportStatus: 'unsupported',
  config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
  state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
  authIsolation: { mode: 'process_env', secretEntries: ['KILO_AUTH_CONTENT', 'kilo/auth.json'] },
} as const;

// IMPORTANT: this must stay JSON-serializable (data-only).
export const AGENT_DEFINITION = Object.freeze({
  id: KILO_AGENT_ID,
  acpRegistryIds: ['kilo'] as const,
  core: {
    id: KILO_AGENT_ID,
    cliSubcommand: 'kilo',
    detectKey: 'kilo',
    flavorAliases: ['kilocode'],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'supported' as const, vendorResumeIdField: 'kiloSessionId' },
    sessionStorage: { direct: false, persisted: true },
    sessionCapabilities: {
      sessionListing: 'unsupported',
      sessionFork: { conversation: 'supported', fromMessage: 'unsupported' },
      sessionRollback: { conversation: 'unsupported' },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    tools: { delivery: 'native_mcp', support: 'experimental',
      mcpToolControl: { off: 'blocked' as const, approval: 'host' as const } },
  },
  sessionModeDescriptor: { source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode', planModeId: 'plan' } as const,
  sessionModesKind: 'acpAgentModes',
  modelConfig: {
    supportsSelection: true,
    supportsFreeform: true,
    nonAcpApplyScope: 'next_prompt',
    acpModelConfigOptionId: 'model',
    defaultMode: 'default',
    allowedModes: ['default'],
  },
});
