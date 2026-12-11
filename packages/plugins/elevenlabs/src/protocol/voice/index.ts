import {
  compilePluginJsonSchema,
  isValidPluginJsonSchemaValue,
} from '@happier-dev/plugin-sdk/manifest';
import { SecretStringV1Schema } from '@happier-dev/plugin-sdk/secrets';
type SecretStringV1 = ReturnType<typeof SecretStringV1Schema.parse>;
import {
  VoiceProviderContributionSchema,
  type VoiceProviderSettings,
} from '@happier-dev/plugin-sdk/voice';
import { PLUGIN_MANIFEST } from '../../manifest.js';

type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

type StrictSchema<T> = Readonly<{
  safeParse(value: unknown): SafeParseResult<T>;
  parse(value: unknown): T;
}>;

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function createStrictSchema<T>(
  validate: (value: unknown) => T | null,
  label: string,
): StrictSchema<T> {
  const safeParse = (value: unknown): SafeParseResult<T> => {
    const data = validate(value);
    return data === null
      ? { success: false, error: new Error(`Invalid ${label}`) }
      : { success: true, data };
  };
  return Object.freeze({
    safeParse,
    parse(value: unknown): T {
      const result = safeParse(value);
      if (!result.success) throw result.error;
      return result.data;
    },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isJsonValue(value: unknown, seen = new WeakSet<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isJsonValue(item, seen)) return false;
    }
    seen.delete(value);
    return true;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    seen.delete(value);
    return false;
  }
  for (const entry of Object.values(value)) {
    if (!isJsonValue(entry, seen)) {
      seen.delete(value);
      return false;
    }
  }
  seen.delete(value);
  return true;
}

function parseTrimmedString(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

function parseFiniteNumberInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

export const ELEVENLABS_VOICE_CREDENTIAL_KIND = 'api_key' as const;
const ELEVENLABS_VOICE_PROVIDER_CONTRIBUTION =
  VoiceProviderContributionSchema.parse(
    (PLUGIN_MANIFEST.contributes.voiceProviders ?? [])[0],
  );
if (
  ELEVENLABS_VOICE_PROVIDER_CONTRIBUTION.kind !== 'conversation'
  || ELEVENLABS_VOICE_PROVIDER_CONTRIBUTION.settings === undefined
) {
  throw new Error('invalid_elevenlabs_voice_provider_settings_declaration');
}
export const ELEVENLABS_VOICE_PROVIDER_SETTINGS_DECLARATION: VoiceProviderSettings =
  ELEVENLABS_VOICE_PROVIDER_CONTRIBUTION.settings;

function readDefaultElevenLabsVoiceId(): string {
  const value = ELEVENLABS_VOICE_PROVIDER_SETTINGS_DECLARATION.fields
    .find((field) => field.id === 'tts')
    ?.default;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_elevenlabs_voice_provider_default_voice_id');
  }
  const voiceId = value.voiceId;
  if (typeof voiceId !== 'string' || voiceId.length === 0) {
    throw new Error('invalid_elevenlabs_voice_provider_default_voice_id');
  }
  return voiceId;
}

export const DEFAULT_ELEVENLABS_VOICE_ID = readDefaultElevenLabsVoiceId();

/**
 * An ElevenLabs Agent id is opaque to Happier: trimmed, non-empty and bounded, exactly as this
 * plugin's own `update-agent` operation declares it. URL safety belongs to the request boundary,
 * which encodes the path placeholder — a character rule here would only refuse ids ElevenLabs
 * itself issues and fail the whole provider response as `provider_response_invalid`.
 */
export const ElevenLabsAgentIdSchema: StrictSchema<string> =
  createStrictSchema((v) => parseTrimmedString(v, 1, 256), 'ElevenLabsAgentId');
export const ElevenLabsVoiceIdSchema: StrictSchema<string> =
  createStrictSchema((v) => parseTrimmedString(v, 1, 256), 'ElevenLabsVoiceId');
export const ElevenLabsModelIdSchema: StrictSchema<string> =
  createStrictSchema((v) => parseTrimmedString(v, 1, 256), 'ElevenLabsModelId');

export type ElevenLabsVoiceProviderSettingsLegacy = {
  assistantLanguage: string | null;
  billingMode: 'happier' | 'byo';
  welcome: {
    enabled: boolean;
    mode: 'immediate' | 'on_first_turn';
    templateId: string | null;
  };
  tts: {
    voiceId: string;
    modelId: string | null;
    voiceSettings: {
      stability: number | null;
      similarityBoost: number | null;
      style: number | null;
      useSpeakerBoost: boolean | null;
      speed: number | null;
    };
  };
  byo: {
    agentId: string | null;
    apiKey: SecretStringV1 | null;
  };
};

export const ElevenLabsVoiceProviderSettingsLegacySchema: StrictSchema<ElevenLabsVoiceProviderSettingsLegacy> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value)) return null;
    let assistantLanguage: string | null = null;
    if (value.assistantLanguage !== undefined && value.assistantLanguage !== null) {
      if (typeof value.assistantLanguage !== 'string') return null;
      assistantLanguage = value.assistantLanguage;
    }
    let billingMode: 'happier' | 'byo' = 'happier';
    if (value.billingMode !== undefined) {
      if (value.billingMode !== 'happier' && value.billingMode !== 'byo') return null;
      billingMode = value.billingMode;
    }
    let welcome: ElevenLabsVoiceProviderSettingsLegacy['welcome'] = {
      enabled: false,
      mode: 'immediate',
      templateId: null,
    };
    if (value.welcome !== undefined) {
      if (!isPlainRecord(value.welcome)) return null;
      const w = value.welcome;
      const enabled = w.enabled === undefined ? false : w.enabled;
      if (typeof enabled !== 'boolean') return null;
      const mode = w.mode === undefined ? 'immediate' : w.mode;
      if (mode !== 'immediate' && mode !== 'on_first_turn') return null;
      const templateId = w.templateId === undefined ? null : w.templateId;
      if (templateId !== null && typeof templateId !== 'string') return null;
      welcome = { enabled, mode, templateId };
    }
    const rawTts = value.tts === undefined ? {} : value.tts;
    if (!isPlainRecord(rawTts)) return null;
    const voiceId = rawTts.voiceId === undefined ? DEFAULT_ELEVENLABS_VOICE_ID : rawTts.voiceId;
    if (typeof voiceId !== 'string') return null;
    const modelId = rawTts.modelId === undefined ? null : rawTts.modelId;
    if (modelId !== null && typeof modelId !== 'string') return null;
    const rawVs = rawTts.voiceSettings === undefined ? {} : rawTts.voiceSettings;
    if (!isPlainRecord(rawVs)) return null;
    let stability: number | null = null;
    if (rawVs.stability !== undefined && rawVs.stability !== null) {
      stability = parseFiniteNumberInRange(rawVs.stability, 0, 1);
      if (stability === null) return null;
    }
    let similarityBoost: number | null = null;
    if (rawVs.similarityBoost !== undefined && rawVs.similarityBoost !== null) {
      similarityBoost = parseFiniteNumberInRange(rawVs.similarityBoost, 0, 1);
      if (similarityBoost === null) return null;
    }
    let style: number | null = null;
    if (rawVs.style !== undefined && rawVs.style !== null) {
      style = parseFiniteNumberInRange(rawVs.style, 0, 1);
      if (style === null) return null;
    }
    let useSpeakerBoost: boolean | null = null;
    if (rawVs.useSpeakerBoost !== undefined && rawVs.useSpeakerBoost !== null) {
      if (typeof rawVs.useSpeakerBoost !== 'boolean') return null;
      useSpeakerBoost = rawVs.useSpeakerBoost;
    }
    let speed: number | null = null;
    if (rawVs.speed !== undefined && rawVs.speed !== null) {
      speed = parseFiniteNumberInRange(rawVs.speed, 0.5, 2);
      if (speed === null) return null;
    }
    let byo: ElevenLabsVoiceProviderSettingsLegacy['byo'] = { agentId: null, apiKey: null };
    if (value.byo !== undefined) {
      if (!isPlainRecord(value.byo)) return null;
      const agentId = value.byo.agentId === undefined ? null : value.byo.agentId;
      if (agentId !== null && typeof agentId !== 'string') return null;
      let apiKey: SecretStringV1 | null = null;
      if (value.byo.apiKey !== undefined && value.byo.apiKey !== null) {
        const parsedKey = SecretStringV1Schema.safeParse(value.byo.apiKey);
        if (!parsedKey.success) return null;
        apiKey = parsedKey.data;
      }
      byo = { agentId, apiKey };
    }
    return {
      assistantLanguage,
      billingMode,
      welcome,
      tts: {
        voiceId,
        modelId,
        voiceSettings: { stability, similarityBoost, style, useSpeakerBoost, speed },
      },
      byo,
    };
  }, 'ElevenLabsVoiceProviderSettingsLegacy');

export type ElevenLabsVoiceProviderSettings = Readonly<{
  billingMode: 'happier' | 'byo';
  tts: Readonly<{
    voiceId: string;
    modelId: string | null;
    voiceSettings: Readonly<{
      stability: number | null;
      similarityBoost: number | null;
      speed: number | null;
    }>;
  }>;
  agentId: string;
}>;

const validateElevenLabsVoiceProviderSettings = compilePluginJsonSchema({
  type: 'object',
  properties: {
    ...Object.fromEntries(ELEVENLABS_VOICE_PROVIDER_SETTINGS_DECLARATION.fields.map(
      (field) => [field.id, field.schema],
    )),
  },
  required: [
    ...ELEVENLABS_VOICE_PROVIDER_SETTINGS_DECLARATION.fields.map((field) => field.id),
  ],
  additionalProperties: false,
});

function cloneElevenLabsVoiceProviderSettings(
  value: ElevenLabsVoiceProviderSettings,
): ElevenLabsVoiceProviderSettings {
  return JSON.parse(JSON.stringify(value)) as ElevenLabsVoiceProviderSettings;
}

/**
 * Runtime parser compiled directly from the public manifest declaration.
 * Keeps `manifest.ts` as the single schema owner for ElevenLabs canonical
 * settings while preserving the typed `safeParse`/`parse` contract.
 */
function safeParseElevenLabsVoiceProviderSettings(value: unknown):
  | Readonly<{ success: true; data: ElevenLabsVoiceProviderSettings }>
  | Readonly<{ success: false; error: Error }> {
  return isValidPluginJsonSchemaValue(validateElevenLabsVoiceProviderSettings, value)
    ? { success: true, data: cloneElevenLabsVoiceProviderSettings(value as ElevenLabsVoiceProviderSettings) }
    : { success: false, error: new Error('invalid_elevenlabs_voice_provider_settings') };
}

export const ElevenLabsVoiceProviderSettingsSchema = Object.freeze({
  safeParse: safeParseElevenLabsVoiceProviderSettings,
  parse(value: unknown): ElevenLabsVoiceProviderSettings {
    const parsed = safeParseElevenLabsVoiceProviderSettings(value);
    if (!parsed.success) throw new Error('invalid_elevenlabs_voice_provider_settings');
    return parsed.data;
  },
});

const parsedElevenLabsVoiceProviderDefaultSettings = ElevenLabsVoiceProviderSettingsSchema.safeParse({
  ...Object.fromEntries(ELEVENLABS_VOICE_PROVIDER_SETTINGS_DECLARATION.fields.map(
    (field) => [field.id, field.default],
  )),
});
if (!parsedElevenLabsVoiceProviderDefaultSettings.success) {
  throw new Error('invalid_elevenlabs_voice_provider_default_settings');
}
export const ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS: ElevenLabsVoiceProviderSettings =
  parsedElevenLabsVoiceProviderDefaultSettings.data;

export function buildElevenLabsConversationAuthAudience(params: Readonly<{
  agentId: string;
  textOnly: boolean;
}>): string {
  const agentId = ElevenLabsAgentIdSchema.parse(params.agentId);
  return `${params.textOnly ? 'signed_url' : 'conversation_token'}:${agentId}`;
}

export function parseElevenLabsConversationAuthAudience(value: string): Readonly<{
  kind: 'conversation_token' | 'signed_url';
  agentId: string;
}> {
  const match = /^(conversation_token|signed_url):(.+)$/u.exec(value);
  if (!match) throw Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' });
  const agentId = ElevenLabsAgentIdSchema.safeParse(match[2]);
  if (!agentId.success) throw Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' });
  return Object.freeze({ kind: match[1] as 'conversation_token' | 'signed_url', agentId: agentId.data });
}

export type ElevenLabsProvisionTool = Readonly<{
  name: string;
  description: string;
  parameters: Readonly<Record<string, JsonValue>>;
}>;

export type ElevenLabsTtsConfig = {
  voiceId: string;
  modelId: string | null;
  voiceSettings: {
    stability: number | null;
    similarityBoost: number | null;
    speed: number | null;
  };
};

export type ElevenLabsProvisionRequest =
  | Readonly<{ kind: 'list' }>
  | Readonly<{
      kind: 'create';
      prompt: string;
      tools: ElevenLabsProvisionTool[];
      tts: ElevenLabsTtsConfig;
    }>
  | Readonly<{
      kind: 'update';
      agentId: string;
      prompt: string;
      tools: ElevenLabsProvisionTool[];
      tts: ElevenLabsTtsConfig;
    }>;

export type ElevenLabsProvisionErrorCode =
  | 'invalid_parameters'
  | 'credential_unavailable'
  | 'request_timeout'
  | 'cancelled'
  | 'provider_response_invalid'
  | 'internal_error';

export type ElevenLabsProvisionResponse =
  | { ok: true; agents: Array<{ agentId: string; name: string }> }
  | { ok: true; agentId: string }
  | { ok: true; updated: true }
  | { ok: false; errorCode: ElevenLabsProvisionErrorCode };

const PROVISION_TOOL_KEYS: ReadonlySet<string> = new Set(['name', 'description', 'parameters']);
const TTS_CONFIG_KEYS: ReadonlySet<string> = new Set(['voiceId', 'modelId', 'voiceSettings']);
const VOICE_SETTINGS_KEYS: ReadonlySet<string> = new Set(['stability', 'similarityBoost', 'speed']);
const PROVISION_LIST_KEYS: ReadonlySet<string> = new Set(['kind', 'tools']);
const PROVISION_CREATE_KEYS: ReadonlySet<string> = new Set(['kind', 'prompt', 'tools', 'tts']);
const PROVISION_UPDATE_KEYS: ReadonlySet<string> = new Set(['kind', 'agentId', 'prompt', 'tools', 'tts']);
const RESPONSE_AGENTS_KEYS: ReadonlySet<string> = new Set(['ok', 'agents']);
const RESPONSE_AGENT_ITEM_KEYS: ReadonlySet<string> = new Set(['agentId', 'name']);
const RESPONSE_AGENT_ID_KEYS: ReadonlySet<string> = new Set(['ok', 'agentId']);
const RESPONSE_UPDATED_KEYS: ReadonlySet<string> = new Set(['ok', 'updated']);
const RESPONSE_ERROR_KEYS: ReadonlySet<string> = new Set(['ok', 'errorCode']);
const PROVISION_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid_parameters',
  'credential_unavailable',
  'request_timeout',
  'cancelled',
  'provider_response_invalid',
  'internal_error',
]);

function parseProvisionTool(value: unknown): ElevenLabsProvisionTool | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, PROVISION_TOOL_KEYS)) return null;
  const name = parseTrimmedString(value.name, 1, 128);
  const description = parseTrimmedString(value.description, 1, 2_000);
  if (name === null || description === null) return null;
  if (value.parameters === undefined || !isPlainRecord(value.parameters)) return null;
  const entries: [string, JsonValue][] = [];
  for (const [k, v] of Object.entries(value.parameters)) {
    if (!isJsonValue(v)) return null;
    entries.push([k, v]);
  }
  return Object.freeze({ name, description, parameters: Object.freeze(Object.fromEntries(entries)) });
}

function parseTtsConfig(value: unknown): ElevenLabsTtsConfig | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, TTS_CONFIG_KEYS)) return null;
  const voiceId = parseTrimmedString(value.voiceId, 1, 256);
  if (voiceId === null) return null;
  let modelId: string | null = null;
  if (value.modelId !== null) {
    modelId = parseTrimmedString(value.modelId, 1, 256);
    if (modelId === null) return null;
  }
  if (!isPlainRecord(value.voiceSettings) || !hasOnlyAllowedKeys(value.voiceSettings, VOICE_SETTINGS_KEYS)) return null;
  const vs = value.voiceSettings;
  let stability: number | null = null;
  if (vs.stability !== null) {
    stability = parseFiniteNumberInRange(vs.stability, 0, 1);
    if (stability === null) return null;
  }
  let similarityBoost: number | null = null;
  if (vs.similarityBoost !== null) {
    similarityBoost = parseFiniteNumberInRange(vs.similarityBoost, 0, 1);
    if (similarityBoost === null) return null;
  }
  let speed: number | null = null;
  if (vs.speed !== null) {
    speed = parseFiniteNumberInRange(vs.speed, 0.7, 1.2);
    if (speed === null) return null;
  }
  return { voiceId, modelId, voiceSettings: { stability, similarityBoost, speed } };
}

export const ElevenLabsProvisionToolSchema: StrictSchema<ElevenLabsProvisionTool> =
  createStrictSchema(parseProvisionTool, 'ElevenLabsProvisionTool');

export const ElevenLabsTtsConfigSchema: StrictSchema<ElevenLabsTtsConfig> =
  createStrictSchema(parseTtsConfig, 'ElevenLabsTtsConfig');

export const ElevenLabsProvisionRequestSchema: StrictSchema<ElevenLabsProvisionRequest> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value)) return null;
    if (value.kind === 'list') {
      if (!hasOnlyAllowedKeys(value, PROVISION_LIST_KEYS)) return null;
      if (value.tools !== undefined) return null;
      return Object.freeze({ kind: 'list' as const });
    }
    if (value.kind === 'create' || value.kind === 'update') {
      const allowed = value.kind === 'create' ? PROVISION_CREATE_KEYS : PROVISION_UPDATE_KEYS;
      if (!hasOnlyAllowedKeys(value, allowed)) return null;
      if (typeof value.prompt !== 'string' || value.prompt.length < 1 || value.prompt.length > 100_000) return null;
      if (!Array.isArray(value.tools) || value.tools.length > 100) return null;
      const tools: ElevenLabsProvisionTool[] = [];
      for (const rawTool of value.tools) {
        const parsed = parseProvisionTool(rawTool);
        if (parsed === null) return null;
        tools.push(parsed);
      }
      const tts = parseTtsConfig(value.tts);
      if (tts === null) return null;
      if (value.kind === 'create') {
        return Object.freeze({ kind: 'create' as const, prompt: value.prompt, tools, tts });
      }
      const agentId = parseTrimmedString(value.agentId, 1, 256);
      if (agentId === null) return null;
      return Object.freeze({ kind: 'update' as const, agentId, prompt: value.prompt, tools, tts });
    }
    return null;
  }, 'ElevenLabsProvisionRequest');

export const ElevenLabsProvisionResponseSchema: StrictSchema<ElevenLabsProvisionResponse> =
  createStrictSchema((value) => {
    if (!isPlainRecord(value)) return null;
    if (value.ok === true) {
      if (hasOnlyAllowedKeys(value, RESPONSE_AGENTS_KEYS) && Array.isArray(value.agents) && value.agents.length <= 50) {
        const agents: Array<{ agentId: string; name: string }> = [];
        for (const item of value.agents) {
          if (!isPlainRecord(item) || !hasOnlyAllowedKeys(item, RESPONSE_AGENT_ITEM_KEYS)) return null;
          const agentId = parseTrimmedString(item.agentId, 1, 256);
          if (agentId === null || typeof item.name !== 'string' || item.name.length < 1 || item.name.length > 256) return null;
          agents.push({ agentId, name: item.name });
        }
        return { ok: true, agents };
      }
      if (hasOnlyAllowedKeys(value, RESPONSE_AGENT_ID_KEYS) && Object.hasOwn(value, 'agentId')) {
        const agentId = parseTrimmedString(value.agentId, 1, 256);
        if (agentId === null) return null;
        return { ok: true, agentId };
      }
      if (hasOnlyAllowedKeys(value, RESPONSE_UPDATED_KEYS) && value.updated === true) {
        return { ok: true, updated: true };
      }
      return null;
    }
    if (value.ok === false) {
      if (!hasOnlyAllowedKeys(value, RESPONSE_ERROR_KEYS)) return null;
      if (typeof value.errorCode !== 'string' || !PROVISION_ERROR_CODES.has(value.errorCode)) return null;
      return { ok: false, errorCode: value.errorCode as ElevenLabsProvisionErrorCode };
    }
    return null;
  }, 'ElevenLabsProvisionResponse');
