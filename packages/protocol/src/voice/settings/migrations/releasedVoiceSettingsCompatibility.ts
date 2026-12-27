import { SecretStringV1Schema } from '../../../crypto/settingsSecretStringSchemasV1.js';
import type { VoiceProviderSettingsJsonValueV1 } from '../../realtime/providerSettings.js';
import { z } from '../../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../../json/storedReadSchema.js';

import { VoiceLocalDirectSchema } from '../localDirect.js';
import { VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS } from '../handsFree.js';
import {
  normalizeLegacyLocalConversationInput,
  stripLegacyLocalConversationOwnership,
  VoiceLocalConversationSchema,
} from '../localConversation.js';
import {
  projectPredecessorSpeechProviderConfig,
  projectPredecessorSpeechProviderSelection,
} from './speechProviders.js';

export type ReleasedVoiceLegacyRootMigration = Readonly<{
  assistantLanguage?: string | null;
  welcome?: Readonly<{ enabled: boolean; mode: 'immediate' | 'on_first_turn'; templateId: string | null }>;
  executionMachine?: Readonly<{ mode: 'auto' | 'fixed'; machineId: string | null }>;
}>;

export type ReleasedVoiceLegacyProjectionContext = Readonly<{
  root: ReleasedVoiceLegacyRootMigration;
  resolveCredential: (providerId: string, slotId: string) => unknown | null;
  resolveProviderConfig: (providerId: string) => Readonly<Record<string, unknown>> | null;
}>;

export type ReleasedVoiceSettingsCompatibility = Readonly<{
  defaultLegacyConfig: VoiceProviderSettingsJsonValueV1;
  readLegacySecret?: (config: unknown) => unknown | null;
  preserveLegacyEnvelope?: (config: unknown) => Readonly<{ schemaVersion: number; config: unknown }> | null;
  migrateLegacy: (config: unknown) => Readonly<{
    config: unknown;
    root: ReleasedVoiceLegacyRootMigration;
  }> | null;
  projectLegacy: (
    config: unknown,
    context: ReleasedVoiceLegacyProjectionContext,
  ) => VoiceProviderSettingsJsonValueV1 | null;
  mergeLegacy: (currentConfig: unknown, migratedConfig: unknown) => unknown | null;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function migrateReleasedHandsFreeDefaults(config: unknown): unknown {
  if (!isRecord(config) || !isRecord(config.handsFree) || !isRecord(config.handsFree.endpointing)) return config;
  const { handsFree } = config;
  const endpointing = config.handsFree.endpointing;
  const silenceMs = endpointing.silenceMs === 450 ? VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs : endpointing.silenceMs;
  const minSpeechMs = endpointing.minSpeechMs === 120 ? VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs : endpointing.minSpeechMs;
  if (silenceMs === endpointing.silenceMs && minSpeechMs === endpointing.minSpeechMs) return config;
  return { ...config, handsFree: { ...handsFree, endpointing: { ...endpointing, silenceMs, minSpeechMs } } };
}

function withoutKeys(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const result = { ...(isRecord(value) ? value : {}) };
  for (const key of keys) delete result[key];
  return result;
}

function projectLegacyLocalSpeechSettings(
  config: unknown,
  resolveProviderConfig: ReleasedVoiceLegacyProjectionContext['resolveProviderConfig'],
): Record<string, VoiceProviderSettingsJsonValueV1> | null {
  const parsed = createStoredReadSchema(VoiceLocalDirectSchema).safeParse(config);
  if (!parsed.success) return null;
  const stt = parsed.data.stt;
  const tts = parsed.data.tts;
  const predecessorSttProvider = projectPredecessorSpeechProviderSelection('stt', stt.provider);
  const predecessorTtsProvider = projectPredecessorSpeechProviderSelection('tts', tts.provider);
  if (!predecessorSttProvider || !predecessorTtsProvider) return null;
  const googleGemini = projectPredecessorSpeechProviderConfig(
    'happier.voice.google/gemini-stt',
    resolveProviderConfig('happier.voice.google/gemini-stt'),
  ) ?? {};
  const googleCloud = projectPredecessorSpeechProviderConfig(
    'happier.voice.google/google-cloud-tts',
    resolveProviderConfig('happier.voice.google/google-cloud-tts'),
  ) ?? {};
  const openAiCompatStt = projectPredecessorSpeechProviderConfig(
    'happier.voice.openai-compat/stt',
    resolveProviderConfig('happier.voice.openai-compat/stt'),
  ) ?? {};
  const openAiCompatTts = projectPredecessorSpeechProviderConfig(
    'happier.voice.openai-compat/tts',
    resolveProviderConfig('happier.voice.openai-compat/tts'),
  ) ?? {};

  return {
    ...parsed.data,
    stt: {
      ...stt,
      provider: predecessorSttProvider,
      googleGemini: { ...googleGemini, apiKey: null },
      openaiCompat: { ...openAiCompatStt, apiKey: null },
      localNeural: withoutKeys(stt.localNeural, ['execution']),
    },
    tts: {
      ...tts,
      provider: predecessorTtsProvider,
      googleCloud: { ...googleCloud, apiKey: null },
      openaiCompat: { ...openAiCompatTts, apiKey: null },
      localNeural: withoutKeys(tts.localNeural, ['execution']),
    },
  } as Record<string, VoiceProviderSettingsJsonValueV1>;
}

function mergeLegacyLocalSpeechSettings(currentConfig: unknown, migratedConfig: unknown) {
  const current = createStoredReadSchema(VoiceLocalDirectSchema).safeParse(currentConfig);
  const migrated = createStoredReadSchema(VoiceLocalDirectSchema).safeParse(migratedConfig);
  if (!current.success || !migrated.success) return null;
  return VoiceLocalDirectSchema.parse({
    ...migrated.data,
    stt: {
      ...migrated.data.stt,
      localNeural: {
        ...migrated.data.stt.localNeural,
        execution: current.data.stt.localNeural.execution,
      },
    },
    tts: {
      ...migrated.data.tts,
      localNeural: {
        ...migrated.data.tts.localNeural,
        execution: current.data.tts.localNeural.execution,
      },
    },
  });
}

const localDirectCompatibility: ReleasedVoiceSettingsCompatibility = Object.freeze({
  defaultLegacyConfig: VoiceLocalDirectSchema.parse({}),
  migrateLegacy(config) {
    const parsed = createStoredReadSchema(VoiceLocalDirectSchema).safeParse(migrateReleasedHandsFreeDefaults(config));
    return parsed.success ? Object.freeze({ config: parsed.data, root: Object.freeze({}) }) : null;
  },
  projectLegacy(config, context) {
    return projectLegacyLocalSpeechSettings(config, context.resolveProviderConfig);
  },
  mergeLegacy: mergeLegacyLocalSpeechSettings,
});

const localConversationCompatibility: ReleasedVoiceSettingsCompatibility = Object.freeze({
  defaultLegacyConfig: VoiceLocalConversationSchema.parse({ agent: { permissionIntent: 'read-only' } }),
  migrateLegacy(config) {
    const normalized = normalizeLegacyLocalConversationInput(migrateReleasedHandsFreeDefaults(config));
    if (!normalized || typeof normalized !== 'object' || Array.isArray(normalized)) return null;
    const agent: unknown = Reflect.get(normalized, 'agent');
    const parsed = createStoredReadSchema(VoiceLocalConversationSchema).safeParse({
      ...normalized,
      // Released 0.2 defaulted to read_only when the choice was absent.
      agent: { permissionIntent: 'read-only', ...(agent && typeof agent === 'object' ? agent : {}) },
    });
    if (!parsed.success) return null;
    return Object.freeze({
      config: stripLegacyLocalConversationOwnership(parsed.data),
      root: Object.freeze({
        welcome: parsed.data.agent.welcome,
        executionMachine: Object.freeze({
          mode: parsed.data.agent.machineTargetMode,
          machineId: parsed.data.agent.machineTargetId,
        }),
      }),
    });
  },
  projectLegacy(config, context) {
    const parsed = createStoredReadSchema(VoiceLocalConversationSchema).safeParse(config);
    if (!parsed.success) return null;
    const localSpeech = projectLegacyLocalSpeechSettings(parsed.data, context.resolveProviderConfig);
    if (!localSpeech) return null;
    return {
      ...parsed.data,
      stt: localSpeech.stt,
      tts: localSpeech.tts,
      agent: {
        ...parsed.data.agent,
        machineTargetMode: context.root.executionMachine?.mode ?? 'auto',
        machineTargetId: context.root.executionMachine?.machineId ?? null,
        autoTargetMachineId: null,
        welcome: context.root.welcome ?? { enabled: false, mode: 'immediate', templateId: null },
      },
    } as VoiceProviderSettingsJsonValueV1;
  },
  mergeLegacy(currentConfig, migratedConfig) {
    const current = createStoredReadSchema(VoiceLocalConversationSchema).safeParse(currentConfig);
    const migrated = createStoredReadSchema(VoiceLocalConversationSchema).safeParse(migratedConfig);
    if (!current.success || !migrated.success) return null;
    const mergedSpeech = mergeLegacyLocalSpeechSettings(current.data, migrated.data);
    if (!mergedSpeech) return null;
    return stripLegacyLocalConversationOwnership(VoiceLocalConversationSchema.parse({
      ...migrated.data,
      stt: mergedSpeech.stt,
      tts: mergedSpeech.tts,
      // A predecessor cannot clear optional choices absent from its schema.
      agent: { ...current.data.agent, ...migrated.data.agent, providerChat: current.data.agent.providerChat },
    }));
  },
});

// Stable/preview releases persisted this fully materialized adapter default.
export const RELEASED_LEGACY_ELEVENLABS_DEFAULT_VOICE_ID = 'EST9Ui6982FZPSi7gCHi';

/** ElevenLabs Accounts don't have that voice, so the present default takes its place. Every other voice stays. */
export function replaceReleasedElevenLabsDefaultVoice<T>(config: T, currentDefault: unknown): T {
  if (!isRecord(config) || !isRecord(config.tts) || config.tts.voiceId !== RELEASED_LEGACY_ELEVENLABS_DEFAULT_VOICE_ID
    || !isRecord(currentDefault) || !isRecord(currentDefault.tts)) return config;
  return { ...config, tts: { ...config.tts, voiceId: currentDefault.tts.voiceId } };
}

/** Exact predecessor parser shape; current settings are admitted by the contribution owner. */
function createReleasedElevenLabsLegacySchema(defaultVoiceId: string) {
  return z.object({
    assistantLanguage: z._default(z.nullable(z.string()), null),
    billingMode: z._default(z.enum(['happier', 'byo']), 'happier'),
    welcome: z._default(z.object({
      enabled: z._default(z.boolean(), false),
      mode: z._default(z.enum(['immediate', 'on_first_turn']), 'immediate'),
      templateId: z._default(z.nullable(z.string()), null),
    }), { enabled: false, mode: 'immediate', templateId: null }),
    tts: z.prefault(z.object({
      voiceId: z._default(z.string(), defaultVoiceId),
      modelId: z._default(z.nullable(z.string()), null),
      voiceSettings: z.prefault(z.object({
        stability: z._default(z.nullable(z.number().check(z.minimum(0), z.maximum(1))), null),
        similarityBoost: z._default(z.nullable(z.number().check(z.minimum(0), z.maximum(1))), null),
        style: z._default(z.nullable(z.number().check(z.minimum(0), z.maximum(1))), null),
        useSpeakerBoost: z._default(z.nullable(z.boolean()), null),
        speed: z._default(z.nullable(z.number().check(z.minimum(0.5), z.maximum(2))), null),
      }), {}),
    }), {}),
    byo: z._default(z.object({
      agentId: z._default(z.nullable(z.string()), null),
      apiKey: z._default(z.nullable(SecretStringV1Schema), null),
    }), { agentId: null, apiKey: null }),
  });
}

type CurrentVoiceSettings = Readonly<{
  defaultConfig: unknown;
  parseConfig(config: unknown): unknown | null;
}>;

function createElevenLabsCompatibility(settings: CurrentVoiceSettings): ReleasedVoiceSettingsCompatibility | null {
  const defaults = settings.defaultConfig;
  if (!isRecord(defaults) || !isRecord(defaults.tts) || typeof defaults.tts.voiceId !== 'string') return null;
  const defaultVoiceId = defaults.tts.voiceId;
  const legacySchema = createReleasedElevenLabsLegacySchema(defaultVoiceId);
  // Identifier cleanup is translation into current declaration fields, not a current parser.
  const identifier = z.string().check(z.trim(), z.minLength(1), z.maxLength(256));
  return Object.freeze({
    defaultLegacyConfig: legacySchema.parse({
      tts: { voiceId: RELEASED_LEGACY_ELEVENLABS_DEFAULT_VOICE_ID },
    }),
    readLegacySecret(value) {
      const parsed = legacySchema.safeParse(value);
      return parsed.success ? parsed.data.byo.apiKey : null;
    },
    preserveLegacyEnvelope(value) {
      const parsed = legacySchema.safeParse(value);
      return !parsed.success || parsed.data.byo.apiKey == null
        ? null
        : Object.freeze({ schemaVersion: 1, config: parsed.data });
    },
    migrateLegacy(value) {
      const parsed = legacySchema.safeParse(value);
      if (!parsed.success) return null;
      const { assistantLanguage, welcome, byo, ...rest } = parsed.data;
      const { style: _style, useSpeakerBoost: _speakerBoost, ...supportedVoiceSettings } = rest.tts.voiceSettings;
      const legacyAgentId = byo.agentId === null ? null : identifier.safeParse(byo.agentId);
      const legacyVoiceId = identifier.safeParse(rest.tts.voiceId);
      const legacyModelId = rest.tts.modelId === null ? null : identifier.safeParse(rest.tts.modelId);
      const legacySpeed = rest.tts.voiceSettings.speed;
      const config = settings.parseConfig({
        ...rest,
        tts: {
          ...rest.tts,
          voiceId: legacyVoiceId.success ? legacyVoiceId.data : defaultVoiceId,
          modelId: legacyModelId === null ? null : legacyModelId.success ? legacyModelId.data : null,
          voiceSettings: {
            ...supportedVoiceSettings,
            speed: legacySpeed !== null && (legacySpeed < 0.7 || legacySpeed > 1.2) ? null : legacySpeed,
          },
        },
        agentId: legacyAgentId === null ? '' : legacyAgentId.success ? legacyAgentId.data : '',
      });
      return config !== null
        ? Object.freeze({ config, root: Object.freeze({ assistantLanguage, welcome }) })
        : null;
    },
    projectLegacy(value, context) {
      const parsed = settings.parseConfig(value);
      if (!isRecord(parsed) || typeof parsed.agentId !== 'string') return null;
      const credential = context.resolveCredential('realtime_elevenlabs', 'api_key');
      const legacy = legacySchema.safeParse({
        ...parsed,
        assistantLanguage: context.root.assistantLanguage ?? null,
        welcome: context.root.welcome ?? { enabled: false, mode: 'immediate', templateId: null },
        byo: { agentId: parsed.agentId || null, apiKey: credential },
      });
      return legacy.success ? legacy.data : null;
    },
    mergeLegacy(_currentValue, migratedValue) {
      return settings.parseConfig(migratedValue);
    },
  } satisfies ReleasedVoiceSettingsCompatibility);
}

const RELEASED_COMPATIBILITY_BY_PROVIDER_ID = Object.freeze({
  local_direct: localDirectCompatibility,
  local_conversation: localConversationCompatibility,
} satisfies Record<string, ReleasedVoiceSettingsCompatibility>);

/**
 * Fixed compatibility owner for parser blob 89eaf1dff3766e316f226970f970aa8fe24155cb.
 * Remove only after the released stable/preview readers and rollback path are unreachable.
 */
export function getReleasedVoiceSettingsCompatibility(
  providerId: string,
  settings?: CurrentVoiceSettings,
): ReleasedVoiceSettingsCompatibility | null {
  if (providerId === 'happier.voice.elevenlabs/realtime-elevenlabs') {
    return settings ? createElevenLabsCompatibility(settings) : null;
  }
  return Object.prototype.hasOwnProperty.call(RELEASED_COMPATIBILITY_BY_PROVIDER_ID, providerId)
    ? RELEASED_COMPATIBILITY_BY_PROVIDER_ID[
        providerId as keyof typeof RELEASED_COMPATIBILITY_BY_PROVIDER_ID
      ]
    : null;
}
