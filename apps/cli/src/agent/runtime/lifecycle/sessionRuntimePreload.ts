/**
 * The rest of the code a Session's start loads before its Agent opens (engine registry and Session runtime).
 * Loading it takes 0.6 to 0.9 s of that start and 118 MB, so a host at rest goes without it and a host
 * held for a person who is about to start a Session loads it (25 December 2026).
 */
export async function preloadSessionRuntime(): Promise<void> {
  const [, { preloadEngineRuntimeCore }] = await Promise.all([
    import('@/agent/runtime/session/process/runnerAgentSessionRuntimeSource'),
    import('@/agent/runtime/registry/engineRegistry/resolution'),
    import('@/agent/runtime/session/loop/runHostSessionRuntime'),
  ]);
  await preloadEngineRuntimeCore();
}
