const KIRO_AGENT_ID = 'kiro';

export const KIRO_API_KEY_ENV = 'KIRO_API_KEY';

/**
 * Somebody else's Session on this computer gets a home of its own. Nothing is shared with the computer's own Kiro.
 * Kiro CLI 3.14.0 keeps its sign-in in the XDG data folder; `KIRO_HOME` doesn't move it.
 */
export const AGENT_STATE_SHARING_DESCRIPTOR = {
  nativeHome: {
    environmentKey: 'XDG_DATA_HOME',
    defaultRelativePath: '.local/share',
    requesterEnvironment: { paths: { HOME: '.', USERPROFILE: '.' } },
  },
  providerSupportStatus: 'unsupported',
  config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
  state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
  authIsolation: { mode: 'process_env', secretEntries: [KIRO_API_KEY_ENV, 'kiro-cli/data.sqlite3'] },
} as const;

export const AGENT_DEFINITION = Object.freeze({
  id: KIRO_AGENT_ID,
  core: {
    id: KIRO_AGENT_ID,
    cliSubcommand: 'kiro',
    detectKey: 'kiro-cli',
    flavorAliases: ['kiro-cli'],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'experimental' as const, vendorResumeIdField: 'kiroSessionId' },
    sessionStorage: { direct: true, persisted: true },
    sessionCapabilities: {
      sessionListing: 'unsupported',
      sessionFork: { conversation: 'supported', fromMessage: 'supported' },
      sessionRollback: { conversation: 'unsupported' },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    localControl: { supported: true, topology: 'exclusive', attachStrategy: 'unsupported' },
    tools: { delivery: 'native_mcp', support: 'supported' },
  },
  sessionModeDescriptor: { source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode' } as const,
  sessionModesKind: 'acpAgentModes',
  modelConfig: {
    supportsSelection: true,
    supportsFreeform: true,
    nonAcpApplyScope: 'next_prompt',
    acpApplyBehavior: 'set_model',
    acpModelConfigOptionId: 'model',
    dynamicProbe: 'static-only',
    defaultMode: 'default',
    allowedModes: ['default'],
  },
});
