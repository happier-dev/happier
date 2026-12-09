import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import type { VoiceSpeechOperationContext } from '@happier-dev/plugin-sdk/voice/speech';

import {
  createGoogleCloudTtsRuntime,
  createGoogleGeminiSttRuntime,
} from './speech.js';

function createContext(
  secret: string,
  httpRequest: VoiceSpeechOperationContext['http']['request'],
): VoiceSpeechOperationContext {
  return {
    credentials: {
      phase: 'speech',
      mediated: null,
      raw: {
        async materialize(request) {
          if (request.kind !== 'httpHeaders') throw new Error('unexpected materialization kind');
          return { kind: 'httpHeaders', headers: { 'x-goog-api-key': secret } };
        },
      },
    },
    settings: Object.freeze({}),
    http: Object.freeze({ request: httpRequest }),
    signal: new AbortController().signal,
  };
}

function jsonResponse(value: unknown) {
  return {
    status: 200,
    finalUrl: 'https://provider.example.test',
    headers: Object.freeze({ 'content-type': 'application/json' }),
    body: new TextEncoder().encode(JSON.stringify(value)),
  };
}

describe('google voice speech performance cost contracts', () => {
  it('stops Gemini model catalog pagination as soon as all known audio-input models are observed (10 pages -> 1 GET)', async () => {
    let pageGets = 0;
    const httpRequest = vi.fn(async (input: Parameters<VoiceSpeechOperationContext['http']['request']>[0]) => {
      pageGets += 1;
      const url = new URL(input.url);
      const token = url.searchParams.get('pageToken');
      if (!token) {
        return jsonResponse({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-only-extra', displayName: 'Other', supportedGenerationMethods: ['generateContent'] },
          ],
          nextPageToken: 'page-2',
        });
      }
      const index = Number(token.replace('page-', ''));
      return jsonResponse({
        models: [{ name: `models/other-page-${index}`, displayName: `Other ${index}`, supportedGenerationMethods: ['generateContent'] }],
        ...(index < 10 ? { nextPageToken: `page-${index + 1}` } : {}),
      });
    });

    const runtime = createGoogleGeminiSttRuntime();
    const models = await runtime.catalog!.list(
      { catalog: 'models' },
      createContext('AIzaSy-catalog-perf-key', httpRequest),
    );

    expect(models.map((item) => item.id)).toEqual([
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-pro',
    ]);
    expect(pageGets).toBe(1);

    // A malformed nextPageToken on the saturated page must still fail closed.
    const malformedHttp = vi.fn(async () => jsonResponse({
      models: [
        { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
      ],
      nextPageToken: 12345,
    }));
    await expect(runtime.catalog!.list(
      { catalog: 'models' },
      createContext('AIzaSy-catalog-perf-key', malformedHttp),
    )).rejects.toMatchObject({ code: 'provider_response_invalid' });
  });

  it('avoids full-payload toLowerCase() on URL-safe API keys and avoids copying input audio Uint8Array in transcribe()', async () => {
    const audioPayload = Buffer.alloc(96 * 1024, 0x5a).toString('base64');
    const ttsHttp = vi.fn(async () => jsonResponse({ audioContent: audioPayload }));
    const sttHttp = vi.fn(async () => jsonResponse({
      candidates: [{ content: { parts: [{ text: 'transcribed text' }] } }],
    }));

    let largeLowerCalls = 0;
    let oneArgUint8BufferCopies = 0;
    const realToLowerCase = String.prototype.toLowerCase;
    const realBufferFrom = Buffer.from;

    const toLowerSpy = vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
      if (this.length >= 1024) largeLowerCalls += 1;
      return realToLowerCase.call(this);
    });
    const bufferFromSpy = vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args.length === 1 && args[0] instanceof Uint8Array && args[0].byteLength >= 1024) {
        oneArgUint8BufferCopies += 1;
      }
      return (realBufferFrom as (...params: unknown[]) => Buffer)(...args);
    }) as typeof Buffer.from);

    try {
      const tts = createGoogleCloudTtsRuntime();
      const synth = await tts.synthesize!({
        requestId: 'tts-perf',
        input: 'Hello world',
        model: null,
        voiceName: 'en-US-Standard-A',
        languageCode: 'en-US',
        format: 'mp3',
        speakingRate: null,
        pitch: null,
      }, createContext('AIzaSy-standard-url-safe-key', ttsHttp));
      expect(synth.bytes.byteLength).toBe(96 * 1024);
      expect(synth.bytes instanceof Uint8Array).toBe(true);
      expect(largeLowerCalls).toBe(0);

      const stt = createGoogleGeminiSttRuntime();
      const inputBytes = new Uint8Array(64 * 1024).fill(0x2a);
      const transcribed = await stt.transcribe!({
        requestId: 'stt-perf',
        model: 'gemini-2.5-flash',
        language: 'en',
        mimeType: 'audio/wav',
        bytes: inputBytes,
      }, createContext('AIzaSy-standard-url-safe-key', sttHttp));
      expect(transcribed.text).toBe('transcribed text');
      expect(oneArgUint8BufferCopies).toBe(0);
    } finally {
      toLowerSpy.mockRestore();
      bufferFromSpy.mockRestore();
    }

    // Echo detection for both URL-safe and percent-encoded keys must remain intact.
    const encodedKey = 'AIzaSy+secret/key';
    const echoHttp = vi.fn(async () => jsonResponse({
      candidates: [{ content: { parts: [{ text: `leaked ${encodeURIComponent(encodedKey).toLowerCase()}` }] } }],
    }));
    await expect(createGoogleGeminiSttRuntime().transcribe!({
      requestId: 'stt-echo',
      model: 'gemini-2.5-flash',
      language: 'en',
      mimeType: 'audio/wav',
      bytes: new Uint8Array([1, 2, 3]),
    }, createContext(encodedKey, echoHttp))).rejects.toMatchObject({ code: 'provider_response_invalid' });
  });
});
