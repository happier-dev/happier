import type { ModelPackManifest } from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createSpawnHappyCliEnvScope } from '@/testkit/process/spawnHappyCliHarness';

import { createForkedVoiceInferenceRuntimeHandle, type ForkedVoiceInferenceWorkerProcessObservation } from './forkedRuntimeLoader';
import type { VoiceInferenceWorkerChannel } from './forkedRuntimeClient';
import type { VoiceInferenceWorkerTransport } from './workerRunner';
import { createVoiceInferenceWorkerRunner } from './workerRunner';
import type { VoiceInferenceRuntime } from '@/daemon/voiceInference/voiceInferenceRuntimeTypes';
import type { TerminationEvent } from '@/subprocess/supervision/types';

// Intercept only the immutable native ESM access leaf; actual component
// selection, installation-path resolution and the filesystem stay real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const native = await importOriginal<typeof import('node:fs/promises')>();
  return { ...native, access: vi.fn(native.access) };
});

const manifest: ModelPackManifest = {
  packId: 'pack-1',
  kind: 'tts_sherpa',
  model: 'kokoro',
  version: '2026-04-17',
  files: [],
};

const homes: string[] = [];
const handles: ReturnType<typeof createForkedVoiceInferenceRuntimeHandle>[] = [];
let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_VOICE_INFERENCE_RUNTIME_MODULE']);

beforeEach(async () => {
  const { access } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(fsPromises.access).mockImplementation(access);
  const home = await fsPromises.mkdtemp(join(tmpdir(), 'happier-forked-loader-'));
  homes.push(home);
  envScope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_VOICE_INFERENCE_RUNTIME_MODULE: undefined });
  reloadConfiguration();
});

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.dispose()));
  vi.restoreAllMocks();
  envScope.restore();
  envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_VOICE_INFERENCE_RUNTIME_MODULE']);
  reloadConfiguration();
  await Promise.all(homes.splice(0).map((home) => fsPromises.rm(home, { recursive: true, force: true })));
});

/**
 * Wire a real in-memory runner (the actual child-side dispatch loop, NOT a mock) to a
 * channel the client talks to. Only the OS process boundary is replaced — both ends run
 * the genuine protocol + runner logic, so this proves the forked path end-to-end.
 */
function createInMemoryWorkerChannel(runtime: VoiceInferenceRuntime): VoiceInferenceWorkerChannel {
  let clientDataListener: ((chunk: Buffer) => void) | null = null;
  let runnerDataListener: ((chunk: Buffer) => void) | null = null;
  let resolveTermination!: (event: TerminationEvent) => void;
  const termination = new Promise<TerminationEvent>((resolve) => {
    resolveTermination = resolve;
  });

  const runnerTransport: VoiceInferenceWorkerTransport = {
    onData: (listener) => {
      runnerDataListener = listener;
    },
    write: (frame) => clientDataListener?.(frame),
    onClose: () => {},
  };
  createVoiceInferenceWorkerRunner({ transport: runnerTransport, loadRuntime: async () => runtime });

  return {
    pid: 9999,
    send: (frame) => runnerDataListener?.(frame),
    onData: (listener) => {
      clientDataListener = listener;
    },
    waitForTermination: () => termination,
    terminate: () => resolveTermination({ type: 'signaled', signal: 'SIGTERM' }),
    forceTerminate: () => resolveTermination({ type: 'signaled', signal: 'SIGKILL' }),
  };
}

describe('forked voice inference runtime loader', () => {
  it('reuses warmed recognition and isolates overlapping batch and live speech in real children', async () => {
    const home = homes.at(-1)!;
    const runtimeFile = join(home, 'speech-engine.mjs');
    const synthesisStarted = join(home, 'synthesis-started');
    const recognitionStarted = join(home, 'recognition-started');
    const streamStarted = join(home, 'stream-started');
    // Substitute the native inference engine only. The CLI entry, child processes,
    // framing, request lifetimes, and supervised termination all run unmodified.
    await fsPromises.writeFile(runtimeFile, `
      import { writeFileSync } from 'node:fs';
      function blockAt(marker) {
        writeFileSync(marker, String(process.pid));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      }
      let warmed = false;
      let primed = false;
      export default {
        async warmModel({ manifest }) { if (manifest.kind === 'stt_sherpa') warmed = true; },
        async primeModel({ manifest }) { if (manifest.kind === 'stt_sherpa') primed = true; },
        async releaseModel() {},
        async synthesizeTts({ text, output, signal }) {
          if (text === 'block') {
            await new Promise(resolve => {
              signal.addEventListener('abort', resolve, { once: true });
              writeFileSync(${JSON.stringify(synthesisStarted)}, String(process.pid));
            });
          }
          return { bytes: Buffer.from('spoken'), output, name: 'spoken.wav' };
        },
        async transcribeAudio({ requestId }) {
          if (requestId === 'crash') blockAt(${JSON.stringify(recognitionStarted)});
          return { text: 'brief me', language: 'en' };
        },
        async createStreamingTranscriptionSession() {
          writeFileSync(${JSON.stringify(streamStarted)}, JSON.stringify({ pid: process.pid, warmed, primed }));
          return {
            async appendPcm16({ pcm16Bytes }) {
              if (Buffer.from(pcm16Bytes).readInt16LE(0) !== 1) throw new Error('wrong PCM payload');
              return { events: [] };
            },
            async finish() { return { text: 'brief me', language: 'en', events: [] }; },
            async cancel() {},
            async close() {},
          };
        },
      };
    `);
    const subprocessEnv = createSpawnHappyCliEnvScope();
    subprocessEnv.patch({
      HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node',
      HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: undefined,
      HAPPIER_CLI_SUBPROCESS_PREFER_TSX: 'true',
      HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED: undefined,
      HAPPIER_MANAGED_NODE_BIN: process.execPath,
    });
    envScope.patch({ HAPPIER_VOICE_INFERENCE_RUNTIME_MODULE: pathToFileURL(runtimeFile).href });
    const children: ForkedVoiceInferenceWorkerProcessObservation[] = [];
    const handle = createForkedVoiceInferenceRuntimeHandle({
      onWorkerProcess: child => children.push(child),
    });
    try {
      const engine = await handle.runtimeLoader();
      if (!engine?.createStreamingTranscriptionSession) throw new Error('expected streaming engine');
      const stt = { packId: 'stt', packDir: home, manifest: { ...manifest, packId: 'stt', kind: 'stt_sherpa' } } as const;
      const tts = { packId: manifest.packId, packDir: home, manifest } as const;
      await engine.warmModel?.(stt);
      await engine.primeModel?.(stt);
      const [recognizer] = children;
      if (!recognizer?.pid) throw new Error('expected warmed recognition child');
      const streamInput = {
        ...stt, requestId: 'listening', language: 'en',
        format: { sampleRateHz: 16_000, channelCount: 1, bitsPerSample: 16, ffmpegCodec: 'pcm_s16le' },
      } as const;
      const recognition = await engine.createStreamingTranscriptionSession(streamInput);
      expect.soft(children.map(child => child.pid)).toEqual([recognizer.pid]);
      expect.soft(JSON.parse(await fsPromises.readFile(streamStarted, 'utf8'))).toEqual({
        pid: recognizer.pid, warmed: true, primed: true,
      });
      await engine.warmModel?.(tts);
      const synthesizer = children.at(-1);
      expect(synthesizer?.pid).toBeGreaterThan(0);
      expect(synthesizer?.pid).not.toBe(recognizer.pid);
      const abort = new AbortController();
      const request = {
        ...tts, requestId: 'readout', text: 'block', voiceId: null, speed: null,
        output: { codec: 'wav', mimeType: 'audio/wav' },
      } as const;
      const speech = engine.synthesizeTts({ ...request, signal: abort.signal });
      const cancelled = expect(speech).rejects.toMatchObject({ code: 'cancelled' });
      await vi.waitFor(() => fsPromises.access(synthesisStarted));
      abort.abort();
      await cancelled;
      await expect(engine.synthesizeTts({ ...request, requestId: 'after-interruption', text: 'next' }))
        .resolves.toMatchObject({ bytes: Buffer.from('spoken') });
      expect(children.at(-1)?.pid).toBe(synthesizer?.pid);

      const transcription = {
        ...stt, requestId: 'crash', filePath: join(home, 'unused.wav'), inputMimeType: 'audio/wav',
        language: 'en', normalization: { inputTransport: 'upload_transfer', strategy: 'daemon_decode', systemFfmpegAllowed: false },
      } as const;
      const pcm16Bytes = new Uint8Array([1, 0]);
      const startBatch = async () => {
        await fsPromises.rm(recognitionStarted, { force: true });
        const controller = new AbortController();
        const result = engine.transcribeAudio({ ...transcription, signal: controller.signal })
          .catch((error: unknown) => error);
        const owner = await Promise.race([
          vi.waitFor(async () => {
            const pid = Number(await fsPromises.readFile(recognitionStarted, 'utf8'));
            const child = children.find(candidate => candidate.pid === pid);
            if (!child) throw new Error('expected owned recognition child');
            return child;
          }, { timeout: 25_000 }),
          result.then(outcome => { throw new Error('recognition ended before it blocked', { cause: outcome }); }),
        ]);
        return { controller, result, owner };
      };

      await expect(recognition.appendPcm16({ seq: 0, pcm16Bytes })).resolves.toEqual({ events: [] });
      const overlapBatch = await startBatch();
      expect.soft(overlapBatch.owner.pid).not.toBe(recognizer.pid);
      overlapBatch.controller.abort();
      await expect(overlapBatch.result).resolves.toMatchObject({ code: 'cancelled' });
      await overlapBatch.owner.waitForTermination();
      await expect(recognition.appendPcm16({ seq: 1, pcm16Bytes })).resolves.toEqual({ events: [] });
      await expect(recognition.finish({ finalSeq: 1 })).resolves.toMatchObject({ text: 'brief me' });
      await recognition.close();

      const batch = await startBatch();
      try {
        expect.soft(batch.owner.pid).toBe(recognizer.pid);
        const overlapStream = await engine.createStreamingTranscriptionSession({
          ...streamInput, requestId: 'listening-during-batch',
        });
        const streamOwner = children.at(-1);
        expect(streamOwner?.pid).not.toBe(batch.owner.pid);
        expect(JSON.parse(await fsPromises.readFile(streamStarted, 'utf8'))).toEqual({
          pid: streamOwner?.pid, warmed: false, primed: false,
        });
        batch.controller.abort();
        await expect(batch.result).resolves.toMatchObject({ code: 'cancelled' });
        await batch.owner.waitForTermination();
        await expect(overlapStream.appendPcm16({ seq: 0, pcm16Bytes })).resolves.toEqual({ events: [] });
        await expect(overlapStream.finish({ finalSeq: 0 })).resolves.toMatchObject({ text: 'brief me' });
        expect(handle.readProcessRoots().some(root => root.pid === streamOwner?.pid)).toBe(false);
        await streamOwner!.waitForTermination();
        await overlapStream.close();
      } finally {
        batch.controller.abort();
      }

      await engine.warmModel?.(stt);
      const crashed = await startBatch();
      if (!crashed.owner.pid) throw new Error('expected recognizer pid');
      process.kill(crashed.owner.pid, 'SIGKILL');
      await expect(crashed.result).resolves.toMatchObject({ code: 'runtime_unavailable' });
      await crashed.owner.waitForTermination();
      await expect(engine.transcribeAudio({ ...transcription, requestId: 'after-crash' }))
        .resolves.toEqual({ text: 'brief me', language: 'en' });
      const replacement = children.at(-1)!;
      expect(replacement.pid).toBeGreaterThan(0);
      expect(replacement.pid).not.toBe(crashed.owner.pid);
      await engine.releaseModel?.(stt);
      await handle.retire('stt_sherpa');
      await replacement.waitForTermination();
      expect(handle.readProcessRoots().some(root => root.pid === replacement.pid)).toBe(false);
      await handle.retire('tts_sherpa');
      await synthesizer!.waitForTermination();
      expect(handle.readProcessRoots()).toEqual([]);
    } finally {
      await handle.dispose();
      subprocessEnv.restore();
    }
  }, 90_000);

  it('serves a request arriving while the previous child is still exiting', async () => {
    let endExit!: () => void;
    const allowExit = new Promise<void>(resolve => { endExit = resolve; });
    let nextPid = 100;
    const handle = createForkedVoiceInferenceRuntimeHandle({
      prepareRuntime: async () => {},
      channelFactory: async () => {
        const pid = nextPid++;
        const channel = createInMemoryWorkerChannel({
          synthesizeTts: async () => ({
            bytes: Buffer.from('speech'),
            output: { codec: 'wav', mimeType: 'audio/wav' },
            name: `speech-${pid}.wav`,
          }),
          transcribeAudio: async () => ({ text: '', language: null }),
        });
        return {
          ...channel,
          pid,
          terminate: () => {
            if (pid === 100) void allowExit.then(channel.terminate);
            else channel.terminate();
          },
        };
      },
    });
    handles.push(handle);
    const runtime = await handle.runtimeLoader();
    if (!runtime) throw new Error('expected forked runtime');
    const request = {
      requestId: 'speech-before-exit', text: 'hello', packId: manifest.packId,
      packDir: '/tmp/tts', manifest, voiceId: null, speed: null,
      output: { codec: 'wav', mimeType: 'audio/wav' },
    } as const;
    await expect(runtime.synthesizeTts(request)).resolves.toMatchObject({ name: 'speech-100.wav' });

    const retiring = handle.retire(manifest.kind);
    const successor = runtime.synthesizeTts({ ...request, requestId: 'speech-during-exit' });
    try {
      expect(await Promise.race([successor, new Promise(resolve => setImmediate(() => resolve('waiting')))])).toBe('waiting');
    } finally {
      endExit();
    }
    await retiring;
    await expect(successor).resolves.toMatchObject({ name: 'speech-101.wav' });
  });

  it('serves a replacement request and completes shutdown when children ignore graceful termination', async () => {
    const channels: VoiceInferenceWorkerChannel[] = [];
    const handle = createForkedVoiceInferenceRuntimeHandle({
      prepareRuntime: async () => {},
      channelFactory: async () => {
        const name = `speech-${channels.length}.wav`;
        const channel = createInMemoryWorkerChannel({
          synthesizeTts: async ({ output }) => ({ bytes: Buffer.from('speech'), output, name }),
          transcribeAudio: async () => ({ text: '', language: null }),
        });
        channels.push(channel);
        return { ...channel, terminate: () => {} };
      },
    });
    handles.push(handle);
    const runtime = await handle.runtimeLoader();
    if (!runtime) throw new Error('expected forked runtime');
    const request = {
      requestId: 'speech-before-retirement', text: 'hello', packId: manifest.packId,
      packDir: '/tmp/tts', manifest, voiceId: null, speed: null,
      output: { codec: 'wav', mimeType: 'audio/wav' },
    } as const;
    await expect(runtime.synthesizeTts(request)).resolves.toMatchObject({ name: 'speech-0.wav' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const retiring = handle.retire(manifest.kind);
      const successor = runtime.synthesizeTts({ ...request, requestId: 'speech-after-retirement' });
      await vi.advanceTimersByTimeAsync(1_999);
      expect(await Promise.race([successor, 'still retiring'])).toBe('still retiring');
      await vi.advanceTimersByTimeAsync(1);
      expect(await Promise.race([successor, 'still retiring'])).toMatchObject({ name: 'speech-1.wav' });
      await retiring;

      const shutdown = handle.dispose().then(() => 'stopped');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await Promise.race([shutdown, 'still shutting down'])).toBe('stopped');
    } finally {
      // Release the simulated OS processes even when the old implementation fails the test.
      for (const channel of channels) channel.forceTerminate();
      vi.useRealTimers();
    }
  });

  it('prepares the source native runtime once before exposing or spawning the forked engine', async () => {
    const observations: string[] = [];
    const sourceRuntimeEntrypoint = createRequire(import.meta.url).resolve('sherpa-onnx-node/sherpa-onnx.js');
    const { access: nativeAccess } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fsPromises.access).mockImplementation(async (...args) => {
      if (String(args[0]) === sourceRuntimeEntrypoint) observations.push('prepared');
      await nativeAccess(...args);
    });
    const runtime: VoiceInferenceRuntime = {
      synthesizeTts: async () => ({ bytes: Buffer.from('x'), output: { codec: 'wav', mimeType: 'audio/wav' }, name: 'x.wav' }),
      transcribeAudio: async () => ({ text: '', language: null }),
    };
    const handle = createForkedVoiceInferenceRuntimeHandle({
      channelFactory: async () => {
        observations.push('spawned');
        return createInMemoryWorkerChannel(runtime);
      },
    });
    handles.push(handle);

    expect(handle.readProcessRoots()).toEqual([]);
    expect(observations).toEqual([]);
    const first = await handle.runtimeLoader();
    const second = await handle.runtimeLoader();
    expect(first).toBe(second);
    expect(observations).toEqual(['prepared']);
    await first?.synthesizeTts({
      requestId: 'prepare-once', text: 'hi', packId: 'pack-1', packDir: '/tmp/pack-1', manifest, voiceId: null, speed: null, output: { codec: 'wav', mimeType: 'audio/wav' },
    });
    expect(observations).toEqual(['prepared', 'spawned']);
    await handle.dispose();
  });

  it('force-terminates and awaits the exact spawned child when its observer throws', async () => {
    let forceTerminateCalls = 0;
    let waitForTerminationCalls = 0;
    let live = true;
    let settleTermination!: () => void;
    let markObserverEntered!: () => void;
    const termination = new Promise<TerminationEvent>((resolve) => {
      settleTermination = () => {
        live = false;
        resolve({ type: 'signaled', signal: 'SIGKILL' });
      };
    });
    const observerEntered = new Promise<void>((resolve) => {
      markObserverEntered = resolve;
    });
    const channel: VoiceInferenceWorkerChannel = {
      pid: 17_777,
      send: () => {},
      onData: () => {},
      waitForTermination: () => {
        waitForTerminationCalls += 1;
        return termination;
      },
      terminate: () => {},
      forceTerminate: () => {
        forceTerminateCalls += 1;
      },
    };
    const handle = createForkedVoiceInferenceRuntimeHandle({
      channelFactory: async () => channel,
      onWorkerProcess: () => {
        markObserverEntered();
        throw new Error('observer failed');
      },
    });
    handles.push(handle);

    const engine = await handle.runtimeLoader();
    if (!engine) throw new Error('expected runtime');
    const synthesis = engine.synthesizeTts({
      requestId: 'observer-throws', text: 'hi', packId: 'pack-1', packDir: '/tmp/pack-1', manifest, voiceId: null, speed: null, output: { codec: 'wav', mimeType: 'audio/wav' },
    });
    // Attach a rejection handler while the assertion deliberately keeps termination pending.
    void synthesis.catch(() => {});
    await observerEntered;

    expect(forceTerminateCalls).toBe(1);
    expect(waitForTerminationCalls).toBe(1);
    expect(live).toBe(true);

    settleTermination();
    await expect(synthesis).rejects.toMatchObject({
      code: 'runtime_unavailable',
      message: 'voice_inference_worker_spawn_failed',
    });
    expect(live).toBe(false);
    await handle.dispose();
  });

  it('observes the exact canonical worker process without enumerating ambient processes', async () => {
    const observations: Array<Readonly<{
      pid: number | null;
      waitForTermination: VoiceInferenceWorkerChannel['waitForTermination'];
    }>> = [];
    const runtime: VoiceInferenceRuntime = {
      synthesizeTts: async () => ({ bytes: Buffer.from('x'), output: { codec: 'wav', mimeType: 'audio/wav' }, name: 'x.wav' }),
      transcribeAudio: async () => ({ text: '', language: null }),
    };
    const handle = createForkedVoiceInferenceRuntimeHandle({
      channelFactory: async () => createInMemoryWorkerChannel(runtime),
      onWorkerProcess: (observation) => observations.push(observation),
    });
    handles.push(handle);

    const engine = await handle.runtimeLoader();
    await engine?.synthesizeTts({
      requestId: 'observe-worker', text: 'hi', packId: 'pack-1', packDir: '/tmp/pack-1', manifest, voiceId: null, speed: null, output: { codec: 'wav', mimeType: 'audio/wav' },
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]?.pid).toBe(9999);

    await handle.dispose();
    await expect(observations[0]?.waitForTermination()).resolves.toEqual({
      type: 'signaled',
      signal: 'SIGTERM',
    });
  });

  it('drives the engine through the forked client + runner over the IPC boundary', async () => {
    const snapshots: string[] = [];
    const runtime: VoiceInferenceRuntime = {
      warmModel: async () => {},
      synthesizeTts: async () => ({ bytes: Buffer.from('loader-audio'), output: { codec: 'wav', mimeType: 'audio/wav' }, name: 'l.wav' }),
      transcribeAudio: async () => ({ text: 'loader-text', language: 'en' }),
    };

    const handle = createForkedVoiceInferenceRuntimeHandle({
      channelFactory: async () => createInMemoryWorkerChannel(runtime),
      onSnapshot: (snapshot) => snapshots.push(`${snapshot.packId}:${snapshot.runtimeState}`),
    });
    handles.push(handle);

    const engine = await handle.runtimeLoader();
    expect(engine).not.toBeNull();
    if (!engine) throw new Error('expected runtime');

    await engine.warmModel?.({ packId: 'pack-1', packDir: '/tmp/pack-1', manifest });
    const synth = await engine.synthesizeTts({
      requestId: 'tts-1', text: 'hi', packId: 'pack-1', packDir: '/tmp/pack-1', manifest, voiceId: null, speed: null, output: { codec: 'wav', mimeType: 'audio/wav' },
    });
    expect(Buffer.from(synth.bytes).toString('utf8')).toBe('loader-audio');

    const transcription = await engine.transcribeAudio({
      requestId: 'stt-1', filePath: '/tmp/upload.wav', inputMimeType: 'audio/wav', packId: 'pack-1', packDir: '/tmp/pack-1', manifest, language: 'en', normalization: { inputTransport: 'upload_transfer', strategy: 'daemon_decode', systemFfmpegAllowed: false },
    });
    expect(transcription).toEqual({ text: 'loader-text', language: 'en' });

    // Warm pushed readiness snapshots over the boundary.
    expect(snapshots).toContain('pack-1:warming');
    expect(snapshots).toContain('pack-1:ready');

    await handle.dispose();
  });

  it('returns the same supervised client across loads and disposes it cleanly', async () => {
    const runtime: VoiceInferenceRuntime = {
      synthesizeTts: async () => ({ bytes: Buffer.from('x'), output: { codec: 'wav', mimeType: 'audio/wav' }, name: 'x.wav' }),
      transcribeAudio: async () => ({ text: '', language: null }),
    };
    const handle = createForkedVoiceInferenceRuntimeHandle({
      channelFactory: async () => createInMemoryWorkerChannel(runtime),
    });
    handles.push(handle);
    const a = await handle.runtimeLoader();
    const b = await handle.runtimeLoader();
    expect(a).toBe(b);
    await handle.dispose();
    // Dispose is idempotent.
    await handle.dispose();
  });
});
