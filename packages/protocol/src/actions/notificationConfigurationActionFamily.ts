import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import { PushNotificationTestResultSchema } from '../push/pushNotificationTest.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { PreNormalizedActionSpec } from './actionSpecs.js';
import { redactObservationInputPaths } from './specs/observationRedaction.js';
import { WebhookNotificationChannelV1Schema } from '../account/settings/notificationChannels.js';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS, isAccountNotificationConfigurationActionId,
  isNotificationPermissionRequestActionId, NOTIFICATION_CONFIGURATION_ACTION_IDS, NOTIFICATION_SOUND_PREVIEW_ACTION_ID, SAVED_HEALTH_ALERT_TEST_ACTION_ID,
  WEBHOOK_NOTIFICATION_TEST_ACTION_ID } from './notificationConfigurationActionIds.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { readRecord } from '../inputs/inputRecords.js';
export { NOTIFICATION_CONFIGURATION_ACTION_IDS, isNotificationConfigurationActionId,
  type NotificationConfigurationActionId } from './notificationConfigurationActionIds.js';

const ChannelIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const WebhookUrlSchema = lazyZodSchema(() => z.pipe(z.string().check(z.trim()), WebhookNotificationChannelV1Schema.shape.url));
const WebhookTopicsSchema = lazyZodSchema(() => z.strictObject({
  ready: z.boolean(), permissionRequest: z.boolean(), userActionRequest: z.boolean(),
  connectedServiceAccountSwitch: z.boolean(), connectedServiceQuotaBlocked: z.boolean(),
  connectedServiceQuotaRecovered: z.boolean(),
}));
const TopicsPatchSchema = lazyZodSchema(() => z.strictObject(z.partial(WebhookTopicsSchema).shape)
  .check(z.refine(value => Object.values(value).some(field => field !== undefined))));
const ChannelPatchSchema = lazyZodSchema(() => z.strictObject({
  enabled: z.optional(z.boolean()), topics: z.optional(TopicsPatchSchema),
  readyIncludeMessageText: z.optional(z.boolean()), requestIncludeMessageText: z.optional(z.boolean()),
}));
const PatchSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ChannelPatchSchema, { url: z.optional(WebhookUrlSchema) })).check(z.refine(value => Object.values(value).some(field => field !== undefined))));
const ExpoPushPatchSchema = lazyZodSchema(() => z.strictObject({ ...ChannelPatchSchema.shape,
  topics: z.optional(z.strictObject({ ...TopicsPatchSchema.shape, machines: z.optional(z.boolean()) })
    .check(z.refine(value => Object.values(value).some(field => field !== undefined)))),
}).check(z.refine(value => Object.values(value).some(field => field !== undefined))));
export type NotificationChannelConfigurationPatch = z.infer<typeof ExpoPushPatchSchema>;
const ChannelTargetSchema = lazyZodSchema(() => z.strictObject({ channelId: ChannelIdSchema }));
export const WebhookNotificationTestResultSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('delivered') }),
  z.strictObject({ status: z.literal('refused'), reason: z.enum([
    'channel_not_found', 'catalog_unavailable', 'signing_secret_unavailable', 'destination_rejected', 'http_rejected',
  ]), httpStatus: z.optional(z.number().check(z.int(), z.minimum(100), z.maximum(599))) }),
  z.strictObject({ status: z.literal('unreachable'), reason: z.string().check(z.minLength(1)) }),
]));
export type WebhookNotificationTestResult = z.infer<typeof WebhookNotificationTestResultSchema>;
const SavedHealthAlertTestTargetSchema = lazyZodSchema(() => z.strictObject({
  serverId: ChannelIdSchema, machineId: ChannelIdSchema, sourceInstanceId: ChannelIdSchema,
  channelId: ChannelIdSchema, channelIndex: z.number().check(z.int(), z.minimum(0)), expectedSourceRevision: ChannelIdSchema,
}));
export const SavedHealthAlertTestResultSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('sent'), controllerMachineId: ChannelIdSchema, channelId: ChannelIdSchema }),
  z.strictObject({ status: z.literal('paused'), controllerMachineId: ChannelIdSchema, channelId: ChannelIdSchema }),
  z.strictObject({ status: z.literal('off'), controllerMachineId: ChannelIdSchema, channelId: ChannelIdSchema }),
  z.strictObject({ status: z.literal('unavailable'), controllerMachineId: ChannelIdSchema,
    channelId: ChannelIdSchema, reason: ChannelIdSchema }),
]));
export type SavedHealthAlertTestResult = z.infer<typeof SavedHealthAlertTestResultSchema>;
export const SavedHealthAlertTestApprovalReviewSchema = lazyZodSchema(() => z.strictObject({
  request: SavedHealthAlertTestTargetSchema,
  controllerMachineId: ChannelIdSchema,
  destination: StrictJsonValueSchema,
  disclosure: ChannelIdSchema,
}));
export type SavedHealthAlertTestApprovalReview = z.infer<typeof SavedHealthAlertTestApprovalReviewSchema>;
export const NotificationConfigurationActionInputSchemas = {
  [SAVED_HEALTH_ALERT_TEST_ACTION_ID]: SavedHealthAlertTestTargetSchema,
  'notifications.webhooks.list': z.strictObject({}),
  'notifications.webhooks.add': z.strictObject({ url: WebhookUrlSchema }),
  'notifications.webhooks.update': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ChannelTargetSchema, { patch: PatchSchema }))),
  'notifications.webhooks.remove': ChannelTargetSchema,
  [WEBHOOK_NOTIFICATION_TEST_ACTION_ID]: ChannelTargetSchema,
  'notifications.webhooks.signingSecret.set': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ChannelTargetSchema, { secret: z.string().check(z.minLength(1)) }))),
  'notifications.webhooks.signingSecret.clear': ChannelTargetSchema,
  [ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush]: z.strictObject({ patch: ExpoPushPatchSchema }),
  [NOTIFICATION_SOUND_PREVIEW_ACTION_ID]: z.strictObject({}),
  'notifications.push.test': z.strictObject({ tokenId: ChannelIdSchema }),
  'notifications.desktop.permission.read': z.strictObject({}),
  'notifications.desktop.permission.request': z.strictObject({}),
  'notifications.push.tokens.list': z.strictObject({}),
  'notifications.push.tokens.remove': z.strictObject({ tokenId: ChannelIdSchema }),
  'notifications.push.permission.read': z.strictObject({}),
  'notifications.push.permission.request': z.strictObject({ purpose: z.optional(z.literal('local_notifications')) }),
  'notifications.push.register': z.strictObject({}),
} as const;
const MutationOutputSchema = lazyZodSchema(() => z.strictObject({ channelId: ChannelIdSchema }));
const PushTokenRegistrationDiagnosticsSchema = lazyZodSchema(() => z.strictObject({ tokenId: ChannelIdSchema,
  fingerprint: z.string(), isCurrentDevice: z.boolean(), clientServerUrl: z.nullable(z.string()),
  createdAt: z.number(), updatedAt: z.number() }));
export type PushTokenRegistrationDiagnostics = z.infer<typeof PushTokenRegistrationDiagnosticsSchema>;
export const NotificationConfigurationActionOutputSchemas = {
  [SAVED_HEALTH_ALERT_TEST_ACTION_ID]: SavedHealthAlertTestResultSchema,
  'notifications.webhooks.list': z.strictObject({ items: z.array(z.strictObject({
    channelId: ChannelIdSchema, url: WebhookUrlSchema, enabled: z.boolean(), signingSecretConfigured: z.boolean(),
    topics: WebhookTopicsSchema,
    readyIncludeMessageText: z.boolean(), requestIncludeMessageText: z.boolean(),
  })) }),
  'notifications.webhooks.add': MutationOutputSchema,
  'notifications.webhooks.update': MutationOutputSchema,
  'notifications.webhooks.remove': MutationOutputSchema,
  [WEBHOOK_NOTIFICATION_TEST_ACTION_ID]: WebhookNotificationTestResultSchema,
  'notifications.webhooks.signingSecret.set': MutationOutputSchema,
  'notifications.webhooks.signingSecret.clear': MutationOutputSchema,
  [ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush]: MutationOutputSchema,
  [NOTIFICATION_SOUND_PREVIEW_ACTION_ID]: z.strictObject({ notificationId: ChannelIdSchema }),
  'notifications.push.test': PushNotificationTestResultSchema,
  'notifications.desktop.permission.read': z.strictObject({ status: z.enum(['granted', 'notGranted']) }),
  'notifications.desktop.permission.request': z.strictObject({ status: z.enum(['granted', 'notGranted']) }),
  'notifications.push.tokens.list': z.strictObject({ tokens: z.array(PushTokenRegistrationDiagnosticsSchema) }),
  'notifications.push.tokens.remove': z.strictObject({ tokenId: ChannelIdSchema, removed: z.literal(true) }),
  'notifications.push.permission.read': z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('ready'), permission: z.strictObject({ status: z.enum(['unsupported', 'granted', 'denied', 'undetermined']),
      granted: z.boolean(), canAskAgain: z.boolean() }) }),
    z.strictObject({ status: z.literal('unavailable'), reason: z.enum(['runtime_unavailable', 'runtime_timeout']) }),
  ]),
  'notifications.push.permission.request': z.strictObject({ decision: z.enum(['prime', 'open_system_settings', 'skip_push_disabled',
    'skip_unsupported', 'skip_already_granted', 'skip_already_declined', 'skip_cannot_ask_again', 'skip_runtime_unavailable']),
    granted: z.boolean() }),
  'notifications.push.register': z.strictObject({ status: z.literal('reconciled') }),
} as const;

const notificationActionCopy = {
  [SAVED_HEALTH_ALERT_TEST_ACTION_ID]: ['Send a saved health alert test', 'Send a fixed diagnostic alert to the saved destination you review.'],
  'notifications.webhooks.list': ['List notification webhooks', 'See your saved notification webhooks and their destinations. Signing secrets stay hidden.'],
  'notifications.webhooks.add': ['Add notification webhook', 'Add a destination for notifications delivered by webhook.'],
  'notifications.webhooks.update': ['Configure notification webhook', 'Change the settings for a saved notification webhook.'],
  'notifications.webhooks.remove': ['Remove notification webhook', 'Remove a saved webhook so it stops receiving new notifications.'],
  [WEBHOOK_NOTIFICATION_TEST_ACTION_ID]: ['Send a webhook test', 'Send a test notification to a configured webhook and see whether the receiver accepts it.'],
  'notifications.webhooks.signingSecret.set': ['Set notification webhook signing secret', 'Set or replace the secret used to sign notifications sent to this webhook.'],
  'notifications.webhooks.signingSecret.clear': ['Clear notification webhook signing secret', 'Remove the signing secret from this webhook configuration.'],
  [ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush]: ['Configure built-in push notifications', 'Change built-in push delivery and shared attention preferences, including what happens on Machines.'],
  [NOTIFICATION_SOUND_PREVIEW_ACTION_ID]: ['Preview notification sound', 'Play this Account’s notification sound on this device using its current sound preferences.', { titleKey: 'settingsNotifications.sounds.previewTitle' }],
  'notifications.push.test': ['Send a remote push test', 'Send a test to a registered device and see whether the push service accepted it.'],
  'notifications.desktop.permission.read': ['Read desktop notification permission', 'See whether the operating system allows notifications on this desktop.'],
  'notifications.desktop.permission.request': ['Request desktop notification permission', 'Ask the operating system to allow desktop notifications.'],
  'notifications.push.tokens.list': ['List push notification registrations', 'See which devices have push notifications registered for this Account without exposing their push tokens.'],
  'notifications.push.tokens.remove': ['Remove push notification registration', 'Remove a device’s push registration for this Account.'],
  'notifications.push.permission.read': ['Read native push notification permission', 'See whether this device allows push notifications.'],
  'notifications.push.permission.request': ['Request native push notification permission', 'Ask this device to allow notifications. Remote push consent remains a separate choice.'],
  'notifications.push.register': ['Reconcile this device’s push registrations', 'Repair this device’s push registrations for Homes where you are signed in.'],
} as const;

function createNotificationConfigurationActionSpecs() {
  return NOTIFICATION_CONFIGURATION_ACTION_IDS.map((id): PreNormalizedActionSpec => ({
  ...({
    [SAVED_HEALTH_ALERT_TEST_ACTION_ID]: { confirmVerb: { key: 'common.send', fallback: 'Send' } },
    'notifications.webhooks.add': { confirmVerb: { key: 'common.add', fallback: 'Add' } },
    [WEBHOOK_NOTIFICATION_TEST_ACTION_ID]: { confirmVerb: { key: 'common.send', fallback: 'Send' } },
    'notifications.webhooks.update': { confirmVerb: { key: 'common.update', fallback: 'Update' } },
    'notifications.webhooks.remove': { confirmVerb: { key: 'common.remove', fallback: 'Remove' }, irreversible: true },
    'notifications.webhooks.signingSecret.set': { confirmVerb: { key: 'common.save', fallback: 'Save' } },
    'notifications.webhooks.signingSecret.clear': { confirmVerb: { key: 'common.remove', fallback: 'Remove' }, irreversible: true },
    [ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush]: { confirmVerb: { key: 'common.update', fallback: 'Update' } },
    'notifications.push.tokens.remove': { confirmVerb: { key: 'common.remove', fallback: 'Remove' } },
  } as Partial<Record<typeof id, Pick<PreNormalizedActionSpec, 'confirmVerb' | 'irreversible'>>>)[id],
  ...(isNotificationPermissionRequestActionId(id) || id === NOTIFICATION_SOUND_PREVIEW_ACTION_ID
    ? { sessionAllowedOutcome: false } : {}),
  id, approvalPolicy: { uiConfirmation: id === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush ? 'direct' : 'policy',
    ...(id === SAVED_HEALTH_ALERT_TEST_ACTION_ID || id === WEBHOOK_NOTIFICATION_TEST_ACTION_ID
      ? { agentDefault: 'authority' as const, requiredSurfaces: ['agent', 'mcp', 'plugin', 'api'] as const }
      // The system asks the person itself.
      : isNotificationPermissionRequestActionId(id)
      ? { agentDefault: 'authority' as const, requiredSurfaces: ['agent', 'plugin', 'api'] as const, directSurfaces: ['mcp'] as const } : {}),
  }, approval: { result: 'required' }, title: notificationActionCopy[id][0], ...notificationActionCopy[id][2],
  description: id === SAVED_HEALTH_ALERT_TEST_ACTION_ID
    ? 'Send fixed diagnostic content through one saved health alert destination from its current controller. Review the saved destination, controller and E2EE disclosure before confirmation. The saved source revision must match; caller-authored destinations and content are not accepted. Ask first by default.'
    : id === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush
    ? 'Configure the built-in push channel, including its Machines topic. Save changes to shared attention preferences with the channel in one operation. Topic and preview delivery still follow Account privacy rules.'
    : id === WEBHOOK_NOTIFICATION_TEST_ACTION_ID ? 'Send one fixed diagnostic payload to a configured channel through the Account daemon’s existing signed webhook delivery. Reports receiver acceptance, refusal or unreachability. Does not change notification preferences or validate automatic delivery policy. Ask first by default; retry only on another invocation.'
    : id === 'notifications.push.test' ? 'Submit one fixed diagnostic notification to an addressed push registration on the captured Account Home using its ordinary remote push transport. Service acceptance does not confirm phone receipt or display and does not validate mute, quiet-hour or enrollment policy.'
    : id === NOTIFICATION_SOUND_PREVIEW_ACTION_ID ? 'Preview the captured Account sound preset using this device’s current sound preference: a bundled sound on desktop, or a local notification on native mobile clients. Desktop playback follows operating-system volume and mute.'
    : id.startsWith('notifications.desktop.') ? 'Read or request this desktop’s operating-system notification permission. Agents and plugins ask first by default; the OS still owns the permission decision.'
    : id.startsWith('notifications.push.tokens.') ? 'Read or remove the addressed captured Account push registration. Native token material is resolved privately and is never an Action operand or receipt.'
    : id === 'notifications.push.register' ? 'Run the existing device-wide push reconciler for all locally credentialed Homes. Reconciled means the recovery attempt settled; unsupported, denied and unreachable registrations retain the reconciler’s existing skip behavior.'
    : id.startsWith('notifications.push.permission.') ? 'Read or request this device’s native push permission through the existing OS access and priming flow. The local_notifications purpose requests device permission independently of remote push consent without changing that consent. Agents and plugins ask first by default; the OS still owns the permission decision.'
    : 'Configure notification webhooks through the captured Account notification catalog. Signing secret values are write-only.',
  safety: id === 'notifications.webhooks.list' || id === 'notifications.push.tokens.list' || id.startsWith('notifications.desktop.')
    || id.startsWith('notifications.push.permission.') || id === 'notifications.push.register' || id === NOTIFICATION_SOUND_PREVIEW_ACTION_ID
    || id === 'notifications.push.test' || id === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush ? 'safe' : 'danger',
  ...(id === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush ? {
    safetyForInput: (input: unknown) => {
      const { enabled, readyIncludeMessageText, requestIncludeMessageText } = readRecord(readRecord(input).patch);
      return enabled !== undefined || readyIncludeMessageText !== undefined || requestIncludeMessageText !== undefined
        ? 'danger' as const : 'safe' as const;
    },
  } : {}),
  sideEffectClass: id === 'notifications.webhooks.list' || id === 'notifications.push.tokens.list' || id === 'notifications.desktop.permission.read'
    || id === 'notifications.push.permission.read' ? 'read'
    : isNotificationPermissionRequestActionId(id) || id === 'notifications.push.register'
      || id === NOTIFICATION_SOUND_PREVIEW_ACTION_ID || id === 'notifications.push.test' || id === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush
      || id === SAVED_HEALTH_ALERT_TEST_ACTION_ID ? 'write' : 'danger',
  changesAccount: id !== 'notifications.webhooks.list' && id !== 'notifications.push.tokens.list' && id !== 'notifications.desktop.permission.read'
    && id !== 'notifications.push.permission.read',
  requiredAuthority: 'account_automation', executionPlacement: id === SAVED_HEALTH_ALERT_TEST_ACTION_ID ? 'machine'
    : id === WEBHOOK_NOTIFICATION_TEST_ACTION_ID || isAccountNotificationConfigurationActionId(id) ? 'account' : 'client', placements: [],
  // Its controller reviews and sends it; the App has neither the saved destination nor the sender.
  ...(id === SAVED_HEALTH_ALERT_TEST_ACTION_ID ? { originalExecution: { daemonIngressSurfaces: ['ui' as const] } } : {}),
  ...(isAccountNotificationConfigurationActionId(id) ? { requesterAccountContentDemandForInput: () => true } : {}),
  bindings: { mcpToolName: id.replace(/[.]/g, '_').replace('signingSecret', 'signing_secret'),
    voiceClientToolName: id.replace(/[.]/g, '_').replace('signingSecret', 'signing_secret') },
  cli: { acceptsServerId: true, commands: [{ path: id.split('.').map(segment =>
    segment.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)), visibility: 'canonical' }] },
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
  toolExposure: { agent: 'discoverable_only', mcp: 'discoverable_only' },
  inputSchema: NotificationConfigurationActionInputSchemas[id], outputSchema: NotificationConfigurationActionOutputSchemas[id],
  inputHints: { description: notificationActionCopy[id][1], fields: [
    ...(id === SAVED_HEALTH_ALERT_TEST_ACTION_ID ? [
      { path: 'machineId', title: 'Controller Machine', widget: 'text' as const, required: true },
      { path: 'sourceInstanceId', title: 'Saved health source', widget: 'text' as const, required: true },
      { path: 'channelId', title: 'Saved notification channel', widget: 'text' as const, required: true },
      { path: 'channelIndex', title: 'Saved destination index (from zero)', widget: 'number' as const, required: true },
      { path: 'expectedSourceRevision', title: 'Saved source revision', widget: 'text' as const, required: true },
    ] : []),
    ...(!id.startsWith('notifications.webhooks.') || id === 'notifications.webhooks.list' || id === 'notifications.webhooks.add' ? [] : [
      { path: 'channelId', title: 'Webhook id', widget: 'text' as const, required: true },
    ]),
    ...(id === 'notifications.webhooks.add' ? [{ path: 'url', title: 'Webhook URL', widget: 'text' as const, required: true }] : []),
    ...(id === 'notifications.webhooks.update' ? [{ path: 'patch', title: 'Webhook configuration', widget: 'json' as const, required: true }] : []),
    ...(id === ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush ? [{ path: 'patch', title: 'Account push preferences', widget: 'json' as const, required: true }] : []),
    ...(id === 'notifications.push.tokens.remove' || id === 'notifications.push.test' ? [{ path: 'tokenId', title: 'Push registration id', widget: 'text' as const, required: true }] : []),
    ...(id === 'notifications.webhooks.signingSecret.set' ? [{ path: 'secret', title: 'Signing secret', widget: 'secret' as const, required: true }] : []),
  ] },
  ...(id === 'notifications.webhooks.signingSecret.set' ? {
    projectObservationInput: redactObservationInputPaths('secret'), approvalInputCustody: 'live_only' as const,
  } : {}),
  // People a Session is shared with read its transcript: a webhook's address, also inside an older id, isn't theirs.
  ...(id === 'notifications.webhooks.list' ? { projectObservationOutput: (value: unknown) => {
    const result = NotificationConfigurationActionOutputSchemas['notifications.webhooks.list'].safeParse(value);
    return result.success ? { items: result.data.items.map(({ url: _url, channelId: _channelId, ...row }) => row) } : {};
  } } : {}),
  ...(id === 'notifications.push.tokens.list' ? { projectObservationOutput: (value: unknown) => {
    const result = NotificationConfigurationActionOutputSchemas['notifications.push.tokens.list'].safeParse(value);
    return result.success ? { tokens: result.data.tokens.map(row => ({ ...row,
      clientServerUrl: row.clientServerUrl === null ? null : '[redacted]' })) } : {};
  } } : {}),
}));
}

export const NOTIFICATION_CONFIGURATION_ACTION_SPECS: ReturnType<typeof createNotificationConfigurationActionSpecs> = lazyActionSpecArray(createNotificationConfigurationActionSpecs);
