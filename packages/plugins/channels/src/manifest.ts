import type {
  DefinedPlugin,
  DefinedPluginActionContracts,
  JsonValue,
  PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { DefinedContributionPointProtocolMap } from '@happier-dev/plugin-sdk/contributions';
import { DISCUSSION_REPLY_DESTINATION_ACTION_ID_V1, DiscussionReplyDestinationInputV1Schema,
  DiscussionReplyDestinationResultV1Schema, NOTIFICATION_DESTINATION_INPUT_TYPE_V1,
  NotificationDestinationSelectionV1Schema } from '@happier-dev/channels-protocol/v1';
import { readConversationDiscussionReplyDestinationForInvocation } from './discussionReplyDestination.js';
import type { ActionHandler, InputPredicate, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import {
  MAX_PLUGIN_TRANSCRIPT_ACTIVITY_RESOURCE_BYTES_V1,
  PLUGIN_TRANSCRIPT_ACTIVITY_CONTENT_TYPE_V1,
  type PluginDynamicResourceRuntime,
} from '@happier-dev/plugin-sdk/resources';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import {
  COMPOSER_CONTROL_STATE_CONTENT_TYPE_V1,
  MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1,
  PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
} from '@happier-dev/plugin-sdk/ui';
import {
  CHANNELS_PLUGIN_ID,
  CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1,
  CHANNEL_INGRESS_SUPERVISOR_ID_V1,
  READ_CHANNEL_ANSWER_ROUTE_ACTION_ID,
  ReadChannelAnswerRouteInputV1Schema,
  ReadChannelAnswerRouteResultV1Schema,
  SEND_CHANNEL_ANSWER_ACTION_ID,
  SendChannelAnswerInputV1Schema,
  SendChannelAnswerResultV1Schema,
  CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1,
  ConversationProviderConnectionsInvalidatedV1JsonSchema,
  CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1,
  CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  ConversationProviderConnectionReadInputV1Schema,
  ConversationProviderConnectionReadResultV1Schema,
  ConversationProviderConnectionsListInputV1Schema,
  ConversationProviderConnectionsListResultV1Schema,
  ConversationProviderObservationIngestInputV1Schema,
  SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1,
  SESSION_PULL_REQUEST_LINKS_ACTION_ID_V1,
  SESSION_PULL_REQUEST_NATIVE_RELATIONS_ACTION_ID_V1,
  SESSION_PULL_REQUEST_RELATION_WRITE_ACTION_ID_V1,
  SessionPullRequestBindingInputV1Schema,
  SessionPullRequestBindingResultV1Schema,
  SessionPullRequestLinksInputV1Schema,
  SessionPullRequestLinksResultV1Schema,
  SessionPullRequestRelationsInputV1Schema,
  SessionPullRequestRelationWriteInputV1Schema,
  SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1,
  SessionPullRequestWatchInputV1Schema,
  SessionPullRequestWatchResultV1Schema,
} from '@happier-dev/channels-protocol/v1';

import { deliverConversationAutomationResultForInvocation } from './automationResultDelivery.js';
import { startConversationForInvocation } from './conversationStart.js';
import { prepareSessionAnswerForInvocation, prepareSessionAnswerRouteReadForInvocation, readSessionAnswerRouteForInvocation, sendSessionAnswerForInvocation } from './sessionAnswer.js';
import { listConversationConnectionsForInvocation, listConversationBindingsForInvocation,
  readConversationIngressAttentionForInvocation, readConversationDeliveryAttentionForInvocation,
  readConversationDeliveryForInvocation, listConversationBindingAutomationTargetsForInvocation } from './readActions.js';
import { BINDINGS_RESOURCE_RUNTIME } from './bindingsResource.js';
import { createIngressSupervisor } from './checkpointedPollSupervisor.js';
import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_DELIVERIES_COLLECTION_ID,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_COLLECTION_ID,
} from './collections.js';
import { CONNECTIONS_RESOURCE_RUNTIME } from './connectionsResource.js';
import { CONVERSATION_BINDING_BATCH_READ_ACTION_ID } from './actionIds.js';
import { CONVERSATION_BINDING_BATCH_READ_INPUT_JSON_SCHEMA } from './bindingBatchReadContract.js';
import {
  dismissConversationStreamNoticeForInvocation,
  createConversationProviderObservationIngestHandler,
  retryConversationIngressForInvocation,
} from './ingress.js';
import {
  dismissConversationSessionProjectionNoticeForInvocation,
  createConversationBindingForInvocation,
  createConversationConnectionForInvocation,
  manageSessionPullRequestBindingForInvocation,
  observeSessionPullRequestBindingAction,
  createConversationPairingManagementHandlers,
  createConversationPairingManagerForActivation,
  deleteConversationBindingForInvocation,
  deleteConversationConnectionForInvocation,
  prepareConversationConnectionForInvocation,
  remediateConversationConnectionSetupForInvocation,
  readConversationBindingForInvocation,
  readConversationBindingsBatchForInvocation,
  reportConversationTransportFactForInvocation,
  resolveConversationBindingForInvocation,
  resolveConversationDeliveryForInvocation,
  retestConversationConnectionForInvocation,
  retryConversationConnectionPollForInvocation,
  setConversationBindingEnabledForInvocation,
  transferConversationConnectionForInvocation,
  updateConversationBindingForInvocation,
  updateConversationConnectionForInvocation,
} from './management.js';
import {
  readConversationPermissionMediationSourceCurrentnessForInvocation,
} from './outwardDelivery.js';
import { createConversationOutwardDeliverySupervisor } from './outwardDeliverySupervisor.js';
import { createConversationPairingResourceRuntime } from './pairingResource.js';
import {
  listConversationProviderConnectionsForInvocation,
  readConversationProviderConnectionForInvocation,
} from './reconciliation.js';
import {
  CHANNELS_TRANSCRIPT_ACTIVITIES_RESOURCE_ID,
  TRANSCRIPT_ACTIVITIES_RESOURCE_RUNTIME,
} from './transcriptActivitiesResource.js';
import {
  SESSION_CONVERSATIONS_ATTENTION_CONTROL_STATE_RESOURCE_RUNTIME,
  SESSION_CONVERSATIONS_ATTENTION_COUNT_RESOURCE_RUNTIME,
  SESSION_CONVERSATIONS_CONTROL_STATE_RESOURCE_RUNTIME,
  SESSION_CONVERSATIONS_RESOURCE_RUNTIME,
} from './sessionConversationsResource.js';
import {
  CHANNELS_SESSION_INFO_RESOURCE_ID,
  CHANNELS_SESSION_INFO_RESOURCE_MAX_BYTES,
  SESSION_INFO_RESOURCE_RUNTIME,
} from './sessionInfoResource.js';
import {
  CHANNELS_SESSION_COMPOSER_ATTENTION_CONTROL_ID,
  CHANNELS_SESSION_COMPOSER_ATTENTION_STATE_RESOURCE_ID,
  CHANNELS_SESSION_COMPOSER_CONTROL_ID,
  CHANNELS_SESSION_COMPOSER_STATE_RESOURCE_ID,
  CHANNELS_SESSION_CONVERSATIONS_HEADER_ACTION_ID,
  CHANNELS_SESSION_CONVERSATIONS_ATTENTION_COUNT_RESOURCE_ID,
  CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID,
  CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
  CHANNELS_SESSION_CONVERSATIONS_WIDGET_ID,
  CHANNELS_SETTINGS_PAGE_ID,
  CHANNELS_GLANCE_BUNDLE_ID,
  CHANNELS_GLANCE_RENDERER_ID,
  CHANNELS_HOME_WIDGET_ID,
  CHANNELS_PAGE_VIEW_ID,
} from './sessionSurfaceIds.js';
import { CHANNELS_UI_TRANSLATION_BUNDLES, CHANNELS_UI_TRANSLATION_RESOURCES } from './ui/translations.js';
import { manageSessionPullRequestWatchForInvocation, observeSessionPullRequestWatchAction,
  SESSION_PULL_REQUEST_WATCH_ACCOUNT_EXECUTION_V1 } from './sessionPullRequestWatch.js';
import { observeSessionPullRequestLinks, readSessionPullRequestLinksForInvocation } from './sessionPullRequestBindings.js';
import { SESSION_PULL_REQUEST_RELATIONS_ACTION_ID_V1, SESSION_PULL_REQUEST_RELATIONS_ACCOUNT_EXECUTION_V1,
  observeSessionPullRequestRelationsAction, readSessionPullRequestRelationsForInvocation } from './sessionPullRequestRelations.js';
import { writeSessionPullRequestRelationForInvocation } from './sessionPullRequestRelationWrite.js';
import { SESSION_PULL_REQUEST_NOTIFICATION_CATEGORY_ID } from './sessionPullRequestNotifications.js';
import { SESSION_PULL_REQUEST_WATCH_SETTINGS_CONTRIBUTION_ID, SESSION_PULL_REQUEST_WATCH_SETTINGS_DECLARATION } from './sessionPullRequestWatchPolicy.js';
import { CHANNEL_FILE_ATTACHMENT } from './channelAttachment.js';
import { CHANNEL_FILE_ATTACHMENT_RUNTIME } from './channelAttachmentRuntime.js';
import { INBOUND_CONVERSATION_NOTIFICATION_CATEGORY_ID } from './inboundConversationNotice.js';
import {
  CHANNELS_PROVIDER_POINT_ID,
  PLUGIN_TARGETED_CONTRIBUTION_POINT_DEFINITIONS,
} from './targetedContributions.js';

export { CHANNELS_PROVIDER_POINT_ID } from './targetedContributions.js';

/**
 * The person's press on the page answers for what they set there. It asks again only when more people may speak to the
 * Agent. A predicate sees the Action's input, never the saved row, so the page sends these fields only when they changed.
 */
const CHANNELS_BINDING_SPEAKERS_MAY_WIDEN_INPUT: InputPredicate = {
  op: 'or',
  any: [
    { op: 'truthy', path: 'audienceSelection' },
    { op: 'eq', path: 'allowBotSenders', value: true },
    {
      op: 'and',
      all: [
        { op: 'truthy', path: 'inputMode' },
        { op: 'not', predicate: { op: 'eq', path: 'inputMode', value: 'directMentionsOnly' } },
      ],
    },
  ],
};

export { CHANNELS_PLUGIN_ID };
export const CHANNELS_NATIVE_BUNDLE_ID = 'channels-app-native';
export const CHANNELS_RENDERER_ID = 'channels-renderer';

/**
 * The Session-facing destinations. All three entry points — the Session-header
 * catalog entry and both Composer chips — open this ONE generic
 * `rightSidebarTab`/`session` destination, so Channels never adds a second
 * Session navigation owner.
 */
export {
  CHANNELS_SETTINGS_PAGE_ID,
  CHANNELS_SESSION_COMPOSER_ATTENTION_CONTROL_ID,
  CHANNELS_SESSION_COMPOSER_ATTENTION_STATE_RESOURCE_ID,
  CHANNELS_SESSION_COMPOSER_CONTROL_ID,
  CHANNELS_SESSION_COMPOSER_STATE_RESOURCE_ID,
  CHANNELS_SESSION_CONVERSATIONS_HEADER_ACTION_ID,
  CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID,
  CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
  CHANNELS_SESSION_CONVERSATIONS_WIDGET_ID,
} from './sessionSurfaceIds.js';

/**
 * The sole provider discovery authority for Channels runtime work. The host
 * supplies its immutable admitted snapshot; Channels selects only within it.
 */
/**
 * The host catalogs own routing and availability. Channels supplies the
 * shared native renderer for conversations, Session tabs, and bot settings.
 */
export const CHANNELS_UI = {
  views: [{
    id: CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
    container: 'rightSidebarTab' as const,
    target: { kind: 'session' as const },
    // The same artifact serves Settings and the Session destination; the
    // host-stamped mount context is what distinguishes them.
    renderer: CHANNELS_RENDERER_ID,
    title: {
      key: 'plugins.channels.session.title',
      fallback: 'External conversations',
    },
    icon: 'send' as const,
    countResourceId: CHANNELS_SESSION_CONVERSATIONS_ATTENTION_COUNT_RESOURCE_ID,
  }, {
    // The Board/Companion host owns placement and geometry. Channels reuses
    // the same read-only Session projection and renderer as its destination;
    // this declaration adds no widget-specific data or execution path.
    id: CHANNELS_SESSION_CONVERSATIONS_WIDGET_ID,
    container: 'widget' as const,
    sizeDeclaration: { sizes: ['small' as const, 'medium' as const, 'wide' as const, 'full' as const, 'tall' as const, 'large' as const], defaultSize: 'medium' as const },
    target: { kind: 'session' as const },
    resources: [
      { pluginId: CHANNELS_PLUGIN_ID, localId: CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID },
      { pluginId: CHANNELS_PLUGIN_ID, localId: 'connections-v1' },
    ],
    inputs: { fields: [{ path: 'session', title: 'Session', widget: 'select' as const, required: true, optionsSourceId: 'sessions' }] },
    inputSchema: {
      type: 'object' as const,
      properties: { session: {
        type: 'object' as const,
        properties: { serverId: { type: 'string' as const, minLength: 1 }, sessionId: { type: 'string' as const, minLength: 1 } },
        required: ['serverId', 'sessionId'], additionalProperties: false,
      } },
      required: ['session'], additionalProperties: false,
    },
    sessionInputPath: 'session',
    renderer: CHANNELS_RENDERER_ID,
    title: {
      key: 'plugins.channels.session.title',
      fallback: 'External conversations',
    },
    description: { key: 'plugins.channels.session.description', fallback: 'Chats outside Happier that are linked to the session you choose.' },
    icon: 'send' as const,
  }, {
    // The existing rail placement puts Channels in expanded More by default
    // (owner ruling 2026-11-19). The open binding id is the page location,
    // and the column lists the linked conversations beside it.
    id: CHANNELS_PAGE_VIEW_ID,
    container: 'appPage' as const,
    target: { kind: 'app' as const },
    renderer: CHANNELS_RENDERER_ID,
    title: { key: 'plugins.channels.page.title', fallback: 'Channels' },
    icon: 'send' as const,
    placement: { kind: 'rail' as const },
    column: { renderer: CHANNELS_GLANCE_RENDERER_ID },
  }, {
    // Channels is bundled, so a Home card shown by default would sit empty for
    // everyone who never connects a bot: it is offered in Customize instead.
    id: CHANNELS_HOME_WIDGET_ID,
    container: 'widget' as const,
    sizeDeclaration: { sizes: ['small' as const, 'medium' as const], defaultSize: 'medium' as const },
    target: { kind: 'app' as const },
    resources: [
      { pluginId: CHANNELS_PLUGIN_ID, localId: 'bindings-v1' },
      { pluginId: CHANNELS_PLUGIN_ID, localId: 'connections-v1' },
    ],
    renderer: CHANNELS_GLANCE_RENDERER_ID,
    title: { key: 'plugins.channels.widget.title', fallback: 'Channels' },
    description: { key: 'plugins.channels.widget.description', fallback: 'Your linked chats, and whether your bots are connected.' },
    icon: 'send' as const,
    home: { default: 'available' as const },
  }],
  renderers: [{
    id: CHANNELS_RENDERER_ID,
    kind: 'reactNative' as const,
    artifact: CHANNELS_NATIVE_BUNDLE_ID,
    // Resources and Actions are opportunistic daemon capabilities. This
    // Account-Collection renderer remains useful cold offline through the
    // admitted direct Data client, so declaring either as a mount requirement
    // would make the manifest contradict its real supported lifecycle.
    requiredHostMethods: [],
  }, {
    // The column and the Home widget only read rows and navigate to the page.
    id: CHANNELS_GLANCE_RENDERER_ID,
    kind: 'reactNative' as const,
    artifact: CHANNELS_GLANCE_BUNDLE_ID,
    requiredHostMethods: ['openSurface' as const],
  }],
  // Settings → Channels retains its bot setup entry (owner Q2, reaffirmed 2026-11-19).
  settingsPages: [{
    id: CHANNELS_SETTINGS_PAGE_ID,
    group: { kind: 'host' as const, id: 'sessionsBehavior' as const },
    title: { key: 'plugins.channels.page.title', fallback: 'Channels' },
    subtitle: {
      key: 'plugins.channels.settings.connections.subtitle',
      fallback: 'Account policy for external conversation integrations.',
    },
    keywords: ['conversation', 'channels', 'connections'],
    icon: 'send' as const,
    defaultRank: 20,
    renderer: CHANNELS_RENDERER_ID,
  }],
  translations: CHANNELS_UI_TRANSLATION_BUNDLES,
};

/**
 * Per-generation Channels runtime state.
 *
 * Declarations are static, so every registration that needs activation-scoped
 * state — the pairing manager and the two persisted-work supervisors — is
 * declared as a static delegate and dereferences the generation `setup`
 * established. Closing over the state directly would make one process-wide
 * pairing manager serve every activation.
 */
type ChannelsPluginActivationRuntime = Readonly<{
  pairing: ReturnType<typeof createConversationPairingManagerForActivation>;
  pairingHandlers: ReturnType<typeof createConversationPairingManagementHandlers>;
  pairingResource: PluginDynamicResourceRuntime;
  ingestProviderObservation: ReturnType<typeof createConversationProviderObservationIngestHandler>;
  ingressSupervisor: ReturnType<typeof createIngressSupervisor>;
  outwardDeliverySupervisor: ReturnType<typeof createConversationOutwardDeliverySupervisor>;
  dispose: () => Promise<void>;
}>;

/**
 * The Channels core owns durable Account state and the strict caller-filtered
 * provider reconciliation Actions. Its management Resource projects only
 * safe local Account facts; provider list/read remain the reconciliation
 * authority and do not consume this Resource.
 *
 * `definePlugin` is the one author path: it projects the cold manifest, the
 * generated activation, the target-owned provider contribution point reference
 * and the executable Collection-migration half from these same declarations.
 * No Channels contribution is declared from a second manifest and no Channels
 * registration is written by hand.
 */
/** Named schema references retain exact Action payloads in portable declarations. */
const sessionPullRequestRelationsRead = {
  title: { key: 'plugins.channels.actions.session-pull-request-relations-v1', fallback: 'Read session pull request relationships' },
  description: 'Reads retained pull request links for an entry or an admitted Session set.',
  inputSchema: SessionPullRequestRelationsInputV1Schema,
  resultSchema: SessionPullRequestBindingResultV1Schema,
  dangerLevel: 'safe',
  readOnly: true,
  returnsContent: 'none',
  sessionTarget: { field: 'sessionIds.*', cardinality: 'many' },
  hostAccess: ['account-storage'],
  run: readSessionPullRequestRelationsForInvocation,
  observeRead: observeSessionPullRequestRelationsAction,
} as const;

type ChannelsActionSchemas = {
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionList;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingList]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingList;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressAttention]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.ingressAttention;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryAttention]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.deliveryAttention;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryRead]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.deliveryRead;
  readonly [READ_CHANNEL_ANSWER_ROUTE_ACTION_ID]: { readonly title: string; readonly inputSchema: typeof ReadChannelAnswerRouteInputV1Schema; readonly resultSchema: typeof ReadChannelAnswerRouteResultV1Schema; };
  readonly [SEND_CHANNEL_ANSWER_ACTION_ID]: { readonly title: string; readonly inputSchema: typeof SendChannelAnswerInputV1Schema; readonly resultSchema: typeof SendChannelAnswerResultV1Schema; };
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.conversationStart]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.conversationStart;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingRead]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingRead;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCreate]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingCreate;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingFinalize]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingFinalize;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCancel]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingCancel;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionCreate;
  readonly [DISCUSSION_REPLY_DESTINATION_ACTION_ID_V1]: { readonly title: string; readonly inputSchema: typeof DiscussionReplyDestinationInputV1Schema; readonly resultSchema: typeof DiscussionReplyDestinationResultV1Schema; };
  readonly [SESSION_PULL_REQUEST_RELATIONS_ACTION_ID_V1]: typeof sessionPullRequestRelationsRead;
  readonly [SESSION_PULL_REQUEST_RELATION_WRITE_ACTION_ID_V1]: { readonly title: string; readonly inputSchema: typeof SessionPullRequestRelationWriteInputV1Schema; readonly resultSchema: typeof SessionPullRequestBindingResultV1Schema; };
  readonly [SESSION_PULL_REQUEST_NATIVE_RELATIONS_ACTION_ID_V1]: typeof sessionPullRequestRelationsRead;
  readonly [SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1]: { readonly title: string; readonly inputSchema: typeof SessionPullRequestBindingInputV1Schema; readonly resultSchema: typeof SessionPullRequestBindingResultV1Schema; };
  readonly [SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1]: { readonly title: string; readonly inputSchema: typeof SessionPullRequestWatchInputV1Schema; readonly resultSchema: typeof SessionPullRequestWatchResultV1Schema; };
  readonly [SESSION_PULL_REQUEST_LINKS_ACTION_ID_V1]: { readonly title: string; readonly inputSchema: typeof SessionPullRequestLinksInputV1Schema; readonly resultSchema: typeof SessionPullRequestLinksResultV1Schema; };
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionTransfer]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionTransfer;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPrepare;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionSetupRemediate]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionSetupRemediate;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionRetest]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionRetest;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionUpdate]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionUpdate;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionDelete;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.streamNoticeDismiss]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.streamNoticeDismiss;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPollRetry;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingRead]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingRead;
  readonly [CONVERSATION_BINDING_BATCH_READ_ACTION_ID]: { readonly inputSchema: typeof CONVERSATION_BINDING_BATCH_READ_INPUT_JSON_SCHEMA };
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingResolve;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingAutomationTargetsList]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingAutomationTargetsList;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingCreate;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingUpdate;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingSetEnabled]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingSetEnabled;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingDelete]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingDelete;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.sessionProjectionNoticeDismiss]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.sessionProjectionNoticeDismiss;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.ingressRetry;
  readonly [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryResolve]: typeof CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.deliveryResolve;
  readonly [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest]: { readonly title: string; readonly inputSchema: typeof ConversationProviderObservationIngestInputV1Schema; readonly resultSchema: undefined; };
  readonly [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList]: { readonly title: string; readonly inputSchema: typeof ConversationProviderConnectionsListInputV1Schema; readonly resultSchema: typeof ConversationProviderConnectionsListResultV1Schema; };
  readonly [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead]: { readonly title: string; readonly inputSchema: typeof ConversationProviderConnectionReadInputV1Schema; readonly resultSchema: typeof ConversationProviderConnectionReadResultV1Schema; };
  readonly [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.permissionMediationSourceCurrentness]: typeof CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1.permissionMediationSourceCurrentness;
  readonly [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport]: typeof CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1.transportFactReport;
  readonly [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.automationResultDeliver]: typeof CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1.automationResultDeliver;
};

type ChannelsActionDeclarations = {
  readonly [TLocalId in keyof ChannelsActionSchemas]: Omit<ChannelsActionSchemas[TLocalId], 'title'> & { readonly title: PluginActionDefinition['title'] };
};

type ChannelsPlugin = DefinedPlugin<
  typeof CHANNELS_PLUGIN_ID,
  DefinedPluginActionContracts<typeof CHANNELS_PLUGIN_ID, ChannelsActionDeclarations>,
  DefinedContributionPointProtocolMap<typeof PLUGIN_TARGETED_CONTRIBUTION_POINT_DEFINITIONS>
>;

function createChannelsPlugin(): ChannelsPlugin {
  let activeChannelsPluginRuntime: ChannelsPluginActivationRuntime | null = null;

  function requireActiveChannelsPluginRuntime(): ChannelsPluginActivationRuntime {
    if (activeChannelsPluginRuntime === null) {
      throw new Error('Channels plugin runtime is unavailable outside an active plugin generation');
    }
    return activeChannelsPluginRuntime;
  }

  async function createConversationPairingForInvocation(input: JsonValue, context: PluginInvocationContext) {
    return await requireActiveChannelsPluginRuntime().pairingHandlers.create(input, context);
  }

  async function readConversationPairingForInvocation(input: JsonValue, context: PluginInvocationContext) {
    return await requireActiveChannelsPluginRuntime().pairingHandlers.read(input, context);
  }

  async function finalizeConversationPairingForInvocation(input: JsonValue, context: PluginInvocationContext) {
    return await requireActiveChannelsPluginRuntime().pairingHandlers.finalize(input, context);
  }

  async function cancelConversationPairingForInvocation(input: JsonValue, context: PluginInvocationContext) {
    return await requireActiveChannelsPluginRuntime().pairingHandlers.cancel(input, context);
  }

  const ingestConversationProviderObservationForInvocation: ActionHandler<
    ReturnType<typeof ConversationProviderObservationIngestInputV1Schema.parse>,
    void
  > = async (input, context) => {
    await requireActiveChannelsPluginRuntime().ingestProviderObservation(input, context);
  };

  const PAIRING_RESOURCE_RUNTIME: PluginDynamicResourceRuntime = Object.freeze({
    read: async (options) => await requireActiveChannelsPluginRuntime().pairingResource.read(options),
    observe: (invalidate, options) => (
      requireActiveChannelsPluginRuntime().pairingResource.observe(invalidate, options)
    ),
  });

  async function runConversationIngressSupervisor(context: BackgroundServiceContext): Promise<void> {
    if (context.signal.aborted) return;
    await requireActiveChannelsPluginRuntime().ingressSupervisor.run(context);
  }

  async function runConversationOutwardDeliverySupervisor(context: BackgroundServiceContext): Promise<void> {
    if (context.signal.aborted) return;
    await requireActiveChannelsPluginRuntime().outwardDeliverySupervisor.run(context);
  }

  function setupChannelsPluginGeneration(): () => Promise<void> {
    // Each activation takes the generation, exactly as the hand-written spine
    // did when it built a fresh pairing manager and supervisor pair per call.
    const pairing = createConversationPairingManagerForActivation();
    const ingressSupervisor = createIngressSupervisor({ pairing });
    const outwardDeliverySupervisor = createConversationOutwardDeliverySupervisor();
    const runtime: ChannelsPluginActivationRuntime = Object.freeze({
      pairing,
      pairingHandlers: createConversationPairingManagementHandlers(pairing),
      pairingResource: createConversationPairingResourceRuntime(pairing),
      ingestProviderObservation: createConversationProviderObservationIngestHandler(pairing),
      ingressSupervisor,
      outwardDeliverySupervisor,
      dispose: async () => {
        await outwardDeliverySupervisor.dispose();
        await ingressSupervisor.dispose();
        pairing.dispose();
      },
    });
    activeChannelsPluginRuntime = runtime;
    return async () => {
      if (activeChannelsPluginRuntime === runtime) activeChannelsPluginRuntime = null;
      await runtime.dispose();
    };
  }

  const plugin = definePlugin({
    id: CHANNELS_PLUGIN_ID,
    version: '0.0.0',
    displayName: { key: 'plugins.channels.title', fallback: 'Channels' },
    description: { key: 'plugin.channels.description', fallback: 'Connects external conversations to Happier sessions and workflows.' },
    notifications: {
      // `external-conversations` is the existing published Session-info section.
      [INBOUND_CONVERSATION_NOTIFICATION_CATEGORY_ID]: { kind: 'activity', title: { key: 'plugins.channels.text.externalConversations', fallback: 'External conversations' }, eventIds: [] },
      [SESSION_PULL_REQUEST_NOTIFICATION_CATEGORY_ID]: { kind: 'activity', title: { key: 'plugins.channels.text.pullRequestUpdates', fallback: 'Pull request updates' }, eventIds: [] },
    },
    brand: { iconResourceId: 'brand-icon', monochrome: true },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [], configuration: { accountCollections: [
      { pluginId: CHANNELS_PLUGIN_ID, collectionId: CHANNEL_STATE_COLLECTION_ID },
      { pluginId: CHANNELS_PLUGIN_ID, collectionId: CHANNEL_DELIVERIES_COLLECTION_ID },
    ] } },
    hostAccess: {
      required: [{
        id: 'account-storage',
        capability: 'storage.account',
        reason: 'Read current Channel connection and binding state.',
        scope: { enabled: true },
      }, {
        id: CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1,
        capability: 'sessions',
        reason: 'Observe bound Session transcript and Permission changes for Channel delivery, and place inbound attachments in bound Sessions.',
        scope: { access: ['read', 'write'] },
      }],
      optional: [],
    },
    accountCollections: {
      [CHANNEL_STATE_COLLECTION_ID]: CHANNEL_STATE_COLLECTION,
      [CHANNEL_DELIVERIES_COLLECTION_ID]: CHANNEL_DELIVERIES_COLLECTION,
    },
    settings: { [SESSION_PULL_REQUEST_WATCH_SETTINGS_CONTRIBUTION_ID]: SESSION_PULL_REQUEST_WATCH_SETTINGS_DECLARATION },
    events: {
      [CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1]: {
        declaration: {
          kind: 'event',
          title: { key: 'plugins.channels.text.channelConnectionsChanged', fallback: 'Channel connections changed' },
          description: { key: 'plugins.channels.text.contentFreeHintToRereadTheAuthoritative', fallback: 'Content-free hint to reread the authoritative provider connection census.' },
          payloadSchema: ConversationProviderConnectionsInvalidatedV1JsonSchema,
        },
      },
    },
    contributionPoints: PLUGIN_TARGETED_CONTRIBUTION_POINT_DEFINITIONS,
    inputTypes: {
      [NOTIFICATION_DESTINATION_INPUT_TYPE_V1.localId]: {
        title: { key: 'plugins.channels.text.alertDestination', fallback: 'Alert destination' }, semantic: 'notificationDestination',
        valueSchema: NotificationDestinationSelectionV1Schema.jsonSchema,
        picker: CHANNELS_RENDERER_ID,
      },
    },
    resources: {
      ...CHANNELS_UI_TRANSLATION_RESOURCES,
      'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
      'connections-v1': {
        source: 'dynamic',
        kind: 'config',
        scope: 'global',
        contentType: 'application/json',
        hostAccess: ['account-storage'],
        runtime: CONNECTIONS_RESOURCE_RUNTIME,
      },
      'bindings-v1': {
        source: 'dynamic',
        kind: 'config',
        scope: 'global',
        contentType: 'application/json',
        hostAccess: ['account-storage'],
        runtime: BINDINGS_RESOURCE_RUNTIME,
      },
      'pairing-v1': {
        source: 'dynamic',
        kind: 'config',
        scope: 'global',
        contentType: 'application/json',
        hostAccess: ['account-storage'],
        runtime: PAIRING_RESOURCE_RUNTIME,
      },
      [CHANNELS_TRANSCRIPT_ACTIVITIES_RESOURCE_ID]: {
        source: 'dynamic',
        kind: 'config',
        scope: 'session',
        contentType: PLUGIN_TRANSCRIPT_ACTIVITY_CONTENT_TYPE_V1,
        maxBytes: MAX_PLUGIN_TRANSCRIPT_ACTIVITY_RESOURCE_BYTES_V1,
        hostAccess: ['account-storage'],
        runtime: TRANSCRIPT_ACTIVITIES_RESOURCE_RUNTIME,
      },
      [CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID]: {
        source: 'dynamic',
        kind: 'config',
        scope: 'session',
        contentType: 'application/json',
        hostAccess: ['account-storage'],
        runtime: SESSION_CONVERSATIONS_RESOURCE_RUNTIME,
      },
      [CHANNELS_SESSION_INFO_RESOURCE_ID]: {
        source: 'dynamic',
        kind: 'config',
        scope: 'session',
        contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
        maxBytes: CHANNELS_SESSION_INFO_RESOURCE_MAX_BYTES,
        hostAccess: ['account-storage'],
        runtime: SESSION_INFO_RESOURCE_RUNTIME,
      },
      [CHANNELS_SESSION_COMPOSER_STATE_RESOURCE_ID]: {
        source: 'dynamic',
        kind: 'config',
        scope: 'session',
        contentType: COMPOSER_CONTROL_STATE_CONTENT_TYPE_V1,
        maxBytes: MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1,
        hostAccess: ['account-storage'],
        runtime: SESSION_CONVERSATIONS_CONTROL_STATE_RESOURCE_RUNTIME,
      },
      [CHANNELS_SESSION_COMPOSER_ATTENTION_STATE_RESOURCE_ID]: {
        source: 'dynamic',
        kind: 'config',
        scope: 'session',
        contentType: COMPOSER_CONTROL_STATE_CONTENT_TYPE_V1,
        maxBytes: MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1,
        hostAccess: ['account-storage'],
        runtime: SESSION_CONVERSATIONS_ATTENTION_CONTROL_STATE_RESOURCE_RUNTIME,
      },
      [CHANNELS_SESSION_CONVERSATIONS_ATTENTION_COUNT_RESOURCE_ID]: {
        source: 'dynamic',
        kind: 'config',
        scope: 'session',
        contentType: 'application/json',
        hostAccess: ['account-storage'],
        runtime: SESSION_CONVERSATIONS_ATTENTION_COUNT_RESOURCE_RUNTIME,
      },
    },
    sessionHeaderActions: {
      [CHANNELS_SESSION_CONVERSATIONS_HEADER_ACTION_ID]: {
        title: {
          key: 'plugins.channels.session.title',
          fallback: 'External conversations',
        },
        icon: 'send',
        command: {
          kind: 'openSurface',
          destination: CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
        },
      },
    },
    composer: {
      attachments: { 'channel-file': { ...CHANNEL_FILE_ATTACHMENT, runtime: CHANNEL_FILE_ATTACHMENT_RUNTIME } },
      controls: {
        [CHANNELS_SESSION_COMPOSER_CONTROL_ID]: {
          label: {
            key: 'plugins.channels.session.composerChip',
            fallback: 'External conversations',
          },
          icon: 'send',
          // Only a Session Composer can carry a Session binding. An absent
          // `scopes` would be the widest policy, offering the chip on the
          // new-Session and Automation-authoring drafts it cannot describe.
          scopes: ['session'],
          state: { resource: CHANNELS_SESSION_COMPOSER_STATE_RESOURCE_ID },
          interaction: {
            kind: 'destination',
            destination: CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
          },
        },
        [CHANNELS_SESSION_COMPOSER_ATTENTION_CONTROL_ID]: {
          label: {
            key: 'plugins.channels.session.composerChipAttention',
            fallback: 'External delivery needs attention',
          },
          icon: 'warning',
          scopes: ['session'],
          state: { resource: CHANNELS_SESSION_COMPOSER_ATTENTION_STATE_RESOURCE_ID },
          interaction: {
            kind: 'destination',
            destination: CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
          },
        },
      },
    },
    transcriptActivities: {
      'outward-delivery': {
        resourceId: CHANNELS_TRANSCRIPT_ACTIVITIES_RESOURCE_ID,
        actions: [],
      },
    },
    sessionInfoSections: {
      'external-conversations': {
        resourceId: CHANNELS_SESSION_INFO_RESOURCE_ID,
        order: 50,
        actions: [],
      },
    },
    ui: CHANNELS_UI,
    actions: {
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionList,
        title: { key: 'plugins.channels.actions.connection.list-v1', fallback: 'List conversation connections' }, description: 'Reads a page of safe Account connection status and current revisions.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'], hostAccess: ['account-storage'], run: listConversationConnectionsForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingList]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingList,
        title: { key: 'plugins.channels.actions.binding.list-v1', fallback: 'List linked conversations' }, description: 'Reads a page of bindings, including router children and current revisions.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'], hostAccess: ['account-storage'], run: listConversationBindingsForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressAttention]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.ingressAttention,
        title: { key: 'plugins.channels.actions.ingress.attention-v1', fallback: 'Show messages that weren’t passed on' }, description: 'Reads content-free ingress attention and retry revision witnesses.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'], hostAccess: ['account-storage'], run: readConversationIngressAttentionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryAttention]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.deliveryAttention,
        title: { key: 'plugins.channels.actions.delivery.attention-v1', fallback: 'Read conversation delivery attention' }, description: 'Reads a page of current delivery recovery facts for a connection.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'], hostAccess: ['account-storage'], run: readConversationDeliveryAttentionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryRead]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.deliveryRead,
        title: { key: 'plugins.channels.actions.delivery.read-v1', fallback: 'Read conversation delivery' }, description: 'Reads exact custody status and current recovery revision without message content.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'], hostAccess: ['account-storage'], run: readConversationDeliveryForInvocation,
      },
      [READ_CHANNEL_ANSWER_ROUTE_ACTION_ID]: {
        title: { key: 'plugins.channels.actions.readAnswerRoute', fallback: 'Read conversation answer route' },
        description: 'Reads the exact sending account and audience of an answer from the calling Session.',
        inputSchema: ReadChannelAnswerRouteInputV1Schema,
        resultSchema: ReadChannelAnswerRouteResultV1Schema,
        surfaces: ['agent'],
        placementBindings: ['primary'],
        dangerLevel: 'safe',
        readOnly: true,
        toolExposure: { agent: 'discoverable_only' },
        hostAccess: ['account-storage', 'bound-session'],
        prepareApproval: prepareSessionAnswerRouteReadForInvocation,
        run: readSessionAnswerRouteForInvocation,
      },
      [SEND_CHANNEL_ANSWER_ACTION_ID]: {
        title: { key: 'plugins.channels.text.sendConversationAnswer', fallback: 'Send conversation answer' },
        description: 'Sends an answer in a conversation linked to the calling Session. Use the accepted Session input localId to reply to a specific incoming message.',
        inputSchema: SendChannelAnswerInputV1Schema,
        resultSchema: SendChannelAnswerResultV1Schema,
        changesAccount: true,
        surfaces: ['agent'],
        placementBindings: ['primary'],
        dangerLevel: 'writesRemote',
        confirmation: {
          title: { key: 'plugins.channels.text.sendConversationAnswer', fallback: 'Send conversation answer' },
          confirmLabel: { key: 'plugins.channels.text.send', fallback: 'Send' },
          inputFields: [{ path: 'text', title: { key: 'plugins.channels.text.conversationAnswerText', fallback: 'Answer' }, editable: true }],
        },
        hostAccess: ['account-storage', 'bound-session'],
        prepareApproval: prepareSessionAnswerForInvocation,
        run: sendSessionAnswerForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.conversationStart]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.conversationStart,
        changesAccount: true,
        title: { key: 'plugins.channels.text.startConversation', fallback: 'Start conversation' },
        description: 'Starts an external thread for a configured audience and routes replies to the named Session.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'], dangerLevel: 'writesRemote',
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'plugins.channels.text.startThisConversationQuestion', fallback: 'Start this conversation?' }, body: { key: 'plugins.channels.text.thisSendsToTheConfiguredAudienceAnd', fallback: 'This sends to the configured audience and routes replies to the selected Session.' }, confirmLabel: { key: 'plugins.channels.text.send', fallback: 'Send' } },
        hostAccess: ['account-storage', CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1], run: startConversationForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingRead]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingRead,
        readsAccountContent: true,
        title: { key: 'plugins.channels.actions.connection.pairing-read-v1', fallback: 'See who sent a code' },
        description: 'Reads the exact live challenge and authenticated proposal within the current Account.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        dangerLevel: 'safe',
        hostAccess: ['account-storage'],
        run: readConversationPairingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCreate]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingCreate,
        changesAccount: true,
        title: { key: 'plugins.channels.text.createConversationPairingChallenge', fallback: 'Create a code to link a chat' },
        description: 'Creates a short-lived pairing challenge for a conversation connection.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.createConversationPairingChallengeQuestion', fallback: 'Create a code to link a chat?' },
          body: { key: 'plugins.channels.text.thisCreatesAShortLivedPairingChallenge', fallback: 'Whoever sends the code to the bot is shown to you before anything is linked.' },
          confirmLabel: { key: 'plugins.channels.text.createChallenge', fallback: 'Create code' },
        },
        hostAccess: ['account-storage'],
        run: createConversationPairingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingFinalize]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingFinalize,
        changesAccount: true,
        title: { key: 'plugins.channels.text.finalizeConversationPairing', fallback: 'Link the chat a code came from' },
        description: 'Saves an authenticated pairing proposal, enabling private DMs and leaving shared conversations paused.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        // The page's own confirm step (Create, Link conversation) is the person's approval
        // (OWNER-RULINGS 2026-10-30, one confirmation in place); every other caller still gets the declared default.
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.finalizeConversationPairingQuestion', fallback: 'Link this chat?' },
          body: { key: 'plugins.channels.text.thisEnablesAPrivatelyProvedDirectConversation', fallback: 'This enables a privately proved direct conversation. A shared conversation stays paused for review.' },
          confirmLabel: { key: 'plugins.channels.text.finalizePairing', fallback: 'Link chat' },
        },
        hostAccess: ['account-storage'],
        run: finalizeConversationPairingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCancel]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPairingCancel,
        changesAccount: true,
        title: { key: 'plugins.channels.text.cancelConversationPairing', fallback: 'Stop linking a chat' },
        description: 'Cancels an unfinished conversation pairing challenge or proposal.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['secondary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.cancelConversationPairingQuestion', fallback: 'Stop linking this chat?' },
          body: { key: 'plugins.channels.text.thisCancelsTheSelectedUnfinishedPairingChallenge', fallback: 'The code stops working and nothing is linked.' },
          confirmLabel: { key: 'plugins.channels.text.cancelPairing', fallback: 'Stop linking' },
        },
        hostAccess: ['account-storage'],
        run: cancelConversationPairingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionCreate,
        changesAccount: true,
        secretInputPaths: ['endpointContinuation.registrationSecret'],
        title: { key: 'plugins.channels.text.createConversationConnection', fallback: 'Create conversation connection' },
        description: 'Saves a conversation connection and its transport configuration to the Account.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        // The page's own confirm step (Create, Link conversation) is the person's approval
        // (OWNER-RULINGS 2026-10-30, one confirmation in place); every other caller still gets the declared default.
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.createConversationConnectionQuestion', fallback: 'Create conversation connection?' },
          body: { key: 'plugins.channels.text.thisSavesTheConnectionAndItsCurrent', fallback: 'This saves the connection in your Happier account and lets the computer it runs on take in messages.' },
          confirmLabel: { key: 'plugins.channels.text.createConnection', fallback: 'Create connection' },
        },
        hostAccess: ['account-storage'],
        run: createConversationConnectionForInvocation,
      },
      [DISCUSSION_REPLY_DESTINATION_ACTION_ID_V1]: {
        title: { key: 'plugins.channels.text.readDiscussionReplyDestination', fallback: 'Read discussion reply destination' },
        description: 'Names the Channel connection and conversation selected by a Discussion reply ancestor.',
        inputSchema: DiscussionReplyDestinationInputV1Schema,
        resultSchema: DiscussionReplyDestinationResultV1Schema,
        execution: { target: 'account', invokingUi: true, account: { artifactId: 'channels-account-runtime', exportName: 'activate' } },
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'], placementBindings: [], dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
        hostAccess: ['account-storage'],
        run: readConversationDiscussionReplyDestinationForInvocation,
      },
      [SESSION_PULL_REQUEST_RELATIONS_ACTION_ID_V1]: {
        ...sessionPullRequestRelationsRead,
        execution: SESSION_PULL_REQUEST_RELATIONS_ACCOUNT_EXECUTION_V1,
        surfaces: ['cli', 'ui', 'plugin', 'agent', 'mcp'],
      },
      [SESSION_PULL_REQUEST_RELATION_WRITE_ACTION_ID_V1]: {
        title: 'Update a Session pull request relationship',
        execution: SESSION_PULL_REQUEST_RELATIONS_ACCOUNT_EXECUTION_V1,
        inputSchema: SessionPullRequestRelationWriteInputV1Schema,
        resultSchema: SessionPullRequestBindingResultV1Schema,
        surfaces: ['plugin'],
        placementBindings: [],
        dangerLevel: 'writesLocal',
        sessionTarget: { field: 'sessionId', cardinality: 'one' },
        hostAccess: ['account-storage'],
        run: writeSessionPullRequestRelationForInvocation,
      },
      [SESSION_PULL_REQUEST_NATIVE_RELATIONS_ACTION_ID_V1]: {
        ...sessionPullRequestRelationsRead,
        execution: { target: 'daemon' },
        surfaces: ['plugin'],
      },
      [SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1]: {
        title: { key: 'plugins.channels.actions.session-pull-request-binding-v1', fallback: 'Manage a Session’s linked pull request' },
        description: 'Attaches native SCM PR links and scoped triggers through conversation bindings.',
        inputSchema: SessionPullRequestBindingInputV1Schema,
        resultSchema: SessionPullRequestBindingResultV1Schema,
        surfaces: ['cli', 'ui', 'plugin', 'agent', 'mcp'],
        dangerLevel: 'writesLocal',
        readOnly: { op: 'or', any: [{ op: 'eq', path: 'kind', value: 'list' }, { op: 'eq', path: 'kind', value: 'readRelations' }] },
        // A plain attach or unlink only records a link in the Session; a target starts one of the owner's Workflows.
        changesAccount: { op: 'or', any: [{ op: 'truthy', path: 'target' }, { op: 'eq', path: 'kind', value: 'removeTrigger' }] },
        confirmationWhen: {
          default: { op: 'and', all: [
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'list' } },
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'readRelations' } },
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'unlink' } },
            // Exact cleanup is constrained by the committed Workflow trigger state.
            { op: 'not', predicate: { op: 'truthy', path: 'automationId' } },
            // A plain attach only records a link; a target also enables an automation trigger.
            { op: 'or', any: [
              { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'attach' } },
              { op: 'truthy', path: 'target' },
            ] },
          ] },
          presentUserUi: false,
          cli: { op: 'and', all: [
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'list' } },
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'readRelations' } },
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'attach' } },
            { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'unlink' } },
            { op: 'not', predicate: { op: 'truthy', path: 'automationId' } },
          ] },
        },
        sessionTarget: { field: 'sessionId', cardinality: 'one' },
        confirmation: {
          title: { key: 'plugins.channels.prBinding.approval.title', fallback: 'Change this Session’s linked pull request?' },
          body: {
            key: 'plugins.channels.prBinding.approval.body',
            fallback: 'This can change which pull requests are linked to this session or which pull request events start a Workflow. Events that start a Workflow also let the computer of the connection take in messages.',
          },
          confirmLabel: { key: 'plugins.channels.surface.bindingCreateContinue', fallback: 'Continue' },
          inputFields: [
            { path: 'pullRequest.repository', title: { key: 'plugins.channels.prBinding.approval.repository', fallback: 'Repository' } },
            { path: 'pullRequest.number', title: { key: 'plugins.channels.prBinding.approval.number', fallback: 'Pull request number' } },
            { path: 'pullRequestUrl', title: { key: 'plugins.channels.prBinding.approval.url', fallback: 'Pull request URL' } },
            {
              path: 'target.triggerKind',
              title: { key: 'plugins.channels.prBinding.approval.trigger', fallback: 'Workflow trigger' },
              valueLabels: {
                prComment: { key: 'plugins.channels.prBinding.approval.triggerPrComment', fallback: 'Pull request comment' },
                ciFailed: { key: 'plugins.channels.prBinding.approval.triggerCiFailed', fallback: 'CI check failed' },
              },
            },
          ],
        },
        hostAccess: ['account-storage'],
        run: manageSessionPullRequestBindingForInvocation,
        observeRead: observeSessionPullRequestBindingAction,
      },
      [SESSION_PULL_REQUEST_LINKS_ACTION_ID_V1]: {
        title: { key: 'plugins.channels.text.readSessionPullRequestLinks', fallback: 'Read Session pull request links' },
        description: 'Lists pull request links retained for the Session in the invoking Account.',
        inputSchema: SessionPullRequestLinksInputV1Schema,
        resultSchema: SessionPullRequestLinksResultV1Schema,
        execution: { ...SESSION_PULL_REQUEST_WATCH_ACCOUNT_EXECUTION_V1, invokingUi: true },
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: [],
        dangerLevel: 'safe',
        readOnly: true,
        returnsContent: 'none',
        sessionTarget: { field: 'sessionId', cardinality: 'one' },
        hostAccess: ['account-storage'],
        run: readSessionPullRequestLinksForInvocation,
        observeRead: observeSessionPullRequestLinks,
      },
      [SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1]: {
        title: { key: 'plugins.channels.actions.session-pull-request-watch-v1', fallback: 'Manage pull request watch' },
        description: 'Reads linked pull requests, configures their Session response loop, or delivers a configured Fix request. When configuring or retrying, pass pullRequest from the read, so the person asked sees which one it is.',
        inputSchema: SessionPullRequestWatchInputV1Schema,
        resultSchema: SessionPullRequestWatchResultV1Schema,
        execution: SESSION_PULL_REQUEST_WATCH_ACCOUNT_EXECUTION_V1,
        surfaces: ['cli', 'ui', 'plugin', 'agent', 'mcp'],
        dangerLevel: 'writesLocal',
        readOnly: { op: 'or', any: [{ op: 'eq', path: 'kind', value: 'get' }, { op: 'eq', path: 'kind', value: 'list' }] },
        changesAccount: { op: 'eq', path: 'kind', value: 'configure' },
        confirmationWhen: {
          default: { op: 'not', predicate: { op: 'or', any: [{ op: 'eq', path: 'kind', value: 'get' }, { op: 'eq', path: 'kind', value: 'list' }] } },
          presentUserUi: false,
        },
        sessionTarget: { field: 'sessionId', cardinality: 'one' },
        confirmation: { title: { key: 'plugins.channels.text.managePullRequestWatchQuestion', fallback: 'Manage pull request watch?' }, body: { key: 'plugins.channels.text.thisCanChangeHowTheSelectedSession', fallback: 'This can change how the selected Session responds to its pull request, let the computer that watches it take in messages, or send a configured Fix request.' }, confirmLabel: { key: 'bundledPlugins.shared.continue', fallback: 'Continue' },
          inputFields: [
            { path: 'pullRequest.repository', title: { key: 'plugins.channels.prBinding.approval.repository', fallback: 'Repository' } },
            { path: 'pullRequest.number', title: { key: 'plugins.channels.prBinding.approval.number', fallback: 'Pull request number' } },
            {
              path: 'policy.mode',
              title: { key: 'plugins.channels.prWatch.approval.mode', fallback: 'When the PR changes' },
              valueLabels: {
                off: { key: 'plugins.channels.prWatch.mode.off', fallback: 'Off' },
                notify: { key: 'plugins.channels.prWatch.mode.notify', fallback: 'Notify' },
                analyse: { key: 'plugins.channels.prWatch.mode.analyse', fallback: 'Analyse' },
                address: { key: 'plugins.channels.prWatch.mode.address', fallback: 'Address' },
                autoFix: { key: 'plugins.channels.prWatch.mode.autoFix', fallback: 'Auto-fix' },
              },
            },
            { path: 'policy.fixAttemptLimit', title: { key: 'plugins.channels.prWatch.settings.fixAttempts', fallback: 'Fix attempts' } },
            { path: 'policy.archiveAfterMerge', title: { key: 'plugins.channels.prWatch.settings.archiveAfterMerge', fallback: 'Archive the session when its PR merges' } },
          ] },
        hostAccess: ['account-storage'],
        run: manageSessionPullRequestWatchForInvocation,
        observeRead: observeSessionPullRequestWatchAction,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionTransfer]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionTransfer,
        changesAccount: true,
        secretInputPaths: ['endpointContinuation.registrationSecret'],
        title: { key: 'plugins.channels.text.transferConversationConnection', fallback: 'Transfer conversation connection' },
        description: 'Replaces a conversation connection’s provider setup and transport.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        // Replaces credentials and transport and can leave a history gap.
        dangerLevel: 'destructive',
        // The page's review and "Confirm transfer" are the person's approval, as for a new connection.
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.transferConversationConnectionQuestion', fallback: 'Transfer conversation connection?' },
          body: { key: 'plugins.channels.text.thisReplacesTheSavedProviderSetupAnd', fallback: 'This replaces the saved setup and lets the computer it now runs on take in messages. Linked conversations stay.' },
          confirmLabel: { key: 'plugins.channels.text.transferConnection', fallback: 'Transfer connection' },
        },
        hostAccess: ['account-storage'],
        run: transferConversationConnectionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPrepare,
        readsAccountContent: true,
        title: { key: 'plugins.channels.text.prepareConversationConnection', fallback: 'Prepare conversation connection' },
        description: 'Prepares the selected conversation provider connection for setup.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        run: prepareConversationConnectionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionSetupRemediate]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionSetupRemediate,
        changesAccount: true,
        title: { key: 'plugins.channels.text.resolveConversationProviderSetup', fallback: 'Resolve conversation provider setup' },
        description: 'Applies the selected provider’s setup repair using its selected Connected Account.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesRemote',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.resolveConversationProviderSetupQuestion', fallback: 'Resolve conversation provider setup?' },
          body: { key: 'plugins.channels.text.thisAppliesTheSelectedProvidersRemoteSetup', fallback: 'This applies the selected provider’s remote setup repair using its selected account.' },
          confirmLabel: { key: 'plugins.channels.text.resolveSetup', fallback: 'Resolve setup' },
        },
        run: remediateConversationConnectionSetupForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionRetest]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionRetest,
        readsAccountContent: true,
        title: { key: 'plugins.channels.text.retestConversationConnection', fallback: 'Retest conversation connection' },
        description: 'Re-probes a conversation connection and reconciles its readiness.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['secondary'],
        // The only Account write a retest can make is to the retained
        // readiness attention on the connection it re-probed: clearing the one
        // the provider itself just contradicted, or recording the narrowing
        // its restated capability proves against saved bindings. It touches no
        // setup, credential, transport, policy or binding state, so it keeps the
        // default `safe` danger level: a diagnostic the user can run without a
        // confirmation step.
        hostAccess: ['account-storage'],
        run: retestConversationConnectionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionUpdate]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionUpdate,
        changesAccount: true,
        title: { key: 'plugins.channels.text.updateConversationConnection', fallback: 'Update conversation connection' },
        description: 'Saves an edited conversation connection policy to the Account.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.updateConversationConnectionQuestion', fallback: 'Update conversation connection?' },
          body: { key: 'plugins.channels.text.thisSavesTheEditedConnectionPolicyTo', fallback: 'This saves the edited connection policy to this Happier Account.' },
          confirmLabel: { key: 'plugins.channels.text.updateConnection', fallback: 'Update connection' },
        },
        hostAccess: ['account-storage'],
        run: updateConversationConnectionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionDelete,
        changesAccount: true,
        title: { key: 'plugins.channels.text.deleteConversationConnection', fallback: 'Delete conversation connection' },
        description: 'Disables a conversation connection and cleans up its retained relations.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'destructive',
        confirmation: {
          title: { key: 'plugins.channels.text.deleteConversationConnectionQuestion', fallback: 'Delete connection?' },
          body: { key: 'plugins.channels.text.thisDisablesTheConnectionAndRemovesIts', fallback: 'This turns the connection off and removes its linked conversations.' },
          confirmLabel: { key: 'plugins.channels.text.deleteConnection', fallback: 'Delete connection' },
        },
        hostAccess: ['account-storage'],
        run: deleteConversationConnectionForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.streamNoticeDismiss]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.streamNoticeDismiss,
        changesAccount: true,
        title: { key: 'plugins.channels.text.dismissConversationHistoryNotice', fallback: 'Dismiss conversation history notice' },
        description: 'Dismisses the history notice without changing the saved cursor or retained input.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmation: {
          title: { key: 'plugins.channels.text.dismissTheConversationHistoryNoticeQuestion', fallback: 'Dismiss the conversation history notice?' },
          body: { key: 'plugins.channels.text.thisDismissesTheNoticeNewMessagesAlready', fallback: 'This only removes the notice. New messages already arrive as usual.' },
          confirmLabel: { key: 'plugins.channels.text.dismissNotice', fallback: 'Dismiss notice' },
        },
        confirmationWhen: { presentUserUi: false },
        hostAccess: ['account-storage'],
        run: dismissConversationStreamNoticeForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionPollRetry,
        changesAccount: true,
        title: { key: 'plugins.channels.text.retryConversationPoll', fallback: 'Retry conversation poll' },
        description: 'Clears failed poll state so the conversation connection can retry.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.retryThisConversationPollQuestion', fallback: 'Retry this conversation poll?' },
          body: { key: 'plugins.channels.text.thisClearsTheSavedFailedPollState', fallback: 'This clears the saved failed poll state, including automatic backoff, so the current connection can retry it.' },
          confirmLabel: { key: 'plugins.channels.text.retryPoll', fallback: 'Retry poll' },
        },
        hostAccess: ['account-storage'],
        run: retryConversationConnectionPollForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingRead]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingRead,
        title: { key: 'plugins.channels.text.readConversationBinding', fallback: 'Show a linked conversation' },
        description: 'Reads the saved conversation binding policy and details.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['secondary'],
        hostAccess: ['account-storage'],
        run: readConversationBindingForInvocation,
      },
      [CONVERSATION_BINDING_BATCH_READ_ACTION_ID]: {
        title: { key: 'plugins.channels.text.readConversationBindingsBatch', fallback: 'Show several linked conversations' },
        description: 'Reads multiple saved conversation bindings in one request.',
        dangerLevel: 'safe',
        inputSchema: CONVERSATION_BINDING_BATCH_READ_INPUT_JSON_SCHEMA,
        surfaces: ['ui', 'agent', 'plugin'],
        placementBindings: ['secondary'],
        hostAccess: ['account-storage'],
        run: readConversationBindingsBatchForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingResolve,
        readsAccountContent: true,
        title: { key: 'plugins.channels.text.resolveConversationBindingCandidates', fallback: 'Find conversations to link' },
        description: 'Resolves candidate conversations and principals for a binding.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['secondary'],
        hostAccess: ['account-storage'],
        run: resolveConversationBindingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingAutomationTargetsList]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingAutomationTargetsList,
        readsAccountContent: true,
        title: { key: 'plugins.channels.text.listWorkflowBindingTargets', fallback: 'List Workflows a conversation can start' },
        description: 'Lists Account Workflows and their execution consequences for conversation binding selection.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['secondary'],
        run: listConversationBindingAutomationTargetsForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingCreate,
        changesAccount: true,
        title: { key: 'plugins.channels.text.createConversationBinding', fallback: 'Link conversation' },
        description: 'Saves an external conversation binding and its target policy to the Account.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        // The page's own confirm step (Create, Link conversation) is the person's approval
        // (OWNER-RULINGS 2026-10-30, one confirmation in place); every other caller still gets the declared default.
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.createConversationBindingQuestion', fallback: 'Link this conversation?' },
          body: { key: 'plugins.channels.text.thisSavesTheExternalConversationBindingAnd', fallback: 'Messages from the people you allow will then reach what you linked it to.' },
          confirmLabel: { key: 'plugins.channels.text.createBinding', fallback: 'Link conversation' },
        },
        hostAccess: ['account-storage'],
        run: createConversationBindingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingUpdate,
        changesAccount: true,
        title: { key: 'plugins.channels.text.updateConversationBinding', fallback: 'Change linked conversation' },
        description: 'Saves an edited external conversation binding policy to the Account.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: CHANNELS_BINDING_SPEAKERS_MAY_WIDEN_INPUT },
        confirmation: {
          title: { key: 'plugins.channels.text.updateConversationBindingQuestion', fallback: 'Change this linked conversation?' },
          body: { key: 'plugins.channels.text.thisSavesTheEditedExternalConversationBinding', fallback: 'This saves the conversation’s new settings.' },
          confirmLabel: { key: 'plugins.channels.text.updateBinding', fallback: 'Save' },
        },
        hostAccess: ['account-storage'],
        run: updateConversationBindingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingSetEnabled]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingSetEnabled,
        changesAccount: true,
        title: { key: 'plugins.channels.text.setConversationBindingEnabledState', fallback: 'Turn a linked conversation on or off' },
        description: 'Changes whether a conversation binding may route eligible messages.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.changeConversationBindingEnabledStateQuestion', fallback: 'Turn this conversation on or off?' },
          body: { key: 'plugins.channels.text.thisChangesWhetherTheBindingMayRoute', fallback: 'While it’s on, messages from the people you allowed are passed on.' },
          confirmLabel: { key: 'plugins.channels.text.saveBindingState', fallback: 'Save' },
        },
        hostAccess: ['account-storage'],
        run: setConversationBindingEnabledForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingDelete]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.bindingDelete,
        changesAccount: true,
        title: { key: 'plugins.channels.text.deleteConversationBinding', fallback: 'Remove linked conversation' },
        description: 'Disables a conversation binding while retained delivery custody finishes safely.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'destructive',
        confirmation: {
          title: { key: 'plugins.channels.text.deleteConversationBindingQuestion', fallback: 'Remove this linked conversation?' },
          body: { key: 'plugins.channels.text.thisImmediatelyDisablesNewBindingEffectsWhile', fallback: 'New messages are no longer passed on. What is already on its way still finishes.' },
          confirmLabel: { key: 'plugins.channels.text.deleteBinding', fallback: 'Remove' },
        },
        hostAccess: ['account-storage'],
        run: deleteConversationBindingForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.sessionProjectionNoticeDismiss]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.sessionProjectionNoticeDismiss,
        changesAccount: true,
        title: { key: 'plugins.channels.text.dismissSessionConversationHistoryNotice', fallback: 'Dismiss Session conversation history notice' },
        description: 'Dismisses the transcript history notice without changing the current cursor or delivery progress.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmation: {
          title: { key: 'plugins.channels.text.dismissTheTranscriptHistoryNoticeQuestion', fallback: 'Dismiss the transcript history notice?' },
          body: { key: 'plugins.channels.text.newMessagesAlreadyContinueThisDismissesThe', fallback: 'This only removes the notice. New messages already arrive as usual.' },
          confirmLabel: { key: 'plugins.channels.text.dismissNotice', fallback: 'Dismiss notice' },
        },
        confirmationWhen: { presentUserUi: false },
        hostAccess: ['account-storage'],
        run: dismissConversationSessionProjectionNoticeForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.ingressRetry,
        changesAccount: true,
        title: { key: 'plugins.channels.text.retryBlockedConversationIngress', fallback: 'Try a stopped message again' },
        description: 'Re-enables a blocked conversation input for bounded retry.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.retryThisBlockedConversationInputQuestion', fallback: 'Retry this blocked conversation input?' },
          body: { key: 'plugins.channels.text.thisReEnablesTheSameFrozenAdmission', fallback: 'Happier tries to pass on the same message again.' },
          confirmLabel: { key: 'plugins.channels.text.retryInput', fallback: 'Retry input' },
        },
        hostAccess: ['account-storage'],
        run: retryConversationIngressForInvocation,
      },
      [CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryResolve]: {
        ...CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.deliveryResolve,
        changesAccount: true,
        title: { key: 'plugins.channels.text.resolveAmbiguousConversationDelivery', fallback: 'Resolve ambiguous conversation delivery' },
        description: 'Records whether to accept or discard an ambiguous delivery outcome without resending.',
        surfaces: ['cli', 'ui', 'agent', 'mcp', 'plugin'],
        placementBindings: ['primary'],
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: {
          title: { key: 'plugins.channels.text.recordThisDeliveryDecisionQuestion', fallback: 'Record this delivery decision?' },
          body: { key: 'plugins.channels.text.thisRecordsWhetherYouAcceptOrDiscard', fallback: 'This records whether you accept or discard the current delivery outcome. It does not resend the message.' },
          confirmLabel: { key: 'plugins.channels.text.recordDecision', fallback: 'Record decision' },
        },
        hostAccess: ['account-storage'],
        run: resolveConversationDeliveryForInvocation,
      },
      [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest]: {
        // The three provider reads below declare their composed protocol schema
        // rather than the JSON projection of it. The manifest bytes are the
        // same — `definePlugin` serializes `.jsonSchema` — but the declared
        // contract now types the handler, so the typed input these three
        // handlers already assume is enforced at the seam that declares it
        // instead of being trusted from the host.
        inputSchema: ConversationProviderObservationIngestInputV1Schema,
        title: 'Ingest authenticated provider observation',
        description: 'Ingests one authenticated observation from a conversation provider.',
        surfaces: ['plugin'],
        hostAccess: ['account-storage', CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1],
        run: ingestConversationProviderObservationForInvocation,
      },
      [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList]: {
        inputSchema: ConversationProviderConnectionsListInputV1Schema,
        resultSchema: ConversationProviderConnectionsListResultV1Schema,
        title: 'List current provider connections',
        description: 'Lists the current provider connections available to the Channels runtime.',
        surfaces: ['plugin'],
        hostAccess: ['account-storage'],
        run: (input, context) => listConversationProviderConnectionsForInvocation(input, context, requireActiveChannelsPluginRuntime().pairing),
      },
      [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead]: {
        inputSchema: ConversationProviderConnectionReadInputV1Schema,
        resultSchema: ConversationProviderConnectionReadResultV1Schema,
        title: 'Read current provider connection',
        description: 'Reads one current provider connection for the Channels runtime.',
        surfaces: ['plugin'],
        hostAccess: ['account-storage'],
        run: (input, context) => readConversationProviderConnectionForInvocation(input, context, requireActiveChannelsPluginRuntime().pairing),
      },
      [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.permissionMediationSourceCurrentness]: {
        ...CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1.permissionMediationSourceCurrentness,
        title: 'Check mediated conversation source currentness',
        description: 'Checks whether one accepted mediated source witness is still current.',
        surfaces: ['plugin'],
        hostAccess: ['account-storage'],
        run: readConversationPermissionMediationSourceCurrentnessForInvocation,
      },
      [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport]: {
        ...CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1.transportFactReport,
        title: 'Report current transport fact',
        description: 'Reports the current transport fact for a provider connection.',
        surfaces: ['plugin'],
        hostAccess: ['account-storage'],
        run: reportConversationTransportFactForInvocation,
      },
      [CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.automationResultDeliver]: {
        ...CONVERSATION_CORE_PROVIDER_ACTION_DECLARATIONS_V1.automationResultDeliver,
        title: 'Accept Workflow result delivery custody',
        description: 'Accepts custody of one Workflow result for conversation delivery.',
        surfaces: ['plugin'],
        dangerLevel: 'writesLocal',
        hostAccess: ['account-storage'],
        run: deliverConversationAutomationResultForInvocation,
      },
    },
    // Machine roles (OWNER-RULINGS 2026-11-12): conversation intake runs as part of
    // the built-in Work intake role, on by default like today.
    machineRoles: {
      intake: { title: { key: 'plugins.channels.text.channels', fallback: 'Channels' }, description: { key: 'plugins.channels.text.conversationIngressAndOutwardDeliveryOnThis', fallback: 'Takes in messages and sends replies on this computer.' }, partOf: 'intake',
        backgroundServices: [CHANNEL_INGRESS_SUPERVISOR_ID_V1, 'outward-delivery-supervisor'] },
    },
    // Socket services remain provider-owned. The core owns the two persisted
    // work families: checkpointed ingress and retained outward delivery.
    backgroundServices: [
      {
        declaration: {
          id: CHANNEL_INGRESS_SUPERVISOR_ID_V1,
          title: 'Conversation ingress supervisor',
        },
        runner: runConversationIngressSupervisor,
      },
      {
        declaration: {
          id: 'outward-delivery-supervisor',
          title: 'Conversation outward delivery supervisor',
        },
        runner: runConversationOutwardDeliverySupervisor,
      },
    ],
    setup: setupChannelsPluginGeneration,
  });
  const declaredPlugin: ChannelsPlugin = plugin;
  return declaredPlugin satisfies typeof plugin;
}

/** The one Channels plugin value: manifest, activation and contribution points. */
export const CHANNELS_PLUGIN: ReturnType<typeof createChannelsPlugin> = createChannelsPlugin();

export const PLUGIN_MANIFEST: PluginManifest = CHANNELS_PLUGIN.manifest;

/**
 * The executable half of `contributes.accountCollections`. The host projects it
 * against the parsed manifest declarations before a candidate may load, so it
 * comes from the same `definePlugin` owner as the declarations rather than from
 * a second hand-maintained map beside the definitions.
 */
export const collectionMigrations = CHANNELS_PLUGIN.collectionMigrations;

/**
 * `definePlugin` is the sole projector of both the cold declaration and the
 * live target reference, preventing a hand-maintained point/ref split. Every
 * consumer dereferences it inside a handler body, never at module evaluation,
 * which is what keeps the deliberate manifest ↔ handler import cycle
 * initialization-safe.
 */
export const CHANNELS_PROVIDER_POINT_REF =
  CHANNELS_PLUGIN.contributionPoints[CHANNELS_PROVIDER_POINT_ID];

/** The one admitted V1 provider contribution at Channels' target-owned point. */
export type { ConversationProviderContributionV1 as ChannelsProviderContributionV1 } from '@happier-dev/channels-protocol/v1';
