const COPILOT_AGENT_ID = 'copilot';

// IMPORTANT: this must stay JSON-serializable (data-only).
export const AGENT_DEFINITION = Object.freeze({
  id: COPILOT_AGENT_ID,
  acpRegistryIds: ['github-copilot-cli'] as const,
  core: {
    id: COPILOT_AGENT_ID,
    cliSubcommand: 'copilot',
    detectKey: 'copilot',
    flavorAliases: ['github-copilot', 'copilot-cli'],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'supported' as const, vendorResumeIdField: 'copilotSessionId' },
    sessionStorage: { direct: false, persisted: true },
    nativeSandbox: { off: true as const },
    sessionCapabilities: {
      stopScope: { smallHelpers: 'ends', backgroundCommands: 'ends' } as const,
      sessionListing: 'unsupported',
      sessionFork: { conversation: 'supported', fromMessage: 'unsupported' },
      sessionRollback: { conversation: 'unsupported' },
      usageLimitRecovery: { checkNow: 'supported', activeOnly: true },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    tools: { delivery: 'native_mcp', support: 'experimental' },
  },
  sessionModeDescriptor: { source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode', planModeId: 'https://agentclientprotocol.com/protocol/session-modes#plan' } as const,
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
