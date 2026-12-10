/**
 * What a session host held for a Session about to be created (New Session intent) does before that
 * Session arrives: load the runner code a hosted daemon-started Session's command runs (admitted
 * runner catalog projection, launch preparation, runtime bridge, and runtime plan). The selected
 * Agent's declarations are read when its identity is known; full built-in catalog projection and
 * foreground creation-target resolution stay off the preload path.
 */
export async function preloadSessionRunner(): Promise<void> {
  await Promise.all([
    import('@/agent/runtime/session/process/runnerAgentSessionBootstrap'),
    import('@/plugins/projection/registry/projectManifestAgentContribution'),
    import('@/cli/providerSessionArgPartition'),
    import('@/cli/runBackendSessionCliCommand'),
    import('@/agent/runtime/bridges/session/SessionHostBridge'),
    import('@/agent/runtime/session/loop/plan'),
  ]);
}
