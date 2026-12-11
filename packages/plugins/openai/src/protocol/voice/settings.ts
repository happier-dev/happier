import { ProviderConnectionIdSchema } from '@happier-dev/plugin-sdk/providers';

type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

type OpenAiModelSelection =
  | { kind: 'pinned'; id: string }
  | { kind: 'moving_alias'; id: 'gpt-realtime' };

export type OpenAiRealtimeSettingsV1 = {
  billingMode?: 'byo' | 'happier' | 'custom';
  providerConnectionId?: string;
  model: OpenAiModelSelection;
  voice: string;
  instructions: string;
  turnDetection: 'server_vad' | 'semantic_vad' | 'manual';
  inputTranscriptionModel: string;
  endpointUrl?: string;
};

/**
 * Input transcription is off unless the session configures it, and without it
 * every committed user item keeps `transcript: null` forever. The stored
 * setting stays an optional override; an empty selection resolves to this
 * realtime-oriented default so the user side of the conversation is always
 * transcribed.
 */
export const OPENAI_REALTIME_DEFAULT_INPUT_TRANSCRIPTION_MODEL = 'gpt-4o-mini-transcribe';

export const OPENAI_REALTIME_DEFAULT_SETTINGS = Object.freeze({
  model: Object.freeze({ kind: 'pinned' as const, id: 'gpt-realtime-2.1' }),
  voice: 'marin',
  instructions: '',
  turnDetection: 'server_vad' as const,
  inputTranscriptionModel: '',
});

const CANONICAL_KEYS: ReadonlySet<string> = new Set([
  'billingMode',
  'providerConnectionId',
  'model',
  'voice',
  'instructions',
  'turnDetection',
  'inputTranscriptionModel',
  'endpointUrl',
]);
const MODEL_KEYS: ReadonlySet<string> = new Set(['kind', 'id']);
const LEGACY_PROFILE_KEYS: ReadonlySet<string> = new Set(['source', 'selection', 'profileId']);
const LEGACY_GROUP_KEYS: ReadonlySet<string> = new Set(['source', 'selection', 'groupId']);
const LEGACY_SECRET_KEYS: ReadonlySet<string> = new Set(['source']);
const LEGACY_CONN_KEYS: ReadonlySet<string> = new Set(['source', 'binding']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function parseTrimmedString(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

function isValidLegacyBinding(value: unknown): boolean {
  if (!isPlainRecord(value) || value.source !== 'connected') return false;
  if (value.selection === 'profile') {
    return hasOnlyAllowedKeys(value, LEGACY_PROFILE_KEYS)
      && typeof value.profileId === 'string' && value.profileId.trim().length >= 1;
  }
  if (value.selection === 'group') {
    return hasOnlyAllowedKeys(value, LEGACY_GROUP_KEYS)
      && typeof value.groupId === 'string' && value.groupId.trim().length >= 1;
  }
  return false;
}

function isValidLegacyAuthenticationSource(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (value.source === 'voice_saved_secret') {
    return hasOnlyAllowedKeys(value, LEGACY_SECRET_KEYS);
  }
  if (value.source === 'connected_service_api_key' || value.source === 'connected_service_oauth') {
    if (!hasOnlyAllowedKeys(value, LEGACY_CONN_KEYS)) return false;
    return value.binding === undefined || isValidLegacyBinding(value.binding);
  }
  return false;
}

function parseModelSelection(value: unknown): OpenAiModelSelection | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, MODEL_KEYS)) return null;
  if (value.kind === 'pinned') {
    const id = parseTrimmedString(value.id, 1, 128);
    return id === null ? null : { kind: 'pinned', id };
  }
  if (value.kind === 'moving_alias' && value.id === 'gpt-realtime') {
    return { kind: 'moving_alias', id: 'gpt-realtime' };
  }
  return null;
}

/**
 * Read-only compatibility contraction for settings written before qualified
 * Account Settings credential-source ownership. Authentication selection and
 * any predecessor-local binding are accepted only at ingress, then removed;
 * the runtime sees no provider-local credential authority.
 */
function safeParseOpenAiRealtimeSettingsV1(value: unknown): SafeParseResult<OpenAiRealtimeSettingsV1> {
  const fail = (): SafeParseResult<OpenAiRealtimeSettingsV1> => ({
    success: false,
    error: new Error('Invalid OpenAiRealtimeSettingsV1'),
  });
  if (!isPlainRecord(value)) return fail();
  let current: Record<string, unknown> = value;
  if (value.authentication !== undefined) {
    if (!isValidLegacyAuthenticationSource(value.authentication)) return fail();
    const { authentication: _legacyAuthentication, ...rest } = value;
    current = rest;
  }
  if (!hasOnlyAllowedKeys(current, CANONICAL_KEYS)) return fail();

  let billingMode: 'byo' | 'happier' | 'custom' | undefined;
  if (current.billingMode !== undefined) {
    if (current.billingMode !== 'byo' && current.billingMode !== 'happier' && current.billingMode !== 'custom') {
      return fail();
    }
    billingMode = current.billingMode;
  }

  let providerConnectionId: string | undefined;
  if (current.providerConnectionId !== undefined) {
    if (current.providerConnectionId === '') {
      providerConnectionId = '';
    } else {
      const parsedId = ProviderConnectionIdSchema.safeParse(current.providerConnectionId);
      if (!parsedId.success) return fail();
      providerConnectionId = parsedId.data;
    }
  }

  let model: OpenAiModelSelection = OPENAI_REALTIME_DEFAULT_SETTINGS.model;
  if (current.model !== undefined) {
    const parsedModel = parseModelSelection(current.model);
    if (parsedModel === null) return fail();
    model = parsedModel;
  }

  let voice: string = OPENAI_REALTIME_DEFAULT_SETTINGS.voice;
  if (current.voice !== undefined) {
    const parsedVoice = parseTrimmedString(current.voice, 1, 128);
    if (parsedVoice === null) return fail();
    voice = parsedVoice;
  }

  let instructions = '';
  if (current.instructions !== undefined && current.instructions !== null) {
    const parsedInstructions = parseTrimmedString(current.instructions, 0, 10_000);
    if (parsedInstructions === null) return fail();
    instructions = parsedInstructions;
  }

  let turnDetection: 'server_vad' | 'semantic_vad' | 'manual' = 'server_vad';
  if (current.turnDetection !== undefined) {
    if (current.turnDetection !== 'server_vad'
      && current.turnDetection !== 'semantic_vad'
      && current.turnDetection !== 'manual') {
      return fail();
    }
    turnDetection = current.turnDetection;
  }

  let inputTranscriptionModel = '';
  if (current.inputTranscriptionModel !== undefined && current.inputTranscriptionModel !== null) {
    const parsedInputModel = parseTrimmedString(current.inputTranscriptionModel, 0, 128);
    if (parsedInputModel === null) return fail();
    inputTranscriptionModel = parsedInputModel;
  }

  let endpointUrl: string | undefined;
  if (current.endpointUrl !== undefined) {
    if (typeof current.endpointUrl !== 'string') return fail();
    const trimmed = current.endpointUrl.trim();
    if (trimmed.length < 1) return fail();
    endpointUrl = trimmed;
  }

  const out: OpenAiRealtimeSettingsV1 = {
    model,
    voice,
    instructions,
    turnDetection,
    inputTranscriptionModel,
  };
  if (billingMode !== undefined) out.billingMode = billingMode;
  if (providerConnectionId !== undefined) out.providerConnectionId = providerConnectionId;
  if (endpointUrl !== undefined) out.endpointUrl = endpointUrl;
  return { success: true, data: out };
}

export const OpenAiRealtimeSettingsV1Schema = Object.freeze({
  safeParse: safeParseOpenAiRealtimeSettingsV1,
  parse(value: unknown): OpenAiRealtimeSettingsV1 {
    const res = safeParseOpenAiRealtimeSettingsV1(value);
    if (!res.success) throw res.error;
    return res.data;
  },
});
