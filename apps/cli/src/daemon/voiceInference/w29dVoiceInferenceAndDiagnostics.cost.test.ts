import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createVoiceDiagnosticStore } from '../voiceDiagnostics/store';

const ZIPFORMER_SUPPORT_PATHS = [
  'LICENSES/Apache-2.0.txt',
  'LICENSES/GPL-3.0.txt',
  'LICENSES/README.txt',
  'THIRD_PARTY_NOTICES.txt',
] as const;

function manifestFiles(paths: readonly string[]) {
  return paths.map((path, index) => ({
    path,
    url: `https://models.example.test/${index}`,
    sha256: String(index + 1).repeat(64),
    sizeBytes: 1,
  }));
}

describe('W29-D Pass 3 CLI voice inference & diagnostics cost contracts', () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'happier-w29d-voice-cost-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('encodes synthesized TTS WAV in a single Buffer allocation with zero intermediate copy', async () => {
    const packDir = await createTempDir();
    const paths = [...ZIPFORMER_SUPPORT_PATHS, 'model.onnx', 'voices.bin', 'tokens.txt', 'espeak-ng-data/en_dict'];
    await Promise.all([mkdir(join(packDir, 'LICENSES')), mkdir(join(packDir, 'espeak-ng-data'))]);
    await Promise.all(paths.map((path) => writeFile(join(packDir, path), 'fixture', 'utf8')));

    const sampleCount = 24_000;
    const samples = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      samples[i] = Math.sin(i / 20) * 0.5;
    }

    vi.doMock('sherpa-onnx-node', () => ({
      OfflineTts: class MockOfflineTts {
        numSpeakers = 2;
        generate() {
          return { samples, sampleRate: 24_000 };
        }
      },
    }));

    const { voiceInferenceRuntimeEngine } = await import('./runtime/packagedVoiceInferenceRuntime');
    const manifest = {
      packId: 'kokoro-82m-v1.0-onnx-q8-wasm',
      kind: 'tts_sherpa' as const,
      model: 'kokoro',
      version: '2026-04-17',
      files: manifestFiles(paths),
    };
    // Warm first so we measure synthesis allocation strictly.
    await voiceInferenceRuntimeEngine.warmModel?.({
      packId: manifest.packId,
      packDir,
      manifest,
    });

    const largeBufferAllocs: number[] = [];
    const origAlloc = Buffer.alloc;
    const origAllocUnsafe = Buffer.allocUnsafe;
    const allocSpy = vi.spyOn(Buffer, 'alloc').mockImplementation(((size: number, ...rest: unknown[]) => {
      if (size >= sampleCount * 2) largeBufferAllocs.push(size);
      return (origAlloc as (...args: unknown[]) => Buffer)(size, ...rest);
    }) as typeof Buffer.alloc);
    const allocUnsafeSpy = vi.spyOn(Buffer, 'allocUnsafe').mockImplementation(((size: number) => {
      if (size >= sampleCount * 2) largeBufferAllocs.push(size);
      return origAllocUnsafe(size);
    }) as typeof Buffer.allocUnsafe);

    const result = await voiceInferenceRuntimeEngine.synthesizeTts({
      requestId: 'tts-cost',
      text: 'Hello world',
      voiceId: null,
      speed: null,
      output: { codec: 'wav', mimeType: 'audio/wav' },
      packId: manifest.packId,
      packDir,
      manifest,
    });
    allocSpy.mockRestore();
    allocUnsafeSpy.mockRestore();

    // Cost contract: exactly 1 WAV buffer allocation (not pcmBuffer + wavBuffer + copy).
    expect(largeBufferAllocs).toHaveLength(1);
    expect(largeBufferAllocs[0]).toBe(44 + sampleCount * 2);

    const wav = Buffer.from(result.bytes);
    expect(wav.byteLength).toBe(44 + sampleCount * 2);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.readUInt32LE(40)).toBe(sampleCount * 2);
    // Spot-check sample fidelity.
    const expectedSample1 = Math.round(Math.sin(1 / 20) * 0.5 * 32_767);
    expect(wav.readInt16LE(46)).toBe(expectedSample1);
  });

  it('reuses a single Float32Array scratch buffer across 30 streaming STT appends and 0 allocations on silence flush', async () => {
    const packDir = await createTempDir();
    const paths = [...ZIPFORMER_SUPPORT_PATHS, 'encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];
    await mkdir(join(packDir, 'LICENSES'));
    await Promise.all(paths.map((path) => writeFile(join(packDir, path), 'fixture', 'utf8')));

    let observedSamplesSum = 0;
    let observedFlushLength = 0;
    vi.doMock('sherpa-onnx-node', () => ({
      OnlineRecognizer: class MockOnlineRecognizer {
        createStream() {
          return {
            acceptWaveform({ samples }: { samples: Float32Array }) {
              if (samples.length === 10_560) {
                observedFlushLength = samples.length;
                return;
              }
              observedSamplesSum += samples[0] ?? 0;
            },
            inputFinished() {},
          };
        }
        isReady() { return false; }
        decode() {}
        isEndpoint() { return false; }
        reset() {}
        getResult() { return { text: 'ok' }; }
      },
    }));

    const { voiceInferenceRuntimeEngine } = await import('./runtime/packagedVoiceInferenceRuntime');
    const session = await voiceInferenceRuntimeEngine.createStreamingTranscriptionSession!({
      requestId: 'stt-stream-cost',
      packId: 'dev.happier.fixture.voice.zipformer/zipformer-en-20m',
      packDir,
      manifest: {
        packId: 'dev.happier.fixture.voice.zipformer/zipformer-en-20m',
        kind: 'stt_sherpa',
        model: 'sherpa',
        version: '2026-04-17',
        files: manifestFiles(paths),
      },
      runtimeDescriptor: {
        family: 'sherpa_zipformer_streaming',
        artifacts: {
          encoder: { type: 'file', path: 'encoder.onnx' },
          decoder: { type: 'file', path: 'decoder.onnx' },
          joiner: { type: 'file', path: 'joiner.onnx' },
          tokens: { type: 'file', path: 'tokens.txt' },
        },
        abiVersion: 1,
        minHostVersion: '0.2.10',
        platforms: ['darwin', 'linux', 'win32'],
        architectures: ['arm64', 'x64'],
      },
      supportArtifacts: [
        { type: 'file', kind: 'license', path: 'LICENSES/Apache-2.0.txt' },
        { type: 'file', kind: 'license', path: 'LICENSES/GPL-3.0.txt' },
        { type: 'file', kind: 'provenance', path: 'LICENSES/README.txt' },
        { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
      ],
      language: 'en',
      format: { sampleRateHz: 16_000, channelCount: 1, bitsPerSample: 16, ffmpegCodec: 'pcm_s16le' },
    });

    const pcmChunk = Buffer.alloc(640);
    pcmChunk.writeInt16LE(16_384, 0);

    const OriginalFloat32Array = globalThis.Float32Array;
    let float32Allocs = 0;
    vi.stubGlobal('Float32Array', new Proxy(OriginalFloat32Array, {
      construct(target, args, newTarget) {
        float32Allocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    }));

    for (let seq = 0; seq < 30; seq += 1) {
      await session.appendPcm16({ seq, pcm16Bytes: pcmChunk });
    }
    const finished = await session.finish({ finalSeq: 29 });

    expect(finished.text).toBe('ok');
    expect(observedFlushLength).toBe(10_560);
    expect(observedSamplesSum).toBeCloseTo(30 * 0.5, 4);
    // Cost contract: 30 appends + silence flush -> at most 1 reused scratch Float32Array (not 31).
    expect(float32Allocs).toBeLessThanOrEqual(1);
  });

  it('resolves diagnostic export in O(1) read and avoids 3x full metadata rescans on capture', async () => {
    const home = await createTempDir();
    let artifactReads = 0;
    const trackedReadFile = ((...args: Parameters<typeof readFile>) => {
      artifactReads += 1;
      return readFile(...args);
    }) as typeof readFile;

    const store = createVoiceDiagnosticStore({
      happyHomeDir: home,
      readArtifactFile: trackedReadFile,
      policy: { enabled: true, consentVersion: 1, captureSttInput: true, maxFiles: 20 },
    });

    const createdIds: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const artifact = await store.capture({
        direction: 'stt_input',
        format: 'webm',
        bytes: Buffer.from(`sample-${i}`),
        durationMs: 20,
        sessionId: 'sess-1',
        providerId: 'local_neural',
        attemptId: `attempt-${i}`,
      });
      expect(artifact).not.toBeNull();
      createdIds.push(artifact!.id);
    }

    // Cost contract 1: resolveArtifactForExport(id) reads ONLY the 1 target metadata file (not all 12).
    artifactReads = 0;
    const resolved = await store.resolveArtifactForExport(createdIds[5]!);
    expect(resolved?.id).toBe(createdIds[5]);
    expect(artifactReads).toBe(1);

    // Cost contract 2: capture() scans existing 12 metadata files at most 1x (not 3x = 37+ reads).
    artifactReads = 0;
    const captured = await store.capture({
      direction: 'stt_input',
      format: 'webm',
      bytes: Buffer.from('sample-12'),
      durationMs: 20,
      sessionId: 'sess-1',
      providerId: 'local_neural',
      attemptId: 'attempt-12',
    });
    expect(captured).not.toBeNull();
    expect(artifactReads).toBeLessThanOrEqual(12);
  });
});
