import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountDeliveryPresence } from '@/notifications/activity/accountDeliveryPresence';
import { beginActiveNotificationChannelCatalogRefresh, commitActiveNotificationChannelCatalog,
  getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createCliNotificationChannelStore } from './notificationChannelStore';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

function readBorrowedEmptyCatalog(token: string, serverHttpBaseUrl: string): NotificationChannelCatalogSnapshotV1 | undefined {
  const revision = readAccountDeliveryPresence({ token, serverHttpBaseUrl })?.emptyNotificationChannelCatalogRevision;
  if (revision == null) return undefined;
  return { status: 'ready', revision, channels: [], diagnostics: [] };
}

/** The invocation holder, not the process-global Account, owns runner delivery. */
export async function hydrateNotificationChannelCatalogForOperation(input: Readonly<{
  operationContext: SavedSecretOperationContextV1; signal?: AbortSignal; assertCurrent?(): Promise<void>; maintainSource?: false;
  cleanupActiveSource?: false;
}>): Promise<NotificationChannelCatalogSnapshotV1> {
  const operation = input.operationContext;
  const assertCurrent = async () => {
    input.signal?.throwIfAborted();
    await input.assertCurrent?.();
    const snapshot = operation.readSnapshot();
    if (!snapshot || !await operation.isCurrent(input.signal)) {
      throw Object.assign(new Error('Notification Account retired'), { code: 'scope-retired' });
    }
    input.signal?.throwIfAborted();
    return snapshot;
  };
  const commit = async (catalog: NotificationChannelCatalogSnapshotV1) => {
    const snapshot = await assertCurrent();
    if (!await operation.commitNotificationChannelCatalog({ expectedSettingsVersion: snapshot.settingsVersion, catalog, signal: input.signal })) {
      throw Object.assign(new Error('Notification Account retired'), { code: 'scope-retired' });
    }
    input.signal?.throwIfAborted();
  };
  const readBorrowed = () => readBorrowedEmptyCatalog(operation.credentials.token, operation.serverHttpBaseUrl);
  if (input.cleanupActiveSource === false && readBorrowed()) {
    try { await assertCurrent(); }
    catch { return { status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : 'scope-retired' }; }
    const borrowed = readBorrowed();
    if (borrowed) return borrowed;
  }
  const catalog = await createCliNotificationChannelStore({ credentials: operation.credentials,
    operationContext: operation, signal: input.signal }).readNotificationChannelCatalog(commit, { maintainSource: input.maintainSource,
    cleanupActiveSource: input.cleanupActiveSource });
  try { await commit(catalog); }
  catch { return { status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : 'scope-retired' }; }
  return catalog;
}

const inFlightActiveHydrations = new Map<string, Promise<NotificationChannelCatalogSnapshotV1>>();

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

/** A real daemon/bootstrap demand, admitted to the captured Account lifetime. */
export async function hydrateNotificationChannelCatalogForActiveAccount(input: Readonly<{
  credentials: StoredCredentials; signal?: AbortSignal; scopeKey?: string; lifetimeToken?: number; maintainSource?: false;
  cleanupActiveSource?: false;
}>): Promise<NotificationChannelCatalogSnapshotV1> {
  const scopeKey = input.scopeKey ?? resolveAccountSettingsScopeKey(input.credentials);
  const lifetimeToken = input.lifetimeToken ?? getActiveAccountSettingsSnapshotLifetimeToken();
  const current = () => getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey
    && getActiveAccountSettingsSnapshotLifetimeToken() === lifetimeToken;
  if (!current() || resolveAccountSettingsScopeKey(input.credentials) !== scopeKey) return { status: 'unavailable', reason: 'scope-retired' };
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  // The daemon can withdraw this fact independently of the Settings snapshot.
  // Only an actual catalog read may populate the independently maintained facet.
  if (input.cleanupActiveSource === false) {
    const borrowed = readBorrowedEmptyCatalog(input.credentials.token, resolveServerHttpBaseUrl());
    if (borrowed) return borrowed;
  }
  const key = `${scopeKey}\0${lifetimeToken}\0${input.maintainSource ?? 'default'}\0${input.cleanupActiveSource ?? 'default'}`;
  const existing = inFlightActiveHydrations.get(key);
  if (existing) return await awaitWithSignal(existing, input.signal);
  beginActiveNotificationChannelCatalogRefresh({ scopeKey, lifetimeToken });
  const work = (async (): Promise<NotificationChannelCatalogSnapshotV1> => {
    const catalog = await createCliNotificationChannelStore(input).readNotificationChannelCatalog(async ready => {
      if (current()) commitActiveNotificationChannelCatalog({ scopeKey, lifetimeToken, catalog: ready });
    }, { maintainSource: input.maintainSource, cleanupActiveSource: input.cleanupActiveSource });
    if (!current()) return { status: 'unavailable', reason: 'scope-retired' };
    commitActiveNotificationChannelCatalog({ scopeKey, lifetimeToken, catalog });
    return catalog;
  })().finally(() => {
    if (inFlightActiveHydrations.get(key) === work) inFlightActiveHydrations.delete(key);
  });
  inFlightActiveHydrations.set(key, work);
  return await awaitWithSignal(work, input.signal);
}

export async function refreshDemandedActiveNotificationChannelCatalog(input: Readonly<{ token: string; signal?: AbortSignal }>): Promise<void> {
  const snapshot = getActiveAccountSettingsSnapshot();
  if (!snapshot?.scopeKey || snapshot.notificationChannelCatalog === undefined) return;
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const credentials = await readStoredCredentials();
  if (!credentials || credentials.token !== input.token) return;
  await hydrateNotificationChannelCatalogForActiveAccount({ ...input, credentials, scopeKey: snapshot.scopeKey, lifetimeToken,
    ...((snapshot.notificationChannelCatalog.status === 'ready' || snapshot.notificationChannelCatalog.status === 'partial')
      && typeof snapshot.notificationChannelCatalog.revision === 'number'
      ? { maintainSource: false } : {}) });
}
