import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import type { AccountSettings } from '@happier-dev/protocol';
import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { readStoredCredentials } from '@/persistence';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  isActiveAccountSettingsSnapshotLifetimeCurrent } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { hydrateNotificationChannelCatalogForActiveAccount, hydrateNotificationChannelCatalogForOperation } from '@/settings/notifications/hydrateNotificationChannelCatalog';
import { createSavedSecretMaterializerFromSnapshotV1, type SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { acquireSavedSecretMaterializerForOperation, readSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

export class NotificationChannelCatalogUnavailableError extends Error {
  readonly code = 'notification_channel_catalog_unavailable' as const;
  constructor(readonly reason: string) {
    super('Notification channel catalog is unavailable');
    this.name = 'NotificationChannelCatalogUnavailableError';
  }
}

async function observeCurrent(read: (signal?: AbortSignal) => boolean | Promise<boolean>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  try { return await read(signal); }
  finally { signal?.throwIfAborted(); }
}

type RuntimeNotificationCatalogInput = Readonly<{
  settings: AccountSettings | null | undefined;
  signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: TargetSecretSourcesV1;
  notificationChannelCatalog?: NotificationChannelCatalogSnapshotV1;
  savedSecretMaterializer?: SavedSecretMaterializerV1;
  isCurrent?: (signal?: AbortSignal) => boolean | Promise<boolean>;
}>;

export async function readRuntimeNotificationCatalog(params: RuntimeNotificationCatalogInput) {
  return prepareRuntimeNotificationCatalogRead(params)();
}

/** Capture the Account source before dispatch yields; defer catalog admission until eligible. */
export function prepareRuntimeNotificationCatalogRead(params: RuntimeNotificationCatalogInput) {
  const active = getActiveAccountSettingsSnapshot();
  let captured = active?.settings === params.settings ? active : null;
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  return async () => {
    params.signal?.throwIfAborted();
    const operation = params.operationContext;
    if (operation) {
      if (!await observeCurrent(signal => operation.isCurrent(signal), params.signal)) throw new NotificationChannelCatalogUnavailableError('scope-retired');
      params.signal?.throwIfAborted();
      const existing = operation.readSnapshot()?.notificationChannelCatalog;
      const hydrated = !existing || existing.status === 'loading'
        ? await hydrateNotificationChannelCatalogForOperation({ operationContext: operation, signal: params.signal, cleanupActiveSource: false })
        : undefined;
      params.signal?.throwIfAborted();
      const initialSnapshot = operation.readSnapshot();
      if (!initialSnapshot || !await observeCurrent(signal => operation.isCurrent(signal), params.signal)) throw new NotificationChannelCatalogUnavailableError('scope-retired');
      let snapshot = initialSnapshot;
      params.signal?.throwIfAborted();
      const current = snapshot.notificationChannelCatalog;
      const catalog = current?.status === 'loading' ? hydrated ?? current : current ?? hydrated;
      if (catalog?.status !== 'ready') throw new NotificationChannelCatalogUnavailableError(
        catalog?.status === 'unavailable' ? catalog.reason : catalog?.status === 'partial' ? 'catalog-incomplete' : 'loading');
      return { settings: snapshot.settings, channels: catalog.channels,
        acquireSigningMaterializer: async (references: readonly string[], signal?: AbortSignal) => {
          if (references.length === 0 || !snapshot?.scopeKey) return createSavedSecretMaterializerFromSnapshotV1(snapshot);
          const expectedScopeKey = snapshot.scopeKey;
          const admitted = await runWithServerHttpBaseUrl(operation.serverHttpBaseUrl, () => readSavedSecretMaterializerForOperation({ expectedScopeKey,
            references: references.map(ref => ({ ref })), operationContext: operation, secretSources: params.secretSources, signal }));
          snapshot = admitted.snapshot;
          return admitted.materializer;
        },
        assertCurrent: async (signal?: AbortSignal) => {
          signal?.throwIfAborted();
          if (!await observeCurrent(signal => operation.isCurrent(signal), signal)
            || params.isCurrent && !await observeCurrent(params.isCurrent, signal)) {
            throw new NotificationChannelCatalogUnavailableError('scope-retired');
          }
          signal?.throwIfAborted();
        }, savedSecretMaterializer: await acquireSavedSecretMaterializerForOperation({ snapshot, references: [],
          operationContext: operation, signal: params.signal }) };
    }
    const incumbent = !params.notificationChannelCatalog && captured?.scopeKey ? { scopeKey: captured.scopeKey, lifetimeToken } : null;
    let hydrated: NotificationChannelCatalogSnapshotV1 | undefined;
    if (incumbent && (!captured?.notificationChannelCatalog || captured.notificationChannelCatalog.status === 'loading')) {
      // Retain the Account lifetime across credential read and catalog publication.
      const assertIncumbent = async () => {
        params.signal?.throwIfAborted();
        if (!isActiveAccountSettingsSnapshotLifetimeCurrent(incumbent) || params.isCurrent && !await observeCurrent(params.isCurrent, params.signal)) {
          throw new NotificationChannelCatalogUnavailableError('scope-retired');
        }
        params.signal?.throwIfAborted();
      };
      await assertIncumbent();
      const credentials = await readStoredCredentials();
      await assertIncumbent();
      if (!credentials || resolveAccountSettingsScopeKey(credentials) !== incumbent.scopeKey) {
        throw new NotificationChannelCatalogUnavailableError('scope-retired');
      }
      // Delivery reads channels; source cleanup belongs to the daemon warm and Settings writers.
      hydrated = await hydrateNotificationChannelCatalogForActiveAccount({ credentials, ...incumbent, signal: params.signal, cleanupActiveSource: false });
      await assertIncumbent();
      captured = getActiveAccountSettingsSnapshot();
    }
    const current = captured?.notificationChannelCatalog;
    const catalog = params.notificationChannelCatalog
      ?? (current?.status === 'loading' ? hydrated ?? current : current ?? hydrated) ?? { status: 'loading' as const };
    if (catalog.status !== 'ready') throw new NotificationChannelCatalogUnavailableError(
      catalog.status === 'unavailable' ? catalog.reason : catalog.status === 'partial' ? 'catalog-incomplete' : 'loading');
    return { settings: captured?.settings ?? params.settings, channels: catalog.channels,
      acquireSigningMaterializer: async (references: readonly string[], signal?: AbortSignal) => {
        if (params.savedSecretMaterializer) return params.savedSecretMaterializer;
        if (references.length === 0 || !captured?.scopeKey) return captured ? createSavedSecretMaterializerFromSnapshotV1(captured) : undefined;
        const admitted = await readSavedSecretMaterializerForOperation({ expectedScopeKey: captured.scopeKey,
          references: references.map(ref => ({ ref })), secretSources: params.secretSources, signal });
        captured = admitted.snapshot;
        return admitted.materializer;
      }, assertCurrent: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      if (params.isCurrent && !await observeCurrent(params.isCurrent, signal)
        || incumbent && !isActiveAccountSettingsSnapshotLifetimeCurrent(incumbent)) throw new NotificationChannelCatalogUnavailableError('scope-retired');
      signal?.throwIfAborted();
    }, savedSecretMaterializer: params.savedSecretMaterializer ?? (captured && (!params.notificationChannelCatalog
      || params.notificationChannelCatalog === captured.notificationChannelCatalog)
      ? createSavedSecretMaterializerFromSnapshotV1(captured) : undefined) };
  };
}
