import { setupTelegramNotificationDestination } from './channelActions.js';
import { TELEGRAM_MAX_MESSAGE_CODE_POINTS } from './telegramBotApi.js';
import {
  ConversationProvidersContributionProtocolV1,
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1,
  createConversationNotificationDeliveryV1,
  TELEGRAM_NOTIFICATION_CHANNEL_V1,
} from '@happier-dev/channels-protocol/v1';
import { definePlugin, type PluginApi, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginWebhookActionInputSchema, PluginWebhookActionResultSchema } from '@happier-dev/plugin-sdk/webhooks';

import { telegramAccountAuthentication } from './auth/account.js';
import { telegramConnectedAccountRuntime } from './auth/connectedAccountRuntime.js';
import {
  TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
  TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID,
  TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
  TELEGRAM_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
  TELEGRAM_BOT_CONNECTED_ACCOUNT_ID,
  TELEGRAM_BOT_CREDENTIAL_PURPOSE,
  TELEGRAM_BRAND_RESOURCE_ID,
  TELEGRAM_CHANNEL_ACTION_IDS,
  TELEGRAM_CHANNEL_PLUGIN_ID,
  TELEGRAM_CHANNEL_PROVIDER_CONTRIBUTION_ID,
  TELEGRAM_UPDATES_WEBHOOK_ID,
  TELEGRAM_UPDATES_WEBHOOK_VERIFIER,
} from './constants.js';
import { receiveTelegramWebhook } from './telegramWebhook.js';
import {
  admitTelegramAutomationEvent,
  TELEGRAM_AUTOMATION_MESSAGE_PAYLOAD_SCHEMA,
  TELEGRAM_AUTOMATION_MESSAGE_SETUP_INPUT_HINTS,
  TELEGRAM_AUTOMATION_MESSAGE_SOURCE_CONFIG_SCHEMA,
  TELEGRAM_AUTOMATION_MESSAGE_SETUP_INPUT_SCHEMA,
  TELEGRAM_AUTOMATION_MESSAGE_SETUP_RESULT_SCHEMA,
} from './automationEvents.js';
import {
  deliverTelegramHostMessage,
  deliverTelegramMessage,
  fetchTelegramAttachments,
  createTelegramObservationPoller,
  setupTelegramChatEventSource,
  registerTelegramWebhook,
  releaseTelegramWebhook,
  remediateTelegramWebhook,
  resolveTelegramEndpoint,
  TELEGRAM_REMEDIATE_INPUT_PROTOCOL_SCHEMA,
  TELEGRAM_SETUP_INPUT_PROTOCOL_SCHEMA,
  TELEGRAM_SETUP_GUIDANCE,
} from './channelActions.js';


const providers = ConversationProvidersContributionProtocolV1;

const notifications = createConversationNotificationDeliveryV1<PluginInvocationContext>({
  pluginId: TELEGRAM_CHANNEL_PLUGIN_ID,
  channelContributionId: TELEGRAM_NOTIFICATION_CHANNEL_V1.localId,
  credentialPurpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
  hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
  outboundTextLimit: { maximum: TELEGRAM_MAX_MESSAGE_CODE_POINTS, unit: 'unicodeCodePoints', formatting: 'preservesNativeUnits' },
  deliver: deliverTelegramHostMessage,
});

function createTelegramPluginDefinition() {
  const poller = createTelegramObservationPoller();
  return definePlugin({
  setup: () => () => poller.dispose(),
  id: TELEGRAM_CHANNEL_PLUGIN_ID,
  version: '0.0.0',
  displayName: { key: 'plugin.channelTelegram.name', fallback: 'Telegram Channels' },
  description: { key: 'plugin.channelTelegram.description', fallback: 'Connects Telegram bot conversations to Happier Channels.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  brand: { iconResourceId: TELEGRAM_BRAND_RESOURCE_ID },
  hostAccess: {
    required: [
      {
        id: 'telegram-bot-api',
        capability: 'network',
        reason: 'Verify the selected Telegram bot and inspect its polling transport through the Bot API.',
        scope: {
          targets: [{ kind: 'fixedOrigin', origin: 'https://api.telegram.org' }],
          methods: ['POST', 'GET'],
        },
      },
      {
        id: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
        capability: 'connectedAccounts',
        reason: 'Materialize the selected Telegram bot token only for Bot API calls.',
        scope: {
          serviceRefs: [TELEGRAM_BOT_CONNECTED_ACCOUNT_ID],
          operations: ['select', 'use'],
          materializationKinds: ['environment'],
        },
      },
    ],
    optional: [],
  },
  resources: {
    [TELEGRAM_BRAND_RESOURCE_ID]: {
      kind: 'asset',
      path: 'assets/brand.png',
      contentType: 'image/png',
    },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  },
  ui: {
    translations: [
      { locale: "en", resourceId: "i18n-en" },
      { locale: "de", resourceId: "i18n-de" },
      { locale: "ru", resourceId: "i18n-ru" },
      { locale: "pl", resourceId: "i18n-pl" },
      { locale: "es", resourceId: "i18n-es" },
      { locale: "fr", resourceId: "i18n-fr" },
      { locale: "it", resourceId: "i18n-it" },
      { locale: "pt", resourceId: "i18n-pt" },
      { locale: "ca", resourceId: "i18n-ca" },
      { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
      { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
      { locale: "ja", resourceId: "i18n-ja" },
    ],
  },
  connectedAccountDescriptors: {
    [TELEGRAM_BOT_CONNECTED_ACCOUNT_ID]: {
      declaration: {
        title: { key: 'plugins.channelTelegram.text.telegramBot', fallback: 'Telegram bot' },
        ui: { shortName: 'Telegram' },
        description: { key: 'plugins.channelTelegram.text.telegramBotAccountUsedForChannelSetup', fallback: 'The bot Happier reads and writes with in Telegram.' },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          defaultModeId: 'bot-token',
          modes: [
            {
              id: 'bot-token',
              kind: 'manual',
              setup: {
                url: 'https://t.me/BotFather',
                checklist: [{ key: 'plugins.channelTelegram.text.openTelegramBotfatherAndSendNewbotTo', fallback: 'Open [Telegram BotFather] and send /newbot to create a bot, or select an existing bot.' }, { key: 'plugins.channelTelegram.text.copyTheBotApiTokenIssuedBy', fallback: 'Copy the bot API token issued by BotFather and paste it here.' }],
                createKeyTitle: { key: 'plugins.channelTelegram.text.openTelegramBotfather', fallback: 'Open Telegram BotFather' },
              },
              credentialOrigin: 'authentication',
              directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
              title: { key: 'bundledPlugins.shared.botToken', fallback: 'Bot token' },
              outcomeReconciliation: 'none',
              fields: [
                {
                  id: 'token',
                  title: { key: 'bundledPlugins.shared.botToken', fallback: 'Bot token' },
                  description: { key: 'plugins.channelTelegram.text.tokenIssuedByTelegramBotfatherForThis', fallback: 'Token issued by Telegram BotFather for this bot.' },
                  schema: { type: 'string', minLength: 1 },
                  secret: true,
                },
              ],
            },
          ],
        },
      },
      runtime: telegramConnectedAccountRuntime,
      accountRuntime: telegramAccountAuthentication,
    },
  },
  notificationChannels: { [TELEGRAM_NOTIFICATION_CHANNEL_V1.localId]: { declaration: { title: 'Telegram', kind: 'plugin', metadata: { destinationSetup: { pluginId: TELEGRAM_CHANNEL_PLUGIN_ID, localId: TELEGRAM_CHANNEL_ACTION_IDS.notificationSetup } } }, sender: notifications.sender } },
  webhooks: {
    [TELEGRAM_UPDATES_WEBHOOK_ID]: {
      title: 'Telegram updates',
      verifier: { kind: TELEGRAM_UPDATES_WEBHOOK_VERIFIER, routing: 'accountEndpoint' },
      handlerAction: { localId: TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive },
    },
  },
  actions: {
    [TELEGRAM_CHANNEL_ACTION_IDS.webhookRegister]: {
      title: 'Register Telegram webhook',
      inputSchema: providers.operations.webhookRegistration.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.webhookRegistration.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.webhookRegistration.declaration.surfaces,
      dangerLevel: providers.operations.webhookRegistration.declaration.dangerLevel,
      // Creating the connection is the wish; its press answers for this step too.
      confirmationWhen: { presentUserUi: false },
      secretInputPaths: ['secretToken'],
      approvalInputCustody: 'live_only',
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE }],
      run: registerTelegramWebhook,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.webhookRelease]: {
      title: 'Clear a deleted connection’s Telegram webhook',
      inputSchema: providers.operations.webhookRemoval.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.webhookRemoval.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.webhookRemoval.declaration.surfaces,
      dangerLevel: providers.operations.webhookRemoval.declaration.dangerLevel,
      // Deleting the connection is the wish; its confirmation answers for this step too.
      confirmationWhen: { presentUserUi: false },
      changesAccount: true,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE }],
      run: releaseTelegramWebhook,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive]: {
      title: 'Receive a verified Telegram update',
      execution: { target: 'daemon' },
      surfaces: ['plugin'],
      inputSchema: PluginWebhookActionInputSchema.jsonSchema,
      resultSchema: PluginWebhookActionResultSchema.jsonSchema,
      run: receiveTelegramWebhook,
    },
    [CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1]: notifications.action,
    [TELEGRAM_CHANNEL_ACTION_IDS.notificationSetup]: {
      readsAccountContent: true,
      title: { key: 'plugins.channel.telegram.actions.notifications.setup', fallback: 'Choose Telegram notification destination' },
      surfaces: providers.operations.notificationDestinationSetup.declaration.surfaces,
      dangerLevel: providers.operations.notificationDestinationSetup.declaration.dangerLevel,
      inputSchema: providers.operations.notificationDestinationSetup.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.notificationDestinationSetup.declaration.resultSchema.jsonSchema,
      // The form a person sees through the Channels picker: the picker supplies the connection, they search for the place.
      inputHints: { description: { key: 'plugins.channelTelegram.text.findTheTelegramChatHappierSendsNotifications', fallback: 'Find the Telegram chat Happier sends notifications to.' }, submitLabel: { key: 'bundledPlugins.shared.search', fallback: 'Search' },
        fields: [{ path: 'connectionId', title: { key: 'bundledPlugins.shared.connection', fallback: 'Connection' }, widget: 'text', required: true, visibleWhen: { op: 'not', predicate: { op: 'truthy', path: 'connectionId' } } },
          { path: 'query', title: { key: 'plugins.channelTelegram.text.chat', fallback: 'Chat' }, description: { key: 'plugins.channelTelegram.text.aChatOrGroupYourBotIs', fallback: 'A chat or group your bot is in.' }, placeholder: { key: 'plugins.channelTelegram.text.releaseTeam', fallback: 'Release team' }, widget: 'text', required: true, visibleWhen: { op: 'not', predicate: { op: 'truthy', path: 'destination' } } }] },
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      run: setupTelegramNotificationDestination,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.setup]: {
      readsAccountContent: true,
      title: { key: 'plugins.channel.telegram.actions.telegram.prepare-bot', fallback: 'Set up Telegram Channels' },
      description: 'Verifies the selected Telegram bot for Channels setup.',
      inputSchema: TELEGRAM_SETUP_INPUT_PROTOCOL_SCHEMA.jsonSchema,
      resultSchema: providers.operations.setup.declaration.resultSchema.jsonSchema,
      // Core owns the present-user setup flow and persistence. This provider
      // returns only setup facts, so direct UI invocation would strand them.
      surfaces: providers.operations.setup.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      dangerLevel: providers.operations.setup.declaration.dangerLevel,
      inputHints: {
        title: { key: 'channels.telegram.setup.title', fallback: 'Connect Telegram' },
        description: {
          key: 'channels.telegram.setup.description',
          fallback: 'Choose the bot people will write to.',
        },
        submitLabel: { key: 'channels.telegram.setup.submit', fallback: 'Verify bot' },
        fields: [
          {
            path: 'credentialRef',
            title: { key: 'channels.telegram.setup.credential', fallback: 'Telegram bot account' },
            widget: 'select',
            connectedAccountOptions: true,
            required: true,
          },
          {
            path: 'transport',
            title: { key: 'channels.telegram.setup.transport', fallback: 'Receive messages' },
            description: {
              key: 'channels.telegram.setup.transport.description',
              fallback: 'If Telegram sends them, a message can wake a computer that is asleep. This works for one private chat, which you link with a code later. Regular checks also work for groups, but messages don’t wake the computer.',
            },
            widget: 'select',
            defaultValue: 'checkpointedPull',
            options: [
              { value: 'checkpointedPull', label: { key: 'channels.telegram.setup.transport.poll', fallback: 'Happier checks regularly' } },
              { value: 'durablePush', label: { key: 'channels.telegram.setup.transport.webhooks', fallback: 'Telegram sends them' } },
            ],
          },
          {
            // Webhooks reach the Home while your machine may be off. The Home reads this one saved token, with the
            // Saved Secret owner's channel_status_notice consent, only to tell the chat it is waking that machine. Optional:
            // without it messages still arrive, and an end-to-end encrypted Account can give the Home no token at all.
            path: 'telegramStatusNoticeSecret',
            title: { key: 'channels.telegram.setup.statusNoticeToken', fallback: 'Telegram bot token' },
            placeholder: { key: 'channels.telegram.setup.statusNoticeToken.placeholder', fallback: 'Paste the token from @BotFather' },
            widget: 'select',
            inputType: { hostType: 'hostedWorkerSecret', consent: { service: 'always_on', purpose: 'channel_status_notice' } },
            visibleWhen: { op: 'eq', path: 'transport', value: 'durablePush' },
          },
        ],
      },
      run: poller.setup,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation]: {
      title: { key: 'plugins.channel.telegram.actions.telegram.remove-webhook', fallback: 'Remove Telegram webhook' },
      description: 'Remove the selected bot’s webhook so Happier can use checkpointed polling.',
      inputSchema: TELEGRAM_REMEDIATE_INPUT_PROTOCOL_SCHEMA.jsonSchema,
      resultSchema: providers.operations.setupRemediation.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.setupRemediation.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      dangerLevel: providers.operations.setupRemediation.declaration.dangerLevel,
      // The form's "Remove webhook" press answers for it.
      confirmationWhen: { presentUserUi: false },
      changesAccount: true,
      confirmation: {
        title: { key: 'plugins.channelTelegram.text.removeTelegramWebhookQuestion', fallback: 'Remove Telegram webhook?' },
        body: { key: 'plugins.channelTelegram.text.telegramWillStopDeliveringNewUpdatesTo', fallback: 'Telegram will stop delivering new updates to the current webhook. Pending updates will not be discarded.' },
        confirmLabel: { key: 'plugins.channelTelegram.text.removeWebhook', fallback: 'Remove webhook' },
      },
      inputHints: {
        title: { key: 'channels.telegram.remediation.title', fallback: 'Remove Telegram webhook' },
        description: {
          key: 'channels.telegram.remediation.description',
          fallback: 'Select the Telegram bot whose webhook you want to remove. Telegram will stop delivering new updates to the current webhook. Pending updates will not be discarded.',
        },
        submitLabel: { key: 'channels.telegram.remediation.submit', fallback: 'Remove webhook' },
        fields: [
          {
            path: 'credentialRef',
            title: { key: 'channels.telegram.remediation.credential', fallback: 'Telegram bot account' },
            description: {
              key: 'channels.telegram.remediation.credential.description',
              fallback: 'Choose the existing Telegram bot Connected Account; bot tokens are never entered here.',
            },
            widget: 'select',
            connectedAccountOptions: true,
            required: true,
          },
        ],
      },
      run: remediateTelegramWebhook,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.connectionTest]: {
      readsAccountContent: true,
      title: { key: 'plugins.channel.telegram.actions.telegram.inspect-connection', fallback: 'Test Telegram Channel connection' },
      description: 'Tests the selected Telegram Channel connection.',
      inputSchema: providers.operations.connectionTest.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.connectionTest.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.connectionTest.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      dangerLevel: providers.operations.connectionTest.declaration.dangerLevel,
      run: poller.testConnection,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve]: {
      readsAccountContent: true,
      title: { key: 'plugins.channel.telegram.actions.telegram.choose-chat', fallback: 'Choose a Telegram chat' },
      description: 'Resolves a Telegram direct chat, group, supergroup, or topic for delivery; broadcast channels are unsupported.',
      inputSchema: providers.operations.endpointResolve.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.endpointResolve.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.endpointResolve.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      dangerLevel: providers.operations.endpointResolve.declaration.dangerLevel,
      run: resolveTelegramEndpoint,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll]: {
      title: 'Check Telegram for new messages',
      description: 'Asks Telegram for the chosen bot’s new messages.',
      inputSchema: providers.operations.observationsPoll.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.observationsPoll.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.observationsPoll.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      dangerLevel: providers.operations.observationsPoll.declaration.dangerLevel,
      run: poller.poll,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver]: {
      title: 'Deliver a Telegram Channel message',
      description: 'Delivers a message to the selected Telegram Channel destination.',
      inputSchema: providers.operations.messageDeliver.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.messageDeliver.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.messageDeliver.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      dangerLevel: providers.operations.messageDeliver.declaration.dangerLevel,
      run: deliverTelegramMessage,
    },
    [TELEGRAM_CHANNEL_ACTION_IDS.attachmentFetch]: {
      title: 'Fetch Telegram Channel attachments',
      description: 'Downloads admitted Telegram attachments when a Session materializes them.',
      inputSchema: providers.operations.attachmentFetch.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.attachmentFetch.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.attachmentFetch.declaration.surfaces,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE }],
      dangerLevel: providers.operations.attachmentFetch.declaration.dangerLevel,
      run: fetchTelegramAttachments,
    },
    [TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID]: {
      readsAccountContent: true,
      title: { key: 'plugins.channelTelegram.text.chooseATelegramChatToWatch', fallback: 'Choose a Telegram chat to watch' },
      description: 'Resolves a Telegram chat to immutable source facts for a Workflow Event.',
      surfaces: ['ui', 'plugin', 'agent', 'mcp', 'cli'],
      dangerLevel: 'safe',
      readOnly: true, returnsContent: 'none' as const,
      inputSchema: TELEGRAM_AUTOMATION_MESSAGE_SETUP_INPUT_SCHEMA,
      resultSchema: TELEGRAM_AUTOMATION_MESSAGE_SETUP_RESULT_SCHEMA,
      hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
      }],
      inputHints: TELEGRAM_AUTOMATION_MESSAGE_SETUP_INPUT_HINTS,
      run: setupTelegramChatEventSource,
    },
    [TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID]: {
      title: 'Admit Telegram Workflow Event',
      description: 'Admits one frozen Telegram Workflow Event obligation through the current source definitions.',
      surfaces: providers.operations.automationEventAdmit.declaration.surfaces,
      dangerLevel: providers.operations.automationEventAdmit.declaration.dangerLevel,
      inputSchema: providers.operations.automationEventAdmit.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.automationEventAdmit.declaration.resultSchema.jsonSchema,
      run: admitTelegramAutomationEvent,
    },
  },
  events: {
    [TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID]: {
      declaration: {
        kind: 'event',
        title: { key: 'plugins.channelTelegram.text.telegramChatMessage', fallback: 'Telegram chat message' },
        description: { key: 'plugins.channelTelegram.text.aTelegramChatMessageObservedThroughThe', fallback: 'A message in a Telegram chat.' },
        payloadSchema: TELEGRAM_AUTOMATION_MESSAGE_PAYLOAD_SCHEMA,
        automation: {
          v: 1,
          eligible: true,
          source: {
            // Anybody in the chat can write to it; Happier's allowed people are for conversations, not for this Event.
            strangersCanWrite: true,
            sourceContractVersion: TELEGRAM_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
            supportedObservationTransports: ['checkpointedPull', 'durablePush'],
            webhookContributionRef: { pluginId: TELEGRAM_CHANNEL_PLUGIN_ID, localId: TELEGRAM_UPDATES_WEBHOOK_ID },
            sourceConfigSchema: TELEGRAM_AUTOMATION_MESSAGE_SOURCE_CONFIG_SCHEMA,
            setupActionRef: {
              pluginId: TELEGRAM_CHANNEL_PLUGIN_ID,
              localId: TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
            },
          },
        },
      },
    },
  },
  contributesTo: {
    [CONVERSATION_CORE_PLUGIN_ID_V1]: {
      providers: {
        [TELEGRAM_CHANNEL_PROVIDER_CONTRIBUTION_ID]: providers.contribute({
          descriptor: { v: 1, displayName: 'Telegram', description: { key: 'channels.telegram.provider.description', fallback: 'A bot in a chat, group or channel. You need a bot token from @BotFather.' }, setupGuidance: TELEGRAM_SETUP_GUIDANCE },
          operations: {
            setup: providers.operations.setup.bind(TELEGRAM_CHANNEL_ACTION_IDS.setup),
            webhookRegistration: providers.operations.webhookRegistration.bind(TELEGRAM_CHANNEL_ACTION_IDS.webhookRegister),
            webhookRemoval: providers.operations.webhookRemoval.bind(TELEGRAM_CHANNEL_ACTION_IDS.webhookRelease),
            setupRemediation: providers.operations.setupRemediation.bind(
              TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation,
            ),
            notificationDestinationSetup: providers.operations.notificationDestinationSetup.bind(TELEGRAM_CHANNEL_ACTION_IDS.notificationSetup),
      connectionTest: providers.operations.connectionTest.bind(TELEGRAM_CHANNEL_ACTION_IDS.connectionTest),
            endpointResolve: providers.operations.endpointResolve.bind(TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve),
            observationsPoll: providers.operations.observationsPoll.bind(TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll),
            automationEventAdmit: providers.operations.automationEventAdmit.bind(
              TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
            ),
            messageDeliver: providers.operations.messageDeliver.bind(TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver),
            attachmentFetch: providers.operations.attachmentFetch.bind(TELEGRAM_CHANNEL_ACTION_IDS.attachmentFetch),
          },
        }),
      },
    },
  },
});
}

export const PLUGIN_MANIFEST = createTelegramPluginDefinition().manifest;

export function activate(api: PluginApi) {
  return createTelegramPluginDefinition().activate(api);
}
