import { decodeBase64, encodeBase64, readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import {
  classifyVoiceProviderHttpFailure,
  type VoiceCredentialAccess,
} from '@happier-dev/plugin-sdk/voice';
import { containsProviderRegisteredSensitiveValue } from '@happier-dev/plugin-sdk/providers';
import type {
  SpeechProviderRuntime,
  VoiceProviderCatalogItem,
  VoiceSpeechOperationContext,
  VoiceSpeechSynthesizeRequest,
  VoiceSpeechTranscribeRequest,
} from '@happier-dev/plugin-sdk/voice/speech';

import {
  GOOGLE_CLOUD_TTS_VOICE_PROVIDER_DECLARATION,
  GOOGLE_GEMINI_STT_VOICE_PROVIDER_DECLARATION,
} from './declarations.js';

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const GOOGLE_GEMINI_INLINE_REQUEST_MAX_BYTES = 20_000_000;
const UTF8_ENCODER = new TextEncoder();
const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const GOOGLE_GEMINI_STT_LIMITS = GOOGLE_GEMINI_STT_VOICE_PROVIDER_DECLARATION.limits.transcribe;
const GOOGLE_CLOUD_TTS_LIMITS = GOOGLE_CLOUD_TTS_VOICE_PROVIDER_DECLARATION.limits.synthesize;
if (!GOOGLE_GEMINI_STT_LIMITS || !GOOGLE_CLOUD_TTS_LIMITS) {
  throw new Error('Google Voice manifest is missing executable speech limits');
}
// The daemon upload protocol is the end-to-end admission ceiling.
export const GOOGLE_GEMINI_STT_MAX_INPUT_BYTES =
  GOOGLE_GEMINI_STT_LIMITS.maxInputBytes;
export const GOOGLE_CLOUD_TTS_MAX_INPUT_UTF8_BYTES =
  GOOGLE_CLOUD_TTS_LIMITS.maxInputUtf8Bytes;
export const GOOGLE_CLOUD_TTS_MAX_OUTPUT_BYTES =
  GOOGLE_CLOUD_TTS_LIMITS.maxOutputBytes;
const GOOGLE_API_KEY_HEADER = 'x-goog-api-key';
const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com';
const GOOGLE_CLOUD_TTS_ORIGIN = 'https://texttospeech.googleapis.com';
const GEMINI_MODELS_PAGE_SIZE = 1_000;

// The Models API advertises generateContent support, but does not expose input
// modalities. Keep the picker to models whose public contract explicitly
// includes audio input. The declaration still allows a custom model id, so a
// newly released model is usable without pretending the generic model catalog
// has proved that model can accept audio.
const GEMINI_AUDIO_INPUT_MODEL_IDS = new Set([
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
]);

function providerError(
  code: 'invalid_parameters' | 'credential_unavailable' | 'rate_limited' | 'provider_response_invalid',
): Error {
  return Object.assign(new Error(code), { code });
}

async function materializeApiKey(
  credentials: VoiceCredentialAccess<'speech'>,
  origin: string,
  signal: AbortSignal,
): Promise<string> {
  if (!credentials.raw) throw providerError('credential_unavailable');
  const materialized = await credentials.raw.materialize({
    kind: 'httpHeaders',
    origin: origin,
    headerNames: [GOOGLE_API_KEY_HEADER],
  }, { signal });
  if (materialized.kind !== 'httpHeaders') throw providerError('credential_unavailable');
  return Object.entries(materialized.headers).find(
    ([name]) => name.toLowerCase() === GOOGLE_API_KEY_HEADER,
  )?.[1] ?? '';
}

type DirectSpeechContext = Pick<VoiceSpeechOperationContext, 'settings' | 'signal' | 'http'> & {
  readApiKey(): Promise<string | null>;
};

function checkApiKey(value: string | null): string {
  const apiKey = value?.trim();
  if (!apiKey || apiKey.length > 16_384) throw providerError('credential_unavailable');
  return apiKey;
}

function bindGoogleKey(context: VoiceSpeechOperationContext, origin: string): DirectSpeechContext {
  return { ...context, readApiKey: () => materializeApiKey(context.credentials, origin, context.signal) };
}

type HttpResponse = Awaited<ReturnType<VoiceSpeechOperationContext['http']['request']>>;

function readResponseHeader(
  headers: Readonly<Record<string, string>>,
  expectedName: string,
): string | null {
  const expected = expectedName.toLowerCase();
  return Object.entries(headers).find(([name]) => name.toLowerCase() === expected)?.[1] ?? null;
}

function encodeJson(value: unknown): Uint8Array {
  return UTF8_ENCODER.encode(JSON.stringify(value));
}

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

function textContainsSensitiveValues(text: string, values: readonly string[]): boolean {
  let requiresEncodedScan = false;
  for (const value of values) {
    if (value.length === 0) continue;
    if (text.includes(value)) return true;
    if (encodeURIComponent(value) !== value) {
      requiresEncodedScan = true;
    }
  }
  return requiresEncodedScan && containsProviderRegisteredSensitiveValue(text, values);
}

function base64EncodedLength(value: number): number {
  return 4 * Math.ceil(value / 3);
}

function isInvalidGoogleApiKey(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const error = (value as Readonly<Record<string, unknown>>).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false;
  const details = (error as Readonly<Record<string, unknown>>).details;
  return Array.isArray(details) && details.some((detail: unknown) =>
    detail !== null && typeof detail === 'object' && !Array.isArray(detail)
    && (detail as Readonly<Record<string, unknown>>).reason === 'API_KEY_INVALID');
}

function readJson(response: HttpResponse, registeredSensitiveValues: readonly string[]): unknown {
  const httpFailure = classifyVoiceProviderHttpFailure(response.status);
  // GenerateContent also reports invalid API keys as structured HTTP 400 errors.
  if (httpFailure && response.status !== 400) throw providerError(httpFailure);
  const declaredHeader = readResponseHeader(response.headers, 'content-length');
  if (declaredHeader !== null) {
    const declared = Number(declaredHeader);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > MAX_JSON_BYTES) {
      throw providerError('provider_response_invalid');
    }
  }
  if (response.body.byteLength > MAX_JSON_BYTES) throw providerError('provider_response_invalid');
  let text: string;
  try {
    text = UTF8_FATAL_DECODER.decode(response.body);
  } catch {
    throw providerError('provider_response_invalid');
  }
  if (textContainsSensitiveValues(text, registeredSensitiveValues)) {
    throw providerError('provider_response_invalid');
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw providerError('provider_response_invalid'); }
  if (httpFailure) {
    throw providerError(isInvalidGoogleApiKey(value) ? 'credential_unavailable' : httpFailure);
  }
  return value;
}

function clean(value: unknown, max = 512): string | null {
  if (typeof value !== 'string') return null;
  const result = value.trim();
  return result && result.length <= max ? result : null;
}

function joinBounded(values: readonly string[], maximum: number): string {
  const accepted: string[] = [];
  let length = 0;
  for (const value of values) {
    const nextLength = length + (accepted.length === 0 ? 0 : 1) + value.length;
    if (nextLength > maximum) break;
    accepted.push(value);
    length = nextLength;
  }
  return accepted.join(',');
}

/**
 * The catalog rows as the provider returned them.
 *
 * A filtered Cloud TTS response may omit an empty list. Other missing fields
 * and explicitly malformed lists are unreadable payloads.
 */
function readCatalogEntries(value: unknown, field: 'models' | 'voices', allowOmitted = false): readonly unknown[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw providerError('provider_response_invalid');
  if (allowOmitted && !Object.hasOwn(value, field)) return [];
  const entries = (value as Readonly<Record<string, unknown>>)[field];
  if (!Array.isArray(entries)) throw providerError('provider_response_invalid');
  return entries;
}

function readNextPageToken(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw providerError('provider_response_invalid');
  }
  const raw = (value as Readonly<Record<string, unknown>>).nextPageToken;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !raw.trim()) throw providerError('provider_response_invalid');
  return raw.trim();
}

function collectGeminiModels(
  entries: readonly unknown[],
  unique: Map<string, VoiceProviderCatalogItem>,
): void {
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const name = clean(record.name, 256);
    const supported = Array.isArray(record.supportedGenerationMethods) ? record.supportedGenerationMethods : [];
    if (!name || !supported.includes('generateContent')) continue;
    const id = clean(name.startsWith('models/') ? name.slice('models/'.length) : name, 256);
    if (!id || !GEMINI_AUDIO_INPUT_MODEL_IDS.has(id) || unique.has(id)) continue;
    unique.set(id, { id, name: clean(record.displayName, 256) ?? id, metadata: { description: clean(record.description) ?? '' } });
  }
}

function parseGoogleVoices(value: unknown, filtered: boolean): readonly VoiceProviderCatalogItem[] {
  const voices = readCatalogEntries(value, 'voices', filtered);
  const rows = voices.slice(0, 500).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const record = raw as Record<string, unknown>;
    const id = clean(record.name, 256);
    if (!id) return [];
    const languageCodes = Array.isArray(record.languageCodes)
      ? joinBounded([...new Set(record.languageCodes.map((entry) => clean(entry, 64)).filter((entry): entry is string => Boolean(entry)))], 512)
      : '';
    const naturalSampleRateHertz = typeof record.naturalSampleRateHertz === 'number'
      && Number.isInteger(record.naturalSampleRateHertz)
      && record.naturalSampleRateHertz > 0
      && record.naturalSampleRateHertz <= 384_000
      ? record.naturalSampleRateHertz
      : null;
    return [{
      id,
      name: id,
      metadata: {
        languageCodes,
        ssmlGender: clean(record.ssmlGender, 64) ?? '',
        ...(naturalSampleRateHertz === null ? {} : { naturalSampleRateHertz }),
      },
    }];
  });
  const unique = new Map<string, VoiceProviderCatalogItem>();
  for (const row of rows) if (!unique.has(row.id)) unique.set(row.id, row);
  return [...unique.values()].sort((left, right) => left.name.localeCompare(right.name));
}

async function transcribe(
  request: VoiceSpeechTranscribeRequest,
  context: DirectSpeechContext,
) {
  if (!request.bytes.byteLength || request.bytes.byteLength > GOOGLE_GEMINI_STT_MAX_INPUT_BYTES) {
    throw providerError('invalid_parameters');
  }
  const instruction = request.language
    ? `Transcribe this audio. Language: ${request.language}. Return only the transcript text.`
    : 'Transcribe this audio. Return only the transcript text.';
  const model = request.model.replace(/^models\//u, '');
  const disableThinking = /^gemini-2\.5-flash(?:-lite)?(?:-preview-\d{2}-\d{2,4})?$/u.test(model);
  const body = encodeJson({ contents: [{ role: 'user', parts: [
    { text: instruction },
    { inline_data: { mime_type: request.mimeType === 'audio/mp4' ? 'audio/m4a' : request.mimeType, data: encodeBase64(request.bytes) } },
  ] }], ...(disableThinking ? { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } } : {}) });
  if (body.byteLength > GOOGLE_GEMINI_INLINE_REQUEST_MAX_BYTES) {
    throw providerError('invalid_parameters');
  }
  const secret = checkApiKey(await context.readApiKey());
  const response = await context.http.request(
    {
      url: `${GEMINI_ORIGIN}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      method: 'POST',
      headers: { 'content-type': 'application/json', [GOOGLE_API_KEY_HEADER]: secret },
      redirect: 'error',
      body,
    },
    { signal: context.signal },
  );
  const json = readJson(response, [secret]) as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
  const text = clean(json.candidates?.[0]?.content?.parts?.find((part) => clean(part.text, 20_000))?.text, 20_000);
  if (!text) throw providerError('provider_response_invalid');
  return { requestId: request.requestId, text };
}

async function synthesize(
  request: VoiceSpeechSynthesizeRequest,
  context: DirectSpeechContext,
) {
  if (!request.input.length || utf8ByteLength(request.input) > GOOGLE_CLOUD_TTS_MAX_INPUT_UTF8_BYTES) {
    throw providerError('invalid_parameters');
  }
  const secret = checkApiKey(await context.readApiKey());
  const response = await context.http.request({
    url: `${GOOGLE_CLOUD_TTS_ORIGIN}/v1/text:synthesize`,
    method: 'POST',
    headers: { 'content-type': 'application/json', [GOOGLE_API_KEY_HEADER]: secret },
    redirect: 'error',
    body: encodeJson({
      input: { text: request.input },
      voice: { name: request.voiceName, ...(request.languageCode ? { languageCode: request.languageCode } : {}) },
      audioConfig: {
        audioEncoding: request.format === 'wav' ? 'LINEAR16' : 'MP3',
        ...(request.speakingRate == null ? {} : { speakingRate: request.speakingRate }),
        ...(request.pitch == null ? {} : { pitch: request.pitch }),
      },
    }),
  }, { signal: context.signal });
  const json = readJson(response, [secret]) as { audioContent?: unknown };
  const encoded = clean(json.audioContent, base64EncodedLength(GOOGLE_CLOUD_TTS_MAX_OUTPUT_BYTES));
  if (!encoded || readPaddedBase64DecodedLength(encoded) === null) {
    throw providerError('provider_response_invalid');
  }
  const bytes = decodeBase64(encoded);
  if (!bytes.byteLength || bytes.byteLength > GOOGLE_CLOUD_TTS_MAX_OUTPUT_BYTES) throw providerError('provider_response_invalid');
  return { requestId: request.requestId, bytes, mimeType: request.format === 'wav' ? 'audio/wav' as const : 'audio/mpeg' as const };
}

export const GOOGLE_GEMINI_DIRECT_SPEECH = Object.freeze({
  catalog: Object.freeze({
    async list(
      request: Readonly<{ catalog: 'voices' | 'models' }>,
      context: DirectSpeechContext,
    ) {
      if (request.catalog !== 'models') throw providerError('invalid_parameters');
      const secret = checkApiKey(await context.readApiKey());
      const unique = new Map<string, VoiceProviderCatalogItem>();
      const seenPageTokens = new Set<string>();
      let pageToken: string | null = null;
      do {
        const query = new URLSearchParams({ pageSize: String(GEMINI_MODELS_PAGE_SIZE) });
        if (pageToken) query.set('pageToken', pageToken);
        const page = readJson(await context.http.request({
          url: `${GEMINI_ORIGIN}/v1beta/models?${query.toString()}`,
          method: 'GET',
          headers: { [GOOGLE_API_KEY_HEADER]: secret },
          redirect: 'error',
        }, { signal: context.signal }), [secret]);
        collectGeminiModels(readCatalogEntries(page, 'models'), unique);
        const nextPageToken = readNextPageToken(page);
        // Every audio-input model in the allowlist has been observed; later pages cannot add or replace entries.
        if (unique.size === GEMINI_AUDIO_INPUT_MODEL_IDS.size) break;
        if (!nextPageToken) {
          pageToken = null;
        } else {
          if (seenPageTokens.has(nextPageToken)) throw providerError('provider_response_invalid');
          seenPageTokens.add(nextPageToken);
          pageToken = nextPageToken;
        }
      } while (pageToken);
      return [...unique.values()].sort((left, right) => left.name.localeCompare(right.name));
    },
  }),
  transcribe,
});

export const GOOGLE_CLOUD_DIRECT_SPEECH = Object.freeze({
  catalog: Object.freeze({
    async list(
      request: Readonly<{ catalog: 'voices' | 'models' }>,
      context: DirectSpeechContext,
    ) {
      if (request.catalog !== 'voices') throw providerError('invalid_parameters');
      const secret = checkApiKey(await context.readApiKey());
      // Google itself returns only the voices that speak this language.
      const languageCode = clean(context.settings.languageCode, 64);
      const url = new URL('/v1/voices', GOOGLE_CLOUD_TTS_ORIGIN);
      if (languageCode) url.searchParams.set('languageCode', languageCode);
      return parseGoogleVoices(readJson(await context.http.request({
        url: url.href,
        method: 'GET',
        headers: { [GOOGLE_API_KEY_HEADER]: secret },
        redirect: 'error',
      }, { signal: context.signal }), [secret]), Boolean(languageCode));
    },
  }),
  synthesize,
});

export function createGoogleGeminiSttRuntime(): SpeechProviderRuntime {
  return Object.freeze({
    kind: 'speech',
    catalog: { list: (request, context) =>
      GOOGLE_GEMINI_DIRECT_SPEECH.catalog.list(request, bindGoogleKey(context, GEMINI_ORIGIN)) },
    transcribe: (request, context) => transcribe(request, bindGoogleKey(context, GEMINI_ORIGIN)),
  } satisfies SpeechProviderRuntime);
}

export function createGoogleCloudTtsRuntime(): SpeechProviderRuntime {
  return Object.freeze({
    kind: 'speech',
    catalog: { list: (request, context) =>
      GOOGLE_CLOUD_DIRECT_SPEECH.catalog.list(request, bindGoogleKey(context, GOOGLE_CLOUD_TTS_ORIGIN)) },
    synthesize: (request, context) => synthesize(request, bindGoogleKey(context, GOOGLE_CLOUD_TTS_ORIGIN)),
  } satisfies SpeechProviderRuntime);
}

export const GOOGLE_GEMINI_STT_RUNTIME: SpeechProviderRuntime = createGoogleGeminiSttRuntime();
export const GOOGLE_CLOUD_TTS_RUNTIME: SpeechProviderRuntime = createGoogleCloudTtsRuntime();
