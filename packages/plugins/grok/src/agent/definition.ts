const GROK_AGENT_ID = 'grok';

export const GROK_BUILD_MODE = { id: 'default', name: 'Build' } as const;
export const GROK_PLAN_MODE = { id: 'plan', name: 'Plan' } as const;
export const GROK_ASK_MODE = { id: 'ask', name: 'Ask' } as const;

// IMPORTANT: this must stay JSON-serializable (data-only).
export const AGENT_DEFINITION = Object.freeze({
  id: GROK_AGENT_ID,
  acpRegistryIds: ['grok-build'] as const,
  core: {
    id: GROK_AGENT_ID,
    cliSubcommand: 'grok',
    detectKey: 'grok',
    flavorAliases: ['grok-build', 'grok-cli'],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'supported' as const, vendorResumeIdField: 'grokSessionId' },
    sessionStorage: { direct: false, persisted: true },
    sessionCapabilities: {
      stopScope: { smallHelpers: 'ends', backgroundCommands: 'ends' } as const,
      sessionListing: 'unsupported',
      sessionFork: { conversation: 'supported', fromMessage: 'supported' },
      sessionRollback: { conversation: 'supported' },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    tools: { delivery: 'native_mcp', support: 'experimental' },
  },
  sessionModeDescriptor: {
    source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode',
    agentModeIds: [GROK_PLAN_MODE.id, GROK_ASK_MODE.id],
    planModeId: GROK_PLAN_MODE.id,
  } as const,
  sessionModesKind: 'acpAgentModes',
  modelConfig: {
    supportsSelection: true,
    nonAcpApplyScope: 'next_prompt',
    acpApplyBehavior: 'set_model',
    dynamicProbe: 'auto',
    defaultMode: null,
    allowedModes: [],
  },
});
