import { AccountNoticePushDataV1Schema, PluginSessionPushDataV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { PushNotificationClient } from '@/api/pushNotifications';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  isActiveAccountSettingsSnapshotLifetimeCurrent, notificationChannelCatalogNeedsRead } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { hydrateNotificationChannelCatalogForActiveAccount } from '@/settings/notifications/hydrateNotificationChannelCatalog';
import type { StablePluginNotificationsHost } from '@/plugins/runtime/invocation/services/notifications';
import { dispatchActivityNotificationAsync } from './dispatchActivityNotification';
import { NotificationChannelCatalogUnavailableError } from './runtimeNotificationCatalog';
import type { ExpoPushActivityNotificationSender } from './sendExpoPushActivityNotification';
import { readPluginSessionDestination } from '@/session/services/pluginSessionDestination';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';

/** The plugin invocation joins the host's existing Account/channel/push owner. */
export function createPluginNativeNotificationDelivery(params: Readonly<{
  credentials: StoredCredentials;
  readCredentials(): Promise<StoredCredentials | null>;
  /** Another person whose work this is; their sign-in, devices and channels are used instead. */
  readOtherRequester?(seed: Parameters<NonNullable<StablePluginNotificationsHost['sendNative']>>[0]): SavedSecretOperationContextV1 | null;
  serverUrl: string;
  serverHttpBaseUrl: string;
  serverId: string;
  isCurrent(): boolean | Promise<boolean>;
  resolveServerFeaturesSnapshot?(): CliServerFeaturesSnapshot | undefined;
  pushSender?: ExpoPushActivityNotificationSender;
}>): NonNullable<StablePluginNotificationsHost['sendNative']> {
  // One Account/Home-bound client retains the incumbent provider cooldown;
  // create it only when an admitted notification actually needs native push.
  let pushSender = params.pushSender;
  return async (seed, request, signal) => runWithServerHttpBaseUrl(params.serverHttpBaseUrl, async () => {
    const none = { attemptedChannels: 0, deliveredChannels: 0 };
    const requester = params.readOtherRequester?.(seed) ?? null;
    const credentials = requester?.credentials ?? params.credentials;
    const accountId = readAccountIdFromToken(credentials.token);
    const scopeKey = resolveAccountSettingsScopeKey(params.credentials);
    const lifetime = { scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
    const isCurrent = async () => !signal.aborted && seed.isOccurrenceCurrent()
      && (requester ? await requester.isCurrent(signal) : await params.isCurrent() && isActiveAccountSettingsSnapshotLifetimeCurrent(lifetime));
    if (!accountId || !await isCurrent()) return none;
    const currentCredentials = requester ? credentials : await params.readCredentials();
    if (!currentCredentials || readAccountIdFromToken(currentCredentials.token) !== accountId || !await isCurrent()) return none;
    let data: Record<string, unknown>;
    if (request.notice) {
      data = AccountNoticePushDataV1Schema.parse({ v: 1, topic: 'account_notice', accountId,
        artifactId: request.notice.artifactId, source: { kind: 'plugin', pluginId: seed.plugin.id, itemId: request.notice.itemId },
        ...(request.notice.page ? { page: request.notice.page } : {}),
        ...(params.serverId ? { serverId: params.serverId } : {}),
        serverUrl: params.serverUrl,
        ...(request.pluginNotification ? { pluginNotification: request.pluginNotification } : {}) });
    } else {
      // Push-only sends keep their live source. No notice id or stored copy is
      // manufactured when the captured Home cannot name the exact Session.
      const sessionId = isJsonObject(request.data) ? request.data.sessionId : undefined;
      if (typeof sessionId !== 'string') return none;
      const destination = readPluginSessionDestination({ sessionId, serverUrl: params.serverUrl,
        serverFeaturesSnapshot: params.resolveServerFeaturesSnapshot?.() });
      if (!destination) return none;
      const session = await fetchSessionById({ reason: 'session-notification', token: credentials.token, sessionId, serverUrl: params.serverHttpBaseUrl,
        accessProjectionVersion: 1, signal });
      if (session?.id !== sessionId || !await isCurrent()) return none;
      data = PluginSessionPushDataV1Schema.parse({ v: 1, topic: 'plugin_session', ...destination, accountId,
        ...(request.pluginNotification ? { pluginNotification: request.pluginNotification } : {}) });
    }
    const event = { topic: 'plugin_notification' as const, title: request.title, eventId: request.eventId, data,
      ...(request.body === undefined ? {} : { body: request.body }), ...(request.type ? { type: request.type } : {}) };
    const createPushSender = () => new PushNotificationClient(credentials.token, { encryption: credentials.encryption }, params.serverHttpBaseUrl, params.serverId, params.serverUrl);
    const unavailable = (error: unknown) => {
      if (error instanceof NotificationChannelCatalogUnavailableError && error.reason !== 'scope-retired') {
        return { ...none, unavailableCode: error.code };
      }
      throw error;
    };
    if (requester) {
      const held = requester.readSnapshot();
      if (!held) return none;
      return await dispatchActivityNotificationAsync({ settings: held.settings, operationContext: requester, isCurrent, event,
        pluginNotifications: null, expoPushSender: createPushSender() }).catch(unavailable);
    }
    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot || snapshot.scopeKey !== scopeKey) return none;
    const existing = snapshot.notificationChannelCatalog;
    const hydrated = notificationChannelCatalogNeedsRead(existing)
      ? await hydrateNotificationChannelCatalogForActiveAccount({ credentials: params.credentials, signal, cleanupActiveSource: false })
      : undefined;
    if (!await isCurrent()) return none;
    const current = getActiveAccountSettingsSnapshot();
    if (!current) return none;
    const catalog = current.notificationChannelCatalog;
    try {
      return await dispatchActivityNotificationAsync({ settings: current.settings, isCurrent,
        notificationChannelCatalog: (notificationChannelCatalogNeedsRead(catalog) ? hydrated ?? catalog : catalog) ?? { status: 'loading' },
        event, pluginNotifications: null, expoPushSender: pushSender ??= createPushSender(),
      });
    } catch (error) { return unavailable(error); }
  });
}
