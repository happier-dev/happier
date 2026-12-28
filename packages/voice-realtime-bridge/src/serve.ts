#!/usr/bin/env node
import { createHmac, createSecretKey, timingSafeEqual } from 'node:crypto';
import { defaultHappierVoicePersonaId, defaultHostedVoicePurpose, happierVoicePersonaIdSchema, hostedVoiceDeadlineCauseSchema, hostedVoicePurposeSchema, type HappierVoicePersonaId } from '@happier-dev/protocol/voice/hostedVoice';
import {
  createCartesiaTts,
  createDeepgramStt,
  createGeminiLlm,
  createOpenAiCompatibleLlm,
  createOpenAiTts,
  createVoiceRealtimeBridge,
  voiceHeartbeatIntervalMs,
  type VerifiedVoiceLease,
  type VoiceLeaseCallbacks,
} from './index.js';
import { record } from './adapters.js';
import { defaultVoiceBridgeLimits, geminiFlashLiteModel, type VoiceBridgeLimits } from './limits.js';
import { parseProviderUsage, type VoiceProviderBudget } from './usage.js';

function createLeaseVerifier(secret: string) {
  const key = createSecretKey(Buffer.from(secret, 'utf8'));
  return (token: string): VerifiedVoiceLease | null => {
    const parts = /^([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(token);
    if (!parts) return null;
    const [, header, payload, signature] = parts;
    const actual = Buffer.from(signature!, 'base64url');
    const expected = createHmac('sha256', key).update(`${header}.${payload}`).digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

    try {
      const metadata: unknown = JSON.parse(Buffer.from(header!, 'base64url').toString('utf8'));
      if (!metadata || typeof metadata !== 'object' || !('alg' in metadata) ||
        metadata.alg !== 'HS256' || 'crit' in metadata) return null;
      const claims: unknown = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'));
      if (!claims || typeof claims !== 'object' || !('leaseId' in claims) || typeof claims.leaseId !== 'string' ||
        !('exp' in claims) || typeof claims.exp !== 'number') return null;
      // The socket admission owner checks expiry and uses the same deadline for the live connection.
      return {
        leaseId: claims.leaseId, exp: claims.exp,
        personaId: happierVoicePersonaIdSchema.parse('personaId' in claims ? claims.personaId : defaultHappierVoicePersonaId),
        purpose: hostedVoicePurposeSchema.parse('purpose' in claims ? claims.purpose : defaultHostedVoicePurpose),
        ...('deadlineCause' in claims ? { deadlineCause: hostedVoiceDeadlineCauseSchema.parse(claims.deadlineCause) } : {}),
      };
    } catch {
      return null;
    }
  };
}

export function createVoiceLeaseHttpCallbacks(internalUrl: string, internalSecret: string): VoiceLeaseCallbacks {
  const url = URL.parse(internalUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('VOICE_BRIDGE_SERVER_INTERNAL_URL must be an HTTP(S) base URL');
  }
  const base = url.href.replace(/\/$/, '');
  const post = (leaseId: string, action: string, body: object) => fetch(
    `${base}/internal/voice/leases/${encodeURIComponent(leaseId)}/${action}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(voiceHeartbeatIntervalMs),
      headers: { authorization: `Bearer ${internalSecret}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const report = async (leaseId: string, action: 'heartbeat' | 'close', body: object) => {
    const response = await post(leaseId, action, body);
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) return 'not_found' as const;
    if (!response.ok) throw new Error('voice_lease_report_failed');
  };
  return {
    async claimLease({ leaseId, sessionId }) {
      const response = await post(leaseId, 'claim', { sessionId });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) return { ok: false, reason: 'not_found' };
        if (response.status === 409) return { ok: false, reason: 'already_claimed' };
        throw new Error('voice_lease_claim_failed');
      }
      const { ok, reservedSeconds, attestedDurationSeconds = 0, providerUsage, supportsImageInput } = record(await response.json());
      if (ok !== true || typeof reservedSeconds !== 'number' || !Number.isSafeInteger(reservedSeconds) || reservedSeconds <= 0) {
        throw new Error('voice_lease_claim_invalid');
      }
      if (typeof attestedDurationSeconds !== 'number' || !Number.isSafeInteger(attestedDurationSeconds) ||
        attestedDurationSeconds < 0 || attestedDurationSeconds >= reservedSeconds) throw new Error('voice_lease_claim_invalid');
      const usage = parseProviderUsage(providerUsage);
      return {
        ok: true, reservedSeconds, attestedDurationSeconds,
        ...(usage === undefined ? {} : { providerUsage: usage }),
        ...(supportsImageInput === true ? { supportsImageInput: true as const } : {}),
      };
    },
    heartbeatLease: ({ leaseId, ...body }) => report(leaseId, 'heartbeat', body),
    closeLease: async ({ leaseId, ...body }) => { await report(leaseId, 'close', body); },
  };
}

const cartesiaVoiceIds = {
  clara: '6ccbfb76-1fc6-48f7-b71d-91ac6298247b',
  nora: 'f786b574-daa5-4673-aa0c-cbe3e8534c02',
  milo: '69267136-1bdc-412f-ad78-0caad210fb40',
  lina: '4f8651b0-bbbd-46ac-8b37-5168c5923303',
  hugo: 'a0e99841-438c-4a64-b679-ae501e7d6091',
} satisfies Record<HappierVoicePersonaId, string>;
const openAiVoiceIds = {
  clara: 'alloy', nora: 'nova', milo: 'echo', lina: 'shimmer', hugo: 'onyx',
} satisfies Record<HappierVoicePersonaId, string>;

function createEnvReader(env: NodeJS.ProcessEnv) {
  return (name: string, fallback?: string) => {
    const value = env[name]?.trim() ?? fallback;
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
}

export function createVoiceRealtimeProvidersFromEnv(env: NodeJS.ProcessEnv, sttKeyterms?: readonly string[]) {
  const read = createEnvReader(env);
  const endpoint = (name: string, protocols: readonly string[], path = '') => {
    if (env[name] === undefined) return undefined;
    const url = URL.parse(read(name));
    if (!url || !protocols.includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error(`${name} must be a provider URL without credentials or fragment`);
    }
    if (path) {
      if (url.search) throw new Error(`${name} must be a base URL without query parameters`);
      url.pathname = url.pathname.replace(/\/$/, '') + path;
    }
    return url.href;
  };
  const sttUrl = endpoint('VOICE_BRIDGE_STT_URL', ['ws:', 'wss:']);
  const stt = createDeepgramStt({ apiKey: read('DEEPGRAM_API_KEY'), ...(sttKeyterms === undefined ? {} : { keyterms: sttKeyterms }), ...(sttUrl === undefined ? {} : { url: sttUrl }) });
  const llmProvider = read('VOICE_BRIDGE_LLM_PROVIDER', 'gemini');
  if (llmProvider !== 'gemini' && llmProvider !== 'openai') {
    throw new Error('VOICE_BRIDGE_LLM_PROVIDER must be gemini or openai');
  }
  const gemini = llmProvider === 'gemini';
  const compatibleUrl = endpoint('VOICE_BRIDGE_LLM_BASE_URL', ['http:', 'https:'], '/chat/completions');
  const apiKey = read(gemini ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY');
  const model = read('VOICE_BRIDGE_LLM_MODEL', gemini ? geminiFlashLiteModel : 'gpt-4.1-mini');
  const nativeGemini = gemini && compatibleUrl === undefined;
  const llm = nativeGemini ? createGeminiLlm({ apiKey, model }) : createOpenAiCompatibleLlm({
    apiKey, model, url: compatibleUrl ?? 'https://api.openai.com/v1/chat/completions', includeUsage: true,
  });

  const ttsProvider = read('VOICE_BRIDGE_TTS_PROVIDER', 'cartesia');
  if (ttsProvider !== 'cartesia' && ttsProvider !== 'openai') {
    throw new Error('VOICE_BRIDGE_TTS_PROVIDER must be cartesia or openai');
  }
  const cartesia = ttsProvider === 'cartesia';
  const ttsKey = read(cartesia ? 'CARTESIA_API_KEY' : 'OPENAI_API_KEY');
  const defaultVoice = cartesia
    ? read('CARTESIA_VOICE_ID', cartesiaVoiceIds.clara)
    : read('OPENAI_VOICE', openAiVoiceIds.clara);
  const ttsUrl = cartesia
    ? endpoint('VOICE_BRIDGE_TTS_URL', ['ws:', 'wss:'])
    : endpoint('VOICE_BRIDGE_TTS_BASE_URL', ['http:', 'https:'], '/audio/speech');
  const ttsEndpoint = ttsUrl === undefined ? {} : { url: ttsUrl };
  const ttsForPersona = (personaId: HappierVoicePersonaId) => cartesia
    ? createCartesiaTts({ apiKey: ttsKey, ...ttsEndpoint, voiceId: personaId === defaultHappierVoicePersonaId ? defaultVoice : cartesiaVoiceIds[personaId] })
    : { synthesize: createOpenAiTts({ apiKey: ttsKey, ...ttsEndpoint, voice: personaId === defaultHappierVoicePersonaId ? defaultVoice : openAiVoiceIds[personaId] }) };

  return { stt, llm, ttsForPersona, llmProvider, ttsProvider, model, nativeGemini };
}

function readProviderRate(env: NodeJS.ProcessEnv, name: string) {
  const raw = env[name]?.trim();
  const value = Number(raw);
  if (!raw || !Number.isFinite(value) || value < 0) throw new Error(`${name} must be a nonnegative number`);
  return value;
}

export function readVoiceBridgeSpeechRates(env: NodeJS.ProcessEnv) {
  return {
    sttPerMinute: readProviderRate(env, 'VOICE_BRIDGE_STT_DOLLARS_PER_MINUTE'),
    ttsPerMillionCharacters: readProviderRate(env, 'VOICE_BRIDGE_TTS_DOLLARS_PER_MILLION_CHARACTERS'),
  };
}

export function createVoiceRealtimeBridgeFromEnv(env: NodeJS.ProcessEnv) {
  const read = createEnvReader(env);
  const portInput = read('PORT', '3090');
  const port = Number(portInput);
  if (!/^\d+$/.test(portInput) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
  const host = read('HOST', '0.0.0.0');
  const verifyLease = createLeaseVerifier(read('VOICE_BRIDGE_SIGNING_SECRET'));
  const internalSecret = read('VOICE_BRIDGE_INTERNAL_SECRET');
  const leaseCallbacks = createVoiceLeaseHttpCallbacks(read('VOICE_BRIDGE_SERVER_INTERNAL_URL'), internalSecret);
  const limits = { ...defaultVoiceBridgeLimits };
  for (const key of Object.keys(limits) as Array<keyof VoiceBridgeLimits>) {
    const variable = 'VOICE_BRIDGE_' + key.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
    const value = env[variable];
    if (value === undefined) continue;
    const parsed = Number(value.trim());
    if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(`${variable} must be a positive integer`);
    }
    limits[key] = parsed;
  }
  const maxDollars = env.VOICE_BRIDGE_MAX_PROVIDER_DOLLARS_PER_LEASE === undefined
    ? undefined : readProviderRate(env, 'VOICE_BRIDGE_MAX_PROVIDER_DOLLARS_PER_LEASE');
  let maxTokens: number | undefined;
  if (env.VOICE_BRIDGE_MAX_PROVIDER_TOKENS_PER_LEASE !== undefined) {
    const tokenInput = read('VOICE_BRIDGE_MAX_PROVIDER_TOKENS_PER_LEASE');
    maxTokens = Number(tokenInput);
    if (!/^\d+$/.test(tokenInput) || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
      throw new Error('VOICE_BRIDGE_MAX_PROVIDER_TOKENS_PER_LEASE must be a positive integer');
    }
  }
  const providerBudget: VoiceProviderBudget = {
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(maxDollars === undefined ? {} : { maxDollars, prices: {
      inputPerMillionTokens: readProviderRate(env, 'VOICE_BRIDGE_LLM_INPUT_DOLLARS_PER_MILLION_TOKENS'),
      outputPerMillionTokens: readProviderRate(env, 'VOICE_BRIDGE_LLM_OUTPUT_DOLLARS_PER_MILLION_TOKENS'),
      cachedInputPerMillionTokens: readProviderRate(env, 'VOICE_BRIDGE_LLM_CACHED_INPUT_DOLLARS_PER_MILLION_TOKENS'),
      ...readVoiceBridgeSpeechRates(env),
    } }),
  };

  const { stt, llm, ttsForPersona, model, nativeGemini } = createVoiceRealtimeProvidersFromEnv(env);
  // Gemini 3.5 Flash-Lite prices text, image and audio at the same input rate.
  const pricedMedia = model.replace(/^models\//, '') === geminiFlashLiteModel && providerBudget.prices !== undefined;
  return {
    ...createVoiceRealtimeBridge({ stt, llm, ttsForPersona, verifyLease, limits, providerBudget,
      ...(nativeGemini ? { nativeGemini: { pricedMedia } } : {}), ...leaseCallbacks }),
    host, port,
  };
}

if (import.meta.main) {
  const bridge = createVoiceRealtimeBridgeFromEnv(process.env);
  process.once('SIGTERM', bridge.close);
  process.once('SIGINT', bridge.close);
  bridge.server.listen(bridge.port, bridge.host);
}
