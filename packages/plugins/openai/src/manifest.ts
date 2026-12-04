import { definePlugin } from '@happier-dev/plugin-sdk';
import { VoiceCredentialSlotIdSchema } from '@happier-dev/plugin-sdk/voice';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

import { openAiConnectedAccountRuntime } from './auth/connectedAccountRuntime.js';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from './auth/service.js';
import { OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID } from './constants.js';
import { OPENAI_REALTIME_SETTINGS_SECTION } from './voiceSettingsPresentation.js';

const OPENAI_API_KEY_CREDENTIAL_SLOT_ID = VoiceCredentialSlotIdSchema.parse('api_key');

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: OPENAI_CONNECTED_ACCOUNT_SERVICE.pluginId,
  version: '0.0.0',
  displayName: 'OpenAI Realtime Voice',
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'service-mark': { kind: 'asset', path: 'assets/service-mark.svg', contentType: 'image/svg+xml' },
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  connectedAccountDescriptors: {
    [OPENAI_CONNECTED_ACCOUNT_SERVICE.localId]: {
      declaration: {
        title: 'OpenAI API key',
        ui: { iconResourceId: 'service-mark', setup: { order: 4, firstRun: false, catalogDescription: { key: 'connectedServicesSettings.catalogOpenAi', fallback: 'Pay per use, billed to your OpenAI organization.' } } },
        authentication: {
          defaultModeId: 'api-key',
          modes: [{
            id: 'api-key',
            kind: 'manual',
            apiKey: true,
            setup: {
              url: 'https://platform.openai.com/api-keys',
              checklist: ['Choose the OpenAI API project you want to use and create a secret API key.', 'Copy the key when it is shown and paste it here.'],
              createKeyTitle: 'Open OpenAI API keys',
            },
            accountDirectSave: true,
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            outcomeReconciliation: 'none',
            fields: [{
              id: 'token',
              title: 'OpenAI API key',
              schema: { type: 'string', minLength: 1 },
              secret: true,
            }],
          }],
        },
      },
      runtime: openAiConnectedAccountRuntime,
    },
  },
  ui: {
    translations: [
      { locale: "en", resourceId: "i18n-en" },
      { locale: "ru", resourceId: "i18n-ru" },
      { locale: "pl", resourceId: "i18n-pl" },
      { locale: "es", resourceId: "i18n-es" },
      { locale: "fr", resourceId: "i18n-fr" },
      { locale: "it", resourceId: "i18n-it" },
      { locale: "pt", resourceId: "i18n-pt" },
      { locale: "ca", resourceId: "i18n-ca" },
      { locale: "de", resourceId: "i18n-de" },
      { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
      { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
      { locale: "ja", resourceId: "i18n-ja" },
    ],
  },
  voiceProviders: {
    [OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID]: {
      declaration: {
      title: 'OpenAI Realtime Voice',
      description: { key: 'settingsVoice.realtimeProviders.openai.description', fallback: 'Uses your OpenAI account or API key' },
      mark: { kind: 'connected_service', serviceId: 'openai' },
      kind: 'conversation',
      roles: ['conversation_stt', 'conversation_tts', 'realtime_conversation', 'turn_control'],
      platforms: ['web', 'ios', 'android'],
      capabilities: {
        turn: { cancelResponse: true, bargeIn: true, clearInput: true },

      },
      credentials: {
        slot: {
          id: OPENAI_API_KEY_CREDENTIAL_SLOT_ID,
          purpose: 'voice.client-auth',
          title: 'OpenAI credential',
          description: 'Credential used to mint short-lived OpenAI Realtime client authentication.',
        },
        requirement: { kind: 'when_setting_equals', settingId: 'billingMode', value: 'byo' },
        sources: [{
          kind: 'savedSecret',
          secretKinds: ['apiKey'],
          operationProjections: [{
            kind: 'recipientCredential',
            operation: 'client-auth',
            phase: 'prepare',
            format: 'bearer',
          }],
        }, {
          kind: 'connectedAccount',
          service: OPENAI_CONNECTED_ACCOUNT_SERVICE,
          operationProjections: [{
            kind: 'materializedHttpHeaders',
            operation: 'client-auth',
            phase: 'prepare',
            request: {
              kind: 'httpHeaders',
              origin: 'https://api.openai.com',
              headerNames: ['authorization'],
            },
            requiredHeaderNames: ['authorization'],
            allowedHeaderNames: ['authorization'],
          }],
        }, {
          kind: 'connectedAccount',
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          operationProjections: [{
            kind: 'materializedHttpHeaders',
            operation: 'client-auth',
            phase: 'prepare',
            request: {
              kind: 'httpHeaders',
              origin: 'https://api.openai.com',
              headerNames: ['authorization', 'chatgpt-account-id'],
            },
            requiredHeaderNames: ['authorization'],
            allowedHeaderNames: ['authorization', 'chatgpt-account-id'],
          }],
        }],
        hostMediated: {
          operations: [{
            id: 'client-auth',
            purpose: 'voice.client-auth',
            credentialSlotId: OPENAI_API_KEY_CREDENTIAL_SLOT_ID,
            effect: 'read',
            request: {
              origin: 'https://api.openai.com',
              pathTemplate: '/v1/realtime/client_secrets',
              queryTemplate: [],
              headerTemplate: [
                { name: 'accept', value: 'application/json' },
                { name: 'content-type', value: 'application/json' },
              ],
              bodyTemplate: { kind: 'json', value: {} },
              method: 'POST',
              credential: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
              redirect: 'error',
              maxBodyBytes: 65536,
              contentTypes: ['application/json'],
            },
            parameters: {
              schema: {
                type: 'object',
                properties: {
                  body: { type: 'object', additionalProperties: true },
                },
                required: ['body'],
                additionalProperties: false,
              },
              mapping: [{ parameter: 'body', target: { kind: 'body', pointer: '' } }],
            },
            response: { maxBytes: 65536, contentTypes: ['application/json'] },
          }],
        },
      },
      settings: {
        schemaVersion: 1,
        presentation: JSON.parse(JSON.stringify(OPENAI_REALTIME_SETTINGS_SECTION)),
        fields: [{
          id: 'billingMode',
          title: 'Billing mode',
          schema: { type: 'string', enum: ['byo', 'happier', 'custom'] },
          default: 'byo',
          presentation: {
            control: 'select',
            options: [
              { value: 'byo', title: 'My OpenAI account' },
              { value: 'happier', title: 'Happier hosted' },
              { value: 'custom', title: 'Custom endpoint' },
            ],
          },
        }, {
          id: 'providerConnectionId',
          title: 'Provider connection',
          schema: { type: 'string', maxLength: 256 },
          default: '',
          presentation: { control: 'text' },
        }, {
          id: 'model',
          title: 'Model',
          schema: {
            type: 'object',
            oneOf: [{
              type: 'object',
              properties: {
                kind: { const: 'pinned' },
                id: { type: 'string', minLength: 1, maxLength: 128 },
              },
              required: ['kind', 'id'],
              additionalProperties: false,
            }, {
              type: 'object',
              properties: {
                kind: { const: 'moving_alias' },
                id: { const: 'gpt-realtime' },
              },
              required: ['kind', 'id'],
              additionalProperties: false,
            }],
          },
          default: { kind: 'pinned', id: 'gpt-realtime-2.1' },
          presentation: { control: 'json' },
        }, {
          id: 'voice',
          title: 'Voice',
          schema: { type: 'string', minLength: 1, maxLength: 128 },
          default: 'marin',
          presentation: { control: 'text' },
        }, {
          id: 'instructions',
          title: 'Instructions',
          schema: { type: 'string', maxLength: 10_000 },
          default: '',
          presentation: { control: 'textarea' },
        }, {
          id: 'turnDetection',
          title: 'Turn detection',
          schema: { type: 'string', enum: ['server_vad', 'semantic_vad', 'manual'] },
          default: 'server_vad',
          presentation: {
            control: 'select',
            options: [
              { value: 'server_vad', title: 'Server voice activity detection' },
              { value: 'semantic_vad', title: 'Semantic voice activity detection' },
              { value: 'manual', title: 'Manual' },
            ],
          },
        }, {
          id: 'inputTranscriptionModel',
          title: 'Input transcription model',
          schema: { type: 'string', maxLength: 128 },
          default: '',
          presentation: { control: 'text' },
        }],
        privacyDisclosure: {
          key: 'settingsVoice.realtimeProviders.openai.realtimePrivacyDisclosure',
          fallback: 'Happier hosted voice sends audio and conversation content to the configured Happier voice bridge and its third-party speech and model providers. Those providers can process the content outside Happier’s end-to-end encryption. With your own OpenAI account, audio and conversation content go directly to OpenAI over WebRTC under that account’s settings and terms. A custom endpoint sends audio and conversation content directly to the selected Provider connection. Any mode may share enabled Voice context, tool definitions, and tool results with the processors.',
        },
        privacyFacts: {
          audioDestination: 'OpenAI, the Happier voice bridge, or the selected custom Provider connection',
          processor: 'OpenAI or the hosted speech and model providers',
          retention: { key: 'settingsVoice.pages.privacy.servicePolicy', fallback: 'Follows your service account settings and terms.' },
        },
      },
        client: {
          artifactId: 'voice-runtime-web',
          exportName: 'activate',
        },
      },
    },
  },
});
