/**
 * What a session host held for a Session about to be created (New Session intent) does before that
 * Session arrives: load the runner code the Session's command runs (catalog command, launch
 * preparation and runtime plan). The selected Agent's declarations are read when its identity
 * is known.
 */
export async function preloadSessionRunner(): Promise<void> {
  await Promise.all([
    import('@/agent/catalog/registry'),
    import('@/cli/providerSessionArgPartition'),
    import('@/session/creation/resolveSessionCreationAgentTarget'),
    import('@/cli/runBackendSessionCliCommand'),
    import('@/agent/runtime/bridges/session/SessionHostBridge'),
    import('@/agent/runtime/session/loop/plan'),
  ]);
}
