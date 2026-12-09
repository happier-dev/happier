import { describe, expect, it, vi } from 'vitest';
import type { VoiceSpeechOperationContext } from '@happier-dev/plugin-sdk/voice/speech';

import {
  createOpenAiCompatSttRuntime,
  createOpenAiCompatTtsRuntime,
} from './speech.js';

function createContext(params: Readonly<{
  secret: string;
  body: Uint8Array;
  contentType: string;
}>): VoiceSpeechOperationContext {
  return {
    settings: Object.freeze({ baseUrl: 'https://speech.example.test/v1' }),
    http: {
      request: vi.fn(async () => Object.freeze({
        status: 200,
        finalUrl: 'https://speech.example.test/v1/result',
        headers: Object.freeze({ 'content-type': params.contentType }),
        body: params.body,
      })),
    },
    credentials: {
      phase: 'speech',
      mediated: null,
      raw: {
        materialize: vi.fn(async (req: Readonly<{ kind: string; keys?: readonly string[] }>) => ({
          kind: 'environment' as const,
          env: req.keys?.[0] ? { [req.keys[0]]: params.secret } : {},
        })),
      },
    },
    signal: new AbortController().signal,
  } as VoiceSpeechOperationContext;
}

const TTS_REQUEST = Object.freeze({
  requestId: 'perf-tts',
  input: 'Hello world',
  model: 'tts-1',
  voiceName: 'alloy',
  languageCode: null,
  format: 'wav' as const,
  speakingRate: null,
  pitch: null,
});

const STT_REQUEST = Object.freeze({
  requestId: 'perf-stt',
  model: 'whisper-1',
  language: 'en',
  mimeType: 'audio/wav' as const,
  bytes: new Uint8Array([1, 2, 3, 4]),
});

describe('openai-compat voice speech performance cost contracts', () => {
  it('scans binary TTS audio without decoding the multi-KB payload through TextDecoder or lowercasing it', async () => {
    const audio = new Uint8Array(256 * 1024);
    for (let i = 0; i < audio.length; i += 1) {
      audio[i] = (i * 31 + 0x80) & 0xff;
    }

    let decodeCalls = 0;
    let largeLowerCalls = 0;
    const realDecode = TextDecoder.prototype.decode;
    const realToLowerCase = String.prototype.toLowerCase;
    const textDecoderSpy = vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (this: TextDecoder, ...args) {
      decodeCalls += 1;
      return realDecode.apply(this, args);
    });
    const toLowerSpy = vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
      if (this.length >= 1024) largeLowerCalls += 1;
      return realToLowerCase.call(this);
    });

    try {
      const runtime = createOpenAiCompatTtsRuntime();
      const result = await runtime.synthesize!(TTS_REQUEST, createContext({
        secret: 'sk-compat/secret+key 42',
        body: audio,
        contentType: 'audio/wav',
      }));
      expect(result.bytes.byteLength).toBe(audio.byteLength);
      expect(result.bytes).not.toBe(audio);
      expect(decodeCalls).toBe(0);
      expect(largeLowerCalls).toBe(0);
    } finally {
      textDecoderSpy.mockRestore();
      toLowerSpy.mockRestore();
    }
  });

  it('preserves full credential-echo rejection in binary audio for raw, percent-encoded, form-encoded, and non-ASCII secrets', async () => {
    const runtime = createOpenAiCompatTtsRuntime();
    const secret = 'sk-compat/secret+key 42';
    const wrapInBinaryAudio = (needle: string): Uint8Array => {
      const prefix = new Uint8Array([0xff, 0xfe, 0x80, 0x00, 0x52, 0x49, 0x46, 0x46]);
      const middle = new TextEncoder().encode(needle);
      const suffix = new Uint8Array([0x81, 0xff, 0x00, 0x7f]);
      const combined = new Uint8Array(prefix.length + middle.length + suffix.length);
      combined.set(prefix, 0);
      combined.set(middle, prefix.length);
      combined.set(suffix, prefix.length + middle.length);
      return combined;
    };

    const vectors = [
      secret,
      encodeURIComponent(secret),
      encodeURIComponent(secret).toLowerCase(),
      encodeURIComponent(secret).replaceAll('%20', '+'),
      encodeURIComponent(secret).replaceAll('%20', '+').toLowerCase(),
    ];

    for (const echoed of vectors) {
      await expect(runtime.synthesize!(TTS_REQUEST, createContext({
        secret,
        body: wrapInBinaryAudio(echoed),
        contentType: 'audio/wav',
      }))).rejects.toMatchObject({ code: 'provider_response_invalid' });
    }

    // Non-ASCII secret echo must also still be rejected.
    const unicodeSecret = 'sk-ünicode/key';
    await expect(runtime.synthesize!(TTS_REQUEST, createContext({
      secret: unicodeSecret,
      body: wrapInBinaryAudio(encodeURIComponent(unicodeSecret).toLowerCase()),
      contentType: 'audio/wav',
    }))).rejects.toMatchObject({ code: 'provider_response_invalid' });
  });

  it('skips full-payload toLowerCase() during STT response check for URL-safe API keys while rejecting echoes', async () => {
    const runtime = createOpenAiCompatSttRuntime();
    const largeTranscript = 'hello world '.repeat(6_000);
    const body = new TextEncoder().encode(JSON.stringify({ text: largeTranscript }));
    const secret = 'sk-plain-url-safe-key-9876543210';

    let largeLowerCalls = 0;
    const realToLowerCase = String.prototype.toLowerCase;
    const toLowerSpy = vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
      if (this.length >= 1024) largeLowerCalls += 1;
      return realToLowerCase.call(this);
    });

    try {
      const result = await runtime.transcribe!(STT_REQUEST, createContext({
        secret,
        body,
        contentType: 'application/json',
      }));
      expect(result.text.length).toBe(largeTranscript.length);
      expect(largeLowerCalls).toBe(0);
    } finally {
      toLowerSpy.mockRestore();
    }

    await expect(runtime.transcribe!(STT_REQUEST, createContext({
      secret,
      body: new TextEncoder().encode(JSON.stringify({ text: `prefix ${secret} suffix` })),
      contentType: 'application/json',
    }))).rejects.toMatchObject({ code: 'provider_response_invalid' });
  });
});
