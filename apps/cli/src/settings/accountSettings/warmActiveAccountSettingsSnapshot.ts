import type { StoredCredentials } from '@/persistence';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { logger as defaultLogger } from '@/ui/logger';

import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from './activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from './accountSettingsScopeKey';
import { refreshAccountSettingsForMinimumVersion } from './refreshAccountSettingsForMinimumVersion';
import { hydrateNotificationChannelCatalogForActiveAccount } from '@/settings/notifications/hydrateNotificationChannelCatalog';

type WarmLogger = Readonly<{
  debug: (message: string, error?: unknown) => void;
}>;

type WarmDeps = NonNullable<Parameters<typeof refreshAccountSettingsForMinimumVersion>[0]['deps']>;

const notificationWarmup = new Map<string, Readonly<{
  lifetimeToken: number;
  settingsVersion: number;
  signal?: AbortSignal;
  hydration: ReturnType<typeof hydrateNotificationChannelCatalogForActiveAccount>;
}>>();

/**
 * Best-effort population of the daemon's in-memory account-settings snapshot through the
 * canonical refresh owner (`refreshAccountSettingsForMinimumVersion`).
 *
 * Incident Jun-11 H-A: the snapshot used to stay NULL until the first spawn hint or
 * `account-settings-changed` hint, so after every daemon restart all
 * `getActiveAccountSettingsSnapshot()` consumers (switch continuity, resume prompts,
 * materializers) silently degraded. Call this at daemon startup and on machine-socket
 * (re)connect. Independent row revisions are reobserved even when preferences
 * are already warm. An empty fallback is not readiness and remains retryable.
 *
 * Fail-open by design: a failure is logged and reported as `false`, never thrown — the
 * retryable settings-unavailable continuity outcome covers the window until a later
 * refresh succeeds.
 */
export async function warmActiveAccountSettingsSnapshotBestEffort(params: Readonly<{
  credentials: StoredCredentials;
  logger?: WarmLogger;
  deps?: Partial<WarmDeps>;
  notificationChannels?: 'background' | 'skip';
  signal?: AbortSignal;
}>): Promise<boolean> {
  // The installed credential cannot read Account settings from Home.
  if (readRestrictedMachineCredentialScope(params.credentials.token) !== undefined) return false;
  const logger = params.logger ?? defaultLogger;
  try {
    const getActiveSnapshot =
      params.deps?.getActiveSnapshot ?? getActiveAccountSettingsSnapshot;
    const activeSnapshot = getActiveSnapshot();
    const context = await refreshAccountSettingsForMinimumVersion({
      credentials: params.credentials,
      minSettingsVersion: null,
      mode: 'blocking',
      ...(activeSnapshot?.source === 'none' ? { forceRefresh: true } : {}),
      ...(params.deps ? { deps: params.deps } : {}),
    });
    if (context.source === 'none') {
      throw new Error('Account settings warm completed without an available snapshot');
    }
    params.signal?.throwIfAborted();
    if (params.notificationChannels === 'skip') {
      return true;
    }
    const snapshot = getActiveSnapshot();
    const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
    const settingsVersion = context.settingsVersion;
    const scopeKey = snapshot?.scopeKey ?? resolveAccountSettingsScopeKey(params.credentials);
    const pending = notificationWarmup.get(scopeKey);
    // Socket reconnect or concurrent startup callers can arrive while initial notification hydration is still in flight.
    let notificationHydration = pending?.lifetimeToken === lifetimeToken
      && pending.settingsVersion === settingsVersion && !pending.signal?.aborted ? pending.hydration : undefined;
    if (!notificationHydration) {
      const notificationCatalog = snapshot?.notificationChannelCatalog;
      notificationHydration = hydrateNotificationChannelCatalogForActiveAccount({
        credentials: params.credentials,
        scopeKey,
        lifetimeToken,
        signal: params.signal,
        cleanupActiveSource: false,
        ...(notificationCatalog?.status === 'ready' && typeof notificationCatalog.revision === 'number'
          ? { maintainSource: false } : {}),
      }).finally(() => {
        if (notificationWarmup.get(scopeKey)?.hydration === notificationHydration) {
          notificationWarmup.delete(scopeKey);
        }
      });
      notificationWarmup.set(scopeKey, {
        lifetimeToken, settingsVersion, signal: params.signal, hydration: notificationHydration,
      });
    }
    if (params.notificationChannels === 'background') {
      void notificationHydration.catch(error => {
        if (!params.signal?.aborted) defaultLogger.warn('[accountSettings] Notification Channel startup hydration failed', error);
      });
    } else {
      await notificationHydration;
    }
    return true;
  } catch (error) {
    logger.debug('[accountSettings] Failed to warm active account-settings snapshot (non-fatal)', error);
    return false;
  }
}
