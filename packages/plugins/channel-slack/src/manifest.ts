import { setupSlackNotificationDestination } from './slackActions.js';
import { definePlugin, type DefinedPlugin } from '@happier-dev/plugin-sdk';
import type { ActionContract } from '@happier-dev/plugin-sdk/actions';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, QualifiedConnectedAccountRefJsonSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { PluginWebhookActionInputSchema, PluginWebhookActionResultSchema } from '@happier-dev/plugin-sdk/webhooks';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1,
  createConversationNotificationDeliveryV1,
  CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1,
  ConversationProviderConnectionsInvalidatedV1Schema,
  ConversationProvidersContributionProtocolV1,
  ConversationProviderConnectionReconciliationSnapshotV1JsonSchema,
  ConversationProviderConnectionReconciliationSnapshotV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { slackAccountAuthentication } from './auth/account.js';
import { slackConnectedAccountRuntime } from './auth/connectedAccountRuntime.js';
import {
  setupSlackChannels, testSlackConnection, resolveSlackEndpoint, resolveSlackPrincipal, deliverSlackHostMessage, deliverSlackMessage, fetchSlackAttachments, updateSlackSessionStatus,
  SLACK_SETUP_INPUT_PROTOCOL_SCHEMA,
} from './slackActions.js';
import { createSlackSocketSupervisor } from './slackSocketSupervisor.js';
import {
  SLACK_AUTOMATION_MESSAGE_SOURCE_CONFIG_SCHEMA, SLACK_AUTOMATION_MESSAGE_PAYLOAD_SCHEMA,
  SLACK_AUTOMATION_MESSAGE_SETUP_INPUT_SCHEMA, SLACK_AUTOMATION_MESSAGE_SETUP_RESULT_SCHEMA,
  SLACK_AUTOMATION_MESSAGE_SETUP_INPUT_HINTS, setupSlackAutomationMessageSource, admitSlackAutomationEvent,
} from './automationEvents.js';
import { observeSlackWebhook, receiveSlackWebhook, slackWebhookObservationInput } from './slackWebhook.js';
import {
  SLACK_PLUGIN_ID, SLACK_BRAND_RESOURCE_ID, SLACK_CHANNEL_PROVIDER_CONTRIBUTION_ID, SLACK_CHANNEL_ACTION_IDS,
  SLACK_CONNECTED_ACCOUNT_ID, SLACK_CREDENTIAL_PURPOSE,
  SLACK_SOCKET_BACKGROUND_SERVICE_ID, SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID,
  SLACK_EVENTS_OBSERVE_ACTION_ID, SLACK_EVENTS_WEBHOOK_ACTION_ID, SLACK_EVENTS_WEBHOOK_ID, SLACK_EVENTS_WEBHOOK_VERIFIER,
  SLACK_AUTOMATION_MESSAGE_EVENT_ID, SLACK_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
  SLACK_AUTOMATION_MESSAGE_ADMIT_ACTION_ID, SLACK_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
} from './slackPluginConstants.js';

const protocol = ConversationProvidersContributionProtocolV1;
const roles = protocol.operations;
const workerInputSchema = {
  type: 'object', properties: { credentialRef: { anyOf: [QualifiedConnectedAccountRefJsonSchema, { type: 'null' }] } },
  required: ['credentialRef'], allOf: [ConversationProviderConnectionReconciliationSnapshotV1JsonSchema],
} satisfies PluginJsonSchema;
const webAccess = ['slack-web-api', SLACK_CREDENTIAL_PURPOSE];
const socketAccess = [...webAccess, 'slack-socket-mode'];
const credentialBindings = [{ path: 'credentialRef', purpose: SLACK_CREDENTIAL_PURPOSE }];
type Supervisor = ReturnType<typeof createSlackSocketSupervisor>;

const notifications = createConversationNotificationDeliveryV1({
  pluginId: SLACK_PLUGIN_ID,
  channelContributionId: 'alerts',
  credentialPurpose: SLACK_CREDENTIAL_PURPOSE,
  hostAccess: webAccess,
  deliver: deliverSlackHostMessage,
});

function createSlackPlugin() {
  let supervisor: Supervisor | null = null;
  function current(): Supervisor {
    if (!supervisor) throw new Error('Slack Socket Mode supervisor is not active.');
    return supervisor;
  }
  return definePlugin({
    ui: { translations: [
      { locale: 'en', resourceId: 'i18n-en' },
      { locale: 'de', resourceId: 'i18n-de' },
      { locale: 'es', resourceId: 'i18n-es' },
      { locale: 'fr', resourceId: 'i18n-fr' },
      { locale: 'it', resourceId: 'i18n-it' },
      { locale: 'pt', resourceId: 'i18n-pt' },
      { locale: 'ca', resourceId: 'i18n-ca' },
      { locale: 'ru', resourceId: 'i18n-ru' },
      { locale: 'pl', resourceId: 'i18n-pl' },
      { locale: 'ja', resourceId: 'i18n-ja' },
      { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
      { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
    ] },
    id: SLACK_PLUGIN_ID, version: '0.0.0', displayName: { key: 'plugin.channelSlack.name', fallback: 'Slack Channels' },
    description: { key: 'plugin.channelSlack.description', fallback: 'Connects Slack conversations to Happier Channels.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    brand: { iconResourceId: SLACK_BRAND_RESOURCE_ID },
    resources: {
      'i18n-en': { kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' },
      'i18n-de': { kind: 'asset', path: 'assets/i18n/de.json', contentType: 'application/json' },
      'i18n-es': { kind: 'asset', path: 'assets/i18n/es.json', contentType: 'application/json' },
      'i18n-fr': { kind: 'asset', path: 'assets/i18n/fr.json', contentType: 'application/json' },
      'i18n-it': { kind: 'asset', path: 'assets/i18n/it.json', contentType: 'application/json' },
      'i18n-pt': { kind: 'asset', path: 'assets/i18n/pt.json', contentType: 'application/json' },
      'i18n-ca': { kind: 'asset', path: 'assets/i18n/ca.json', contentType: 'application/json' },
      'i18n-ru': { kind: 'asset', path: 'assets/i18n/ru.json', contentType: 'application/json' },
      'i18n-pl': { kind: 'asset', path: 'assets/i18n/pl.json', contentType: 'application/json' },
      'i18n-ja': { kind: 'asset', path: 'assets/i18n/ja.json', contentType: 'application/json' },
      'i18n-zh-hans': { kind: 'asset', path: 'assets/i18n/zh-Hans.json', contentType: 'application/json' },
      'i18n-zh-hant': { kind: 'asset', path: 'assets/i18n/zh-Hant.json', contentType: 'application/json' },
     [SLACK_BRAND_RESOURCE_ID]: { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' } },
    activation: { events: [], configuration: { accountCollections: [{ pluginId: 'happier.channels', collectionId: 'channel-state' }] } },
    hostAccess: { required: [
      { id: 'slack-web-api', capability: 'network', reason: 'Verify Slack identities and conversations and send messages through the Web API.',
        scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://slack.com' }, { kind: 'httpsHostSuffix', hostSuffix: 'slack.com' }], methods: ['GET', 'POST'] } },
      { id: 'slack-socket-mode', capability: 'network.client', reason: 'Receive Slack conversation events over authenticated outbound Socket Mode.',
        scope: { targets: [{ kind: 'httpsHostSuffix', hostSuffix: 'slack.com' }], transports: ['websocket'] } },
      { id: SLACK_CREDENTIAL_PURPOSE, capability: 'connectedAccounts', reason: 'Use only the exact selected Slack bot and app tokens.',
        scope: { serviceRefs: [SLACK_CONNECTED_ACCOUNT_ID], operations: ['select', 'use'], materializationKinds: ['environment'] } },
    ], optional: [] },
    connectedAccountDescriptors: {
      [SLACK_CONNECTED_ACCOUNT_ID]: {
        declaration: {
          title: { key: 'plugins.channelSlack.text.slackBot', fallback: 'Slack bot' }, description: { key: 'plugins.channelSlack.text.credentialsForASlackBotUsingSocket', fallback: 'Credentials for a Slack bot using Socket Mode or the Events API.' },
          authentication: { account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'bot-tokens', modes: [{ id: 'bot-tokens', kind: 'manual', browserReachability: 'unreachable',
            setup: {
              url: 'https://api.slack.com/apps',
              checklist: [{ key: 'plugins.channelSlack.text.createOrSelectYourSlackAppAdd', fallback: 'Create or select your [Slack app], add the bot scopes and event subscriptions you need, and install it to your workspace.' }, { key: 'plugins.channelSlack.text.copyItsBotUserOauthTokenFrom', fallback: 'Copy its Bot User OAuth Token from OAuth & Permissions.' }, { key: 'plugins.channelSlack.text.enableSocketModeAndGenerateAnApp', fallback: 'Enable Socket Mode and generate an app-level token with connections:write for the same app, then paste both tokens here.' }],
              createKeyTitle: { key: 'plugins.channelSlack.text.openSlackApps', fallback: 'Open Slack apps' },
            },
            credentialOrigin: 'authentication',
            title: { key: 'plugins.channelSlack.text.botAndAppTokens', fallback: 'Bot and app tokens' }, outcomeReconciliation: 'none',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            fields: [
              { id: 'botToken', title: { key: 'bundledPlugins.shared.botToken', fallback: 'Bot token' }, description: { key: 'plugins.channelSlack.text.installTheAppAndCopyItsXoxb', fallback: 'Install the app and copy its xoxb- bot token. See https://api.slack.com/apps for the app configuration.' },
                schema: { type: 'string', minLength: 1 }, secret: true },
              { id: 'appToken', title: { key: 'plugins.channelSlack.text.appLevelToken', fallback: 'App-level token' }, description: { key: 'plugins.channelSlack.text.generateAnXappTokenWithConnectionsWrite', fallback: 'Generate an xapp- token with connections:write and enable Socket Mode for the same app.' },
                schema: { type: 'string', minLength: 1 }, secret: true },
            ],
          }, {
            id: 'events-api-bot-token', kind: 'manual', browserReachability: 'unreachable', title: { key: 'plugins.channelSlack.text.eventsApiBotToken', fallback: 'Events API bot token' }, outcomeReconciliation: 'none',
            credentialOrigin: 'authentication',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            fields: [{ id: 'botToken', title: { key: 'bundledPlugins.shared.botToken', fallback: 'Bot token' }, description: { key: 'plugins.channelSlack.text.theBotTokenForTheSlackApp', fallback: 'The bot token for the Slack app installed in this workspace.' },
              schema: { type: 'string', minLength: 1 }, secret: true }],
          }] },
        }, runtime: slackConnectedAccountRuntime,
        accountRuntime: slackAccountAuthentication,
      },
    },
    notificationChannels: { alerts: { declaration: { title: 'Slack', kind: 'plugin', metadata: { destinationSetup: { pluginId: SLACK_PLUGIN_ID, localId: SLACK_CHANNEL_ACTION_IDS.notificationSetup } } }, sender: notifications.sender } },
    webhooks: {
      [SLACK_EVENTS_WEBHOOK_ID]: {
        title: 'Slack Events API', verifier: { kind: SLACK_EVENTS_WEBHOOK_VERIFIER, routing: 'providerInstallation' },
        handlerAction: { localId: SLACK_EVENTS_WEBHOOK_ACTION_ID },
      },
    },
    actions: {
      [SLACK_EVENTS_WEBHOOK_ACTION_ID]: {
        title: 'Receive a verified Slack event', execution: { target: 'daemon' }, surfaces: ['plugin'],
        inputSchema: PluginWebhookActionInputSchema.jsonSchema, resultSchema: PluginWebhookActionResultSchema.jsonSchema,
        run: receiveSlackWebhook,
      },
      [SLACK_EVENTS_OBSERVE_ACTION_ID]: {
        title: 'Admit a Slack Events API observation', execution: { target: 'daemon' }, surfaces: ['plugin'],
        inputSchema: slackWebhookObservationInput, resultSchema: PluginWebhookActionResultSchema.jsonSchema,
        hostAccess: webAccess, connectedAccountPurposeBindings: [{ path: 'connection.credentialRef', purpose: SLACK_CREDENTIAL_PURPOSE }],
        run: observeSlackWebhook,
      },
      [SLACK_AUTOMATION_MESSAGE_SETUP_ACTION_ID]: {
        readsAccountContent: true,
        title: { key: 'plugins.channelSlack.text.watchASlackConversationForWorkflows', fallback: 'Watch a Slack conversation for Workflows' }, surfaces: ['ui', 'plugin', 'agent', 'mcp', 'cli'],
        dangerLevel: 'safe',
        readOnly: true, returnsContent: 'none' as const,
        inputSchema: SLACK_AUTOMATION_MESSAGE_SETUP_INPUT_SCHEMA,
        resultSchema: SLACK_AUTOMATION_MESSAGE_SETUP_RESULT_SCHEMA, inputHints: SLACK_AUTOMATION_MESSAGE_SETUP_INPUT_HINTS,
        hostAccess: webAccess, connectedAccountPurposeBindings: credentialBindings, run: setupSlackAutomationMessageSource,
      },
      [SLACK_AUTOMATION_MESSAGE_ADMIT_ACTION_ID]: {
        title: 'Admit Slack Workflow Event', surfaces: roles.automationEventAdmit.declaration.surfaces,
        dangerLevel: roles.automationEventAdmit.declaration.dangerLevel,
        inputSchema: roles.automationEventAdmit.declaration.input.schema.jsonSchema,
        resultSchema: roles.automationEventAdmit.declaration.resultSchema.jsonSchema, run: admitSlackAutomationEvent,
      },
      [CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1]: notifications.action,
      [SLACK_CHANNEL_ACTION_IDS.notificationSetup]: {
        readsAccountContent: true,
        title: { key: 'plugins.channel.slack.actions.notifications.setup', fallback: 'Choose Slack notification destination' },
        surfaces: roles.notificationDestinationSetup.declaration.surfaces,
        dangerLevel: roles.notificationDestinationSetup.declaration.dangerLevel,
        inputSchema: roles.notificationDestinationSetup.declaration.input.schema.jsonSchema,
        resultSchema: roles.notificationDestinationSetup.declaration.resultSchema.jsonSchema,
        // The form a person sees through the Channels picker: the picker supplies the connection, they search for the place.
        inputHints: { description: { key: 'plugins.channelSlack.text.findTheSlackChannelOrPersonHappier', fallback: 'Find the Slack channel or person Happier sends notifications to.' }, submitLabel: { key: 'bundledPlugins.shared.search', fallback: 'Search' },
          fields: [{ path: 'connectionId', title: { key: 'bundledPlugins.shared.connection', fallback: 'Connection' }, widget: 'text', required: true, visibleWhen: { op: 'not', predicate: { op: 'truthy', path: 'destination' } } },
            { path: 'query', title: { key: 'plugins.channelSlack.text.channelOrPerson', fallback: 'Channel or person' }, description: { key: 'plugins.channelSlack.text.aChannelTheAppIsInOr', fallback: 'A channel the app is in, or a person.' }, placeholder: '#releases', widget: 'text', required: true, visibleWhen: { op: 'not', predicate: { op: 'truthy', path: 'destination' } } }] },
        hostAccess: webAccess,
        run: setupSlackNotificationDestination,
      },
      [SLACK_CHANNEL_ACTION_IDS.attachmentFetch]: {
        title: 'Fetch Slack attachments', description: 'Download referenced Slack files for Session materialization.',
        surfaces: roles.attachmentFetch.declaration.surfaces, dangerLevel: roles.attachmentFetch.declaration.dangerLevel,
        inputSchema: roles.attachmentFetch.declaration.input.schema.jsonSchema, resultSchema: roles.attachmentFetch.declaration.resultSchema.jsonSchema,
        hostAccess: webAccess, connectedAccountPurposeBindings: credentialBindings, run: fetchSlackAttachments,
      },
      [SLACK_CHANNEL_ACTION_IDS.setup]: {
        readsAccountContent: true,
        title: { key: 'plugins.channel.slack.actions.slack.prepare-bot', fallback: 'Set up Slack Channels' }, description: 'Verify the selected Slack bot for Socket Mode or the Events API.',
        surfaces: roles.setup.declaration.surfaces, dangerLevel: roles.setup.declaration.dangerLevel,
        inputSchema: SLACK_SETUP_INPUT_PROTOCOL_SCHEMA.jsonSchema, resultSchema: roles.setup.declaration.resultSchema.jsonSchema,
        hostAccess: socketAccess, connectedAccountPurposeBindings: credentialBindings,
        inputHints: { title: { key: 'plugins.channelSlack.text.setUpSlackChannels', fallback: 'Set up Slack Channels' }, description: { key: 'plugins.channelSlack.text.chooseTheConnectedAccountContainingBothTokens', fallback: 'Choose the Connected Account containing both tokens for the same Slack app.' }, submitLabel: { key: 'plugins.channelSlack.text.verifySlackApp', fallback: 'Verify Slack app' },
          fields: [{ path: 'credentialRef', title: { key: 'plugins.channelSlack.text.slackBotAccount', fallback: 'Slack bot account' }, description: { key: 'plugins.channelSlack.text.theBotTokenAndAppLevelToken', fallback: 'The bot token and app-level token stay in Connected Accounts.' },
            widget: 'select', connectedAccountOptions: true, required: true }] },
        run: setupSlackChannels,
      },
      [SLACK_CHANNEL_ACTION_IDS.connectionTest]: {
        readsAccountContent: true,
        title: { key: 'plugins.channel.slack.actions.slack.inspect-connection', fallback: 'Test Slack connection' }, description: 'Verify the current Slack bot and its configured transport.',
        surfaces: roles.connectionTest.declaration.surfaces, dangerLevel: roles.connectionTest.declaration.dangerLevel,
        inputSchema: roles.connectionTest.declaration.input.schema.jsonSchema, resultSchema: roles.connectionTest.declaration.resultSchema.jsonSchema,
        hostAccess: socketAccess, connectedAccountPurposeBindings: credentialBindings, run: testSlackConnection,
      },
      [SLACK_CHANNEL_ACTION_IDS.endpointResolve]: {
        readsAccountContent: true,
        title: { key: 'plugins.channel.slack.actions.slack.choose-channel', fallback: 'Resolve Slack conversation' }, description: 'Resolve a channel ID or workspace-qualified Channel thread ID.',
        surfaces: roles.endpointResolve.declaration.surfaces, dangerLevel: roles.endpointResolve.declaration.dangerLevel,
        inputSchema: roles.endpointResolve.declaration.input.schema.jsonSchema, resultSchema: roles.endpointResolve.declaration.resultSchema.jsonSchema,
        hostAccess: webAccess, connectedAccountPurposeBindings: credentialBindings, run: resolveSlackEndpoint,
      },
      [SLACK_CHANNEL_ACTION_IDS.principalResolve]: {
        readsAccountContent: true,
        title: { key: 'plugins.channel.slack.actions.slack.resolve-user', fallback: 'Resolve Slack user' }, description: 'Resolve an exact Slack user ID through the authenticated workspace API.',
        surfaces: roles.principalResolve.declaration.surfaces, dangerLevel: roles.principalResolve.declaration.dangerLevel,
        inputSchema: roles.principalResolve.declaration.input.schema.jsonSchema, resultSchema: roles.principalResolve.declaration.resultSchema.jsonSchema,
        hostAccess: webAccess, connectedAccountPurposeBindings: credentialBindings, run: resolveSlackPrincipal,
      },
      [SLACK_CHANNEL_ACTION_IDS.messageDeliver]: {
        title: 'Deliver Slack message', description: 'Send one core-sized text chunk to its exact Slack conversation or thread.',
        surfaces: roles.messageDeliver.declaration.surfaces, dangerLevel: roles.messageDeliver.declaration.dangerLevel,
        inputSchema: roles.messageDeliver.declaration.input.schema.jsonSchema, resultSchema: roles.messageDeliver.declaration.resultSchema.jsonSchema,
        hostAccess: webAccess, connectedAccountPurposeBindings: credentialBindings, run: deliverSlackMessage,
      },
      [SLACK_CHANNEL_ACTION_IDS.sessionStatus]: {
        title: 'Update Slack Session status', description: 'Post or edit a content-free Session work status in its exact Slack conversation.',
        surfaces: roles.sessionStatus.declaration.surfaces, dangerLevel: roles.sessionStatus.declaration.dangerLevel,
        inputSchema: roles.sessionStatus.declaration.input.schema.jsonSchema, resultSchema: roles.sessionStatus.declaration.resultSchema.jsonSchema,
        hostAccess: webAccess, connectedAccountPurposeBindings: credentialBindings, run: updateSlackSessionStatus,
      },
      [SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID]: {
        title: 'Run Slack Socket Mode worker', description: 'Run one observer attempt with the exact Connected Account binding.',
        surfaces: ['plugin'], inputSchema: workerInputSchema, hostAccess: socketAccess, connectedAccountPurposeBindings: credentialBindings,
        run: (input, context) => current().runWorkerAttempt(ConversationProviderConnectionReconciliationSnapshotV1Schema.parse(input), context),
      },
    },
    events: {
      [SLACK_AUTOMATION_MESSAGE_EVENT_ID]: { declaration: {
        kind: 'event', title: { key: 'plugins.channelSlack.text.slackConversationMessage', fallback: 'Slack conversation message' },
        description: { key: 'plugins.channelSlack.text.aSlackConversationMessageObservedThroughThe', fallback: 'A Slack conversation message observed through the selected Channels Socket Mode connection.' },
        payloadSchema: SLACK_AUTOMATION_MESSAGE_PAYLOAD_SCHEMA,
        automation: { v: 1, eligible: true, source: {
          sourceContractVersion: SLACK_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
          supportedObservationTransports: ['socket', 'durablePush'],
          webhookContributionRef: { pluginId: SLACK_PLUGIN_ID, localId: SLACK_EVENTS_WEBHOOK_ID }, sourceConfigSchema: SLACK_AUTOMATION_MESSAGE_SOURCE_CONFIG_SCHEMA,
          setupActionRef: { pluginId: SLACK_PLUGIN_ID, localId: SLACK_AUTOMATION_MESSAGE_SETUP_ACTION_ID },
        } },
      } },
      [CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1]: {
        declaration: { kind: 'subscription', target: { kind: 'plugin', event: {
          pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1,
        } } },
        handler: payload => {
          const parsed = ConversationProviderConnectionsInvalidatedV1Schema.safeParse(payload);
          if (!parsed.success) return;
          const target = parsed.data.connection;
          if (target === undefined || target.providerPluginId === SLACK_PLUGIN_ID) supervisor?.invalidateConnections(target?.connectionId);
        },
      },
    },
    // Machine roles (P03-MACHINE-ROLES §4.4): the Socket Mode supervisor is part of Work intake.
    machineRoles: { intake: { title: { key: 'plugins.channelSlack.text.slackChannels', fallback: 'Slack Channels' }, description: { key: 'plugins.channelSlack.text.slackSocketModeIngressOnThisMachine', fallback: 'Slack Socket Mode ingress on this Machine.' }, partOf: 'intake',
      backgroundServices: [SLACK_SOCKET_BACKGROUND_SERVICE_ID] } },
    backgroundServices: [{ declaration: { id: SLACK_SOCKET_BACKGROUND_SERVICE_ID, title: 'Slack Socket Mode supervisor' }, runner: context => current().run(context) }],
    contributesTo: { 'happier.channels': { providers: { [SLACK_CHANNEL_PROVIDER_CONTRIBUTION_ID]: protocol.contribute({ descriptor: { v: 1, displayName: 'Slack', description: { key: 'channels.slack.provider.description', fallback: 'An app in your workspace’s channels and DMs. You need its bot and app tokens.' } }, operations: {
      setup: roles.setup.bind(SLACK_CHANNEL_ACTION_IDS.setup), notificationDestinationSetup: roles.notificationDestinationSetup.bind(SLACK_CHANNEL_ACTION_IDS.notificationSetup),
      connectionTest: roles.connectionTest.bind(SLACK_CHANNEL_ACTION_IDS.connectionTest),
      endpointResolve: roles.endpointResolve.bind(SLACK_CHANNEL_ACTION_IDS.endpointResolve), principalResolve: roles.principalResolve.bind(SLACK_CHANNEL_ACTION_IDS.principalResolve),
      messageDeliver: roles.messageDeliver.bind(SLACK_CHANNEL_ACTION_IDS.messageDeliver),
      sessionStatus: roles.sessionStatus.bind(SLACK_CHANNEL_ACTION_IDS.sessionStatus),
      attachmentFetch: roles.attachmentFetch.bind(SLACK_CHANNEL_ACTION_IDS.attachmentFetch),
      automationEventAdmit: roles.automationEventAdmit.bind(SLACK_AUTOMATION_MESSAGE_ADMIT_ACTION_ID),
    } }) } } },
    setup() {
      if (supervisor) throw new Error('Slack Socket Mode supervisor is already active.');
      const next = createSlackSocketSupervisor();
      supervisor = next;
      return async () => { try { await next.dispose(); } finally { if (supervisor === next) supervisor = null; } };
    },
  });
}
export const slackPlugin: DefinedPlugin<string, Readonly<Record<string, ActionContract>>, Readonly<Record<string, readonly unknown[]>>> = createSlackPlugin();
export const { manifest: PLUGIN_MANIFEST, activate } = slackPlugin;
export const manifest = PLUGIN_MANIFEST;
