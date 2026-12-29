import { PushNotificationTestResultSchema } from '@happier-dev/protocol/push/pushNotificationTest';
import type { NotificationChannelCatalogRecordV1, NotificationChannelRecordV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { NotificationConfigurationActionInputSchemas,
    type NotificationChannelConfigurationPatch } from '@happier-dev/protocol/actions/notificationConfigurationActionFamily';
import { findBuiltinNotificationChannel, prepareAccountNotificationChannelAction } from '@happier-dev/protocol/actions/settings/prepareAccountNotificationChannelAction';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS, isAccountNotificationConfigurationActionId } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { SavedSecretSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { applyNotificationChannelPreferencePatchToRawSettings } from '@/components/settings/notifications/notificationPreferences';
import { readNotificationChannelCatalogProjectionInContext, writeNotificationChannelCatalogInContext,
    requireUpdatedNotificationChannelCatalog, publishAcknowledgedNotificationChannelCatalog,
    NotificationChannelCatalogOperationError } from '@/sync/api/account/apiNotificationChannelCatalog';
import { requireOneShotAccountSettingsMutationApplied, syncSettings } from '@/sync/engine/settings/syncSettings';
import { runAccountSettingsMutation } from '@/sync/engine/settings/accountSettingsMutationOrder';
import { resolveSettingsSecretsKeySet } from '@/sync/encryption/resolveSettingsSecretsKeySet';
import { randomUUID } from '@/platform/randomUUID';
import type { LazyActionAccountContext } from './actionAccountContext';
import { sendExpoLocalNotification } from '@/activity/notifications/channels/sendExpoLocalNotification';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { PUSH_NOTIFICATION_SOUND_IDS, resolveExpoNotificationSoundName } from '@happier-dev/protocol/push/pushNotificationActions';
import { playBundledSound, resolveNotificationSoundPreviewTarget } from './playBundledSound';
import { createUiAccountAction } from './accountActionDeps';
import { ActionExecuteFailureSchema, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

async function updateBuiltinPreferences(account: LazyActionAccountContext, record: NotificationChannelCatalogRecordV1, revision: number | 'absent',
    patch: NotificationChannelConfigurationPatch, signal?: AbortSignal) {
    const baseline = await account.readRawSettingsSnapshot();
    const { accountMode, encryption } = await account.resolveAccountEncryption();
    const keys = await resolveSettingsSecretsKeySet({ credentials: account.credentials, scope: account.accountLifetime.scope });
    account.assertCurrent();
    const result = await syncSettings({ credentials: account.credentials, encryption, signal,
        settingsScope: account.accountLifetime.scope, settingsSecretsKey: keys?.writeKey ?? null, settingsSecretsReadKeys: keys?.readKeys ?? [],
        requestContext: { scope: account.accountLifetime.scope, endpointUrl: account.endpointUrl, request: account.request },
        pendingSettings: {}, clearPendingSettings: () => {}, oneShotServerSettingsMutation: {
            expectedSettingsVersion: baseline.version, rebaseOnConflict: false,
            mutate: raw => {
                account.assertCurrent();
                return { settings: applyNotificationChannelPreferencePatchToRawSettings(raw, patch), value: undefined };
            },
            commitPrepared: async prepared => {
                account.assertCurrent();
                if (prepared.accountMode !== accountMode) return { status: 'rejected', error: new NotificationChannelCatalogOperationError('account-mode-mismatch') };
                const receipt = await writeNotificationChannelCatalogInContext(account, { record, expectedRevision: revision,
                    expectedMode: accountMode, settingsMutation: { expectedSettingsVersion: prepared.expectedSettingsVersion,
                        content: prepared.content, ...(prepared.remoteAlertPolicy === undefined ? {} : { remoteAlertPolicy: prepared.remoteAlertPolicy }) } }, signal);
                if (receipt.status === 'settings-conflict' || receipt.status === 'conflict') return { status: 'conflict' };
                if (receipt.status !== 'updated') return { status: 'rejected', error: new NotificationChannelCatalogOperationError(receipt.status, receipt) };
                return receipt.settingsVersion === undefined ? { status: 'outcomeUnknown' }
                    : { status: 'applied', settingsVersion: receipt.settingsVersion };
            },
        } });
    if (result?.status === 'invalid') requireOneShotAccountSettingsMutationApplied(result);
    if (result?.status === 'conflict') return { ok: false, errorCode: 'settings-conflict', error: 'settings-conflict' } as const;
    if (result?.status !== 'applied') throw new NotificationChannelCatalogOperationError('outcome_unknown', result);
}

function requireBuiltin(channels: readonly NotificationChannelRecordV1[]) {
    if (!findBuiltinNotificationChannel(channels)) throw new NotificationChannelCatalogOperationError('notification_channel_not_found');
}

/** Endpoint Actions share the complete catalog CAS; only built-in controls pair finite Settings. */
export function createNotificationConfigurationAction(account: LazyActionAccountContext | null): NonNullable<ActionExecutorDeps['notificationConfigurationAction']> {
    return async ({ actionId, input, context }) => {
        context.signal?.throwIfAborted();
        if (actionId === 'notifications.push.permission.read') {
            NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const { readPushPermission } = await import('@/activity/notifications/permission/pushNotificationAccess');
            const result = await readPushPermission();
            context.signal?.throwIfAborted();
            return result.ok ? { status: 'ready', permission: result.permission } : { status: 'unavailable', reason: result.reason };
        }
        if (actionId === 'notifications.desktop.permission.read' || actionId === 'notifications.desktop.permission.request') {
            NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const { isPermissionGranted, requestPermission, supportsDesktopNotificationPermission } = await import('@/activity/notifications/channels/tauriNotificationPlugin');
            if (!supportsDesktopNotificationPermission()) return { ok: false, errorCode: 'desktop_host_required', error: 'desktop_host_required' };
            if (actionId === 'notifications.desktop.permission.request') await requestPermission();
            context.signal?.throwIfAborted();
            return { status: await isPermissionGranted() ? 'granted' : 'notGranted' };
        }
        if (!account) return { ok: false, errorCode: 'action_account_scope_unavailable', error: 'action_account_scope_unavailable' };
        account.assertCurrent();
        if (actionId === 'notifications.webhooks.test') {
            const target = NotificationConfigurationActionInputSchemas[actionId].parse(input);
            try {
                const result = await createUiAccountAction({ account })({ actionId, input: target, context });
                const failure = ActionExecuteFailureSchema.safeParse(result);
                // The common Action output owner preserves pending approval and
                // validates delivery results; a pending review is not an outage.
                return failure.success ? { status: 'unreachable', reason: failure.data.errorCode } : result;
            } catch (error) {
                context.signal?.throwIfAborted();
                return { status: 'unreachable', reason: readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'transport_error' };
            }
        }
        if (actionId === 'notifications.push.permission.request') {
            const { purpose } = NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const { isExpoPushNotificationChannelEnabled } = await import('@happier-dev/protocol/account/settings/accountSettings');
            const pushEnabled = purpose === 'local_notifications' || isExpoPushNotificationChannelEnabled(await account.readSettings());
            account.assertCurrent();
            context.signal?.throwIfAborted();
            const { runPushNotificationPermissionPriming } = await import('@/activity/notifications/permission/pushNotificationPermissionPriming');
            return runPushNotificationPermissionPriming({ pushEnabled, trigger: 'user_action', onGranted: async () => {
                const { sync } = await import('@/sync/sync');
                sync.onPushPermissionGranted();
            } });
        }
        if (actionId === 'notifications.sounds.preview') {
            NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const target = resolveNotificationSoundPreviewTarget();
            if (target === 'unsupported') return {
                ok: false, errorCode: 'native_notification_preview_unsupported', error: 'native_notification_preview_unsupported',
            };
            const settings = await account.readSettings();
            account.assertCurrent();
            context.signal?.throwIfAborted();
            const soundId = settings.attentionDeliveryPolicyV1.sounds.defaultSoundId;
            const enabled = storage.getState().localSettings.attentionDeviceOverridesV1.sounds.enabled !== false
                && soundId !== PUSH_NOTIFICATION_SOUND_IDS.none;
            if (target === 'desktop') {
                // Webviews have no OS-default notification chime; use the calm bundled default.
                if (enabled) await playBundledSound(soundId === PUSH_NOTIFICATION_SOUND_IDS.urgent
                    ? PUSH_NOTIFICATION_SOUND_IDS.urgent : PUSH_NOTIFICATION_SOUND_IDS.soft);
                return { notificationId: 'desktop-sound-preview' };
            }
            const sound = enabled ? resolveExpoNotificationSoundName(soundId) : null;
            const notificationId = await sendExpoLocalNotification({
                title: t('settingsNotifications.sounds.previewNotificationTitle'),
                body: t('settingsNotifications.sounds.previewNotificationBody'),
                sound,
            });
            return { notificationId };
        }
        if (actionId === 'notifications.push.test') {
            const { tokenId } = NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const response = await account.request(`/v1/push-tokens/${encodeURIComponent(tokenId)}/test`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
                signal: context.signal,
            });
            account.assertCurrent();
            context.signal?.throwIfAborted();
            if (response.status === 404) return { status: 'unsupported' };
            if (!response.ok) throw new Error('Remote push test acceptance could not be confirmed');
            return PushNotificationTestResultSchema.parse(await response.json());
        }
        if (actionId === 'notifications.push.register') {
            NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const { registerPushTokenIfAvailable } = await import('@/sync/engine/account/syncAccount');
            await registerPushTokenIfAvailable({ log: { log: () => {} } });
            return { status: 'reconciled' };
        }
        if (actionId === 'notifications.push.tokens.list' || actionId === 'notifications.push.tokens.remove') {
            NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const { fetchPushTokens, deletePushToken } = await import('@/sync/api/session/apiPush');
            const currentDeviceToken = actionId === 'notifications.push.tokens.list' ? (async () => {
                const { readExpoPushToken } = await import('@/activity/notifications/permission/pushNotificationAccess');
                const { resolveTroubleshootingDeviceToken } = await import('@/components/settings/notifications/pushNotificationTroubleshootingRuntime');
                return resolveTroubleshootingDeviceToken(await readExpoPushToken());
            })() : Promise.resolve(null);
            const [tokens, currentToken] = await Promise.all([
                fetchPushTokens(account.credentials, { request: account.request }), currentDeviceToken,
            ]);
            account.assertCurrent();
            context.signal?.throwIfAborted();
            if (actionId === 'notifications.push.tokens.list') {
                const { formatPushTokenFingerprint } = await import('@/components/settings/notifications/pushNotificationTroubleshootingRuntime');
                return { tokens: tokens.map(token => ({ tokenId: token.id, fingerprint: formatPushTokenFingerprint(token.token),
                    isCurrentDevice: Boolean(currentToken && currentToken === token.token), clientServerUrl: token.clientServerUrl ?? null,
                    createdAt: token.createdAt, updatedAt: token.updatedAt,
                })) };
            }
            const { tokenId } = NotificationConfigurationActionInputSchemas[actionId].parse(input);
            const registration = tokens.find(token => token.id === tokenId);
            if (!registration) return { ok: false, errorCode: 'push_token_not_found', error: 'push_token_not_found' };
            await deletePushToken(account.credentials, registration.token, { request: account.request });
            account.assertCurrent();
            return { tokenId, removed: true };
        }
        if (!isAccountNotificationConfigurationActionId(actionId)) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const run = async () => {
            account.assertCurrent();
            const { catalog } = await readNotificationChannelCatalogProjectionInContext(account, context.signal);
            if (catalog.status !== 'ready') throw new NotificationChannelCatalogOperationError(
                catalog.status === 'unavailable' ? catalog.reason : 'invalid-stored-content');
            const channels = catalog.channels;
            if (actionId === 'notifications.expoPush.update') requireBuiltin(channels);
            const edit = prepareAccountNotificationChannelAction(actionId, input, channels, randomUUID);
            account.assertCurrent();
            if (edit.kind === 'list') return { items: edit.items };
            if (edit.kind === 'refused') return { ok: false, errorCode: edit.code, error: edit.code } as const;
            if (edit.kind === 'signing-secret') {
                const resource = SavedSecretSchema.parse({ id: randomUUID(), name: 'Webhook signing secret', kind: 'other',
                    encryptedValue: { _isSecretValue: true, value: edit.secret } });
                const { createSavedSecretResourcesWithCatalogMutationInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                const created = await createSavedSecretResourcesWithCatalogMutationInContext(account, {
                    scope: account.accountLifetime.scope, resources: [resource], referenceScope: 'full',
                    mutateCatalogs: captured => {
                        const expected = catalog.revision === 'absent' ? undefined : { v: 1, channels };
                        if (!sameStrictJsonValue(captured.catalogs.notificationChannels, expected)) return { ok: false, reason: 'changed' };
                        const ref = captured.resourceRefs.get(resource.id);
                        if (!ref) return { ok: false, reason: 'unavailable' };
                        return { settings: captured.rawSettings, catalogs: { ...captured.catalogs, notificationChannels: edit.attach(ref) } };
                    },
                });
                if (!created.ok) throw new NotificationChannelCatalogOperationError(created.reason, created);
                return { channelId: edit.channelId };
            }
            if (edit.preferences) {
                const refusal = await updateBuiltinPreferences(account, edit.record, catalog.revision, edit.preferences, context.signal);
                if (refusal) return refusal;
            } else {
                const receipt = await writeNotificationChannelCatalogInContext(account, { record: edit.record,
                    expectedRevision: catalog.revision }, context.signal);
                requireUpdatedNotificationChannelCatalog(receipt);
            }
            await publishAcknowledgedNotificationChannelCatalog(account);
            return { channelId: edit.channelId };
        };
        // Read and prepare each catalog edit only when the previous local write has acknowledged both documents.
        return actionId === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.listWebhooks
            ? run() : runAccountSettingsMutation(account.accountLifetime.scope, run, context.signal);
    };
}
