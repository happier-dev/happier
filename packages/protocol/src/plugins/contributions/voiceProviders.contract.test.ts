import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { describe, expect, it } from 'vitest';

import {
  resolveVoiceSpeechEndpointPolicy,
  resolveVoiceSpeechSettingsCorrespondence,
  deriveVoiceCredentialBindingIdentityV1,
  resolveVoiceCredentialOperationAuthorization,
  resolveVoiceCredentialMediatedGrantDeclarationsV1,
  VoiceRawCredentialGrantDeclarationSchema,
  VoiceCredentialSlotIdSchema,
  VoiceProviderContributionSchema,
  VoiceProviderSettingsSchema,
  normalizeVoiceProviderContribution,
} from './voiceProviders.js';
import { PluginContributesV2Schema } from './v2.js';
import { createPluginManifestJsonSchemaV2 } from '../manifest/jsonSchema.js';
import { PluginManifestV2Schema } from '../manifest/v2.js';
import { compileProtocolJsonSchema } from '../actions/jsonSchemaCompiler.js';
import { HAPPIER_HOSTED_VOICE_CONTRIBUTION } from '../../voice/settings/hostedConversation.js';

const credential = Object.freeze({
  slot: {
    id: 'api_key',
    purpose: 'voice.speech',
    title: 'API key',
  },
  requirement: { kind: 'always' as const },
  sources: [{
    kind: 'savedSecret' as const,
    secretKinds: ['apiKey' as const],
    rawGrants: [{
      realm: 'daemon' as const,
      phase: 'speech' as const,
      request: {
        kind: 'httpHeaders' as const,
        origin: 'https://speech.googleapis.com',
        headerNames: ['authorization'],
      },
    }],
  }],
});

const reservedSttSettings = Object.freeze({
  schemaVersion: 2 as const,
  fields: Object.freeze([Object.freeze({
    id: 'model',
    title: 'Model',
    schema: Object.freeze({ type: 'string' as const, minLength: 1, maxLength: 512 }),
    default: 'speech-default',
    presentation: Object.freeze({ control: 'text' as const }),
  })]),
});

const reservedTtsFormatField = Object.freeze({
  id: 'format',
  title: 'Format',
  schema: Object.freeze({ type: 'string' as const, enum: Object.freeze(['mp3', 'wav'] as const) }),
  default: 'wav',
  presentation: Object.freeze({
    control: 'select' as const,
    options: Object.freeze([
      Object.freeze({ value: 'mp3', title: 'MP3' }),
      Object.freeze({ value: 'wav', title: 'WAV' }),
    ]),
  }),
});

const hostOperation = Object.freeze({
  id: 'catalog',
  purpose: 'voice.catalog',
  credentialSlotId: 'api_key',
  effect: 'read' as const,
  request: {
    origin: 'https://speech.googleapis.com',
    pathTemplate: '/v1/catalog',
    queryTemplate: [],
    headerTemplate: [],
    bodyTemplate: { kind: 'none' as const },
    method: 'GET' as const,
    credential: { kind: 'httpHeader' as const, name: 'authorization', format: 'bearer' as const },
    redirect: 'error' as const,
    maxBodyBytes: 0,
    contentTypes: [],
  },
  parameters: {
    schema: { type: 'object' as const, properties: {}, additionalProperties: false },
    mapping: [],
  },
  response: { maxBytes: 1024, contentTypes: ['application/json'] },
});

describe('canonical Voice provider declarations', () => {
  it('admits the built-in hosted voice declaration without changing its source values', () => {
    const { declaration } = HAPPIER_HOSTED_VOICE_CONTRIBUTION;
    expect(VoiceProviderContributionSchema.parse(declaration)).toEqual(declaration);
  });

  it('accepts an optional localized conversation description without opening the executable declaration', () => {
    const declaration = {
      id: 'conversation', title: 'Conversation', kind: 'conversation',
      roles: ['realtime_conversation'], platforms: ['web'],
      capabilities: { turn: { cancelResponse: false, bargeIn: false } },
      client: { artifactId: 'voice-runtime', exportName: 'activate' },
    };
    const description = { key: 'voice.service.description', fallback: 'Talk with this service.' };
    expect(VoiceProviderContributionSchema.parse({ ...declaration, description })).toHaveProperty('description', description);
    expect(VoiceProviderContributionSchema.parse(declaration)).not.toHaveProperty('description');
    expect(VoiceProviderContributionSchema.parse({ ...declaration, description: 'Talk with this service.' }))
      .toHaveProperty('description', 'Talk with this service.');
    expect(VoiceProviderContributionSchema.safeParse({ ...declaration, description: { key: 'missing-fallback' } }).success).toBe(false);
    expect(VoiceProviderContributionSchema.safeParse({ ...declaration, description: { ...description, unknown: true } }).success).toBe(false);
    expect(VoiceProviderContributionSchema.safeParse({ ...declaration, unknown: true }).success).toBe(false);
  });
  it('preserves inline Voice unions and credential bounds in public Manifest JSON', () => {
    const manifest = createPluginManifestJsonSchemaV2();
    const object = (value: unknown): Record<string, unknown> => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected JSON Schema object');
      return value as Record<string, unknown>;
    };
    const definitions = object(manifest.$defs);
    const dereference = (value: unknown): Record<string, unknown> => {
      const node = object(value);
      const prefix = '#/$defs/';
      return typeof node.$ref === 'string' && node.$ref.startsWith(prefix)
        ? object(definitions[node.$ref.slice(prefix.length)])
        : node;
    };
    const contributions = dereference(object(manifest.properties).contributes);
    const providers = dereference(object(contributions.properties).voiceProviders);
    const items = object(providers.items);
    expect(items).toMatchObject({ oneOf: expect.any(Array) });
    expect(items).not.toHaveProperty('$ref');
    if (!Array.isArray(items.oneOf)) throw new Error('Expected Voice union');
    for (const variant of items.oneOf) {
      const provider = dereference(variant);
      const credentials = dereference(object(provider.properties).credentials);
      const slot = dereference(object(credentials.properties).slot);
      expect(object(slot.properties).id).toMatchObject({
        type: 'string', minLength: 1, maxLength: 128,
        pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
      });
    }
  });
  it('keeps refined Voice setting field references in both JSON dialects', () => {
    const manifestForSettings = (settings: unknown) => ({
      schemaVersion: 2, id: 'acme.voice', version: '0.1.0', displayName: 'Voice fixture',
      engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
      entrypoints: { daemon: './dist/index.js' },
      contributes: { voiceProviders: [
        { id: 'dictation', title: 'Dictation', kind: 'speech', roles: ['dictation_stt'], platforms: ['web'], settings },
        { id: 'conversation', title: 'Conversation', kind: 'conversation', roles: ['realtime_conversation'],
          platforms: ['web'], capabilities: { turn: { cancelResponse: false, bargeIn: false } },
          client: { artifactId: 'voice-runtime-web', exportName: 'activate' }, settings },
      ] },
    });
    for (const target of ['draft-7', 'draft-2020-12'] as const) {
      const manifest = zodSchemaToJsonSchemaObject(PluginManifestV2Schema, { target, unrepresentable: 'any' });
      // The native dialect compiler resolves references and their refinement siblings.
      const validateManifest = compileProtocolJsonSchema(manifest, target === 'draft-7' ? 'draft-07' : target);
      const validManifest = manifestForSettings(reservedSttSettings);
      expect(PluginManifestV2Schema.safeParse(validManifest).success).toBe(true);
      expect(validateManifest(validManifest)).toBe(true);
      for (const field of [
        { ...reservedSttSettings.fields[0], id: '' },
        { ...reservedSttSettings.fields[0], schema: { type: 'string', minLength: -1 } },
        { ...reservedSttSettings.fields[0], undeclared: true },
      ]) {
        const settings = { ...reservedSttSettings, fields: [field] };
        const invalidManifest = manifestForSettings(settings);
        expect(VoiceProviderSettingsSchema.safeParse(settings).success).toBe(false);
        expect(PluginManifestV2Schema.safeParse(invalidManifest).success).toBe(false);
        expect(validateManifest(invalidManifest)).toBe(false);
      }
    }
  });
  it('requires materialized header requirements to be a subset of the allowed contract', () => {
    const base = {
      kind: 'materializedHttpHeaders' as const,
      operation: 'catalog',
      phase: 'prepare' as const,
      request: {
        kind: 'httpHeaders' as const,
        origin: 'https://speech.googleapis.com',
        headerNames: ['authorization', 'x-optional-account'],
      },
      allowedHeaderNames: ['authorization', 'x-optional-account'],
    };
    const contribution = (requiredHeaderNames: readonly string[]) => ({
      id: 'header-contract',
      title: 'Header contract',
      kind: 'conversation',
      roles: ['realtime_conversation'],
      platforms: ['web'],
      capabilities: { turn: { cancelResponse: false, bargeIn: false } },
      client: { artifactId: 'voice-runtime-web', exportName: 'activate' },
      credentials: {
        slot: credential.slot,
        requirement: credential.requirement,
        sources: [{
          kind: 'connectedAccount',
          service: { pluginId: 'acme.accounts', localId: 'speech' },
          operationProjections: [{ ...base, requiredHeaderNames }],
        }],
        hostMediated: { operations: [hostOperation] },
      },
    });

    expect(VoiceProviderContributionSchema.safeParse(
      contribution(['authorization']),
    ).success).toBe(true);
    expect(VoiceProviderContributionSchema.safeParse(
      contribution(['x-undeclared']),
    ).success).toBe(false);
  });

  it('authorizes a host-mediated operation only for its exact selected source and host phase', () => {
    const contribution = VoiceProviderContributionSchema.parse({
      id: 'phase-separated',
      title: 'Phase separated',
      kind: 'conversation',
      roles: ['realtime_conversation'],
      platforms: ['web'],
      capabilities: {
        turn: { cancelResponse: false, bargeIn: false },
      },
      client: {
        artifactId: 'voice-runtime-web',
        exportName: 'activate',
      },
      credentials: {
        slot: credential.slot,
        requirement: credential.requirement,
        sources: [{
          kind: 'savedSecret',
          secretKinds: ['apiKey'],
          operationProjections: [{
            kind: 'recipientCredential',
            operation: 'catalog',
            phase: 'connection',
            format: 'bearer',
          }, {
            kind: 'recipientCredential',
            operation: 'catalog',
            phase: 'settings',
            format: 'bearer',
          }],
        }, {
          kind: 'connectedAccount',
          service: { pluginId: 'acme.accounts', localId: 'openai' },
          operationProjections: [{
            kind: 'materializedHttpHeaders',
            operation: 'catalog',
            phase: 'prepare',
            request: {
              kind: 'httpHeaders',
              origin: 'https://speech.googleapis.com',
              headerNames: ['authorization'],
            },
            requiredHeaderNames: ['authorization'],
            allowedHeaderNames: ['authorization'],
          }],
        }],
        hostMediated: { operations: [hostOperation] },
      },
    });

    const input = {
      pluginId: 'acme.voice',
      contributionId: 'phase-separated',
      contribution,
      operationId: 'catalog',
    } as const;

    expect(resolveVoiceCredentialOperationAuthorization({
      ...input,
      selectedSource: { kind: 'savedSecret' },
      phase: 'prepare',
    })).toBeNull();
    expect(resolveVoiceCredentialOperationAuthorization({
      ...input,
      selectedSource: { kind: 'savedSecret' },
      phase: 'connection',
    })).toMatchObject({
      projection: { kind: 'recipientCredential', phase: 'connection' },
    });
    const grants = resolveVoiceCredentialMediatedGrantDeclarationsV1({
      pluginId: input.pluginId,
      contribution,
      phase: 'connection',
    });
    expect(grants.map(grant => VoiceRawCredentialGrantDeclarationSchema.parse(grant))).toEqual([{
      realm: 'web',
      phase: 'connection',
      request: { kind: 'httpHeaders', origin: hostOperation.request.origin, headerNames: ['authorization'] },
    }]);
    expect(resolveVoiceCredentialOperationAuthorization({
      ...input,
      selectedSource: { kind: 'savedSecret' },
      phase: 'settings',
    })).toMatchObject({
      projection: { kind: 'recipientCredential', phase: 'settings' },
    });
    expect(resolveVoiceCredentialOperationAuthorization({
      ...input,
      selectedSource: {
        kind: 'connectedAccount',
        service: { pluginId: 'acme.accounts', localId: 'openai' },
      },
      phase: 'prepare',
    })).toMatchObject({
      projection: { kind: 'materializedHttpHeaders', phase: 'prepare' },
    });
    expect(resolveVoiceCredentialOperationAuthorization({
      ...input,
      selectedSource: {
        kind: 'connectedAccount',
        service: { pluginId: 'acme.accounts', localId: 'openai' },
      },
      phase: 'connection',
    })).toBeNull();
    expect(resolveVoiceCredentialOperationAuthorization({
      ...input,
      selectedSource: {
        kind: 'connectedAccount',
        service: { pluginId: 'acme.accounts', localId: 'different' },
      },
      phase: 'prepare',
    })).toBeNull();
  });

  it('fails closed when shorthand and self-qualified Connected Account sources match the same selection', () => {
    const source = (service: string | Readonly<{ pluginId: string; localId: string }>) => ({
      kind: 'connectedAccount' as const,
      service,
      operationProjections: [{
        kind: 'materializedHttpHeaders' as const,
        operation: 'catalog',
        phase: 'prepare' as const,
        request: {
          kind: 'httpHeaders' as const,
          origin: 'https://speech.googleapis.com',
          headerNames: ['authorization'],
        },
        requiredHeaderNames: ['authorization'],
        allowedHeaderNames: ['authorization'],
      }],
    });
    const shorthand = source('openai');
    const qualifiedSelf = source({ pluginId: 'acme.voice', localId: 'openai' });
    const authorize = (sources: readonly ReturnType<typeof source>[]) => {
      const contribution = VoiceProviderContributionSchema.parse({
        id: 'duplicate-qualified-source',
        title: 'Duplicate qualified source',
        kind: 'conversation',
        roles: ['realtime_conversation'],
        platforms: ['web'],
        capabilities: {
          turn: { cancelResponse: false, bargeIn: false },
        },
        client: {
          artifactId: 'voice-runtime-web',
          exportName: 'activate',
        },
        credentials: {
          slot: credential.slot,
          requirement: credential.requirement,
          sources,
          hostMediated: { operations: [hostOperation] },
        },
      });
      return resolveVoiceCredentialOperationAuthorization({
        pluginId: 'acme.voice',
        contributionId: 'duplicate-qualified-source',
        contribution,
        selectedSource: {
          kind: 'connectedAccount',
          service: { pluginId: 'acme.voice', localId: 'openai' },
        },
        phase: 'prepare',
        operationId: 'catalog',
      });
    };

    expect(authorize([shorthand])).toMatchObject({
      projection: { kind: 'materializedHttpHeaders', phase: 'prepare' },
    });
    for (const sources of [
      [shorthand, qualifiedSelf],
      [qualifiedSelf, shorthand],
    ]) {
      expect(authorize(sources)).toBeNull();
    }
  });

  it('uses the final contribution union at the active manifest-family owner', () => {
    expect(PluginContributesV2Schema.safeParse({
      voiceProviders: [{
        id: 'gemini-stt',
        title: 'Gemini speech-to-text',
        kind: 'speech',
        roles: ['dictation_stt', 'conversation_stt'],
        platforms: ['web', 'ios', 'android'],
        credentials: credential,
        settings: reservedSttSettings,
      }],
    }).success).toBe(true);
    expect(PluginContributesV2Schema.safeParse({
      voiceProviders: [{
        id: 'legacy-speech',
        title: 'Legacy speech',
        kind: 'speech',
        roles: ['conversation_tts'],
        platforms: ['web'],
        speechProviderIds: ['nested-provider'],
      }],
    }).success).toBe(false);
  });

  it('derives the one qualified contribution, slot, and semantic purpose from the manifest declaration', () => {
    expect(deriveVoiceCredentialBindingIdentityV1({
      pluginId: 'happier.voice.google',
      contribution: {
        id: 'gemini-stt',
        title: 'Gemini speech-to-text',
        kind: 'speech',
        roles: ['dictation_stt', 'conversation_stt'],
        platforms: ['web'],
        credentials: credential,
        settings: reservedSttSettings,
      },
    })).toEqual({
      contribution: {
        pluginId: 'happier.voice.google',
        localId: 'gemini-stt',
      },
      credentialSlotId: 'api_key',
      purpose: {
        consumer: {
          pluginId: 'happier.voice.google',
          localId: 'gemini-stt',
        },
        purpose: 'voice.speech',
      },
    });

    expect(deriveVoiceCredentialBindingIdentityV1({
      pluginId: 'happier.voice.google',
      contribution: {
        id: 'credential-free',
        title: 'Credential free speech',
        kind: 'speech',
        roles: ['conversation_tts'],
        platforms: ['web'],
        settings: {
          schemaVersion: 2,
          fields: [{
            id: 'voiceName', title: 'Voice',
            schema: { type: 'string', minLength: 1, maxLength: 512 },
            default: 'voice-default', presentation: { control: 'text' },
          }, reservedTtsFormatField],
        },
      },
    })).toBeNull();
  });

  it('requires settings for speech and derives request fields through one catalog-aware owner', () => {
    expect(VoiceProviderContributionSchema.safeParse({
      id: 'missing-settings', title: 'Missing settings', kind: 'speech',
      roles: ['dictation_stt'], platforms: ['web'],
    }).success).toBe(false);

    expect(VoiceProviderContributionSchema.safeParse({
      id: 'missing-output-format', title: 'Missing output format', kind: 'speech',
      roles: ['conversation_tts'], platforms: ['web'],
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName', title: 'Voice',
          schema: { type: 'string', minLength: 1, maxLength: 512 },
          default: 'voice-default', presentation: { control: 'text' },
        }],
      },
    }).success).toBe(false);

    expect(VoiceProviderContributionSchema.safeParse({
      id: 'unsupported-output-format', title: 'Unsupported output format', kind: 'speech',
      roles: ['conversation_tts'], platforms: ['web'],
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName', title: 'Voice',
          schema: { type: 'string', minLength: 1, maxLength: 512 },
          default: 'voice-default', presentation: { control: 'text' },
        }, {
          id: 'format', title: 'Format',
          schema: { type: 'string', enum: ['flac'] },
          default: 'flac', presentation: {
            control: 'select', options: [{ value: 'flac', title: 'FLAC' }],
          },
        }],
      },
    }).success).toBe(false);

    const declaration = VoiceProviderContributionSchema.parse({
      id: 'catalog-speech', title: 'Catalog speech', kind: 'speech',
      roles: ['dictation_stt', 'conversation_tts'], platforms: ['web'],
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'catalogModel', title: 'Model',
          schema: { type: 'string', maxLength: 512 }, default: '',
          presentation: { control: 'select' },
        }, {
          id: 'catalogVoice', title: 'Voice',
          schema: { type: 'string', minLength: 1, maxLength: 512 }, default: 'voice-default',
          presentation: { control: 'select' },
        }, reservedTtsFormatField],
        readiness: [{ kind: 'setting_nonempty', settingId: 'catalogModel' }],
      },
      catalogs: [
        { kind: 'models', settingFieldId: 'catalogModel', allowCustom: true },
        { kind: 'voices', settingFieldId: 'catalogVoice', allowCustom: true },
      ],
    });
    const mutable = { catalogModel: '  model-selected  ', catalogVoice: 'voice-selected', format: 'wav' };
    const resolved = resolveVoiceSpeechSettingsCorrespondence({
      contribution: declaration,
      settings: mutable,
    });

    expect(resolved.transcribe).toEqual({ model: 'model-selected', language: null });
    expect(resolved.synthesize).toEqual({
      model: 'model-selected',
      voiceName: 'voice-selected',
      languageCode: null,
      format: 'wav',
      speakingRate: null,
      pitch: null,
    });
    expect(resolved.settings).toEqual(mutable);
    expect(Object.isFrozen(resolved.settings)).toBe(true);
    mutable.catalogModel = 'mutated-after-snapshot';
    expect(resolved.settings.catalogModel).toBe('  model-selected  ');
    expect(resolveVoiceSpeechSettingsCorrespondence({
      contribution: declaration,
      settings: { catalogModel: '   ', catalogVoice: 'voice-selected', format: 'wav' },
    })).toMatchObject({
      transcribe: null,
      synthesize: {
        model: null,
        voiceName: 'voice-selected',
        languageCode: null,
        format: 'wav',
        speakingRate: null,
        pitch: null,
      },
    });
  });

  it('maps reserved speech fields without fallback and makes absent optional TTS model null', () => {
    const stt = VoiceProviderContributionSchema.parse({
      id: 'reserved-stt', title: 'Reserved STT', kind: 'speech',
      roles: ['dictation_stt'], platforms: ['web'], settings: reservedSttSettings,
    });
    const tts = VoiceProviderContributionSchema.parse({
      id: 'reserved-tts', title: 'Reserved TTS', kind: 'speech',
      roles: ['conversation_tts'], platforms: ['web'],
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName', title: 'Voice',
          schema: { type: 'string', minLength: 1, maxLength: 512 },
          default: 'voice-default', presentation: { control: 'text' },
        }, reservedTtsFormatField],
      },
    });

    expect(resolveVoiceSpeechSettingsCorrespondence({
      contribution: stt,
      settings: {},
    })).toMatchObject({
      settings: { model: 'speech-default' },
      transcribe: { model: 'speech-default' },
    });
    expect(resolveVoiceSpeechSettingsCorrespondence({
      contribution: tts,
      settings: { voiceName: 'reserved-voice', format: 'wav' },
    }).synthesize).toEqual({
      model: null,
      voiceName: 'reserved-voice',
      languageCode: null,
      format: 'wav',
      speakingRate: null,
      pitch: null,
    });
  });

  it('derives ordinary speech controls only from the immutable settings snapshot', () => {
    const tts = VoiceProviderContributionSchema.parse({
      id: 'settings-tts', title: 'Settings TTS', kind: 'speech',
      roles: ['conversation_tts'], platforms: ['web'],
      settings: {
        schemaVersion: 2,
        fields: [
          { id: 'voiceName', title: 'Voice', schema: { type: 'string', minLength: 1, maxLength: 512 }, default: 'voice-default', presentation: { control: 'text' } },
          { id: 'languageCode', title: 'Language', schema: { type: 'string', maxLength: 64 }, default: '', presentation: { control: 'text' } },
          { id: 'format', title: 'Format', schema: { type: 'string', enum: ['mp3', 'wav'] }, default: 'mp3', presentation: { control: 'select', options: [{ value: 'mp3', title: 'MP3' }, { value: 'wav', title: 'WAV' }] } },
          { id: 'speakingRate', title: 'Rate', schema: { type: 'number', minimum: 0.25, maximum: 4 }, default: 1, presentation: { control: 'number' } },
          { id: 'pitch', title: 'Pitch', schema: { type: 'number', minimum: -20, maximum: 20 }, default: 0, presentation: { control: 'number' } },
        ],
      },
    });

    expect(resolveVoiceSpeechSettingsCorrespondence({
      contribution: tts,
      settings: {
        voiceName: 'snapshot-voice',
        languageCode: 'en-US',
        format: 'wav',
        speakingRate: 1.25,
        pitch: -2,
      },
    }).synthesize).toEqual({
      model: null,
      voiceName: 'snapshot-voice',
      languageCode: 'en-US',
      format: 'wav',
      speakingRate: 1.25,
      pitch: -2,
    });
  });

  it('derives machine-bound exact endpoint consent from reserved speech settings', () => {
    expect(resolveVoiceSpeechEndpointPolicy({
      settings: {
        baseUrl: 'http://localhost:11434/v1/',
        insecureLocalOriginConsent: 'http://localhost:11434',
        insecureLocalConsentMachineId: 'machine-a',
      },
      machineId: 'machine-a',
    })).toEqual({
      normalizedBaseUrl: 'http://localhost:11434/v1/',
      origin: 'http://localhost:11434',
      insecureHttpConfirmed: true,
    });
    expect(resolveVoiceSpeechEndpointPolicy({
      settings: {
        baseUrl: 'http://localhost:11434/v1',
        insecureLocalOriginConsent: 'http://localhost:11434',
        insecureLocalConsentMachineId: 'machine-a',
      },
      machineId: 'machine-b',
    })?.insecureHttpConfirmed).toBe(false);
    expect(() => resolveVoiceSpeechEndpointPolicy({
      settings: { baseUrl: 'http://localhost:11434/v1' },
      machineId: 'machine-a',
    })).toThrow('voice_speech_endpoint_policy_invalid');
  });

  it('requires unconditional readiness when a required speech string permits blank values', () => {
    const blankCapable = {
      id: 'blank-capable', title: 'Blank capable', kind: 'speech' as const,
      roles: ['dictation_stt' as const], platforms: ['web' as const],
      settings: {
        schemaVersion: 2 as const,
        fields: [{
          id: 'model', title: 'Model', schema: { type: 'string' as const, maxLength: 512 },
          default: '', presentation: { control: 'text' as const },
        }],
      },
    };
    expect(VoiceProviderContributionSchema.safeParse(blankCapable).success).toBe(false);
    expect(VoiceProviderContributionSchema.safeParse({
      ...blankCapable,
      settings: {
        ...blankCapable.settings,
        readiness: [{ kind: 'setting_nonempty', settingId: 'model' }],
      },
    }).success).toBe(true);
  });
  it('accepts the approved split Google speech contributions and keeps one qualified local identity', () => {
    const stt = normalizeVoiceProviderContribution({
      id: 'gemini-stt',
      title: 'Gemini speech-to-text',
      kind: 'speech',
      roles: ['dictation_stt', 'conversation_stt'],
      platforms: ['web', 'ios', 'android'],
      credentials: credential,
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'model',
          title: 'Model',
          schema: { type: 'string', maxLength: 512 },
          default: 'gemini-2.5-flash',
          presentation: { control: 'select' },
        }],
        readiness: [{ kind: 'setting_nonempty', settingId: 'model' }],
      },
      catalogs: [{ kind: 'models', settingFieldId: 'model', allowCustom: true }],
      limits: { transcribe: { maxInputBytes: 10_000_000 } },
    });
    const tts = VoiceProviderContributionSchema.parse({
      id: 'google-cloud-tts',
      title: 'Google Cloud text-to-speech',
      kind: 'speech',
      roles: ['conversation_tts'],
      platforms: ['web', 'ios', 'android'],
      credentials: credential,
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voice',
          title: 'Voice',
          schema: { type: 'string', maxLength: 512 },
          default: 'en-US-Neural2-A',
          presentation: { control: 'select' },
        }, reservedTtsFormatField],
        readiness: [{ kind: 'setting_nonempty', settingId: 'voice' }],
      },
      catalogs: [{ kind: 'voices', settingFieldId: 'voice', allowCustom: false }],
      limits: { synthesize: { maxInputUtf8Bytes: 5_000, maxOutputBytes: 8_000_000 } },
    });

    expect(stt.id).toBe('gemini-stt');
    expect(tts.id).toBe('google-cloud-tts');
    expect(stt).not.toHaveProperty('providerId');
    expect(tts).not.toHaveProperty('providerId');
  });

  it('uses a Voice-domain nominal slot id and rejects poison, whitespace, and over-bound ids', () => {
    expect(VoiceCredentialSlotIdSchema.parse('api-key')).toBe('api-key');
    for (const invalid of [' api-key', 'api key', '__proto__', 'constructor', 'A'.repeat(129)]) {
      expect(VoiceCredentialSlotIdSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('rejects raw grants that differ only by destination order without reordering accepted requests', () => {
    const contribution = {
      id: 'speech',
      title: 'Speech',
      kind: 'speech' as const,
      roles: ['conversation_tts' as const],
      platforms: ['web' as const],
      credentials: {
        slot: credential.slot,
        requirement: credential.requirement,
        sources: [{
          kind: 'savedSecret' as const,
          secretKinds: ['apiKey' as const],
          rawGrants: [{
            realm: 'daemon' as const,
            phase: 'speech' as const,
            request: { kind: 'environment' as const, keys: ['B', 'A'] },
          }, {
            realm: 'daemon' as const,
            phase: 'speech' as const,
            request: { kind: 'environment' as const, keys: ['A', 'B'] },
          }],
        }],
      },
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName', title: 'Voice', schema: { type: 'string', minLength: 1, maxLength: 512 },
          default: 'voice-default', presentation: { control: 'text' },
        }, reservedTtsFormatField],
      },
    };

    expect(VoiceProviderContributionSchema.safeParse(contribution).success).toBe(false);
    const accepted = VoiceProviderContributionSchema.parse({
      ...contribution,
      credentials: {
        ...contribution.credentials,
        sources: [{
          ...contribution.credentials.sources[0],
          rawGrants: [contribution.credentials.sources[0].rawGrants[0]],
        }],
      },
    });
    expect(accepted.credentials?.sources[0]?.rawGrants?.[0]?.request).toEqual({
      kind: 'environment', keys: ['B', 'A'],
    });
  });

  it('rejects mixed identities, wrong-realm speech grants, duplicate catalogs, and first-over-cap sources', () => {
    const base = {
      id: 'speech',
      title: 'Speech',
      kind: 'speech' as const,
      roles: ['conversation_tts' as const],
      platforms: ['web' as const],
      credentials: credential,
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName', title: 'Voice', schema: { type: 'string', minLength: 1, maxLength: 512 },
          default: 'voice-default', presentation: { control: 'text' },
        }, reservedTtsFormatField],
      },
    };

    expect(VoiceProviderContributionSchema.safeParse({ ...base, providerId: 'nested' }).success).toBe(false);
    expect(VoiceProviderContributionSchema.safeParse({
      ...base,
      credentials: {
        ...credential,
        sources: [{
          ...credential.sources[0],
          rawGrants: [{
            realm: 'web',
            phase: 'speech',
            request: { kind: 'environment', keys: ['GOOGLE_API_KEY'] },
          }],
        }],
      },
    }).success).toBe(false);
    expect(VoiceProviderContributionSchema.safeParse({
      ...base,
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voice', title: 'Voice', schema: { type: 'string', maxLength: 512 },
          default: 'a', presentation: { control: 'select' },
        }],
      },
      catalogs: [
        { kind: 'voices', settingFieldId: 'voice', allowCustom: false },
        { kind: 'voices', settingFieldId: 'voice', allowCustom: false },
      ],
    }).success).toBe(false);

    const connected = (localId: string) => ({
      kind: 'connectedAccount' as const,
      service: { pluginId: 'happier.voice.google', localId },
      rawGrants: [{
        realm: 'daemon' as const,
        phase: 'speech' as const,
        request: { kind: 'httpHeaders' as const, origin: 'https://example.com', headerNames: ['authorization'] },
      }],
    });
    expect(VoiceProviderContributionSchema.safeParse({
      ...base,
      credentials: {
        ...credential,
        sources: [credential.sources[0], ...['a', 'b', 'c', 'd', 'e'].map(connected)],
      },
    }).success).toBe(false);
  });

  it('preserves settings v1, requires exact static options, and admits speech settings-phase credentials only through the declared phase', () => {
    expect(VoiceProviderSettingsSchema.safeParse({
      schemaVersion: 1,
      fields: [],
      privacyDisclosure: 'A bounded privacy disclosure.',
    }).success).toBe(true);
    expect(VoiceProviderSettingsSchema.safeParse({
      schemaVersion: 2,
      fields: [{
        id: 'model',
        title: 'Model',
        schema: { type: 'string', enum: ['a', 'b'] },
        default: 'a',
        presentation: {
          control: 'select',
          options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'A again' }],
        },
      }],
    }).success).toBe(false);

    const projection = {
      kind: 'recipientCredential' as const,
      operation: 'catalog',
      phase: 'speech' as const,
      format: 'bearer' as const,
    };
    const contribution = {
      id: 'speech',
      title: 'Speech',
      kind: 'speech' as const,
      roles: ['conversation_tts' as const],
      platforms: ['web' as const],
      credentials: {
        slot: credential.slot,
        requirement: credential.requirement,
        sources: [{
          kind: 'savedSecret' as const,
          secretKinds: ['apiKey' as const],
          operationProjections: [projection],
        }],
        hostMediated: { operations: [hostOperation] },
      },
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName', title: 'Voice', schema: { type: 'string', minLength: 1, maxLength: 512 },
          default: 'voice-default', presentation: { control: 'text' },
        }, reservedTtsFormatField],
      },
    };
    expect(VoiceProviderContributionSchema.safeParse(contribution).success).toBe(true);
    expect(VoiceProviderContributionSchema.safeParse({
      ...contribution,
      credentials: {
        ...contribution.credentials,
        sources: [{
          ...contribution.credentials.sources[0],
          operationProjections: [projection, projection],
        }],
      },
    }).success).toBe(false);
    expect(VoiceProviderContributionSchema.safeParse({
      ...contribution,
      credentials: {
        ...contribution.credentials,
        sources: [{
          ...contribution.credentials.sources[0],
          operationProjections: [{ ...projection, phase: 'settings' }],
        }],
      },
    }).success).toBe(true);
    expect(VoiceProviderContributionSchema.safeParse({
      ...contribution,
      credentials: {
        ...contribution.credentials,
        sources: [{
          ...contribution.credentials.sources[0],
          rawGrants: [{
            realm: 'daemon',
            phase: 'settings',
            request: {
              kind: 'httpHeaders',
              origin: 'https://speech.googleapis.com',
              headerNames: ['authorization'],
            },
          }],
        }],
      },
    }).success).toBe(true);
  });

  it('bounds Voice action nonempty conditions to declared string settings', () => {
    const action = {
      id: 'update-agent',
      title: 'Update agent',
      placement: { kind: 'afterField' as const, fieldId: 'agentId' },
      enabledWhen: { kind: 'setting_nonempty' as const, settingId: 'agentId' },
      confirmation: { kind: 'none' as const },
      patchFieldIds: ['agentId'],
    };
    const settings = {
      schemaVersion: 2 as const,
      fields: [{
        id: 'agentId',
        title: 'Agent ID',
        schema: { type: 'string' as const, minLength: 0, maxLength: 256 },
        default: '',
        presentation: { control: 'text' as const },
      }],
      actions: [action],
    };

    expect(VoiceProviderSettingsSchema.safeParse(settings).success).toBe(true);
    expect(VoiceProviderSettingsSchema.safeParse({
      ...settings,
      actions: [{ ...action, enabledWhen: { ...action.enabledWhen, settingId: 'missing' } }],
    }).success).toBe(false);
    expect(VoiceProviderSettingsSchema.safeParse({
      ...settings,
      fields: [{
        ...settings.fields[0],
        schema: { type: 'number' as const, minimum: 0, maximum: 10 },
        default: 0,
        presentation: { control: 'number' as const },
      }],
    }).success).toBe(false);
  });
});
