import * as fs from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
  decodeBase64,
  type DaemonVoiceInferenceSttStreamEvent,
  ModelPackManifestSchema,
  VoiceSpeechDiagnosticsSettingsV1Schema,
  DaemonVoiceInferenceSttStreamChunkResponseSchema,
  DaemonVoiceInferenceSttStreamFinishResponseSchema,
  DaemonVoiceInferenceSttStreamStartResponseSchema,
  DaemonVoiceInferenceSttStreamCancelResponseSchema,
} from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { bindProcessLogger, Logger, logger } from '@/ui/logger';
import { resolveVoiceInferencePaths } from '../voiceInferencePaths';
import { startVoiceInferenceWorker, type VoiceInferenceWorkerHandle } from '../voiceInferenceWorker';
import type { VoiceInferenceRuntime, VoiceInferenceRuntimeTranscribeInput, VoiceInferenceStreamingTranscriptionSession as RuntimeStreamSession } from '../voiceInferenceRuntimeTypes';

import { createVoiceInferenceSpeechStreamManager } from './voiceInferenceSpeechStreamManager';
import { createVoiceDiagnosticsController } from '../../voiceDiagnostics/controller';
import { createDiagnosticsControllerWithRemovalFailure } from '../../voiceDiagnostics/controller.testkit';
import { openAes256GcmBytes, sealAes256GcmBytes } from '@happier-dev/transfers/node';
import { createMachineStreamKeyAadV1, createMachineStreamKeyNonceV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/payloadV1';
import { createSpeechTranscriptionApplicationAuthorityDigestV1 } from '@happier-dev/protocol/machines/peer/mediation/voiceMediaV1';
import * as voiceMediaAuthority from '@happier-dev/protocol/machines/peer/mediation/voiceMediaV1';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('createVoiceInferenceSpeechStreamManager', () => {
  const packId = 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17';
  const tempDirs: string[] = [];
  const managers: ReturnType<typeof createVoiceInferenceSpeechStreamManager>[] = [];
  let worker: VoiceInferenceWorkerHandle;
  let nativeRuntime: VoiceInferenceRuntime;
  let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_WEB_LATENCY_TRACE']);

  beforeEach(async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-stt-stream-home-'));
    tempDirs.push(home);
    process.env.HAPPIER_HOME_DIR = home;
    reloadConfiguration();
    const packDir = join(resolveVoiceInferencePaths().packsRootDir, packId);
    const bytes = Buffer.from('native recognition model boundary fixture');
    await mkdir(packDir, { recursive: true });
    const manifest = ModelPackManifestSchema.parse({
      packId, kind: 'stt_sherpa', model: 'zipformer', version: 'fixture-v1',
      files: [{ path: 'model.onnx', url: 'https://example.test/model.onnx',
        sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.byteLength }],
    });
    await writeFile(join(packDir, 'pack.json'), JSON.stringify(manifest));
    await writeFile(join(packDir, 'model.onnx'), bytes);
    nativeRuntime = {
      synthesizeTts: async () => { throw new Error('unused native synthesis'); },
      transcribeAudio: async () => { throw new Error('unused native recognition'); },
    };
    worker = await startVoiceInferenceWorker({ runtimeLoader: async () => nativeRuntime });
  });

  it('rejects Agent realtime and wrong-attempt carrier authority before native intake', async () => {
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(async () => ({ events: [] }));
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => ({
      appendPcm16, finish: vi.fn(async () => ({ text: '', language: null, events: [] })),
      cancel: vi.fn(async () => {}), close: vi.fn(async () => {}),
    })) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({
      requestId: 'attempt-1', packId: packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    if (!started.ok) throw new Error('expected stream start');
    const frame = { streamId: started.streamId, generation: started.generation, seq: 0, payloadBytes: new Uint8Array([0, 0, 1, 0]) };
    await expect(manager.appendTunnelFrame({ ...frame, voiceMediaApplicationAuthority: {
      v: 1, applicationKind: 'agent_realtime' as never, applicationAttemptId: 'attempt-1',
      applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('attempt-1'),
    } })).resolves.toMatchObject({ ok: false, error: 'daemon_voice_inference_stream_application_authority_mismatch' });
    await expect(manager.appendTunnelFrame({ ...frame, voiceMediaApplicationAuthority: {
      v: 1, applicationKind: 'speech_transcription', applicationAttemptId: 'attempt-2',
      applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('attempt-2'),
    } })).resolves.toMatchObject({ ok: false, error: 'daemon_voice_inference_stream_application_authority_mismatch' });
    expect(appendPcm16).not.toHaveBeenCalled();
  });

  it('derives one authority digest for 100 frames and rejects a changed digest', async () => {
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(async () => ({ events: [] }));
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16, finish: async () => ({ text: 'heard', language: 'en', events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const requestId = 'authority-cost-attempt';
    const authority = {
      v: 1 as const, applicationKind: 'speech_transcription' as const, applicationAttemptId: requestId,
      applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1(requestId),
    };
    // Observe the real digest owner without replacing its implementation.
    const digest = vi.spyOn(voiceMediaAuthority, 'createSpeechTranscriptionApplicationAuthorityDigestV1');
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = DaemonVoiceInferenceSttStreamStartResponseSchema.parse(await manager.start({
      requestId, packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    }));
    if (!started.ok) throw new Error('expected stream start');
    for (let seq = 0; seq < 100; seq += 1) {
      expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(await manager.appendTunnelFrame({
        ...started, seq, payloadBytes: new Uint8Array([seq, 0]), voiceMediaApplicationAuthority: authority,
      }))).toMatchObject({ ok: true, ackSeq: seq });
    }
    expect(digest).toHaveBeenCalledTimes(1);
    await expect(manager.appendTunnelFrame({
      ...started, seq: 100, payloadBytes: new Uint8Array([0, 0]),
      voiceMediaApplicationAuthority: { ...authority, applicationAuthorityDigest: `sha256:${'0'.repeat(64)}` },
    })).resolves.toMatchObject({ ok: false, error: 'daemon_voice_inference_stream_application_authority_mismatch' });
    expect(appendPcm16).toHaveBeenCalledTimes(100);
    expect(DaemonVoiceInferenceSttStreamFinishResponseSchema.parse(await manager.finish({
      ...started, finalSeq: 99,
    }))).toMatchObject({ ok: true, finalText: 'heard' });
  });

  it('passes a PCM subarray to native intake without allocating another audio buffer', async () => {
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(async () => ({ events: [] }));
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16, finish: async () => ({ text: '', language: null, events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({
      requestId: 'zero-copy-pcm', packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    if (!started.ok) throw new Error('expected stream start');
    const pcm = new Uint8Array([255, 255, 1, 0, 2, 0, 255, 255]).subarray(2, 6);
    await expect(manager.appendPcm16Bytes({ ...started, seq: 0, pcm16Bytes: pcm }))
      .resolves.toMatchObject({ ok: true, ackSeq: 0 });
    const received = appendPcm16.mock.calls[0]![0].pcm16Bytes;
    expect([...received]).toEqual([1, 0, 2, 0]);
    expect(received.buffer === pcm.buffer).toBe(true);
    expect(received.byteOffset).toBe(pcm.byteOffset);
    expect(received.byteLength).toBe(pcm.byteLength);
  });

  it('validates compatibility PCM spellings without base64 re-encoding', async () => {
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(async () => ({ events: [] }));
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16, finish: async () => ({ text: '', language: null, events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({
      requestId: 'compatibility-pcm-spellings', packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    if (!started.ok) throw new Error('expected stream start');
    const encode = vi.spyOn(Buffer.prototype, 'toString');
    for (const pcm16Base64 of ['', 'A', 'AA==', 'AAAA', 'AQ AC AA==', 'AQACAB==', 'AQACAA=garbage', 'AA_A']) {
      expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(await manager.appendCompatibilityChunk({
        ...started, seq: 0, pcm16Base64,
      }))).toMatchObject({ ok: false, error: 'daemon_voice_inference_stream_invalid_pcm' });
    }
    for (const [seq, pcm16Base64] of ['AQACAA==', 'AQACAA', ' \nAQACAA===== \n', 'AQA='].entries()) {
      expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(await manager.appendCompatibilityChunk({
        ...started, seq, pcm16Base64,
      }))).toMatchObject({ ok: true, ackSeq: seq });
    }
    expect(appendPcm16.mock.calls.map(([input]) => [...input.pcm16Bytes]))
      .toEqual([[1, 0, 2, 0], [1, 0, 2, 0], [1, 0, 2, 0], [1, 0]]);
    expect(encode.mock.calls.filter(([encoding]) => encoding === 'base64')).toHaveLength(0);
  });

  it('admits only one live STT stream for a signed application attempt', async () => {
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16: vi.fn(async () => ({ events: [] })),
      finish: vi.fn(async () => ({ text: '', language: null, events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const pendingRuntimeStart = deferred<RuntimeStreamSession>();
    const createStreamingTranscriptionSession = vi.fn(() => pendingRuntimeStart.promise);
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const request = {
      requestId: 'attempt-with-duplicate-start',
      packId: packId,
      language: 'en',
      streamingMode: 'runtime' as const,
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    };

    const firstStart = manager.start(request);
    await vi.waitFor(() => expect(createStreamingTranscriptionSession).toHaveBeenCalledOnce());
    await expect(manager.start(request)).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_stream_state',
    });
    pendingRuntimeStart.resolve(runtimeSession);
    expect(DaemonVoiceInferenceSttStreamStartResponseSchema.parse(await firstStart)).toMatchObject({ ok: true });
    await expect(manager.start(request)).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_stream_state',
    });
    expect(DaemonVoiceInferenceSttStreamStartResponseSchema.parse(await manager.start({
      ...request,
      requestId: 'distinct-concurrent-attempt',
    }))).toMatchObject({ ok: true });
    expect(createStreamingTranscriptionSession).toHaveBeenCalledTimes(2);

    await manager.dispose();
  });

  it('admits the next utterance while a closed native stream is still retiring', async () => {
    const retirement = deferred<void>();
    const entered = deferred<void>();
    let created = 0;
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => {
      const first = ++created === 1;
      return {
        appendPcm16: async () => ({ events: [] }),
        finish: async () => ({ text: 'YES', language: 'en', events: [] }),
        cancel: async () => { if (first) { entered.resolve(); await retirement.promise; } },
        close: async () => {},
      };
    } };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const request = { requestId: 'readout-call', packId, language: 'en',
      streamingMode: 'runtime' as const, format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT };
    const first = await manager.start(request);
    if (!first.ok) throw new Error('expected initial stream');
    const cancelling = manager.cancel(first);
    await entered.promise;
    try {
      const next = await manager.start(request);
      expect(next).toMatchObject({ ok: true });
      retirement.resolve();
      await cancelling;
      // Late cleanup must not release the successor's active reservation.
      await expect(manager.start(request)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_stream_state' });
      if (!next.ok) return;
      await expect(manager.appendPcm16Bytes({ ...next, seq: 0, pcm16Bytes: new Uint8Array([1, 0]) })).resolves.toMatchObject({ ok: true });
      await expect(manager.finish({ ...next, finalSeq: 0 })).resolves.toMatchObject({ ok: true, finalText: 'YES' });
    } finally { retirement.resolve(); await cancelling; }
  });

  it.each(['runtime', 'upload_bridge'] as const)('resumes %s listening for a spoken permission answer after readout cancels capture within the same admitted call', async (streamingMode) => {
    nativeRuntime = { ...nativeRuntime,
      transcribeAudio: async () => ({ text: 'YES', language: 'en' }),
      createStreamingTranscriptionSession: async () => ({
      appendPcm16: async () => ({ events: [] }),
      finish: async () => ({ text: 'YES', language: 'en', events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    // Local Voice retains admission across readout, but retires the capture
    // before speaking a native permission, text-consent or approval question.
    const request = {
      requestId: 'permission-question-call', packId, language: 'en',
      streamingMode, format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    };
    const beforeReadout = await manager.start(request);
    if (!beforeReadout.ok) throw new Error('expected initial listening stream');
    await expect(manager.cancel(beforeReadout)).resolves.toMatchObject({ ok: true });
    const answering = await manager.start(request);
    expect(answering).toMatchObject({ ok: true });
    if (!answering.ok) throw new Error('expected permission-answer listening stream');
    await expect(manager.appendPcm16Bytes({
      streamId: answering.streamId, generation: answering.generation,
      seq: 0, pcm16Bytes: new Uint8Array([0, 0, 1, 0]),
    })).resolves.toMatchObject({ ok: true });
    await expect(manager.finish({
      streamId: answering.streamId, generation: answering.generation, finalSeq: 0,
    })).resolves.toMatchObject({ ok: true, finalText: 'YES' });
  });

  it('retires a native start lost with its transport before publishing a late stream', async () => {
    const gate = deferred<RuntimeStreamSession>();
    const cancel = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    let startSignal: AbortSignal | null | undefined;
    const create = vi.fn(async (input: Parameters<NonNullable<VoiceInferenceRuntime['createStreamingTranscriptionSession']>>[0]) => {
      startSignal = input.signal;
      return await gate.promise;
    });
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: create };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const requestId = 'lost-start';
    const starting = manager.start({
      requestId, packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    try {
      expect(DaemonVoiceInferenceSttStreamCancelResponseSchema.parse(await manager.cancelForTransportLoss({
        voiceMediaApplicationAuthority: {
          v: 1, applicationKind: 'speech_transcription', applicationAttemptId: requestId,
          applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('other-attempt'),
        },
      }))).toMatchObject({ ok: false, errorCode: 'invalid_stream_state' });
      expect(startSignal?.aborted).toBe(false);
      const result = DaemonVoiceInferenceSttStreamCancelResponseSchema.parse(await manager.cancelForTransportLoss({
        voiceMediaApplicationAuthority: {
          v: 1, applicationKind: 'speech_transcription', applicationAttemptId: requestId,
          applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1(requestId),
        },
      }));
      expect(result).toMatchObject({ ok: true });
      expect(startSignal?.aborted).toBe(true);
    } finally {
      gate.resolve({
        appendPcm16: async () => ({ events: [] }),
        finish: async () => ({ text: '', language: null, events: [] }), cancel, close,
      });
    }
    expect(DaemonVoiceInferenceSttStreamStartResponseSchema.parse(await starting)).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(DaemonVoiceInferenceSttStreamStartResponseSchema.parse(await manager.start({
      requestId: 'fresh-start', packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    }))).toMatchObject({ ok: true });
  });

  afterEach(async () => {
    await Promise.all(managers.splice(0).map((manager) => manager.dispose()));
    await worker.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    envScope.restore();
    envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_WEB_LATENCY_TRACE']);
    reloadConfiguration();
    await Promise.all(tempDirs.splice(0).map(async (dir) => {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }));
  });

  async function createTempStreamRoot(): Promise<string> {
    // The upload bridge's real worker accepts only its canonical private temp tree.
    const dir = await mkdtemp(join(resolveVoiceInferencePaths().tempDir, 'happier-stt-stream-manager-'));
    tempDirs.push(dir);
    return dir;
  }

  it('emits runtime partial and endpoint events before finish and final events on finish', async () => {
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(async (input) => {
      const events: DaemonVoiceInferenceSttStreamEvent[] = [
        { type: 'partial', seq: input.seq, text: 'hel', isEndpoint: false, confidence: null },
        { type: 'endpoint', seq: input.seq, transcript: 'hello', reason: 'vad' },
      ];
      return { events };
    });
    const finish = vi.fn<RuntimeStreamSession['finish']>(async (input) => {
      const events: DaemonVoiceInferenceSttStreamEvent[] = [
        { type: 'final', seq: input.finalSeq, text: 'hello world', language: 'en', modelPackId: packId },
      ];
      return {
        text: 'hello world',
        language: 'en',
        events,
      };
    });
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16,
      finish,
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const transcribeAudio = vi.fn(async () => {
      throw new Error('runtime_stream_must_not_batch_transcribe');
    });
    nativeRuntime = { ...nativeRuntime, transcribeAudio, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);

    const started = await manager.start({
      requestId: 'runtime-request-1',
      packId: packId,
      language: 'en',
      streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    expect(started).toMatchObject({ ok: true, streamId: expect.any(String), generation: 0, ackSeq: -1 });
    if (!started.ok) throw new Error('expected stream start to succeed');

    await expect(manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 0,
      pcm16Bytes: new Uint8Array([0, 0, 1, 0]),
    })).resolves.toEqual({
      ok: true,
      streamId: started.streamId,
      generation: started.generation,
      ackSeq: 0,
      events: [
        { type: 'partial', seq: 0, text: 'hel', isEndpoint: false, confidence: null },
        { type: 'endpoint', seq: 0, transcript: 'hello', reason: 'vad' },
      ],
    });

    await expect(manager.finish({
      streamId: started.streamId,
      generation: started.generation,
      finalSeq: 0,
    })).resolves.toEqual({
      ok: true,
      streamId: started.streamId,
      generation: started.generation,
      ackSeq: 0,
      finalText: 'hello world',
      language: 'en',
      modelPackId: packId,
      events: [{ type: 'final', seq: 0, text: 'hello world', language: 'en', modelPackId: packId }],
    });

    expect(runtimeSession.appendPcm16).toHaveBeenCalledOnce();
    expect(runtimeSession.finish).toHaveBeenCalledOnce();
    expect(runtimeSession.close).toHaveBeenCalledOnce();
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it('admits contiguous pipelined chunks while keeping backend consumption ordered', async () => {
    const appends = [deferred<Readonly<{ events: readonly DaemonVoiceInferenceSttStreamEvent[] }>>(), deferred<Readonly<{ events: readonly DaemonVoiceInferenceSttStreamEvent[] }>>()];
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(({ seq }) => appends[seq]!.promise);
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16,
      finish: vi.fn(async () => ({ text: '', language: null, events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({
      requestId: 'runtime-pipeline',
      packId: packId,
      language: 'en',
      streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    if (!started.ok) throw new Error('expected stream start to succeed');

    const first = manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 0,
      pcm16Bytes: new Uint8Array([0, 0]),
    });
    const second = manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 1,
      pcm16Bytes: new Uint8Array([1, 0]),
    });
    await vi.waitFor(() => expect(appendPcm16).toHaveBeenCalledTimes(1));
    appends[0]!.resolve({ events: [] });
    await vi.waitFor(() => expect(appendPcm16).toHaveBeenCalledTimes(2));
    appends[1]!.resolve({ events: [] });

    await expect(first).resolves.toMatchObject({ ok: true, ackSeq: 0 });
    await expect(second).resolves.toMatchObject({ ok: true, ackSeq: 1 });
  });

  it('keeps reordered compatibility chunks within stream credit and settles them on cancellation', async () => {
    const received: number[] = [];
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16: async ({ seq }) => { received.push(seq); return { events: [] }; },
      finish: async () => ({ text: '', language: null, events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
      maxAdmittedFrames: 2, maxAdmittedBytes: 4,
    });
    managers.push(manager);
    const started = await manager.start({ requestId: 'compatibility-credit', packId, language: 'en',
      streamingMode: 'runtime', format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT });
    if (!started.ok) throw new Error('Stream did not start');
    const append = (seq: number, pcm16Base64 = 'AAA=') => manager.appendCompatibilityChunk({
      streamId: started.streamId, generation: started.generation, seq, pcm16Base64,
    });
    const waiting = append(1);
    const duplicate = append(1);
    await expect(append(1, 'AQA=')).resolves.toMatchObject({ ok: false, errorCode: 'invalid_stream_state' });
    const head = append(0);
    await expect(Promise.all([head, waiting, duplicate])).resolves.toMatchObject([
      { ok: true }, { ok: true }, { ok: true },
    ]);
    expect(received).toEqual([0, 1]);
    const gap = append(3);
    const tail = append(4);
    expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(await append(5))).toMatchObject({
      ok: false, errorCode: 'stream_capacity_exceeded', retryable: true,
    });
    await manager.cancel({ streamId: started.streamId, generation: started.generation });
    await expect(Promise.all([gap, tail])).resolves.toMatchObject([
      { ok: false, error: 'daemon_voice_inference_stream_not_open' },
      { ok: false, error: 'daemon_voice_inference_stream_not_open' },
    ]);

    const fresh = await manager.start({ requestId: 'compatibility-cancel', packId, language: 'en',
      streamingMode: 'runtime', format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT });
    if (!fresh.ok) throw new Error('Stream did not start');
    const stranded = manager.appendCompatibilityChunk({ streamId: fresh.streamId, generation: fresh.generation,
      seq: 1, pcm16Base64: 'AAA=' });
    await manager.cancel({ streamId: fresh.streamId, generation: fresh.generation });
    await expect(stranded).resolves.toMatchObject({ ok: false, error: 'daemon_voice_inference_stream_not_open' });
    expect(received).toEqual([0, 1]);
  });

  it('reports PCM credit exhaustion and accepts the same sequence when credit returns', async () => {
    const processing = deferred<{ events: [] }>();
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16: async ({ seq }) => seq === 0 ? processing.promise : { events: [] },
      finish: async () => ({ text: '', language: null, events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
      maxAdmittedFrames: 2, maxAdmittedBytes: 4,
    });
    managers.push(manager);
    const started = await manager.start({ requestId: 'pcm-credit', packId, language: 'en',
      streamingMode: 'runtime', format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT });
    if (!started.ok) throw new Error('Stream did not start');
    const append = (seq: number, length = 2) => manager.appendPcm16Bytes({
      streamId: started.streamId, generation: started.generation, seq, pcm16Bytes: new Uint8Array(length),
    });
    const first = append(0, 4);
    try {
      expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(await append(1))).toMatchObject({
        ok: false, errorCode: 'stream_capacity_exceeded', retryable: true,
      });
    } finally {
      processing.resolve({ events: [] });
    }
    await expect(first).resolves.toMatchObject({ ok: true, ackSeq: 0 });
    await expect(append(1)).resolves.toMatchObject({ ok: true, ackSeq: 1 });
  });

  it.each(['pcm', 'compatibility'] as const)('keeps native %s recognition live beyond the file-upload byte limit', async (ingress) => {
    const received: number[][] = [];
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16: async ({ seq, pcm16Bytes }) => {
        received.push([...pcm16Bytes]);
        return { events: seq === 3
          ? [{ type: 'endpoint', seq, transcript: 'speech after silence', reason: 'vad' }]
          : [] };
      },
      finish: async () => ({ text: 'speech after silence', language: 'en', events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const streamRoot = await createTempStreamRoot();
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot, voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({ requestId: `long-${ingress}`, packId, language: 'en',
      streamingMode: 'runtime', format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT });
    if (!started.ok) throw new Error('Stream did not start');
    const frames = [Buffer.from([0, 0]), Buffer.from([0, 0]), Buffer.from([0, 0]), Buffer.from([1, 0])];
    for (const [seq, pcm] of frames.entries()) {
      const address = { streamId: started.streamId, generation: started.generation, seq };
      const response = await (ingress === 'pcm'
        ? manager.appendPcm16Bytes({ ...address, pcm16Bytes: pcm })
        : manager.appendCompatibilityChunk({ ...address, pcm16Base64: pcm.toString('base64') }));
      expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(response)).toMatchObject({
        ok: true, ackSeq: seq,
        events: seq === 3 ? [{ type: 'endpoint', transcript: 'speech after silence' }] : [],
      });
    }
    expect(received).toEqual(frames.map(pcm => [...pcm]));
    expect(await readdir(streamRoot)).toEqual([]);
    expect(DaemonVoiceInferenceSttStreamFinishResponseSchema.parse(await manager.finish({
      streamId: started.streamId, generation: started.generation, finalSeq: 3,
    }))).toMatchObject({ ok: true, ackSeq: 3, finalText: 'speech after silence' });
  });

  it.each([false, true])('opens stream-key PCM and seals its terminal native failure=%s response', async nativeFailure => {
    process.env.HAPPIER_WEB_LATENCY_TRACE = '1';
    const trace = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const appendPcm16 = vi.fn<RuntimeStreamSession['appendPcm16']>(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
      if (nativeFailure) throw Object.assign(new Error('native append cancelled'), { code: 'cancelled' });
      return { events: [] };
    });
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16,
      finish: vi.fn(async () => ({ text: '', language: null, events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const authority = {
      v: 1 as const, applicationKind: 'speech_transcription' as const, applicationAttemptId: 'runtime-keyed',
      applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('runtime-keyed'),
    };
    const plainStart = await manager.start({
      requestId: 'runtime-plain', packId: packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    // Without an E2EE RPC owner decision the daemon issues no key.
    expect(plainStart).not.toHaveProperty('streamKeyBase64Url');
    const started = await manager.start({
      requestId: 'runtime-keyed', packId: packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    }, undefined, { issueStreamKey: true });
    if (!started.ok || !started.streamKeyBase64Url) throw new Error('expected keyed stream start');
    const key = decodeBase64(started.streamKeyBase64Url, 'base64url');
    const aad = createMachineStreamKeyAadV1({ streamId: started.streamId, generation: started.generation });
    const stream = { streamId: started.streamId, generation: started.generation };

    const dataResponse = await manager.appendTunnelFrame({ ...stream, seq: 0, voiceMediaApplicationAuthority: authority,
      payloadBytes: sealAes256GcmBytes({ key, aad, nonce: createMachineStreamKeyNonceV1('client_to_daemon', 0), plaintext: new Uint8Array([0, 0, 1, 0]) }),
    });
    if (!(dataResponse instanceof Uint8Array)) throw new Error('expected sealed response');
    // Native failure retires the stream and wipes its key; the response stays sealed and openable.
    const parsedResponse = DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(JSON.parse(new TextDecoder().decode(
      openAes256GcmBytes({ key, aad, nonce: createMachineStreamKeyNonceV1('daemon_to_client', 0), ciphertext: dataResponse }))));
    expect(appendPcm16).toHaveBeenCalledOnce();
    const dataTrace = trace.mock.calls.find(([message]) => message === '[VoiceInference] Keyed stream frame settled')?.[1];
    expect(dataTrace).toMatchObject({ streamId: started.streamId, sequence: 0, ok: !nativeFailure });
    expect(dataTrace && typeof dataTrace === 'object' && 'elapsedMs' in dataTrace ? dataTrace.elapsedMs : undefined)
      .toBeGreaterThanOrEqual(20);
    if (nativeFailure) {
      expect(parsedResponse).toMatchObject({ ok: false, errorCode: 'cancelled', diagnostic: { operation: 'appendPcm16', code: null },
        failureCause: { phase: 'voice.inference', errorClass: 'Error', errorCode: null, httpStatus: null } });
      expect(runtimeSession.close).toHaveBeenCalledOnce();
      return;
    }
    expect(parsedResponse).toMatchObject({ ok: true, ackSeq: 0 });
    // Plain PCM for a keyed stream is refused before native intake.
    await expect(manager.appendPcm16Bytes({ ...stream, seq: 1, pcm16Bytes: new Uint8Array([0, 0, 1, 0]) }))
      .resolves.toMatchObject({ ok: false, error: 'daemon_voice_inference_stream_encryption_required' });
    expect(appendPcm16).toHaveBeenCalledOnce();
    // The transcript-bearing finish arrives through the E2EE Machine RPC.
    await expect(manager.finish({ ...stream, finalSeq: 0 })).resolves.toMatchObject({ ok: true, ackSeq: 0, finalText: '' });
    expect(runtimeSession.finish).toHaveBeenCalledOnce();
  });

  it('captures a completed runtime PCM stream only when request-scoped diagnostics consent is present', async () => {
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16: vi.fn(async () => ({ events: [] })),
      finish: vi.fn(async () => ({ text: 'captured', language: 'en', events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const voiceDiagnostics = createVoiceDiagnosticsController({ happyHomeDir: configuration.happyHomeDir });
    await voiceDiagnostics.configure(VoiceSpeechDiagnosticsSettingsV1Schema.parse({
      enabled: true, consentVersion: 1, captureSttInput: true,
    }));
    const capture = vi.spyOn(voiceDiagnostics, 'capture');
    const captureFile = vi.spyOn(voiceDiagnostics, 'captureFile');
    const streamRoot = await createTempStreamRoot();
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot,
      voiceDiagnostics,
      voiceInferenceWorker: worker,
    });
    managers.push(manager);

    const started = await manager.start({
      requestId: 'runtime-diagnostic-request',
      packId: packId,
      language: 'en',
      streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
      diagnostics: { sessionId: 'private-session', captureAllowed: true, durationMs: null, authorizationId: '6a42516d-20ea-4c70-91d5-b0dbaf693637' },
    });
    if (!started.ok) throw new Error('expected stream start to succeed');
    await manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 0,
      pcm16Bytes: new Uint8Array([0, 0, 1, 0]),
    });
    await manager.finish({ streamId: started.streamId, generation: started.generation, finalSeq: 0 });

    await vi.waitFor(() => expect(captureFile).toHaveBeenCalledOnce());
    expect(capture).not.toHaveBeenCalled();
    const status = await voiceDiagnostics.status();
    expect(status).toMatchObject({ artifacts: [expect.objectContaining({ direction: 'stt_input' })], health: { captureFailure: false } });
    const artifact = await voiceDiagnostics.resolveArtifactForExport(status.artifacts[0]!.id);
    expect(artifact).not.toBeNull();
    const capturedWavBytes = await readFile(artifact!.audioPath);
    const captured = captureFile.mock.calls[0]?.[0];
    expect(captured).toMatchObject({
      direction: 'stt_input',
      format: 'wav',
      durationMs: null,
      sessionId: 'private-session',
      providerId: 'local_neural',
      attemptId: 'runtime-diagnostic-request',
    });
    expect(capturedWavBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect([...capturedWavBytes.subarray(44)]).toEqual([0, 0, 1, 0]);
    await vi.waitFor(async () => expect(await readdir(streamRoot)).toEqual([]));
  });

  it('transcribes runtime audio even when opening the diagnostic recording fails', async () => {
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16: vi.fn(async () => ({ events: [] })),
      finish: vi.fn(async () => ({ text: 'still transcribed', language: 'en', events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const voiceDiagnostics = createVoiceDiagnosticsController({ happyHomeDir: configuration.happyHomeDir });
    await voiceDiagnostics.configure(VoiceSpeechDiagnosticsSettingsV1Schema.parse({
      enabled: true, consentVersion: 1, captureSttInput: true,
    }));
    const streamRoot = await createTempStreamRoot();
    const openFile = fs.open;
    const permissionDenied = Object.assign(new Error('diagnostic staging unavailable'), { code: 'EACCES' });
    const diagnosticOpen = vi.fn(async () => { throw permissionDenied; });
    vi.spyOn(fs, 'open').mockImplementation((path, flags, mode) => String(path).endsWith('.diagnostic.wav')
      ? diagnosticOpen()
      : openFile(path, flags, mode));
    const manager = createVoiceInferenceSpeechStreamManager({ streamRoot, voiceDiagnostics, voiceInferenceWorker: worker });
    managers.push(manager);

    const started = await manager.start({
      requestId: 'unwritable-runtime-diagnostic', packId, language: 'en', streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
      diagnostics: { sessionId: 'private-session', captureAllowed: true, durationMs: null, authorizationId: '6a42516d-20ea-4c70-91d5-b0dbaf693637' },
    });
    expect(diagnosticOpen).toHaveBeenCalledOnce();
    expect(started).toMatchObject({ ok: true });
    if (!started.ok) throw new Error('expected stream start to succeed');
    const address = { streamId: started.streamId, generation: started.generation };
    const pcm16Bytes = new Uint8Array([0, 0, 1, 0]);
    await expect(manager.appendPcm16Bytes({ ...address, seq: 0, pcm16Bytes })).resolves.toMatchObject({ ok: true, ackSeq: 0 });
    expect(runtimeSession.appendPcm16).toHaveBeenCalledWith(expect.objectContaining({ pcm16Bytes: Buffer.from(pcm16Bytes) }));
    await expect(manager.finish({ ...address, finalSeq: 0 })).resolves.toMatchObject({ ok: true, finalText: 'still transcribed' });
    expect(runtimeSession.cancel).not.toHaveBeenCalled();
    await expect(voiceDiagnostics.status()).resolves.toMatchObject({ artifacts: [] });
    await expect(readdir(streamRoot)).resolves.toEqual([]);
  });

  it('keeps completed streaming STT usable while surfacing and recovering diagnostics retention failure', async () => {
    const diagnosticsHome = await createTempStreamRoot();
    const { controller, recoverRemoval } = await createDiagnosticsControllerWithRemovalFailure({
      happyHomeDir: diagnosticsHome,
    });
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16: vi.fn(async () => ({ events: [] })),
      finish: vi.fn(async () => ({ text: 'still usable', language: 'en', events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceDiagnostics: controller,
      voiceInferenceWorker: worker,
    });
    managers.push(manager);

    const started = await manager.start({
      requestId: 'runtime-diagnostic-retention-failure',
      packId: packId,
      language: 'en',
      streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
      diagnostics: {
        sessionId: 'private-session',
        captureAllowed: true,
        durationMs: null,
        authorizationId: '6a42516d-20ea-4c70-91d5-b0dbaf693637',
      },
    });
    if (!started.ok) throw new Error('expected stream start to succeed');
    await manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 0,
      pcm16Bytes: new Uint8Array([0, 0]),
    });
    await expect(manager.finish({
      streamId: started.streamId,
      generation: started.generation,
      finalSeq: 0,
    })).resolves.toMatchObject({ ok: true, finalText: 'still usable' });

    await vi.waitFor(async () => {
      await expect(controller.status()).resolves.toMatchObject({
        health: {
          captureFailure: false,
          cleanup: { status: 'required', code: 'cleanup_failed', ownedEntryCount: 1 },
        },
      });
    });
    recoverRemoval();
    await controller.deleteAll();
    await expect(controller.status()).resolves.toMatchObject({
      health: { captureFailure: false, cleanup: { status: 'healthy', code: null, ownedEntryCount: 0 } },
    });
  });

  it('does not retain streaming STT audio after cancellation', async () => {
    const runtimeSession: RuntimeStreamSession = {
      appendPcm16: vi.fn(async () => ({ events: [] })),
      finish: vi.fn(async () => ({ text: '', language: null, events: [] })),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const voiceDiagnostics = createVoiceDiagnosticsController({ happyHomeDir: configuration.happyHomeDir });
    await voiceDiagnostics.configure(VoiceSpeechDiagnosticsSettingsV1Schema.parse({
      enabled: true, consentVersion: 1, captureSttInput: true,
    }));
    const capture = vi.spyOn(voiceDiagnostics, 'capture');
    const captureFile = vi.spyOn(voiceDiagnostics, 'captureFile');
    const streamRoot = await createTempStreamRoot();
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot,
      voiceDiagnostics,
      voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({
      requestId: 'runtime-diagnostic-cancel',
      packId: packId,
      language: 'en',
      streamingMode: 'runtime',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
      diagnostics: { sessionId: 'private-session', captureAllowed: true, durationMs: null, authorizationId: '6a42516d-20ea-4c70-91d5-b0dbaf693637' },
    });
    if (!started.ok) throw new Error('expected stream start to succeed');
    await manager.appendPcm16Bytes({
      streamId: started.streamId,
      generation: started.generation,
      seq: 0,
      pcm16Bytes: new Uint8Array([0, 0]),
    });
    await manager.cancel({ streamId: started.streamId, generation: started.generation });

    expect(capture).not.toHaveBeenCalled();
    expect(captureFile).not.toHaveBeenCalled();
    expect((await voiceDiagnostics.status()).artifacts).toEqual([]);
    expect(await readdir(streamRoot)).toEqual([]);
  });

  it.each(['pcm', 'compatibility'] as const)('finishes %s upload bridge streams beyond the file-upload limit', async (ingress) => {
    vi.stubEnv('HAPPIER_VOICE_INFERENCE_STT_MAX_UPLOAD_BYTES', '48');
    let observedInput: VoiceInferenceRuntimeTranscribeInput | null = null;
    const workerTranscribe = vi.spyOn(worker, 'transcribeAudio');
    const transcribeAudio = vi.fn<VoiceInferenceRuntime['transcribeAudio']>(async (input) => {
      observedInput = input;
      const wav = await readFile(input.filePath);
      expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
      expect([...wav.subarray(44)]).toEqual([0, 0, 1, 0, 2, 0]);
      return {
        text: 'compatibility transcript',
        language: input.language,
      };
    });
    nativeRuntime = { ...nativeRuntime, transcribeAudio };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);

    const started = await manager.start({
      requestId: 'compat-request-1',
      packId: packId,
      language: 'en',
      streamingMode: 'upload_bridge',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    });
    expect(started).toMatchObject({ ok: true, streamId: expect.any(String), generation: 0 });
    if (!started.ok) throw new Error('expected stream start to succeed');
    const append = (seq: number, pcm: Buffer) => {
      const address = { streamId: started.streamId, generation: started.generation, seq };
      return ingress === 'pcm'
        ? manager.appendPcm16Bytes({ ...address, pcm16Bytes: pcm })
        : manager.appendCompatibilityChunk({ ...address, pcm16Base64: pcm.toString('base64') });
    };
    await expect(append(0, Buffer.from([0, 0]))).resolves.toMatchObject({ ok: true, ackSeq: 0 });
    await expect(append(1, Buffer.from([1, 0]))).resolves.toMatchObject({ ok: true, ackSeq: 1 });
    await expect(append(2, Buffer.from([2, 0]))).resolves.toMatchObject({
      ok: true, ackSeq: 2,
    });

    await expect(manager.finish({
      streamId: started.streamId,
      generation: started.generation,
      finalSeq: 2,
    })).resolves.toMatchObject({
      ok: true,
      ackSeq: 2,
      finalText: 'compatibility transcript',
      language: 'en',
      modelPackId: packId,
    });
    expect(observedInput).toMatchObject({
      requestId: 'compat-request-1',
      inputMimeType: 'audio/wav',
      packId: packId,
      language: 'en',
      normalization: {
        inputTransport: 'upload_transfer',
        strategy: 'ui_pretranscoded_pcm16_fallback',
        systemFfmpegAllowed: false,
      },
    });
    expect(workerTranscribe).toHaveBeenCalledWith(expect.objectContaining({ uploadId: started.streamId }));
    vi.unstubAllEnvs();
  });

  it('does not select the upload bridge when streaming mode is omitted', async () => {
    const transcribeAudio = vi.fn(async () => {
      throw new Error('upload_bridge_requires_explicit_start');
    });
    const createStreamingTranscriptionSession = vi.fn(async () => {
      throw new Error('runtime_requires_explicit_start');
    });
    nativeRuntime = { ...nativeRuntime, transcribeAudio, createStreamingTranscriptionSession };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(),
      voiceInferenceWorker: worker,
    });
    managers.push(manager);

    await expect(manager.start({
      requestId: 'missing-mode-request-1',
      packId: packId,
      language: 'en',
      format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_stream_state',
    });
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(createStreamingTranscriptionSession).not.toHaveBeenCalled();
  });

  it.each([
    { cause: Object.assign(new Error('private audio /secret/model.wav token=secret'), { code: 'runtime_timeout' }),
      errorCode: 'request_timeout', exceptionClass: 'Error', code: null },
    { cause: Object.assign(new TypeError('private audio /secret/model.wav token=secret'), { code: 'ERR_NATIVE_FAILURE' }),
      errorCode: 'internal_error', exceptionClass: 'TypeError', code: null },
    { cause: Object.assign(new TypeError('private audio'), { code: 'privatecode', response: { status: 429 } }),
      errorCode: 'internal_error', exceptionClass: 'TypeError', code: null },
    { cause: Object.assign(new Error('private worker detail'), { code: 'internal_error', failureCause: {
      phase: 'voice.inference.stt_stream_append', errorClass: 'TypeError', errorCode: 'EACCES', httpStatus: null,
    } }), errorCode: 'internal_error', exceptionClass: 'TypeError', code: 'EACCES' },
    { cause: Object.assign(new Error('private audio /secret/model.wav token=secret'), { name: 'private audio', code: 'token=secret /secret/model.wav' }),
      errorCode: 'internal_error', exceptionClass: 'Error', code: null },
    { cause: 'private audio /secret/model.wav token=secret',
      errorCode: 'internal_error', exceptionClass: 'Unknown', code: null },
  ])('preserves sanitized native append diagnostics and closes the stream ($exceptionClass/$code)', async ({ cause, errorCode, exceptionClass, code }) => {
    const logPath = join(await createTempStreamRoot(), 'append-failure.log');
    const fileLogger = new Logger({ logFilePath: logPath, pruneCurrentProcessLogs: false, allowDangerousRemoteLogging: false });
    const restoreLogger = bindProcessLogger(fileLogger);
    try {
      const runtimeSession: RuntimeStreamSession = {
        appendPcm16: vi.fn(async () => {
          throw cause;
        }),
        finish: vi.fn(async () => ({ text: '', language: null, events: [] })),
        cancel: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      };
      nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: vi.fn(async () => runtimeSession) };
      const manager = createVoiceInferenceSpeechStreamManager({
        streamRoot: await createTempStreamRoot(),
        voiceInferenceWorker: worker,
      });
      managers.push(manager);

      const started = await manager.start({
        requestId: 'runtime-request-crash',
        packId: packId,
        language: 'en',
        streamingMode: 'runtime',
        format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
      });
      expect(started).toMatchObject({ ok: true, streamId: expect.any(String), generation: 0 });
      if (!started.ok) throw new Error('expected stream start to succeed');

      const response = await manager.appendPcm16Bytes({
        streamId: started.streamId,
        generation: started.generation,
        seq: 0,
        pcm16Bytes: new Uint8Array([0, 0]),
      });
      const diagnostic = { operation: 'appendPcm16', streamId: started.streamId, exceptionClass, code };
      expect(response).toMatchObject({
        ok: false,
        errorCode,
        error: `voice_inference_${errorCode}`,
        diagnostic,
      });
      expect(DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(response)).toEqual(response);
      expect(JSON.stringify(response)).not.toContain('privatecode');
      fileLogger.flushSync();
      const log = await readFile(logPath, 'utf8');
      expect(log).toContain(JSON.stringify(diagnostic));
      expect(log).not.toMatch(/private audio|secret|model\.wav|pcm16Bytes/);
      await expect(manager.cancel({
        streamId: started.streamId,
        generation: started.generation,
      })).resolves.toMatchObject({
        ok: false,
        errorCode: 'stream_not_found',
      });
      expect(runtimeSession.cancel).toHaveBeenCalledOnce();
      expect(runtimeSession.close).toHaveBeenCalledOnce();
    } finally {
      restoreLogger();
    }
  });

  it('restores PCM and per-frame events after asynchronous compatibility admission reorders frames', async () => {
    const received: Array<{ seq: number; pcm: number[] }> = [];
    nativeRuntime = { ...nativeRuntime, createStreamingTranscriptionSession: async () => ({
      appendPcm16: async ({ seq, pcm16Bytes }) => {
        received.push({ seq, pcm: [...pcm16Bytes] });
        return { events: [{ type: 'partial', seq, text: `frame ${seq}`, isEndpoint: false, confidence: null }] };
      },
      finish: async () => ({ text: 'heard in order', language: 'en', events: [] }),
      cancel: async () => {}, close: async () => {},
    }) };
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot: await createTempStreamRoot(), voiceInferenceWorker: worker,
    });
    managers.push(manager);
    const started = await manager.start({ requestId: 'async-admission-order', packId, language: 'en',
      streamingMode: 'runtime', format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT });
    if (!started.ok) throw new Error('Stream did not start');
    const firstAdmission = deferred<void>();
    const admitted: number[] = [];
    // The composed RPC suite covers real authorization. Here the resulting
    // asynchronous arrival order reaches the real manager and worker unchanged.
    const append = async (seq: number) => {
      if (seq === 0) await firstAdmission.promise;
      admitted.push(seq);
      return await manager.appendCompatibilityChunk({
        streamId: started.streamId, generation: started.generation, seq,
        pcm16Base64: Buffer.from([seq, 0]).toString('base64'),
      });
    };
    const first = append(0);
    const third = append(2);
    const second = append(1);
    try {
      expect(admitted).toEqual([2, 1]);
      expect(received).toEqual([]);
    } finally {
      firstAdmission.resolve();
    }
    const replies = await Promise.all([first, second, third]);
    expect(replies.map(reply => DaemonVoiceInferenceSttStreamChunkResponseSchema.parse(reply)))
      .toMatchObject([0, 1, 2].map(seq => ({
        ok: true, events: [{ type: 'partial', seq, text: `frame ${seq}` }],
      })));
    expect(admitted).toEqual([2, 1, 0]);
    expect(received).toEqual([0, 1, 2].map(seq => ({ seq, pcm: [seq, 0] })));
    expect(DaemonVoiceInferenceSttStreamFinishResponseSchema.parse(await manager.finish({
      streamId: started.streamId, generation: started.generation, finalSeq: 2,
    }))).toMatchObject({ ok: true, finalText: 'heard in order' });
  });
});
