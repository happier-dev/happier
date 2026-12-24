const QWEN_AGENT_ID = 'qwen';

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
