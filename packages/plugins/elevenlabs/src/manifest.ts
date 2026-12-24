import { definePlugin } from '@happier-dev/plugin-sdk';
import { VoiceCredentialSlotIdSchema } from '@happier-dev/plugin-sdk/voice';

import { ELEVENLABS_VOICE_PROVIDER_CONTRIBUTION_ID } from './constants.js';
import { ELEVENLABS_SETTINGS_SECTION } from './voiceSettingsPresentation.js';

const ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID = VoiceCredentialSlotIdSchema.parse('api_key');
const ELEVENLABS_PROCESSING_DISCLOSURE_KEY = 'settingsVoice.realtimeProviders.elevenLabs.privacyDisclosure';
const ELEVENLABS_PROCESSING_DISCLOSURE_FALLBACK = 'Audio and conversation content are sent from this device to ElevenLabs through the ElevenLabs client connection. Depending on the selected setup, Happier may also send ElevenLabs bounded agent instructions, client-tool definitions and results, and authentication or provisioning requests needed for the feature. Happier’s server may participate in hosted authentication and usage accounting, but neither Happier’s server nor relay carries the live conversation audio. ElevenLabs may process and retain received data under your ElevenLabs account settings and its terms. Voice context-sharing controls are separate from this provider processing.';

export const ELEVENLABS_PLUGIN = definePlugin({
  id: 'happier.voice.elevenlabs',
  version: '0.0.0',
  displayName: { key: 'plugin.elevenlabs.name', fallback: 'ElevenLabs Voice' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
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
  hostAccess: { required: [], optional: [] },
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
    [ELEVENLABS_VOICE_PROVIDER_CONTRIBUTION_ID]: {
      declaration: {
        title: { key: 'plugins.elevenlabs.text.elevenlabsVoice', fallback: 'ElevenLabs Voice' },
        description: { key: 'settingsVoice.realtimeProviders.elevenLabs.description', fallback: 'Talk with ElevenLabs voices.' },
        mark: { kind: 'icon', name: 'waveform' },
        kind: 'conversation',
        roles: ['conversation_stt', 'conversation_tts', 'realtime_conversation', 'turn_control'],
        platforms: ['web', 'ios', 'android'],
        capabilities: {
          turn: {
            cancelResponse: false,
            bargeIn: false,
            exactMessage: true,
            interruptionPolicy: 'disabled',
          },

        },
        settings: {
          schemaVersion: 2,
          presentation: JSON.parse(JSON.stringify(ELEVENLABS_SETTINGS_SECTION)),
          privacyDisclosure: {
            key: ELEVENLABS_PROCESSING_DISCLOSURE_KEY,
            fallback: ELEVENLABS_PROCESSING_DISCLOSURE_FALLBACK,
          },
          privacyFacts: {
            audioDestination: 'ElevenLabs',
            processor: 'ElevenLabs',
            retention: { key: 'settingsVoice.pages.privacy.servicePolicy', fallback: 'Follows your service account settings and terms.' },
          },
          fields: [
            {
              id: 'billingMode',
              title: { key: 'bundledPlugins.shared.billingMode', fallback: 'Billing mode' },
              schema: {
                type: 'string',
                enum: ['happier', 'byo'],
              },
              default: 'byo',
              presentation: {
                control: 'select',
                options: [
                  { value: 'happier', title: { key: 'plugins.elevenlabs.text.legacyHappierHosted', fallback: 'Legacy Happier hosted' } },
                  { value: 'byo', title: { key: 'plugins.elevenlabs.text.bringYourOwnElevenlabsAccount', fallback: 'Bring your own ElevenLabs account' } },
                ],
              },
            },
            {
              id: 'tts',
              title: { key: 'plugins.elevenlabs.text.textToSpeechConfiguration', fallback: 'Text-to-speech configuration' },
              schema: {
                type: 'object',
                properties: {
                  voiceId: { type: 'string', minLength: 1, maxLength: 256 },
                  modelId: {
                    anyOf: [
                      { type: 'string', minLength: 1, maxLength: 256 },
                      { type: 'null' },
                    ],
                  },
                  voiceSettings: {
                    type: 'object',
                    properties: {
                      stability: {
                        anyOf: [
                          { type: 'number', minimum: 0, maximum: 1 },
                          { type: 'null' },
                        ],
                      },
                      similarityBoost: {
                        anyOf: [
                          { type: 'number', minimum: 0, maximum: 1 },
                          { type: 'null' },
                        ],
                      },
                      speed: {
                        anyOf: [
                          { type: 'number', minimum: 0.7, maximum: 1.2 },
                          { type: 'null' },
                        ],
                      },
                    },
                    required: [
                      'stability',
                      'similarityBoost',
                      'speed',
                    ],
                    additionalProperties: false,
                  },
                },
                required: ['voiceId', 'modelId', 'voiceSettings'],
                additionalProperties: false,
              },
              default: {
                voiceId: 'hpp4J3VqNfWAUOO0d1Us',
                modelId: null,
                voiceSettings: {
                  stability: null,
                  similarityBoost: null,
                  speed: null,
                },
              },
              presentation: { control: 'json' },
            },
            {
              id: 'agentId',
              title: { key: 'plugins.elevenlabs.text.elevenlabsAgentId', fallback: 'ElevenLabs Agent ID' },
              schema: {
                type: 'string',
                minLength: 0,
                maxLength: 256,
                pattern: '^[A-Za-z0-9_-]*$',
              },
              default: '',
              presentation: { control: 'text' },
            },
          ],
          readiness: [{
            kind: 'setting_nonempty',
            settingId: 'agentId',
            when: { settingId: 'billingMode', equals: 'byo' },
          }],
          actions: [
            {
              id: 'create-agent',
              title: { key: 'plugins.elevenlabs.text.createHappierVoiceAgent', fallback: 'Create Happier Voice agent' },
              placement: { kind: 'afterField', fieldId: 'agentId' },
              confirmation: {
                kind: 'required',
                title: { key: 'plugins.elevenlabs.text.createElevenlabsAgentQuestion', fallback: 'Create ElevenLabs agent?' },
                description: { key: 'plugins.elevenlabs.text.createsAHappierVoiceAgentAndIts', fallback: 'Creates a Happier Voice agent and its client tools in the selected ElevenLabs account.' },
                confirmLabel: { key: 'plugins.elevenlabs.text.createAgent', fallback: 'Create agent' },
              },
              patchFieldIds: ['agentId'],
            },
            {
              id: 'update-agent',
              title: { key: 'plugins.elevenlabs.text.updateHappierVoiceAgent', fallback: 'Update Happier Voice agent' },
              placement: { kind: 'afterField', fieldId: 'agentId' },
              enabledWhen: { kind: 'setting_nonempty', settingId: 'agentId' },
              confirmation: {
                kind: 'required',
                title: { key: 'plugins.elevenlabs.text.updateElevenlabsAgentQuestion', fallback: 'Update ElevenLabs agent?' },
                description: { key: 'plugins.elevenlabs.text.reconcilesTheConfiguredHappierVoiceAgentAnd', fallback: 'Reconciles the configured Happier Voice agent and its client tools in the selected ElevenLabs account.' },
                confirmLabel: { key: 'plugins.elevenlabs.text.updateAgent', fallback: 'Update agent' },
              },
              patchFieldIds: ['agentId'],
            },
          ],
        },
        credentials: {
          slot: {
            id: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
            purpose: 'voice.client-auth.elevenlabs',
            title: { key: 'plugins.elevenlabs.text.elevenlabsApiKey', fallback: 'ElevenLabs API key' },
            description: { key: 'plugins.elevenlabs.text.usedOnlyForByoConversationAuthenticationVoice', fallback: 'Used only for BYO conversation authentication, voice catalogs, and explicit agent settings actions.' },
          },
          requirement: {
            kind: 'when_setting_equals',
            settingId: 'billingMode',
            value: 'byo',
          },
          sources: [{
            kind: 'savedSecret',
            secretKinds: ['apiKey'],
            operationProjections: [
              { kind: 'recipientCredential', operation: 'signed-url', phase: 'prepare', format: 'raw' },
              { kind: 'recipientCredential', operation: 'conversation-token', phase: 'prepare', format: 'raw' },
              { kind: 'recipientCredential', operation: 'agent', phase: 'prepare', format: 'raw' },
              { kind: 'recipientCredential', operation: 'voices', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'agents', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'agent', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'tools', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'create-tool', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'delete-tool', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'create-agent', phase: 'settings', format: 'raw' },
              { kind: 'recipientCredential', operation: 'update-agent', phase: 'settings', format: 'raw' },
            ],
          }],
          hostMediated: { operations: [
            {
              id: 'signed-url',
              purpose: 'voice.client-auth.signed-url',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'read',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/conversation/get-signed-url',
                queryTemplate: [],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'GET',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: { agentId: { type: 'string', minLength: 1, maxLength: 256 } },
                  required: ['agentId'],
                  additionalProperties: false,
                },
                mapping: [{ parameter: 'agentId', target: { kind: 'query', name: 'agent_id' } }],
              },
              response: { maxBytes: 32768, contentTypes: ['application/json'] },
            },
            {
              id: 'conversation-token',
              purpose: 'voice.client-auth.sdk-token',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'read',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/conversation/token',
                queryTemplate: [],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'GET',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: { agentId: { type: 'string', minLength: 1, maxLength: 256 } },
                  required: ['agentId'],
                  additionalProperties: false,
                },
                mapping: [{ parameter: 'agentId', target: { kind: 'query', name: 'agent_id' } }],
              },
              response: { maxBytes: 32768, contentTypes: ['application/json'] },
            },
            {
              id: 'voices',
              purpose: 'voice.catalog.voices',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'read',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v2/voices',
                queryTemplate: [{ name: 'page_size', value: '100' }, { name: 'include_total_count', value: 'false' }],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'GET',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: { type: 'object', properties: {
                  nextPageToken: { type: 'string', minLength: 1 },
                  voiceId: { type: 'string', minLength: 1, maxLength: 256 },
                }, additionalProperties: false },
                mapping: [
                  { parameter: 'nextPageToken', target: { kind: 'query', name: 'next_page_token' } },
                  { parameter: 'voiceId', target: { kind: 'query', name: 'voice_ids' } },
                ],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
            {
              id: 'agents',
              purpose: 'voice.provision.agents.list',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'read',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/agents',
                queryTemplate: [
                  { name: 'page_size', value: '50' },
                  { name: 'search', value: 'Happier Voice' },
                ],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'GET',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: {
                    cursor: { type: 'string', minLength: 1, maxLength: 512 },
                  },
                  additionalProperties: false,
                },
                mapping: [{ parameter: 'cursor', target: { kind: 'query', name: 'cursor' } }],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
            {
              id: 'agent',
              purpose: 'voice.provision.agent.get',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'read',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/agents/{agentId}',
                queryTemplate: [],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'GET',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: {
                    agentId: { type: 'string', minLength: 1, maxLength: 256 },
                  },
                  required: ['agentId'],
                  additionalProperties: false,
                },
                mapping: [{
                  parameter: 'agentId',
                  target: { kind: 'path', placeholder: 'agentId', encoding: 'uri_component' },
                }],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
            {
              id: 'tools',
              purpose: 'voice.provision.tools.list',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'read',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/tools',
                queryTemplate: [{ name: 'page_size', value: '100' }],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'GET',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: {
                    cursor: { type: 'string', minLength: 1, maxLength: 512 },
                  },
                  additionalProperties: false,
                },
                mapping: [{ parameter: 'cursor', target: { kind: 'query', name: 'cursor' } }],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
            {
              id: 'create-tool',
              purpose: 'voice.provision.tool.create',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'mutation',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/tools',
                queryTemplate: [],
                headerTemplate: [
                  { name: 'accept', value: 'application/json' },
                  { name: 'content-type', value: 'application/json' },
                ],
                bodyTemplate: { kind: 'json', value: {} },
                method: 'POST',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 524288,
                contentTypes: ['application/json'],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: { body: { type: 'object', additionalProperties: true } },
                  required: ['body'],
                  additionalProperties: false,
                },
                mapping: [{ parameter: 'body', target: { kind: 'body', pointer: '' } }],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
            {
              id: 'delete-tool',
              purpose: 'voice.provision.tool.delete',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'mutation',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/tools/{toolId}',
                queryTemplate: [{ name: 'force', value: 'false' }],
                headerTemplate: [{ name: 'accept', value: 'application/json' }],
                bodyTemplate: { kind: 'none' },
                method: 'DELETE',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 0,
                contentTypes: [],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: {
                    toolId: { type: 'string', minLength: 1, maxLength: 256 },
                  },
                  required: ['toolId'],
                  additionalProperties: false,
                },
                mapping: [{
                  parameter: 'toolId',
                  target: { kind: 'path', placeholder: 'toolId', encoding: 'uri_component' },
                }],
              },
              response: { maxBytes: 0, contentTypes: [] },
            },
            {
              id: 'create-agent',
              purpose: 'voice.provision.agent.create',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'mutation',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/agents/create',
                queryTemplate: [],
                headerTemplate: [
                  { name: 'accept', value: 'application/json' },
                  { name: 'content-type', value: 'application/json' },
                ],
                bodyTemplate: { kind: 'json', value: {} },
                method: 'POST',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 524288,
                contentTypes: ['application/json'],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: { body: { type: 'object', additionalProperties: true } },
                  required: ['body'],
                  additionalProperties: false,
                },
                mapping: [{ parameter: 'body', target: { kind: 'body', pointer: '' } }],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
            {
              id: 'update-agent',
              purpose: 'voice.provision.agent.update',
              credentialSlotId: ELEVENLABS_API_KEY_VOICE_CREDENTIAL_SLOT_ID,
              effect: 'mutation',
              request: {
                origin: 'https://api.elevenlabs.io',
                pathTemplate: '/v1/convai/agents/{agentId}',
                queryTemplate: [],
                headerTemplate: [
                  { name: 'accept', value: 'application/json' },
                  { name: 'content-type', value: 'application/json' },
                ],
                bodyTemplate: { kind: 'json', value: {} },
                method: 'PATCH',
                credential: { kind: 'httpHeader', name: 'xi-api-key', format: 'raw' },
                redirect: 'error',
                maxBodyBytes: 524288,
                contentTypes: ['application/json'],
              },
              parameters: {
                schema: {
                  type: 'object',
                  properties: {
                    agentId: { type: 'string', minLength: 1, maxLength: 256 },
                    body: { type: 'object', additionalProperties: true },
                  },
                  required: ['agentId', 'body'],
                  additionalProperties: false,
                },
                mapping: [
                  { parameter: 'agentId', target: { kind: 'path', placeholder: 'agentId', encoding: 'uri_component' } },
                  { parameter: 'body', target: { kind: 'body', pointer: '' } },
                ],
              },
              response: { maxBytes: 2097152, contentTypes: ['application/json'] },
            },
          ] },
        },
        client: {
          artifactId: 'voice-runtime',
          exportName: 'activate',
        },
      },
    },
  },
});

export const PLUGIN_MANIFEST = ELEVENLABS_PLUGIN.manifest;
