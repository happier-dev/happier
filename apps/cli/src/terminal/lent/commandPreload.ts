/**
 * What an Agent start typed in a terminal loads besides a Session's own start: the command line, sign-in and
 * settings before it, and what it opens next to the Agent. Loaded ahead, that start takes 2.1 instead of 2.4 s
 * and the waiting process 36 MB more (29 December 2026); only a host for the next typed start does it.
 */
export async function preloadTypedCommand(mode: 'cold' | 'standby' = 'cold'): Promise<void> {
  await Promise.all([
    import('@/terminal/lent/borrower'),
    import('@/cli/bootstrap'),
    import('@/cli/dispatch'),
    import('@/ui/auth'),
    import('@/daemon/ensureDaemon'),
    import('@/daemon/controlClient'),
    import('@/utils/loadUndici').then(({ loadUndici }) => loadUndici()),
    import('@/settings/backendEnabled'),
    import('@/settings/accountSettings/bootstrapAccountSettingsContext'),
    import('@/cli/connectedServices/resolveDirectCliConnectedServiceBindings'),
    import('@/session/creation/resolveSessionCreationAgentTarget'),
    import('@/session/actions/agentShellAction'),
    import('@/plugins/projection/registry/resolvePluginContributions'),
    import('@/plugins/runtime/retainedPluginSourceAttestation'),
    import('@/agent/runtime/session/process/foregroundAgentRuntimeAdmissionClient'),
    import('@/agent/runtime/sessionAttach'),
    import('@/agent/runtime/session/loop/lifecycle'),
    import('@/api/session/sessionClient'),
    import('@/mcp/startHappyServer'),
    import('@/mcp/runtime/sessionMcpToolsBridge'),
    import('@/prompts/skills/store/skillStore'),
  ]);
  // Its first use builds the large settings schema, about 0.1 s of a typed start.
  (await import('@happier-dev/protocol/account/settings/accountSettings')).accountSettingsParse({});
  if (mode === 'standby') {
    // Open the immutable bundled declarations before this host takes a typed command.
    (await import('@/plugins/projection/registry/builtIn/packagedRegistry')).readPackagedRegistryData();
  }
}
