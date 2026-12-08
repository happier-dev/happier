/** OpenAI Voice account operations with bounded response parsing. */
import {
  VoiceRealtimeJsonValueSchema,
  type VoiceClientAuthArtifact,
  type VoiceRealtimeJsonValue,
} from '@happier-dev/plugin-sdk/voice/client';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import {
  classifyVoiceProviderHttpFailure,
  type VoiceAccountOperationService,
} from '@happier-dev/plugin-sdk/voice';
import { z } from 'zod/mini';

import { OpenAiRealtimeClientAuthProviderResponseSchema } from '../../protocol/voice/clientAuth.js';
import { OPENAI_CLIENT_AUTH_EXPIRY_SAFETY_WINDOW_MS } from './connection.js';
import {
  OPENAI_REALTIME_DEFAULT_INPUT_TRANSCRIPTION_MODEL,
  OpenAiRealtimeSettingsV1Schema,
} from '../../protocol/voice/settings.js';

const DEFAULT_API_BASE_URL = 'https://api.openai.com/v1';
const MAX_RESPONSE_BYTES = 64 * 1024;
const SessionSettingsSchema = z.strictObject({
  model: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
  voice: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
  // The host composes tool guidance and prompt-stack blocks with the user's
  // saved instructions. The declared HTTP body budget owns this payload size.
  instructions: z.optional(z.nullable(z.string().check(z.trim()))),
  turnDetection: z.optional(z.enum(['server_vad', 'semantic_vad', 'manual'])),
  inputTranscriptionModel: z.optional(z.nullable(z.string().check(z.trim(), z.maxLength(128)))),
});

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

export function createOpenAiRealtimeSessionSettings(input: z.infer<typeof SessionSettingsSchema>) {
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
    model: settings.model.id,
    audio,
    ...(input.instructions ? { instructions: input.instructions } : {}),
  };
}

function buildClientAuthRequest(audienceValue: string): VoiceRealtimeJsonValue {
  let rawAudience: unknown;
  try { rawAudience = JSON.parse(audienceValue); } catch { throw providerError('invalid_parameters'); }
  const audience = SessionSettingsSchema.safeParse(rawAudience);
  if (!audience.success) throw providerError('invalid_parameters');
  return Object.freeze({
    session: VoiceRealtimeJsonValueSchema.parse(createOpenAiRealtimeSessionSettings(audience.data)),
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
