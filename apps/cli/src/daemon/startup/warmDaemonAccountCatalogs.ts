import type { StoredCredentials } from '@/persistence';
import { refreshDaemonAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { warmActiveAccountSettingsSnapshotBestEffort } from '@/settings/accountSettings/warmActiveAccountSettingsSnapshot';

/** ACP hydration captures the Account lifetime established by settings warming. */
export function warmDaemonAccountCatalogs(input: Readonly<{
  credentials: StoredCredentials;
  signal: AbortSignal;
  logger: NonNullable<Parameters<typeof warmActiveAccountSettingsSnapshotBestEffort>[0]['logger']>;
}>): Readonly<{ settingsReady: Promise<boolean>; catalogsReady: Promise<void> }> {
  const settingsReady = warmActiveAccountSettingsSnapshotBestEffort({ ...input, notificationChannels: 'background' });
  const catalogsReady = settingsReady.then(async (ready) => {
    if (!ready) throw new Error('Account settings warmup is unavailable');
    await refreshDaemonAcpCatalog(input);
  });
  return { settingsReady, catalogsReady };
}
