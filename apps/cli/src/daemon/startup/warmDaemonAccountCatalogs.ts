import type { StoredCredentials } from '@/persistence';
import { refreshDaemonAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, subscribeActiveAccountSettingsKeys } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { prepareActiveMcpServerCatalog } from '@/settings/mcp/hydrateMcpServerCatalog';
import { warmActiveAccountSettingsSnapshotBestEffort } from '@/settings/accountSettings/warmActiveAccountSettingsSnapshot';

/** ACP hydration captures the Account lifetime established by settings warming. */
export function warmDaemonAccountCatalogs(input: Readonly<{
  credentials: StoredCredentials;
  signal: AbortSignal;
  logger: NonNullable<Parameters<typeof warmActiveAccountSettingsSnapshotBestEffort>[0]['logger']>;
}>): Readonly<{
  settingsReady: Promise<boolean>;
  catalogsReady: Promise<void>;
  prepareMcpEventSources(): Promise<void>;
}> {
  const { signal } = input;
  const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
  const initialSettings = warmActiveAccountSettingsSnapshotBestEffort({ ...input, notificationChannels: 'background' });
  const settingsReady = initialSettings.then(ready => ready || new Promise<boolean>(resolve => {
    const finish = (readable: boolean) => {
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      resolve(readable);
    };
    const onAbort = () => finish(false);
    const check = (snapshot: ReturnType<typeof getActiveAccountSettingsSnapshot>) => {
      if (snapshot?.scopeKey === scopeKey && snapshot.source !== 'none') finish(true);
    };
    const unsubscribe = subscribeActiveAccountSettingsKeys({}, (_previous, next) => check(next));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else check(getActiveAccountSettingsSnapshot());
  }));
  const catalogsReady = initialSettings.then(async (ready) => {
    if (!ready) throw new Error('Account settings warmup is unavailable');
    await refreshDaemonAcpCatalog(input);
  });
  return { settingsReady, catalogsReady, async prepareMcpEventSources() {
    if (!await settingsReady || input.signal.aborted) return;
    if (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey) return;
    await prepareActiveMcpServerCatalog({ ...input, scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), maintainSource: false });
  } };
}
