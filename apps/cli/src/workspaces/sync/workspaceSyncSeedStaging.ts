import { rm } from 'node:fs/promises';
import { join } from 'node:path';

export function daemonWorkspaceSyncSeedStagingRoot(daemonLifecycleDir: string): string {
  return join(daemonLifecycleDir, 'workspace-sync-seed-staging');
}

/** Call once after acquiring the daemon lock, before any receiver can start. */
export async function recoverDaemonWorkspaceSyncSeedStaging(daemonLifecycleDir: string): Promise<void> {
  await rm(daemonWorkspaceSyncSeedStagingRoot(daemonLifecycleDir), { recursive: true, force: true });
}
