import { readPluginTranslationResources } from '../../../../scripts/testing/readPluginTranslationResources.js';

import { CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1, ConversationProvidersContributionProtocolV1, ConversationProviderDescriptorV1Schema } from '@happier-dev/channels-protocol/v1';
import { assertConversationProviderContributionV1 } from '@happier-dev/channels-protocol/testing/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginActionContributionV2Schema, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { resolveEffectiveInputFields } from '@happier-dev/plugin-sdk/actions/input-hints';
import { activate } from './activate.js';
import { TELEGRAM_REMEDIATE_INPUT_PROTOCOL_SCHEMA, TELEGRAM_SETUP_INPUT_PROTOCOL_SCHEMA } from './channelActions.js';
import {
  TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
  TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID,
  TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
  TELEGRAM_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
  TELEGRAM_BOT_CREDENTIAL_PURPOSE,
  TELEGRAM_CHANNEL_ACTION_IDS,
  TELEGRAM_CHANNEL_PROVIDER_CONTRIBUTION_ID,
  TELEGRAM_UPDATES_WEBHOOK_ID,
  TELEGRAM_UPDATES_WEBHOOK_VERIFIER,
} from './constants.js';
import { PLUGIN_MANIFEST } from './manifest.js';

const PACKAGED_UI_TRANSLATIONS = readPluginTranslationResources(new URL('../', import.meta.url), PLUGIN_MANIFEST);
const PACKAGED_UI_TRANSLATION_BUNDLES = Object.entries(PACKAGED_UI_TRANSLATIONS).map(([locale, messages]) => ({ locale, messages }));

const telegramAccount = Object.freeze({
  service: Object.freeze({ pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }),
  accountId: 'bot:123',
});
const telegramSetupInput = Object.freeze({ credentialRef: telegramAccount });

const TELEGRAM_CHANNEL_PROVIDER_OPERATIONS = Object.freeze({
  notificationDestinationSetup: TELEGRAM_CHANNEL_ACTION_IDS.notificationSetup,
  setup: TELEGRAM_CHANNEL_ACTION_IDS.setup,
  setupRemediation: TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation,
  webhookRegistration: TELEGRAM_CHANNEL_ACTION_IDS.webhookRegister,
  webhookRemoval: TELEGRAM_CHANNEL_ACTION_IDS.webhookRelease,
  connectionTest: TELEGRAM_CHANNEL_ACTION_IDS.connectionTest,
  endpointResolve: TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve,
  observationsPoll: TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll,
  automationEventAdmit: TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
  messageDeliver: TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver,
  attachmentFetch: TELEGRAM_CHANNEL_ACTION_IDS.attachmentFetch,
});

function response(value: unknown): Readonly<{
  status: number;
  finalUrl: string;
  headers: Readonly<Record<string, string>>;
  body: Uint8Array;
}> {
  return {
    status: 200,
    finalUrl: 'https://api.telegram.org/',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(value)),
  };
}

function coreContext(services: Readonly<{
  connectedAccounts: Partial<PluginInvocationContext['services']['connectedAccounts']>;
  http: Partial<PluginInvocationContext['services']['http']>;
}>): PluginInvocationContext {
  return {
    plugin: { id: 'happier.channel.telegram', version: '0.0.0' },
    contribution: {
      id: TELEGRAM_CHANNEL_ACTION_IDS.setup,
      qualifiedId: `happier.channel.telegram/actions/${TELEGRAM_CHANNEL_ACTION_IDS.setup}`,
    },
    surface: 'plugin',
    caller: {
      kind: 'plugin',
      pluginId: 'happier.channels',
      contribution: {
        id: 'connection-setup-v1',
        qualifiedId: 'happier.channels/actions/connection-setup-v1',
      },
      occurrenceId: 'telegram-activation-fixture-generation',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'telegram-activation-fixture-generation', installSource: 'npm' },
      materialization: {
        machineId: 'telegram-activation-fixture-machine',
        materializationId: 'telegram-activation-fixture-materialization',
        pluginId: 'happier.channels',
      },
    },
    invokedAtMs: 1_700_000_000_000,
    signal: new AbortController().signal,
    // This fixture only supplies the two genuine system boundaries consumed by
    // the provider Action; its host-stamped caller and cancellation are real.
    services: services as PluginInvocationContext['services'],
  };
}

describe('Telegram Channel plugin activation', () => {
  it.each([
    ['registers the webhook on the press that creates the connection', TELEGRAM_CHANNEL_ACTION_IDS.webhookRegister],
    ['removes the webhook on the press of "Remove webhook"', TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation],
    ['clears the address at Telegram on the press that deletes the connection', TELEGRAM_CHANNEL_ACTION_IDS.webhookRelease],
  ])('%s, and asks everybody else', (_name, actionId) => {
    const action = PluginActionContributionV2Schema.parse(
      PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === actionId));
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', undefined, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', undefined, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(action, 'agent')).toBe(true);
  });

  it('publishes the BotFather guide before setup or Connected Account materialization', () => {
    const declaration = PLUGIN_MANIFEST.contributes.targetedPluginContributions?.find(entry => entry.id === TELEGRAM_CHANNEL_PROVIDER_CONTRIBUTION_ID);
    const descriptor = ConversationProviderDescriptorV1Schema.parse(declaration?.descriptor);
    expect(descriptor).toMatchObject({ setupGuidance: {
      externalUrl: 'https://t.me/BotFather',
      steps: [
        { externalUrl: 'https://t.me/BotFather' },
        { externalUrl: 'https://core.telegram.org/bots/tutorial#obtain-your-bot-token',
          copyableValues: [{ value: '/newbot' }] },
        { title: expect.objectContaining({ fallback: expect.any(String) }) },
        { title: expect.objectContaining({ fallback: expect.stringContaining('Manage Topics') }) },
      ],
    } });
    expect(JSON.stringify(descriptor)).not.toMatch(/credentialRef|providerConfig|integrationPrincipal|pairingDeepLinkTemplate/);
  });

  it('declares the Event after Channels durably owns its shared-offset obligation', () => {
    expect(PLUGIN_MANIFEST.contributes.events).toEqual([expect.objectContaining({
      id: TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID,
      kind: 'event',
      automation: expect.objectContaining({
        eligible: true,
        source: expect.objectContaining({
          strangersCanWrite: true,
          sourceContractVersion: TELEGRAM_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION,
          supportedObservationTransports: ['checkpointedPull', 'durablePush'],
          setupActionRef: {
            pluginId: 'happier.channel.telegram',
            localId: TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
          },
        }),
      }),
    })]);
    const setup = PLUGIN_MANIFEST.contributes.actions?.find(
      ({ id }) => id === TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
    );
    expect(setup).toMatchObject({ surfaces: ['ui', 'plugin', 'agent', 'mcp', 'cli'], dangerLevel: 'safe', readOnly: true });
    expect(setup?.confirmation).toBeUndefined();
    expect(PLUGIN_MANIFEST.contributes.actions?.find(
      ({ id }) => id === TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
    )).toMatchObject({ surfaces: ['plugin'], dangerLevel: 'writesRemote' });
  });

  it('publishes the complete plugin-owned UI translation bundles', () => {
    expect(PLUGIN_MANIFEST.contributes.ui?.translations?.map(({ locale }) => locale).sort())
      .toEqual(PACKAGED_UI_TRANSLATION_BUNDLES.map(({ locale }) => locale).sort());
  });

  it('translates every text of the Telegram setup form in each packaged locale', () => {
    const setup = PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === TELEGRAM_CHANNEL_ACTION_IDS.setup);
    type Text = string | Readonly<{ key: string; fallback: string }>;
    type Field = Readonly<{ path: string; title?: Text; description?: Text; placeholder?: Text;
      options?: readonly Readonly<{ value: string; label: Text }>[] }>;
    const hints = setup?.inputHints as Readonly<{ title?: Text; description?: Text; submitLabel?: Text; fields: readonly Field[] }>;
    const texts: [string, Text | undefined][] = [['title', hints.title], ['description', hints.description],
      ['submitLabel', hints.submitLabel], ...hints.fields.flatMap(field => [
        [`${field.path}.title`, field.title], [`${field.path}.description`, field.description],
        [`${field.path}.placeholder`, field.placeholder],
        ...(field.options ?? []).map(option => [`${field.path}.${option.value}`, option.label]),
      ] as [string, Text | undefined][])];
    const untranslated = texts.flatMap(([where, text]) => {
      if (text === undefined) return [];
      if (typeof text === 'string') return [`${where}: plain text`];
      const missing = PACKAGED_UI_TRANSLATION_BUNDLES.filter(({ messages }) => !messages[text.key]?.trim());
      return missing.length ? [`${where}: ${missing.map(({ locale }) => locale).join(', ')}`] : [];
    });
    expect(untranslated).toEqual([]);
  });

  it('declares remote Telegram delivery and setup remediation as writesRemote', () => {
    const action = (id: string) => PLUGIN_MANIFEST.contributes.actions?.find((candidate) => candidate.id === id);

    for (const id of [
      TELEGRAM_CHANNEL_ACTION_IDS.setup,
      TELEGRAM_CHANNEL_ACTION_IDS.connectionTest,
      TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve,
      TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll,
    ]) {
      expect(action(id)?.dangerLevel).toBe('safe');
    }
    expect(action(TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver)?.dangerLevel).toBe('writesRemote');
    expect(action(TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation)).toMatchObject({
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { fallback: 'Remove Telegram webhook?' },
        confirmLabel: { fallback: 'Remove webhook' },
      },
    });
  });

  it('registers the polling and durable push provider roles and Connected Account runtime', async () => {
    assertConversationProviderContributionV1(PLUGIN_MANIFEST);
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions).toEqual([{
        id: 'telegram-provider',
        descriptor: expect.objectContaining({ v: 1, displayName: 'Telegram', setupGuidance: expect.any(Object) }),
        target: { pluginId: 'happier.channels', pointId: 'providers' },
        protocol: { id: 'happier.channels/providers', version: 1 },
        operations: TELEGRAM_CHANNEL_PROVIDER_OPERATIONS,
      }]);
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions?.[0]?.operations)
        .not.toHaveProperty('connectionStop');
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions?.[0]?.operations)
        .not.toHaveProperty('deliveryReconcile');
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions?.[0]?.operations)
        .not.toHaveProperty('principalResolve');
      expect(PLUGIN_MANIFEST.contributes.webhooks).toEqual([expect.objectContaining({
        id: TELEGRAM_UPDATES_WEBHOOK_ID,
        verifier: { kind: TELEGRAM_UPDATES_WEBHOOK_VERIFIER, routing: 'accountEndpoint' },
        handlerAction: { localId: TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive },
      })]);
      expect(testkit.registrations()).toEqual([
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.webhookRegister },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.webhookRelease },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive },
        { family: 'actions', localId: CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1 },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.notificationSetup },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.setup },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.connectionTest },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver },
        { family: 'actions', localId: TELEGRAM_CHANNEL_ACTION_IDS.attachmentFetch },
        { family: 'actions', localId: TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID },
        { family: 'actions', localId: TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID },
        { family: 'notificationChannels', localId: 'alerts' },
        { family: 'connectedAccountDescriptors', localId: 'telegram-bot' },
      ]);

      const setup = PLUGIN_MANIFEST.contributes.actions?.find(
        ({ id }) => id === TELEGRAM_CHANNEL_ACTION_IDS.setup,
      );
      expect(setup?.resultSchema).toEqual(
        ConversationProvidersContributionProtocolV1.operations.setup.declaration.resultSchema.jsonSchema,
      );
      expect(setup?.inputSchema).toEqual(TELEGRAM_SETUP_INPUT_PROTOCOL_SCHEMA.jsonSchema);
      expect(setup).toMatchObject({
        surfaces: ConversationProvidersContributionProtocolV1.operations.setup.declaration.surfaces,
        hostAccess: ['telegram-bot-api', TELEGRAM_BOT_CREDENTIAL_PURPOSE],
        inputHints: {
          fields: [
            {
              path: 'credentialRef',
              widget: 'select',
              connectedAccountOptions: true,
              required: true,
            },
            { path: 'transport', widget: 'select', defaultValue: 'checkpointedPull' },
            {
              path: 'telegramStatusNoticeSecret',
              inputType: { hostType: 'hostedWorkerSecret', consent: { service: 'always_on', purpose: 'channel_status_notice' } },
              visibleWhen: { op: 'eq', path: 'transport', value: 'durablePush' },
            },
          ],
        },
      });
      // The waking note is optional: webhook setup submits without a second token. When it is filled, its pin is exactly
      // the field the setup Action accepts.
      const setupHints = setup?.inputHints as Parameters<typeof resolveEffectiveInputFields>[0]['inputHints'];
      const noticeField = resolveEffectiveInputFields({ inputHints: setupHints }, { transport: 'durablePush' })
        .find(({ path }) => path === 'telegramStatusNoticeSecret');
      expect(noticeField).toMatchObject({ visible: true, required: false });
      expect(TELEGRAM_SETUP_INPUT_PROTOCOL_SCHEMA.parse({ ...telegramSetupInput, transport: 'durablePush',
        telegramStatusNoticeSecret: { resourceId: 'notice-secret', resourceRevision: 3 } }))
        .toMatchObject({ telegramStatusNoticeSecret: { resourceId: 'notice-secret', resourceRevision: 3 } });
      expect(resolveEffectiveInputFields({ inputHints: setupHints }, { transport: 'checkpointedPull' })
        .some(({ path }) => path === 'telegramStatusNoticeSecret')).toBe(false);
      // The cold Action projection widens `inputHints` to an opaque object, so
      // the declared field list is read through its published hint shape.
      const setupInputHintFields = (setup?.inputHints as
        | Readonly<{ fields?: readonly Readonly<{ widget?: string }>[] }>
        | undefined)?.fields;
      expect(setupInputHintFields).not.toContainEqual(expect.objectContaining({ widget: 'secret' }));
      expect((PLUGIN_MANIFEST.hostAccess?.required ?? []).filter(({ capability }) => capability === 'connectedAccounts'))
        .toEqual([expect.objectContaining({
          id: TELEGRAM_BOT_CREDENTIAL_PURPOSE,
          scope: {
            serviceRefs: ['telegram-bot'],
            operations: ['select', 'use'],
            materializationKinds: ['environment'],
          },
        })]);
      expect((PLUGIN_MANIFEST.contributes.actions ?? []).map(({ id }) => id)).toEqual([
        TELEGRAM_CHANNEL_ACTION_IDS.webhookRegister,
        TELEGRAM_CHANNEL_ACTION_IDS.webhookRelease,
        TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive,
        CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1,
        TELEGRAM_CHANNEL_ACTION_IDS.notificationSetup,
        TELEGRAM_CHANNEL_ACTION_IDS.setup,
        TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation,
        TELEGRAM_CHANNEL_ACTION_IDS.connectionTest,
        TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve,
        TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll,
        TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver,
        TELEGRAM_CHANNEL_ACTION_IDS.attachmentFetch,
        TELEGRAM_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
        TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
      ]);
      for (const action of PLUGIN_MANIFEST.contributes.actions ?? []) {
        expect(action.execution).toEqual({ target: 'daemon' });
      }
      const setupRemediation = PLUGIN_MANIFEST.contributes.actions?.find(
        ({ id }) => id === TELEGRAM_CHANNEL_ACTION_IDS.setupRemediation,
      );
      expect(setupRemediation).toMatchObject({
        inputSchema: TELEGRAM_REMEDIATE_INPUT_PROTOCOL_SCHEMA.jsonSchema,
        resultSchema: ConversationProvidersContributionProtocolV1.operations.setupRemediation
          .declaration.resultSchema.jsonSchema,
        surfaces: ConversationProvidersContributionProtocolV1.operations.setupRemediation.declaration.surfaces,
        dangerLevel: ConversationProvidersContributionProtocolV1.operations.setupRemediation.declaration.dangerLevel,
      });
      for (const [id, role] of [
        [TELEGRAM_CHANNEL_ACTION_IDS.connectionTest, ConversationProvidersContributionProtocolV1.operations.connectionTest],
        [TELEGRAM_CHANNEL_ACTION_IDS.endpointResolve, ConversationProvidersContributionProtocolV1.operations.endpointResolve],
        [TELEGRAM_CHANNEL_ACTION_IDS.observationsPoll, ConversationProvidersContributionProtocolV1.operations.observationsPoll],
        [TELEGRAM_CHANNEL_ACTION_IDS.messageDeliver, ConversationProvidersContributionProtocolV1.operations.messageDeliver],
        [TELEGRAM_CHANNEL_ACTION_IDS.attachmentFetch, ConversationProvidersContributionProtocolV1.operations.attachmentFetch],
      ] as const) {
        const action = PLUGIN_MANIFEST.contributes.actions?.find((candidate) => candidate.id === id);
        expect(action?.inputSchema).toEqual(role.declaration.input.schema.jsonSchema);
        expect(action?.resultSchema).toEqual(role.declaration.resultSchema.jsonSchema);
        expect(action?.surfaces).toEqual(role.declaration.surfaces);
        expect(action?.dangerLevel).toBe(role.declaration.dangerLevel);
      }
    } finally {
      await testkit.dispose();
    }
  });

  it('requires a host-stamped Channels caller before a provider Action can use credentials', async () => {
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      await expect(testkit.invokeAction(
        TELEGRAM_CHANNEL_ACTION_IDS.setup,
        telegramSetupInput,
        { surface: 'plugin' },
      )).rejects.toMatchObject({ code: 'telegram_channels_core_caller_required' });
    } finally {
      await testkit.dispose();
    }
  });

  it('rejects a setup credential reference outside the Telegram Connected Account service', async () => {
    const connectedAccounts = {
      materialize: vi.fn(),
    };
    const http = { request: vi.fn() };
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const setup = testkit.registration('actions', TELEGRAM_CHANNEL_ACTION_IDS.setup);
      if (!setup) throw new Error('Expected the Telegram setup Action registration');

      await expect(setup({
        credentialRef: {
          ...telegramAccount,
          service: { ...telegramAccount.service, pluginId: 'happier.channel.other' },
        },
      }, coreContext({ connectedAccounts, http }))).rejects.toMatchObject({
        code: 'telegram_setup_credential_invalid',
      });
      expect(connectedAccounts.materialize).not.toHaveBeenCalled();
      expect(http.request).not.toHaveBeenCalled();
    } finally {
      await testkit.dispose();
    }
  });

  it('uses the declared selected bot account for setup and returns only setup facts', async () => {
    const connectedAccounts = {
      materialize: vi.fn(async () => ({
        kind: 'environment' as const,
        env: { TELEGRAM_BOT_TOKEN: '123:bot-token' },
      })),
    };
    const http = {
      request: vi.fn(async (input: Readonly<{ url: string }>) => response(
        input.url.endsWith('/getWebhookInfo')
          ? { ok: true, result: { url: '', pending_update_count: 0 } }
          : {
              ok: true,
              result: {
                id: 123,
                is_bot: true,
                first_name: 'Happier Bot',
                username: 'HappierBot',
                can_read_all_group_messages: false,
              },
            },
      )),
    };
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const setup = testkit.registration('actions', TELEGRAM_CHANNEL_ACTION_IDS.setup);
      if (!setup) throw new Error('Expected the Telegram setup Action registration');

      await expect(setup(telegramSetupInput, coreContext({ connectedAccounts, http }))).resolves.toEqual({
        v: 1,
        credentialRef: telegramAccount,
        providerConnectionKey: 'telegram-bot:123',
        providerConfigVersion: 1,
        providerConfig: {
          botUsername: 'HappierBot',
          canReadAllGroupMessages: false,
        },
        integrationPrincipal: { id: '123', label: 'Happier Bot' },
        supportedTransports: ['checkpointedPull'],
        recommendedTransport: 'checkpointedPull',
        overlapSafety: 'providerExclusive',
        replayContinuity: 'checkpointed',
        outboundTextLimit: { maximum: 4096, unit: 'unicodeCodePoints', formatting: 'preservesNativeUnits' },
        // This bot has group privacy enabled, so Telegram withholds ordinary
        // group and supergroup messages. Setup carries that authenticated
        // truth so no binding can promise `allAllowedMessages` there.
        sharedEndpointInputModes: ['directMentionsOnly', 'addressedMessages'],
        setupGuidance: {
          externalUrl: 'https://t.me/BotFather',
          requiredPermissionsLabel: expect.any(String),
          // The bot answered, so the steps that made it are not repeated.
          steps: [
            { title: expect.objectContaining({ fallback: expect.stringContaining('Manage Topics') }) },
          ],
        },
        pairingDeepLinkTemplate: 'https://t.me/HappierBot?start={{token}}',
      });
      expect(connectedAccounts.materialize).toHaveBeenCalledWith(
        TELEGRAM_BOT_CREDENTIAL_PURPOSE,
        { kind: 'environment', keys: ['TELEGRAM_BOT_TOKEN'] },
        expect.objectContaining({ expectedAccount: telegramAccount }),
      );
    } finally {
      await testkit.dispose();
    }
  });

  it('rejects an active Telegram webhook during polling setup without deleting it', async () => {
    const connectedAccounts = {
      materialize: vi.fn(async () => ({
        kind: 'environment' as const,
        env: { TELEGRAM_BOT_TOKEN: '123:bot-token' },
      })),
    };
    const http = {
      request: vi.fn(async (input: Readonly<{ url: string }>) => response(
        input.url.endsWith('/getWebhookInfo')
          ? { ok: true, result: { url: 'https://other.example/telegram', pending_update_count: 2 } }
          : {
              ok: true,
              result: {
                id: 123,
                is_bot: true,
                first_name: 'Happier Bot',
                username: 'HappierBot',
              },
            },
      )),
    };
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const setup = testkit.registration('actions', TELEGRAM_CHANNEL_ACTION_IDS.setup);
      if (!setup) throw new Error('Expected the Telegram setup Action registration');

      await expect(setup(telegramSetupInput, coreContext({ connectedAccounts, http }))).resolves.toEqual({
        kind: 'requiresRemediation',
      });
      expect(http.request).toHaveBeenCalledTimes(2);
      expect(http.request.mock.calls.map(([input]) => input.url)).not.toContain(
        expect.stringContaining('/deleteWebhook'),
      );
    } finally {
      await testkit.dispose();
    }
  });

});
