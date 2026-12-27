/**
 * Selection seam for the FORKED voice-inference runtime (Lane L7.T7).
 *
 * Produces a `RuntimeLoader` (the exact shape the in-process path already implements) that
 * returns a forked-worker-backed `VoiceInferenceRuntime`. The daemon-side manager
 * (warmup / LRU / readiness / concurrency / abort) is unchanged and never learns whether
 * it is talking to an in-process engine or a forked child — there is ONE interface.
 *
 * The model lifecycle can retire a child after releasing its final model. The next
 * request starts a fresh child through the same supervised channel factory.
 */

import type { ModelPackManifest } from '@happier-dev/protocol';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import type { HappierProcessRootSource } from '@/daemon/processes/roots/listHappierProcessRoots';

import { ensureOptionalRuntime } from '@/packagedRuntime/installables/optionalRuntimes';

import { isVoiceInferenceWavMimeType, type RuntimeLoader } from '@/daemon/voiceInference/voiceInferenceWorker.shared';
import { decodeCompressedAudioToWav } from '@/daemon/voiceInference/runtime/decodeCompressedAudioToWav';
import type { VoiceInferenceRuntime } from '@/daemon/voiceInference/voiceInferenceRuntimeTypes';
import { readVoiceInferenceRuntimeModuleOverride } from '@/daemon/voiceInference/voiceInferenceWorkerConfig';
import {
  createForkedVoiceInferenceRuntimeClient,
  type ForkedVoiceInferenceRuntimeClient,
  type ForkedVoiceInferenceRuntimeSnapshot,
  type VoiceInferenceWorkerChannelFactory,
} from './forkedRuntimeClient';
import { spawnVoiceInferenceWorkerChannel } from './spawnWorkerChannel';

export type ForkedVoiceInferenceRuntimeHandle = Readonly<{
  /** The RuntimeLoader the worker lifecycle consumes (same shape as the in-process loader). */
  visionRuntime: VoiceInferenceRuntime;
  runtimeLoader: RuntimeLoader;
  /** Retire the child for a model kind whose final resident model was released. */
  retire: (kind: ModelPackManifest['kind']) => Promise<void>;
  /** Terminate the children and reject in-flight requests. Idempotent. */
  dispose: () => Promise<void>;
  readProcessRoots: (stopWorker?: () => Promise<void>) => readonly HappierProcessRootSource[];
}>;

export type ForkedVoiceInferenceWorkerProcessObservation = Pick<
  Awaited<ReturnType<VoiceInferenceWorkerChannelFactory>>,
  'pid' | 'waitForTermination'
>;

export type CreateForkedVoiceInferenceRuntimeHandleParams = Readonly<{
  /** Injectable for tests; defaults to the binary-safe spawnHappyCLI-backed channel. */
  channelFactory?: VoiceInferenceWorkerChannelFactory;
  onSnapshot?: (snapshot: ForkedVoiceInferenceRuntimeSnapshot) => void;
  loggerDebug?: (message: string, payload?: unknown) => void;
  /** Test seam around the managed-installable boundary; production resolves the canonical Voice runtime. */
  prepareRuntime?: () => Promise<unknown>;
  /** Observe only the exact child owned by this runtime; intended for process-lifecycle tests. */
  onWorkerProcess?: (process: ForkedVoiceInferenceWorkerProcessObservation) => void;
}>;

export function createForkedVoiceInferenceRuntimeHandle(
  params?: CreateForkedVoiceInferenceRuntimeHandleParams,
): ForkedVoiceInferenceRuntimeHandle {
  const createChannel: VoiceInferenceWorkerChannelFactory =
    params?.channelFactory ?? (async () => spawnVoiceInferenceWorkerChannel());
  const prepareRuntime = params?.prepareRuntime
    ?? (async () => {
      if (!readVoiceInferenceRuntimeModuleOverride()) {
        await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME);
      }
    });
  const channelFactory = async (family?: 'transformers_onnx') => {
    const channel = await (family && !params?.channelFactory
      ? spawnVoiceInferenceWorkerChannel(family)
      : createChannel());
    try {
      params?.onWorkerProcess?.({
        pid: channel.pid,
        waitForTermination: channel.waitForTermination,
      });
    } catch (error) {
      // The observer is outside the supervised client, so it must not strand a successfully
      // spawned child before the client can assume ownership. Retire this exact channel first;
      // the client remains the sole supervisor for every channel it successfully receives.
      try {
        channel.forceTerminate();
      } finally {
        await channel.waitForTermination().catch(() => undefined);
      }
      throw error;
    }
    return channel;
  };

  type WorkerSlot = {
    client: ForkedVoiceInferenceRuntimeClient | null;
    retirement: Promise<void> | null;
    family?: 'transformers_onnx';
  };
  type RecognitionUse = 'batch' | 'stream';
  type RecognitionSlot = WorkerSlot & { use: { kind: RecognitionUse; count: number } | null };
  const recognition: RecognitionSlot = { client: null, retirement: null, use: null };
  const overlappingRecognition: RecognitionSlot = { client: null, retirement: null, use: null };
  const synthesis: WorkerSlot = { client: null, retirement: null };
  const vision: WorkerSlot = { client: null, retirement: null, family: 'transformers_onnx' };
  let runtimePrepared = false;
  let preparation: Promise<void> | null = null;

  async function ensureRuntimePrepared(): Promise<void> {
    if (runtimePrepared) return;
    if (!preparation) {
      preparation = (async () => {
        await prepareRuntime();
        runtimePrepared = true;
      })().finally(() => {
        preparation = null;
      });
    }
    await preparation;
  }

  async function withClient<T>(
    worker: WorkerSlot,
    use: (client: ForkedVoiceInferenceRuntimeClient) => Promise<T>,
  ): Promise<T> {
    if (worker.retirement) await worker.retirement;
    worker.client ??= createForkedVoiceInferenceRuntimeClient({
      channelFactory: () => channelFactory(worker.family),
      onSnapshot: params?.onSnapshot,
      loggerDebug: params?.loggerDebug,
    });
    return await use(worker.client);
  }

  function retire(worker: WorkerSlot): Promise<void> | undefined {
    if (!worker.retirement && worker.client) {
      // Keep the slot closed to admission until its previous child has exited.
      worker.retirement = worker.client.stop().finally(() => {
        worker.client = null;
        worker.retirement = null;
      });
    }
    return worker.retirement ?? undefined;
  }

  function claimRecognition(kind: RecognitionUse) {
    // Keep an existing overlap on its slot until it drains. This keeps the two
    // uses apart even if the primary finishes while the overlap is still active.
    const worker = overlappingRecognition.use?.kind === kind
      || (recognition.use && recognition.use.kind !== kind)
      ? overlappingRecognition
      : recognition;
    const use = worker.use ??= { kind, count: 0 };
    use.count += 1;

    let released: Promise<void> | null = null;
    async function release(): Promise<void> {
      use.count -= 1;
      if (use.count > 0) return;
      worker.use = null;
      if (worker === overlappingRecognition) await retire(worker);
    }

    return { worker, release: () => (released ??= release()) };
  }

  const workers = [recognition, overlappingRecognition, synthesis, vision];
  const workerForKind = (kind: ModelPackManifest['kind']) => {
    if (kind === 'transformers_onnx') return vision;
    return kind === 'stt_sherpa' ? recognition : synthesis;
  };
  const runtime: VoiceInferenceRuntime = {
    runBackgroundRemoval: input => withClient(vision, client => client.runBackgroundRemoval!(input)),
    warmModel: input => withClient(workerForKind(input.manifest.kind), client => client.warmModel!(input)),
    primeModel: input => withClient(workerForKind(input.manifest.kind), client => client.primeModel!(input)),
    releaseModel: async input => {
      await Promise.all([
        workerForKind(input.manifest.kind).client?.releaseModel!(input),
        input.manifest.kind === 'stt_sherpa' ? overlappingRecognition.client?.releaseModel!(input) : undefined,
      ]);
    },
    synthesizeTts: input => withClient(synthesis, client => client.synthesizeTts(input)),
    transcribeAudio: async (input) => {
      let transcription = input;
      if (input.reserveDecodedAudioPath && input.normalization.strategy === 'daemon_decode'
        && !isVoiceInferenceWavMimeType(input.inputMimeType)) {
        const decoded = await decodeCompressedAudioToWav({
          filePath: input.filePath,
          outputFilePath: input.reserveDecodedAudioPath(),
          signal: input.signal,
        });
        transcription = {
          ...input,
          ...decoded,
          normalization: {
            inputTransport: input.normalization.inputTransport,
            strategy: 'ui_pretranscoded_pcm16_fallback',
            systemFfmpegAllowed: false,
          },
        };
      }
      const { worker, release } = claimRecognition('batch');
      try {
        return await withClient(worker, client => client.transcribeAudio(transcription));
      } finally {
        await release();
      }
    },
    createStreamingTranscriptionSession: async input => {
      const { worker, release } = claimRecognition('stream');
      try {
        const session = await withClient(worker, client => client.createStreamingTranscriptionSession!(input));
        const end = async <T>(finish: () => Promise<T>): Promise<T> => {
          try {
            return await finish();
          } finally {
            await release();
          }
        };
        return {
          ...session,
          finish: finishInput => end(() => session.finish(finishInput)),
          cancel: () => end(session.cancel),
          close: () => end(session.close),
        };
      } catch (error) {
        await release();
        throw error;
      }
    },
  };

  return {
    visionRuntime: runtime,
    readProcessRoots: (stopWorker) => workers.flatMap(worker => worker.client?.readProcessRoots(stopWorker) ?? []),
    retire: async (kind) => {
      await Promise.all([
        retire(workerForKind(kind)),
        kind === 'stt_sherpa' ? retire(overlappingRecognition) : undefined,
      ]);
    },
    // One runtime facade; children spawn lazily on their first engine call.
    runtimeLoader: async () => {
      await ensureRuntimePrepared();
      return runtime;
    },
    dispose: async () => {
      await Promise.all(workers.map(retire));
    },
  };
}
