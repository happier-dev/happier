const QWEN_AGENT_ID = 'qwen';

/**
 * Somebody else's Session on this computer gets a home of its own. Nothing is shared with the computer's own Qwen Code.
 * Qwen Code 0.31.1 also reads `~/.env` and `~/.qwen/.env` when `QWEN_HOME` names another folder.
 */
export const AGENT_STATE_SHARING_DESCRIPTOR = {
  nativeHome: {
    environmentKey: 'QWEN_HOME',
    defaultRelativePath: '.qwen',
    requesterEnvironment: { paths: { HOME: '.', USERPROFILE: '.' } },
  },
  providerSupportStatus: 'unsupported',
  config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
  state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
  authIsolation: { mode: 'process_env', secretEntries: ['oauth_creds.json'] },
} as const;

// IMPORTANT: this must stay JSON-serializable (data-only).
export const AGENT_DEFINITION = Object.freeze({
  id: QWEN_AGENT_ID,
  acpRegistryIds: ['qwen-code'] as const,
  core: {
    id: QWEN_AGENT_ID,
    cliSubcommand: 'qwen',
    detectKey: 'qwen',
    flavorAliases: ['qwen-code'],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'supported' as const, vendorResumeIdField: 'qwenSessionId' },
    sessionStorage: { direct: false, persisted: true },
    nativeSandbox: { off: true as const },
    sessionCapabilities: {
      sessionListing: 'supported',
      sessionFork: { conversation: 'supported', fromMessage: 'unsupported' },
      sessionRollback: { conversation: 'supported' },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    tools: { delivery: 'native_mcp', support: 'experimental' },
  },
  sessionModeDescriptor: { source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode', planModeId: 'plan',
    // Qwen's `auto` lets a model decide which actions run without asking.
    agentModeIds: ['plan', 'auto'], modePermissionModes: { auto: 'safe-yolo' },
  } as const,
  sessionModesKind: 'acpAgentModes',
  modelConfig: {
    supportsSelection: true,
    supportsFreeform: true,
    nonAcpApplyScope: 'next_prompt',
    acpModelConfigOptionId: 'model',
    dynamicProbe: 'auto',
    defaultMode: 'default',
    allowedModes: ['default'],
  },
});
