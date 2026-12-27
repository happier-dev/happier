import {
  classifyVoiceProviderHttpFailure,
  VOICE_SPEECH_OUTPUT_MAX_BYTES,
  type VoiceCredentialAccess,
} from '@happier-dev/plugin-sdk/voice';
import {
  containsProviderRegisteredSensitiveValue,
  ProviderEndpointUrlSyntaxSchema,
} from '@happier-dev/plugin-sdk/providers';
import type {
  SpeechProviderRuntime,
  VoiceSpeechOperationContext,
  VoiceSpeechSynthesizeRequest,
  VoiceSpeechTranscribeRequest,
} from '@happier-dev/plugin-sdk/voice/speech';

import {
  OPENAI_COMPAT_STT_CREDENTIAL_ENVIRONMENT_KEY,
  OPENAI_COMPAT_TTS_CREDENTIAL_ENVIRONMENT_KEY,
} from '../speechIdentity.js';

const MAX_AUDIO_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARACTERS = 1_000_000;
const UTF8_ENCODER = new TextEncoder();
const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_DECODER = new TextDecoder();
const ASCII_ONLY_RE = /^[\x00-\x7F]+$/u;
const KELVIN_SIGN_UTF8 = new Uint8Array([0xe2, 0x84, 0xaa]);
const LATIN_CAPITAL_I_DOT_UTF8 = new Uint8Array([0xc4, 0xb0]);

function textContainsSensitiveValue(text: string, secret: string): boolean {
  if (secret.length === 0) return false;
  if (encodeURIComponent(secret) === secret) return text.includes(secret);
  return containsProviderRegisteredSensitiveValue(text, [secret]);
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  const needleLen = needle.byteLength;
  if (needleLen === 0 || haystack.byteLength < needleLen) return false;
  const first = needle[0]!;
  const limit = haystack.byteLength - needleLen;
  outer: for (let i = 0; i <= limit; i += 1) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < needleLen; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function containsAsciiCaseInsensitive(haystack: Uint8Array, lowerNeedleAscii: string): boolean {
  const needleLen = lowerNeedleAscii.length;
  if (needleLen === 0 || haystack.byteLength < needleLen) return false;
  const first = lowerNeedleAscii.charCodeAt(0);
  const firstUpper = first >= 97 && first <= 122 ? first - 32 : first;
  const limit = haystack.byteLength - needleLen;
  outer: for (let i = 0; i <= limit; i += 1) {
    const b0 = haystack[i]!;
    if (b0 !== first && b0 !== firstUpper) continue;
    for (let j = 1; j < needleLen; j += 1) {
      let b = haystack[i + j]!;
      if (b >= 65 && b <= 90) b += 32;
      if (b !== lowerNeedleAscii.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

function binaryBodyContainsSensitiveValue(body: Uint8Array, secret: string): boolean {
  if (secret.length === 0 || body.byteLength === 0) return false;
  if (!ASCII_ONLY_RE.test(secret)) {
    return containsProviderRegisteredSensitiveValue(UTF8_DECODER.decode(body), [secret]);
  }
  if (containsBytes(body, UTF8_ENCODER.encode(secret))) return true;
  const encoded = encodeURIComponent(secret);
  if (encoded !== secret) {
    const encodedLower = encoded.toLowerCase();
    if (containsAsciiCaseInsensitive(body, encodedLower)) return true;
    const formEncoded = encoded.replaceAll('%20', '+');
    if (formEncoded !== encoded && containsAsciiCaseInsensitive(body, formEncoded.toLowerCase())) return true;
    // Preserve exact JS toLowerCase() equivalence if exotic Unicode-to-ASCII code points appear.
    if (
      (encodedLower.includes('k') && containsBytes(body, KELVIN_SIGN_UTF8))
      || (encodedLower.endsWith('i') && containsBytes(body, LATIN_CAPITAL_I_DOT_UTF8))
    ) {
      return containsProviderRegisteredSensitiveValue(UTF8_DECODER.decode(body), [secret]);
    }
  }
  return false;
}

type ProviderErrorCode =
  | 'invalid_parameters'
  | 'credential_unavailable'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'provider_response_invalid';

function providerError(code: ProviderErrorCode): Error {
  return Object.assign(new Error(code), { code });
}

function readSetting(settings: Readonly<Record<string, unknown>>, id: string, maximum: number): string | null {
  const value = settings[id];
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= maximum ? normalized : null;
}

function buildOperationUrl(settings: Readonly<Record<string, unknown>>, operationPath: string): string {
  const baseUrl = readSetting(settings, 'baseUrl', 2_048);
  if (!baseUrl) throw providerError('provider_unavailable');

  let parsed: URL;
  try {
    parsed = new URL(ProviderEndpointUrlSyntaxSchema.parse(baseUrl));
  } catch {
    throw providerError('provider_unavailable');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    || parsed.username.length > 0
    || parsed.password.length > 0
    || parsed.search.length > 0
    || parsed.hash.length > 0
  ) {
    throw providerError('provider_unavailable');
  }
  parsed.pathname = `${parsed.pathname.replace(/\/+$/u, '')}/${operationPath}`;
  return parsed.toString();
}

async function materializeBearerToken(
  credentials: VoiceCredentialAccess<'speech'>,
  environmentKey: string,
  signal: AbortSignal,
): Promise<string | null> {
  if (!credentials.raw) return null;
  const materialized = await credentials.raw.materialize({
    kind: 'environment',
    keys: [environmentKey],
  }, { signal });
  if (materialized.kind !== 'environment') throw providerError('credential_unavailable');
  return materialized.env[environmentKey] ?? '';
}

type DirectSpeechContext = Pick<VoiceSpeechOperationContext, 'settings' | 'signal' | 'http'> & {
  readApiKey(): Promise<string | null>;
};

function checkBearerToken(value: string | null): string | null {
  if (value === null) return null;
  const token = value.trim();
  if (!token || token.length > 16_384 || /[\r\n]/u.test(token)) {
    throw providerError('credential_unavailable');
  }
  return token;
}

function bindBearerToken(context: VoiceSpeechOperationContext, environmentKey: string): DirectSpeechContext {
  return { ...context, readApiKey: () => materializeBearerToken(context.credentials, environmentKey, context.signal) };
}

function readHeader(headers: Readonly<Record<string, string>>, name: string): string | null {
  const expected = name.toLowerCase();
  return Object.entries(headers).find(([candidate]) => candidate.toLowerCase() === expected)?.[1] ?? null;
}

function assertSuccessfulResponse(
  response: Readonly<{ status: number; finalUrl: string; body: Uint8Array }>,
  bearerToken: string | null,
): void {
  const failure = classifyVoiceProviderHttpFailure(response.status);
  if (failure) throw providerError(failure);
  if (bearerToken && containsProviderRegisteredSensitiveValue(response.finalUrl, [bearerToken])) {
    throw providerError('provider_response_invalid');
  }
}

/**
 * The multipart filename is the only container hint an OpenAI-compatible
 * transcription endpoint gets besides the part's Content-Type, and several
 * implementations dispatch their decoder on the extension. Keying the table by
 * the canonical input mime union makes a newly supported container a compile
 * error here instead of a silently mislabelled upload.
 */
const TRANSCRIPTION_FILE_EXTENSIONS: Readonly<Record<VoiceSpeechTranscribeRequest['mimeType'], string>> = Object.freeze({
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
});

function encodeMultipart(params: Readonly<{
  requestId: string;
  model: string;
  language: string | null;
  mimeType: VoiceSpeechTranscribeRequest['mimeType'];
  bytes: Uint8Array;
}>): Readonly<{ contentType: string; body: Uint8Array }> {
  const boundary = `happier-${params.requestId.replace(/[^A-Za-z0-9]/gu, '').slice(0, 48)}-${globalThis.crypto.randomUUID()}`;
  const chunks: Uint8Array[] = [];
  const appendText = (value: string) => chunks.push(UTF8_ENCODER.encode(value));
  const appendField = (name: string, value: string) => {
    appendText(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  };
  appendField('model', params.model);
  if (params.language) appendField('language', params.language);
  const extension = TRANSCRIPTION_FILE_EXTENSIONS[params.mimeType];
  appendText(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.${extension}"\r\nContent-Type: ${params.mimeType}\r\n\r\n`);
  chunks.push(params.bytes);
  appendText(`\r\n--${boundary}--\r\n`);

  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { contentType: `multipart/form-data; boundary=${boundary}`, body };
}

function assertValidText(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw providerError('provider_response_invalid');
  }
  return value;
}

function isSafeMultipartField(value: string): boolean {
  return !/[\r\n]/u.test(value);
}

async function transcribe(
  request: VoiceSpeechTranscribeRequest,
  context: DirectSpeechContext,
) {
  if (!request.bytes.byteLength || request.bytes.byteLength > MAX_AUDIO_INPUT_BYTES) {
    throw providerError('invalid_parameters');
  }
  const model = request.model.trim();
  const language = request.language?.trim() || null;
  if (
    !model
    || model.length > 256
    || !isSafeMultipartField(model)
    || (language?.length ?? 0) > 64
    || (language !== null && !isSafeMultipartField(language))
  ) {
    throw providerError('invalid_parameters');
  }
  const url = buildOperationUrl(context.settings, 'audio/transcriptions');
  const bearerToken = checkBearerToken(await context.readApiKey());
  const multipart = encodeMultipart({
    requestId: request.requestId,
    model,
    language,
    mimeType: request.mimeType,
    bytes: request.bytes,
  });
  const response = await context.http.request({
    url,
    method: 'POST',
    headers: {
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
      'content-type': multipart.contentType,
    },
    body: multipart.body,
    redirect: 'error',
  }, { signal: context.signal });
  assertSuccessfulResponse(response, bearerToken);
  const contentType = readHeader(response.headers, 'content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json' && !contentType?.endsWith('+json')) {
    throw providerError('provider_response_invalid');
  }
  // A JSON transcription body must be well-formed UTF-8. Substituting U+FFFD
  // for malformed bytes would publish a corrupted transcript as if the provider
  // had produced it, so the decode itself is a validation step.
  let text: string;
  try {
    text = UTF8_FATAL_DECODER.decode(response.body);
  } catch {
    throw providerError('provider_response_invalid');
  }
  if (bearerToken && textContainsSensitiveValue(text, bearerToken)) {
    throw providerError('provider_response_invalid');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw providerError('provider_response_invalid');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw providerError('provider_response_invalid');
  }
  return {
    requestId: request.requestId,
    text: assertValidText((parsed as Readonly<{ text?: unknown }>).text, MAX_TRANSCRIPT_CHARACTERS),
  };
}

async function synthesize(
  request: VoiceSpeechSynthesizeRequest,
  context: DirectSpeechContext,
) {
  const model = request.model?.trim() ?? '';
  const voiceName = request.voiceName.trim();
  if (
    request.input.length === 0
    || !model
    || model.length > 256
    || !voiceName
    || voiceName.length > 256
    || (request.speakingRate !== null && (!Number.isFinite(request.speakingRate) || request.speakingRate <= 0))
  ) {
    throw providerError('invalid_parameters');
  }
  const url = buildOperationUrl(context.settings, 'audio/speech');
  const bearerToken = checkBearerToken(await context.readApiKey());
  const response = await context.http.request({
    url,
    method: 'POST',
    headers: {
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
      'content-type': 'application/json',
    },
    body: UTF8_ENCODER.encode(JSON.stringify({
      model,
      voice: voiceName,
      input: request.input,
      response_format: request.format,
      ...(request.speakingRate === null ? {} : { speed: request.speakingRate }),
    })),
    redirect: 'error',
  }, { signal: context.signal });
  assertSuccessfulResponse(response, bearerToken);
  const expectedMimeType = request.format === 'wav' ? 'audio/wav' as const : 'audio/mpeg' as const;
  const contentType = readHeader(response.headers, 'content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (
    contentType !== expectedMimeType
    || !response.body.byteLength
    || response.body.byteLength > VOICE_SPEECH_OUTPUT_MAX_BYTES
    || (bearerToken && binaryBodyContainsSensitiveValue(response.body, bearerToken))
  ) {
    throw providerError('provider_response_invalid');
  }
  return {
    requestId: request.requestId,
    bytes: new Uint8Array(response.body),
    mimeType: expectedMimeType,
  };
}

export const OPENAI_COMPAT_STT_DIRECT_SPEECH = Object.freeze({ transcribe });
export const OPENAI_COMPAT_TTS_DIRECT_SPEECH = Object.freeze({ synthesize });

export function createOpenAiCompatSttRuntime(): SpeechProviderRuntime {
  return Object.freeze({
    kind: 'speech' as const,
    async transcribe(request, context) {
      return await transcribe(request, bindBearerToken(context, OPENAI_COMPAT_STT_CREDENTIAL_ENVIRONMENT_KEY));
    },
  });
}

export function createOpenAiCompatTtsRuntime(): SpeechProviderRuntime {
  return Object.freeze({
    kind: 'speech' as const,
    async synthesize(request, context) {
      return await synthesize(request, bindBearerToken(context, OPENAI_COMPAT_TTS_CREDENTIAL_ENVIRONMENT_KEY));
    },
  });
}

export const OPENAI_COMPAT_STT_RUNTIME: SpeechProviderRuntime = createOpenAiCompatSttRuntime();
export const OPENAI_COMPAT_TTS_RUNTIME: SpeechProviderRuntime = createOpenAiCompatTtsRuntime();
