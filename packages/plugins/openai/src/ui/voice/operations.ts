/** OpenAI Voice account operations with bounded response parsing. */
import {
  VoiceRealtimeJsonValueSchema,
  type VoiceClientAuthArtifact,
  type VoiceRealtimeJsonValue,
} from '@happier-dev/plugin-sdk/voice/client';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import { hasOnlyAllowedKeys, isObjectRecord, parseTrimmedString } from '@happier-dev/plugin-sdk/validation';
import {
  classifyVoiceProviderHttpFailure,
  type VoiceAccountOperationService,
} from '@happier-dev/plugin-sdk/voice';

import { OpenAiRealtimeClientAuthProviderResponseSchema } from '../../protocol/voice/clientAuth.js';
import { OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS } from './connection.js';
import {
  OPENAI_REALTIME_DEFAULT_INPUT_TRANSCRIPTION_MODEL,
  OpenAiRealtimeSettingsV1Schema,
} from '../../protocol/voice/settings.js';

const DEFAULT_API_BASE_URL = 'https://api.openai.com/v1';
const MAX_RESPONSE_BYTES = 64 * 1024;
type SessionSettingsInput = {
  model: string;
  voice: string;
  instructions?: string | null;
  turnDetection?: 'server_vad' | 'semantic_vad' | 'manual';
  inputTranscriptionModel?: string | null;
  textRepliesOnly?: boolean;
};

const SESSION_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'model',
  'voice',
  'instructions',
  'turnDetection',
  'inputTranscriptionModel',
  'textRepliesOnly',
]);

function parseSessionSettings(value: unknown): SessionSettingsInput | null {
  if (!isObjectRecord(value) || !hasOnlyAllowedKeys(value, SESSION_SETTINGS_KEYS)) return null;
  const model = parseTrimmedString(value.model, 1, 128);
  const voice = parseTrimmedString(value.voice, 1, 128);
  if (model === null || voice === null) return null;
  // The host composes tool guidance and prompt-stack blocks with the user's
  // saved instructions. The declared HTTP body budget owns this payload size.
  let instructions: string | null | undefined;
  if (value.instructions === null) {
    instructions = null;
  } else if (value.instructions !== undefined) {
    if (typeof value.instructions !== 'string') return null;
    instructions = value.instructions.trim();
  }
  let turnDetection: 'server_vad' | 'semantic_vad' | 'manual' | undefined;
  if (value.turnDetection !== undefined) {
    if (value.turnDetection !== 'server_vad' && value.turnDetection !== 'semantic_vad' && value.turnDetection !== 'manual') return null;
    turnDetection = value.turnDetection;
  }
  let inputTranscriptionModel: string | null | undefined;
  if (value.inputTranscriptionModel === null) {
    inputTranscriptionModel = null;
  } else if (value.inputTranscriptionModel !== undefined) {
    const trimmed = parseTrimmedString(value.inputTranscriptionModel, 0, 128);
    if (trimmed === null) return null;
    inputTranscriptionModel = trimmed;
  }
  if (value.textRepliesOnly !== undefined && typeof value.textRepliesOnly !== 'boolean') return null;
  const out: SessionSettingsInput = { model, voice };
  if (instructions !== undefined) out.instructions = instructions;
  if (turnDetection !== undefined) out.turnDetection = turnDetection;
  if (inputTranscriptionModel !== undefined) out.inputTranscriptionModel = inputTranscriptionModel;
  if (value.textRepliesOnly) out.textRepliesOnly = true;
  return out;
}

function providerError(
  code: 'invalid_parameters' | 'credential_unavailable' | 'rate_limited' | 'provider_response_invalid',
): Error {
  return Object.assign(new Error(code), { code });
}

function readBoundedJsonBytes(body: Uint8Array): unknown {
  if (body.byteLength > MAX_RESPONSE_BYTES) throw providerError('provider_response_invalid');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw providerError('provider_response_invalid');
  }
}

function parseExpiryMs(value: unknown, now: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const milliseconds = parseTimestampMs(value);
  if (milliseconds === null) return null;
  // The provider's expiry is authoritative. Its created-at anchored TTL cannot
  // be bounded against a device clock that may be behind the provider's clock.
  return milliseconds > now + OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS ? milliseconds : null;
}

export function createOpenAiRealtimeSessionSettings(input: SessionSettingsInput) {
  const settings = OpenAiRealtimeSettingsV1Schema.parse({
    model: { kind: 'pinned', id: input.model },
    voice: input.voice,
    turnDetection: input.turnDetection ?? 'server_vad',
    inputTranscriptionModel: input.inputTranscriptionModel ?? null,
  });
  const audioInput: Record<string, unknown> = {
    turn_detection: settings.turnDetection === 'manual'
      ? null
      : {
          type: settings.turnDetection,
          // Happier owns the two-stage interruption decision. Provider VAD
          // still emits speech edges and creates turns, but cannot destroy
          // an in-flight answer before the backchannel/false-alarm gate, and
          // cannot answer a turn the gate has not released. Every response is
          // therefore created by the host once the committed turn is settled.
          create_response: false,
          interrupt_response: false,
        },
    // Without this block the provider never transcribes the user side and
    // every committed input item keeps `transcript: null`, leaving Happier
    // with no authoritative user content for the transcript or history.
    transcription: {
      model: settings.inputTranscriptionModel || OPENAI_REALTIME_DEFAULT_INPUT_TRANSCRIPTION_MODEL,
    },
  };
  const audio: Record<string, unknown> = {
    input: audioInput,
    output: { voice: settings.voice },
  };
  return {
    type: 'realtime',
    ...(input.textRepliesOnly ? { output_modalities: ['text'] } : {}),
    model: settings.model.id,
    audio,
    ...(input.instructions ? { instructions: input.instructions } : {}),
  };
}

function buildClientAuthRequest(audienceValue: string): VoiceRealtimeJsonValue {
  let rawAudience: unknown;
  try { rawAudience = JSON.parse(audienceValue); } catch { throw providerError('invalid_parameters'); }
  const audience = parseSessionSettings(rawAudience);
  if (!audience) throw providerError('invalid_parameters');
  return Object.freeze({
    session: VoiceRealtimeJsonValueSchema.parse(createOpenAiRealtimeSessionSettings(audience)),
  });
}

function parseClientAuthArtifact(
  value: unknown,
  now: number,
): VoiceClientAuthArtifact {
  const parsed = OpenAiRealtimeClientAuthProviderResponseSchema.safeParse(value);
  if (!parsed.success) {
    throw providerError('provider_response_invalid');
  }
  const expiresAtMs = parseExpiryMs(parsed.data.expires_at, now);
  if (!expiresAtMs) {
    throw providerError('provider_response_invalid');
  }
  return Object.freeze({
    kind: 'bearer_token' as const,
    value: parsed.data.value,
    placement: 'authorization_header' as const,
    expiresAtMs,
  });
}

export function createOpenAiRealtimeCredentialOperations(input: Readonly<{
  apiBaseUrl?: string;
  now?: () => number;
}> = {}) {
  const baseUrl = (input.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/u, '');
  const now = input.now ?? Date.now;
  return Object.freeze({
    async mintClientAuthWithAccountOperations(params: Readonly<{
      accountOperations: VoiceAccountOperationService;
      audience: string;
      signal: AbortSignal;
    }>): Promise<VoiceClientAuthArtifact> {
      const request = buildClientAuthRequest(params.audience);
      if (baseUrl !== DEFAULT_API_BASE_URL) throw providerError('invalid_parameters');
      const response = await params.accountOperations.request({
        operationId: 'client-auth',
        parameters: Object.freeze({
          body: request,
        }),
        signal: params.signal,
      });
      if (response.finalUrl !== `${baseUrl}/realtime/client_secrets`) {
        throw providerError('provider_response_invalid');
      }
      const httpFailure = classifyVoiceProviderHttpFailure(response.status);
      if (httpFailure) throw providerError(httpFailure);
      return parseClientAuthArtifact(readBoundedJsonBytes(response.body), now());
    },
    async fetchCatalog(): Promise<never> {
      throw Object.assign(new Error('operation_unsupported'), { code: 'operation_unsupported' });
    },
  });
}
