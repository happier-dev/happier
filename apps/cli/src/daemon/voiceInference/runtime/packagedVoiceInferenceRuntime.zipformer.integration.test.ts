import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { getDefaultModelPackId, parseModelPackManifest } from '@happier-dev/protocol';
import { DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT } from '@happier-dev/protocol/daemon/voiceInference';
import { describe, expect, it } from 'vitest';

import { normalizeVoiceFixtureTranscript, readVoiceFixture, readVoiceFixturePcm16 } from '../../../../../../packages/tests/src/testkit/voice/voiceFixture';

import { configurePackagedVoiceInferenceRuntime, voiceInferenceRuntimeEngine } from './packagedVoiceInferenceRuntime';

const modelDir = process.env.HAPPIER_ZIPFORMER_MODEL_DIR?.trim() ?? '';
const manifestPath = process.env.HAPPIER_TEST_ZIPFORMER_MANIFEST_PATH?.trim() ?? process.env.HAPPIER_ZIPFORMER_MANIFEST_PATH?.trim() ?? '';
const fixtureRoot = new URL('../../../../../../packages/tests/fixtures/voice/', import.meta.url);
const integrationEnabled = modelDir.length > 0 && manifestPath.length > 0;

describe.runIf(integrationEnabled)('packaged Zipformer runtime integration', () => {
  const sherpaModule = process.env.HAPPIER_ZIPFORMER_SHERPA_MODULE;
  if (sherpaModule) configurePackagedVoiceInferenceRuntime({ sherpaOnnxImportSpecifier: sherpaModule });

  async function startRecognizer(requestId: string) {
    const manifest = parseModelPackManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
    const common = { packId: manifest.packId, packDir: modelDir, manifest };
    const recognizer = await voiceInferenceRuntimeEngine.createStreamingTranscriptionSession!({
      ...common,
      requestId,
      language: 'en',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    let seq = 0;
    async function append(audio: Uint8Array, bytesPerMs: number) {
      const endpoints: { transcript: string; atMs: number }[] = [];
      const chunkBytes = 20 * bytesPerMs;
      for (let offset = 0; offset < audio.length; offset += chunkBytes) {
        const { events } = await recognizer.appendPcm16({ seq: seq++, pcm16Bytes: audio.subarray(offset, offset + chunkBytes) });
        for (const event of events) {
          if (event.type === 'endpoint' && event.transcript.trim()) {
            endpoints.push({ transcript: event.transcript, atMs: Math.min(offset + chunkBytes, audio.length) / bytesPerMs });
          }
        }
      }
      return endpoints;
    }
    return {
      append,
      finish: () => recognizer.finish({ finalSeq: seq - 1 }),
      close: async () => {
        await recognizer.close();
        await voiceInferenceRuntimeEngine.releaseModel(common);
      },
    };
  }

  it('endpoints continuous speech on trailing silence after 15 seconds', async () => {
    const fixture = await readVoiceFixturePcm16('natural-librispeech-61-70968-0000-16k');
    const speechEndMs = fixture.metadata.timelineMs.find(segment => segment.kind === 'speech')!.end;
    const bytesPerMs = fixture.sampleRateHz * (fixture.bitsPerSample / 8) / 1000;
    const speech = fixture.pcm16Bytes.subarray(0, speechEndMs * bytesPerMs);
    const silence = fixture.pcm16Bytes.subarray(speech.length);
    const uninterruptedSpeech = Buffer.concat([speech, speech, speech, speech]);
    const recognizer = await startRecognizer('zipformer-continuous-speech');
    try {
      const endpoints = await recognizer.append(Buffer.concat([uninterruptedSpeech, silence]), bytesPerMs);
      expect(endpoints.map(endpoint => endpoint.atMs)).toEqual([expect.any(Number)]);
      expect(endpoints[0]!.atMs).toBeGreaterThan(uninterruptedSpeech.length / bytesPerMs);
    } finally {
      await recognizer.close();
    }
  }, 120_000);

  it('keeps the first ended sentence through a second sentence in the same streaming session', async () => {
    const first = await readVoiceFixturePcm16('natural-librispeech-61-70968-0000-16k');
    const second = await readVoiceFixturePcm16('short-command-16k');
    const recognizer = await startRecognizer('zipformer-successive-sentences');
    try {
      const firstEndpoints = await recognizer.append(first.pcm16Bytes, first.sampleRateHz * (first.bitsPerSample / 8) / 1000);
      const secondEndpoints = await recognizer.append(second.pcm16Bytes, second.sampleRateHz * (second.bitsPerSample / 8) / 1000);
      expect(firstEndpoints).toHaveLength(1);
      expect(secondEndpoints).toHaveLength(1);
      const firstSentence = firstEndpoints[0]!.transcript;
      const secondSentence = secondEndpoints[0]!.transcript;
      expect(normalizeVoiceFixtureTranscript(firstSentence)).toBe(normalizeVoiceFixtureTranscript(first.metadata.expectedTranscript!));
      expect(normalizeVoiceFixtureTranscript(secondSentence)).toContain('project');
      await expect(recognizer.finish()).resolves.toMatchObject({ text: firstSentence + ' ' + secondSentence });
    } finally {
      await recognizer.close();
    }
  }, 120_000);

  it('recognizes the complete natural-speech reference and releases the production runtime', async () => {
    const { metadata: fixture } = await readVoiceFixture('natural-librispeech-61-70968-0000-16k');
    if (!fixture.expectedTranscript) throw new Error('natural speech acceptance fixture is missing');
    const fixtureWav = fileURLToPath(new URL(fixture.file, fixtureRoot));
    const manifest = parseModelPackManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
    expect(manifest.packId).toBe('sherpa-onnx-streaming-zipformer-en-2023-06-26');
    expect(manifest.packId).toBe(getDefaultModelPackId('stt_sherpa'));
    const common = {
      packId: manifest.packId,
      packDir: modelDir,
      manifest,
    } as const;

    const warmStartedAt = performance.now();
    await voiceInferenceRuntimeEngine.warmModel(common);
    const warmMs = performance.now() - warmStartedAt;

    try {
      const inferenceStartedAt = performance.now();
      const result = await voiceInferenceRuntimeEngine.transcribeAudio({
        requestId: 'zipformer-real-fixture',
        filePath: fixtureWav,
        inputMimeType: 'audio/wav',
        language: 'en',
        normalization: {
          inputTransport: 'upload_transfer',
          strategy: 'ui_pretranscoded_pcm16_fallback',
          systemFfmpegAllowed: false,
        },
        ...common,
      });
      const inferenceMs = performance.now() - inferenceStartedAt;

      expect(normalizeVoiceFixtureTranscript(result.text)).toBe(normalizeVoiceFixtureTranscript(fixture.expectedTranscript));
      expect(warmMs).toBeGreaterThan(0);
      expect(inferenceMs).toBeGreaterThan(0);
    } finally {
      await voiceInferenceRuntimeEngine.releaseModel(common);
    }
  }, 120_000);
});
