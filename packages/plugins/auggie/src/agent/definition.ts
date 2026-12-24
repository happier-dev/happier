const AUGGIE_AGENT_ID = 'auggie';

/** Auggie's own sign-in, as `auggie token print` writes it. */
export const AUGGIE_SESSION_AUTH_ENV = 'AUGMENT_SESSION_AUTH';

/**
 * Somebody else's Session on this computer gets a home of its own. Nothing is shared with the computer's own Auggie.
 * Auggie 1.3.1 has no variable for its folder; it follows the home directory.
 */
export const AGENT_STATE_SHARING_DESCRIPTOR = {
  nativeHome: {
    environmentKey: 'HOME',
    defaultRelativePath: '.',
    requesterEnvironment: { paths: { USERPROFILE: '.' } },
  },
  providerSupportStatus: 'unsupported',
  config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
  state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
  authIsolation: { mode: 'process_env', secretEntries: [AUGGIE_SESSION_AUTH_ENV, '.augment/session.json', '.augment/auth.json'] },
} as const;

// IMPORTANT: this must stay JSON-serializable (data-only).
export const AGENT_DEFINITION = Object.freeze({
  id: AUGGIE_AGENT_ID,
  acpRegistryIds: ['auggie'] as const,
  core: {
    id: AUGGIE_AGENT_ID,
    cliSubcommand: 'auggie',
    detectKey: 'auggie',
    flavorAliases: [],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'supported' as const, vendorResumeIdField: 'auggieSessionId' },
    sessionStorage: { direct: false, persisted: true },
    sessionCapabilities: {
      sessionListing: 'unsupported',
      sessionFork: { conversation: 'supported', fromMessage: 'unsupported' },
      sessionRollback: { conversation: 'unsupported' },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    tools: { delivery: 'native_mcp', support: 'experimental' },
  },
  sessionModeDescriptor: { source: 'none', semantics: 'none', runtimeSwitch: 'none' } as const,
  sessionModesKind: 'none',
  modelConfig: {
    supportsSelection: true,
    nonAcpApplyScope: 'next_prompt',
    acpModelConfigOptionId: 'model',
    defaultMode: 'default',
    allowedModes: ['default'],
  },
});
