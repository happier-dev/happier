import { isAccountNotificationConfigurationActionId, SAVED_HEALTH_ALERT_TEST_ACTION_ID, WEBHOOK_NOTIFICATION_TEST_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import type { CliActionDepsParams } from './types';
import type { postWebhookJsonAsync, WebhookDestinationAdmissionError } from '@/notifications/activity/sendWebhookActivityNotification';
import { randomUUID } from 'node:crypto';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, type NotificationsNotifyMeResultV1 } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import type { NotificationAttachment } from '@happier-dev/plugin-sdk/notifications';
import { resolvePluginInvocationSecretCustody, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { readWorkflowPrivateNotice, reportWorkflowPrivateNoticeWritten } from '@/daemon/workflows/workflowActionAdmission';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';
import { createActionExecuteFailureError, isActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { PushNotificationClient } from '@/api/pushNotifications';
import type { dispatchActivityNotificationAsync, listActivityNotificationChannels, NotificationChannelCatalogUnavailableError } from '@/notifications/activity/dispatchActivityNotification';
import type { hydrateNotificationChannelCatalogForActiveAccount, hydrateNotificationChannelCatalogForOperation } from '@/settings/notifications/hydrateNotificationChannelCatalog';
import type { SavedSecretResolutionError } from '@/settings/secrets/savedSecretCatalog';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, isActiveAccountSettingsSnapshotLifetimeCurrent, notificationChannelCatalogNeedsRead } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
type CliNotificationCatalogHost = Pick<CliActionDepsParams, 'credentials' | 'savedSecretOperationContext' | 'serverHttpBaseUrl' | 'serverId' | 'isCredentialCurrent' | 'resolvePluginNotifications'>;

/** Shared Account-custody catalog owner for Actions, saved alert setup and Readiness. */
export function createCliNotificationCatalogForHost(params: CliNotificationCatalogHost) {
  const readNotificationContext = async (signal?: AbortSignal, options?: Readonly<{ maintainSource?: false }>) => {
    const credentials = params.credentials;
    if (!credentials) {
      const { NotificationChannelCatalogUnavailableError } = await import("@/notifications/activity/dispatchActivityNotification");
      throw new NotificationChannelCatalogUnavailableError('unauthorized');
    }
    const operation = params.savedSecretOperationContext;
    const home = operation?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
    const scopeKey = runWithServerHttpBaseUrl(home, () => resolveAccountSettingsScopeKey(credentials));
    const readSnapshot = () => operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
    const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
    const isCurrent = async () => !signal?.aborted && readSnapshot()?.scopeKey === scopeKey
      && (operation ? operation.credentials.token === credentials.token && await operation.isCurrent()
        : isActiveAccountSettingsSnapshotLifetimeCurrent({ scopeKey, lifetimeToken }))
      && (!params.isCredentialCurrent || await params.isCredentialCurrent());
    const assertCurrent = async () => {
      signal?.throwIfAborted();
      if (!await isCurrent()) {
        const { NotificationChannelCatalogUnavailableError } = await import("@/notifications/activity/dispatchActivityNotification");
        throw new NotificationChannelCatalogUnavailableError('scope-retired');
      }
    };
    await assertCurrent();
    let snapshot = readSnapshot();
    if (!snapshot) {
      const { NotificationChannelCatalogUnavailableError } = await import("@/notifications/activity/dispatchActivityNotification");
      throw new NotificationChannelCatalogUnavailableError('scope-retired');
    }
    if (notificationChannelCatalogNeedsRead(snapshot.notificationChannelCatalog)) {
      if (operation) {
        const { hydrateNotificationChannelCatalogForOperation } = await import("@/settings/notifications/hydrateNotificationChannelCatalog");
        const catalog = await hydrateNotificationChannelCatalogForOperation({ operationContext: operation, signal, assertCurrent,
          maintainSource: options?.maintainSource });
        if (catalog.status === 'unavailable' && catalog.reason === 'scope-retired') {
          const { NotificationChannelCatalogUnavailableError } = await import("@/notifications/activity/dispatchActivityNotification");
          throw new NotificationChannelCatalogUnavailableError('scope-retired');
        }
      } else {
        const { hydrateNotificationChannelCatalogForActiveAccount } = await import("@/settings/notifications/hydrateNotificationChannelCatalog");
        await runWithServerHttpBaseUrl(home, () => hydrateNotificationChannelCatalogForActiveAccount({ credentials, scopeKey, lifetimeToken, signal,
          maintainSource: options?.maintainSource }));
      }
      await assertCurrent();
      snapshot = readSnapshot();
    }
    if (!snapshot) {
      const { NotificationChannelCatalogUnavailableError } = await import("@/notifications/activity/dispatchActivityNotification");
      throw new NotificationChannelCatalogUnavailableError('scope-retired');
    }
    const captured = snapshot;
    return { settings: captured.settings, notificationChannelCatalog: captured.notificationChannelCatalog ?? { status: 'loading' as const },
      ...(operation ? { operationContext: operation } : {}), isCurrent };
  };
  const notificationFailure = async (error: unknown) => {
    const [{ NotificationChannelCatalogUnavailableError }, { SavedSecretResolutionError }] = await Promise.all([import("@/notifications/activity/dispatchActivityNotification"), import("@/settings/secrets/savedSecretCatalog")]);
    if (error instanceof NotificationChannelCatalogUnavailableError) return { ok: false as const,
      errorCode: error.code, error: 'Notification channel catalog is unavailable', details: { reason: error.reason } };
    if (error instanceof SavedSecretResolutionError) return { ok: false as const,
      errorCode: error.code, error: 'Notification signing material is unavailable', details: { reason: error.status } };
    throw error;
  };
  const readChannels = async (context: Parameters<NonNullable<ActionExecutorDeps['notificationChannelsList']>>[0],
    options?: Readonly<{ maintainSource?: false }>): Promise<Readonly<{
      items: Awaited<ReturnType<typeof listActivityNotificationChannels>>;
    }> | ActionExecuteFailure> => {
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      context.signal?.throwIfAborted();
      try {
        const { PushNotificationClient } = await import("@/api/pushNotifications");
        const { listActivityNotificationChannels } = await import("@/notifications/activity/dispatchActivityNotification");
        const items = await listActivityNotificationChannels({ ...await readNotificationContext(context.signal, options),
          pushTokenReader: new PushNotificationClient(params.credentials.token, { encryption: params.credentials.encryption },
            params.savedSecretOperationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl,
            params.serverId ?? configuration.activeServerId),
          ...(params.resolvePluginNotifications ? { pluginNotifications: params.resolvePluginNotifications() } : {}) });
        context.signal?.throwIfAborted();
        return { items };
      } catch (error) { return notificationFailure(error); }
  };
  return { readContext: readNotificationContext, readChannels, projectFailure: notificationFailure };
}

export function createCliNotificationActionDeps(
  params: CliNotificationCatalogHost,
  workflowAction: ActionExecutorDeps['workflowAction'] | null,
): Pick<ActionExecutorDeps, 'notificationChannelsList' | 'webhookCall' | 'notificationsNotifyMe' | 'notificationConfigurationAction' | 'prepareNotificationTestApproval'> {
  const forCaller = (context: ActionExecutorContext) => {
    const credentials = params.savedSecretOperationContext?.credentials ?? params.credentials;
    if (!credentials) return createCliNotificationActionDepsForHost(params, workflowAction);
    // A guest's call without a signed request (a Workflow step) still names them. The computer's owner never stands in.
    const asker = context.externalActionExecutionAuthorization
      || context.machineAdmission?.actorAccountId === readAccountIdFromToken(credentials.token)
      ? {} : resolvePluginInvocationSecretCustody(context);
    const custody = resolveRequesterSavedSecretActionCustody({ credentials,
      authorization: context.externalActionExecutionAuthorization,
      operationContext: asker.requesterAccount ?? params.savedSecretOperationContext,
      settingsRequirement: 'requester_account_settings' });
    if (asker.requesterSavedSecretCustodyWithheld || custody.operation?.settingsWithheld) {
      throw createRequesterSettingsUnavailableError('requester_account_settings', REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1);
    }
    return createCliNotificationActionDepsForHost({ ...params, credentials: custody.credentials,
      savedSecretOperationContext: custody.operation,
      serverHttpBaseUrl: custody.operation?.serverHttpBaseUrl ?? params.serverHttpBaseUrl,
      // The admitted requester operation owns its lifetime, independently of the daemon Account.
      isCredentialCurrent: context.externalActionExecutionAuthorization ? undefined : params.isCredentialCurrent,
    }, workflowAction);
  };
  const host = createCliNotificationActionDepsForHost(params, workflowAction);
  return { ...host,
    notificationChannelsList: async context => forCaller(context).notificationChannelsList!(context),
    notificationsNotifyMe: async (input, context, options) => forCaller(context).notificationsNotifyMe!(input, context, options),
    notificationConfigurationAction: async args => forCaller(args.context).notificationConfigurationAction!(args),
    prepareNotificationTestApproval: async args => forCaller(args.context).prepareNotificationTestApproval!(args),
  };
}

function createCliNotificationActionDepsForHost(
  params: CliNotificationCatalogHost,
  workflowAction: ActionExecutorDeps['workflowAction'] | null,
): Pick<ActionExecutorDeps, 'notificationChannelsList' | 'webhookCall' | 'notificationsNotifyMe' | 'notificationConfigurationAction' | 'prepareNotificationTestApproval'> {
  const { readContext: readNotificationContext, readChannels, projectFailure: notificationFailure } = createCliNotificationCatalogForHost(params);
  return {
    prepareNotificationTestApproval: async ({ input, context }) => {
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const { createSavedHealthAlertTestApprovalForHost } = await import('@/notifications/activity/savedHealthAlertDelivery');
      return createSavedHealthAlertTestApprovalForHost({ credentials: params.credentials,
        serverId: params.serverId ?? configuration.activeServerId,
        serverHttpBaseUrl: params.savedSecretOperationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      })(input, context);
    },
    notificationConfigurationAction: async ({ actionId, input, context }) => {
      if (actionId === SAVED_HEALTH_ALERT_TEST_ACTION_ID) {
        if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
        const [{ createSavedHealthAlertTestForHost }, { NotificationConfigurationActionInputSchemas }] = await Promise.all([
          import('@/notifications/activity/savedHealthAlertDelivery'),
          import('@happier-dev/protocol/actions/notificationConfigurationActionFamily'),
        ]);
        return createSavedHealthAlertTestForHost({ credentials: params.credentials,
          serverId: params.serverId ?? configuration.activeServerId,
          serverHttpBaseUrl: params.savedSecretOperationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        })(NotificationConfigurationActionInputSchemas[actionId].parse(input), context);
      }
      if (isAccountNotificationConfigurationActionId(actionId)) {
        const credentials = params.credentials;
        if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
        const operationContext = params.savedSecretOperationContext;
        const home = operationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
        return await runWithServerHttpBaseUrl(home, async () => {
          const [{ createCliNotificationChannelStore }, { prepareAccountNotificationChannelAction }] = await Promise.all([
            import('@/settings/notifications/notificationChannelStore'),
            import('@happier-dev/protocol/actions/settings/prepareAccountNotificationChannelAction'),
          ]);
          const store = createCliNotificationChannelStore({ credentials, operationContext, signal: context.signal });
          const catalog = await store.readNotificationChannelCatalog();
          if (catalog.status !== 'ready') {
            const { NotificationChannelCatalogUnavailableError } = await import('@/notifications/activity/dispatchActivityNotification');
            return notificationFailure(new NotificationChannelCatalogUnavailableError(catalog.status === 'unavailable' ? catalog.reason : 'invalid-stored-content'));
          }
          const edit = prepareAccountNotificationChannelAction(actionId, input, catalog.channels, randomUUID);
          if (edit.kind === 'list') return { items: edit.items };
          if (edit.kind === 'refused') return { ok: false, errorCode: edit.code, error: edit.code };
          let receipt: Awaited<ReturnType<typeof store.writeRecord>>;
          if (edit.kind === 'signing-secret') {
            receipt = await store.writeRecord({ expectedRevision: catalog.revision,
              signingSecret: { attach: edit.attach, value: edit.secret, before: { v: 1, channels: [...catalog.channels] } } });
          } else {
            receipt = await store.writeRecord({ expectedRevision: catalog.revision, record: edit.record, preferences: edit.preferences });
          }
          if (receipt.status === 'updated') return { channelId: edit.channelId };
          if (receipt.status === 'settings_upgrade_pending') return { ok: false, errorCode: receipt.status,
            error: 'Open Happier once so it can take over your earlier notification settings, then try again.' };
          const failureCause = 'authorizationFailure' in receipt ? receipt.authorizationFailure : undefined;
          const errorCode = failureCause?.errorCode ?? receipt.status;
          return { ok: false, errorCode, error: errorCode, ...(failureCause ? { failureCause } : {}) };
        });
      }
      if (actionId !== WEBHOOK_NOTIFICATION_TEST_ACTION_ID) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const { NotificationConfigurationActionInputSchemas } = await import('@happier-dev/protocol/actions/notificationConfigurationActionFamily');
      const { channelId } = NotificationConfigurationActionInputSchemas[actionId].parse(input);
      const { testWebhookActivityNotificationAsync } = await import('@/notifications/activity/testWebhookActivityNotification');
      try {
        return await testWebhookActivityNotificationAsync({ ...await readNotificationContext(context.signal), channelId, signal: context.signal });
      } catch (error) {
        context.signal?.throwIfAborted();
        const { NotificationChannelCatalogUnavailableError } = await import('@/notifications/activity/dispatchActivityNotification');
        if (error instanceof NotificationChannelCatalogUnavailableError) return { status: 'refused', reason: 'catalog_unavailable' };
        throw error;
      }
    },
    notificationChannelsList: readChannels,
    webhookCall: async (input, context) => {
      context.signal?.throwIfAborted();
      let result: Awaited<ReturnType<typeof postWebhookJsonAsync>>;
      try {
        const { postWebhookJsonAsync } = await import("@/notifications/activity/sendWebhookActivityNotification");
        result = await postWebhookJsonAsync({ ...input,
          idempotencyKey: context.actionRequestId ?? randomUUID(),
          ...(context.signal ? { signal: context.signal } : {}) });
      } catch (error) {
        const { WebhookDestinationAdmissionError } = await import("@/notifications/activity/sendWebhookActivityNotification");
        if (error instanceof WebhookDestinationAdmissionError) {
          return { ok: false, errorCode: 'webhook_destination_rejected', error: 'Webhook destination rejected' };
        }
        throw error;
      }
      return result.status >= 300
        ? { ok: false, errorCode: 'webhook_failed', error: 'Webhook failed', details: result } : result;
    },
    notificationsNotifyMe: async (input, context, options) => {
      const credentials = params.credentials;
      if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      context.signal?.throwIfAborted();
      const notice = options?.channelsOnly ? undefined : readWorkflowPrivateNotice(context);
      const open = notice?.kind === 'list' ? undefined : input.open;
      if (open?.kind === 'session') {
        const { fetchSessionById } = await import("@/session/transport/http/sessionsHttp");
        const session = await fetchSessionById({ reason: 'session-action', token: params.credentials.token, sessionId: open.sessionId,
          ...(params.savedSecretOperationContext?.serverHttpBaseUrl || params.serverHttpBaseUrl
            ? { serverUrl: params.savedSecretOperationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl } : {}),
          ...(context.signal ? { signal: context.signal } : {}), accessProjectionVersion: 1 });
        if (session?.id !== open.sessionId || !session.effectiveAccess?.capabilities.readTranscript) {
          return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
        }
      } else if (open?.kind === 'workflow_run') {
        if (!workflowAction) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        const visible = await workflowAction({ actionId: 'workflow.run.get', input: { runId: open.runId, includeUsage: false }, context });
        if (isActionExecuteFailure(visible)) return visible;
      }
      context.signal?.throwIfAborted();
      const channels = input.channelDestinations?.map(selection => selection.channelId) ?? input.channels;
      const suppressed: NonNullable<NotificationsNotifyMeResultV1['notReached']> = [];
      const notReached: NonNullable<NotificationsNotifyMeResultV1['notReached']> = [];
      const reached: NonNullable<NotificationsNotifyMeResultV1['reached']> = [];
      const selectsInbox = !options?.channelsOnly && input.channelDestinations === undefined
        && input.channels?.includes(BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID) === true;
      const sendsToInbox = !options?.channelsOnly && (selectsInbox || notice !== undefined || channels === undefined);
      const outboundChannels = selectsInbox
        ? input.channels?.filter(channel => channel !== BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID)
        : notice && channels ? [...channels, BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID] : channels;
      const metricNotice = notice?.kind === 'list' ? undefined : notice;
      const metricCurve = metricNotice?.curve;
      const automation = context.actionCaller?.kind === 'workflowRun' ? context.actionCaller.automation : undefined;
      const check = metricCurve && automation?.cause.kind === 'trigger'
        ? AutomationTriggerReferenceV1Schema.parse({ automationId: automation.automationId, triggerId: automation.cause.triggerId })
        : undefined;
      const crossing = metricCurve?.points[metricCurve.pointIndex]?.periodEnd;
      const send = async () => {
        const { PushNotificationClient } = await import("@/api/pushNotifications");
        const { dispatchActivityNotificationAsync } = await import("@/notifications/activity/dispatchActivityNotification");
        const attachments: readonly NotificationAttachment[] | undefined = input.attachments?.map(attachment => ({
          ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
          filename: attachment.filename, mime: attachment.mime, bytes: decodeBase64(attachment.bytesBase64),
        }));
        return dispatchActivityNotificationAsync({
          ...await readNotificationContext(context.signal),
          actionContext: context,
          expoPushSender: new PushNotificationClient(credentials.token, { encryption: credentials.encryption },
            params.savedSecretOperationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl,
            params.serverId ?? configuration.activeServerId),
          ...(params.resolvePluginNotifications ? { pluginNotifications: params.resolvePluginNotifications() } : {}),
          ...(outboundChannels ? { channels: outboundChannels } : {}),
          ...(input.channelDestinations ? { channelDestinations: input.channelDestinations } : {}),
          onChannelSuppressed: (channelId, reason) => { suppressed.push({ channelId, reason }); },
          onChannelNotReached: (channelId, reason) => { notReached.push({ channelId, reason }); },
          onDestinationReached: destination => { reached.push(destination); },
          event: { topic: 'notify_me', message: input.message,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.html !== undefined ? { html: input.html } : {}),
            ...(attachments === undefined ? {} : { attachments }),
            ...(open ? { open } : {}),
            ...(check ? { numberCheck: check, crossing } : {}),
            ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}) },
        }, notice ? 'continue' : 'abort');
      };
      const writeInbox = async () => {
        const accountId = readAccountIdFromToken(credentials.token);
        if (!accountId) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'notice_account_scope_mismatch', error: 'notice_account_scope_mismatch' });
        }
        const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
        const store = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: context.serverIdentityId });
        const home = params.savedSecretOperationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
        const receipt = await runWithServerHttpBaseUrl(home, () => store.writeNotice({
          accountId,
          source: { kind: 'host', topic: 'notify_me', actionRequestId: metricNotice?.occurrenceRequestId ?? context.actionRequestId ?? randomUUID(),
            ...(open ? { open } : {}), ...(check ? { check } : {}) },
          title: input.title || 'Workflow update',
          ...(input.allowTaskWork ? { recoveryChoices: [{
            actionId: INTERNAL_TASK_EDIT_ACTION_ID_V1, label: 'Allow new work', input: { ...input.allowTaskWork, fields: { hold: null } },
          }] } : {}),
          type: notice?.kind === 'crossing' ? 'blocked' : 'update',
          body: input.message,
          ...(metricCurve === undefined ? {} : { metricCurve }),
          ...(notice?.kind === 'list' ? { listItems: notice.items } : {}),
          resolved: false,
          signal: context.signal,
        }));
        if (receipt.notifyPresentation) reportWorkflowPrivateNoticeWritten(context, receipt.notifyPresentation);
        return receipt;
      };
      const [sent, inbox] = await Promise.allSettled([
        selectsInbox && outboundChannels?.length === 0 ? undefined : send(),
        sendsToInbox ? writeInbox() : undefined,
      ]);
      // A family can reject after another destination has confirmed delivery.
      // One family's refusal never speaks for a destination whose answer was lost: that one may have the message.
      const answerLost = notReached.some(entry => entry.reason === 'plugin_notification_outcome_unknown');
      if (!sendsToInbox && sent.status === 'rejected' && reached.length === 0 && !answerLost) return notificationFailure(sent.reason);
      const outboundCounts = sent.status === 'fulfilled' && sent.value ? sent.value : {
        attemptedChannels: reached.length + notReached.length, deliveredChannels: reached.length,
      };
      const inboxFailure = inbox.status === 'rejected' ? projectActionFailureCauseV1(inbox.reason, 'notify_me.inbox') : undefined;
      const counts = selectsInbox ? {
        attemptedChannels: outboundCounts.attemptedChannels + 1,
        deliveredChannels: outboundCounts.deliveredChannels + Number(inbox.status === 'fulfilled'),
      } : outboundCounts;
      if (selectsInbox) {
        if (inboxFailure) {
          notReached.push({ channelId: BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, reason: inboxFailure.errorCode ?? 'notification_delivery_unavailable' });
        } else {
          reached.push({ channelId: BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID });
        }
      }
      const unavailable = counts.deliveredChannels === 0 && (sendsToInbox
        ? inbox.status === 'rejected'
        : counts.attemptedChannels > 0 || notReached.length > 0
          || (channels?.length && suppressed.some(channel => channel.reason === 'destination_required')));
      if (outboundCounts.deliveredChannels === 0) notReached.push(...suppressed);
      const reachedChoices = channels && reached.filter(({ channelId }) => channels.includes(channelId));
      const delivery = { ...counts, ...(notReached.length > 0 ? { notReached } : {}),
        ...(reachedChoices?.length ? { reached: reachedChoices } : {}) };
      if (unavailable) {
        if (sendsToInbox) context.signal?.throwIfAborted();
        return { ok: false, errorCode: 'notification_delivery_unavailable',
          error: 'No notification destination confirmed delivery. Check your notification destinations and their configuration.',
          details: { ...delivery,
            ...(inboxFailure ? { inboxFailure } : {}),
            ...(sent.status === 'rejected' ? { channelFailure: projectActionFailureCauseV1(sent.reason, 'notify_me.channels') } : {}) } };
      }
      return delivery;
    },
  };
}

