import { logger } from '@/ui/logger';

import type { DaemonPublicVoiceModelPackRuntime } from './publicModelPacks/runtime';
import type { VoiceInferenceWorkerHandle } from './voiceInferenceWorker';
import { createRuntimeUnavailableError, createVoiceInferenceError } from './voiceInferenceWorker.shared';

export function createDeferredVoiceInferenceWorker(
  start: () => Promise<{ worker: VoiceInferenceWorkerHandle; publicModelPacks: DaemonPublicVoiceModelPackRuntime | null }>,
  onReady?: (runtime: DaemonPublicVoiceModelPackRuntime | null, worker: VoiceInferenceWorkerHandle | null) => void,
): VoiceInferenceWorkerHandle {
  let initialization: Promise<VoiceInferenceWorkerHandle> | undefined;
  let readyWorker: VoiceInferenceWorkerHandle | undefined;
  let stopping: Promise<void> | undefined;

  const getWorker = async () => {
    if (stopping) throw createVoiceInferenceError('worker_stopped');
    const worker = await (initialization ??= start().catch(error => {
      initialization = undefined;
      logger.warn('[DAEMON RUN] Failed to initialize voice inference', error);
      throw createRuntimeUnavailableError(error);
    }).then(({ worker, publicModelPacks }) => {
      if (!stopping) {
        readyWorker = worker;
        onReady?.(publicModelPacks, worker);
      }
      return worker;
    }));
    if (stopping) throw createVoiceInferenceError('worker_stopped');
    return worker;
  };

  return {
    readProcessRoots: () => readyWorker?.readProcessRoots() ?? [],
    stop: () => stopping ??= (async () => {
      const ready = readyWorker;
      readyWorker = undefined;
      try {
        if (ready) onReady?.(null, null);
      } finally {
        const worker = ready ?? await initialization?.catch(() => undefined);
        await worker?.stop();
      }
    })(),
    getPublicModelPacks: async () => (await getWorker()).getPublicModelPacks(),
    getStatus: async () => (await getWorker()).getStatus(),
    listModels: async () => (await getWorker()).listModels(),
    getModelsStatus: async (...args) => (await getWorker()).getModelsStatus(...args),
    waitForModelInstallChange: async (...args) => (await getWorker()).waitForModelInstallChange(...args),
    runBackgroundRemoval: async (...args) => (await getWorker()).runBackgroundRemoval(...args),
    resolveInstalledPack: async (...args) => (await getWorker()).resolveInstalledPack(...args),
    installModel: async (...args) => (await getWorker()).installModel(...args),
    acceptModelPackLicense: async (...args) => (await getWorker()).acceptModelPackLicense(...args),
    removeModel: async (...args) => (await getWorker()).removeModel(...args),
    warmModelPack: async (...args) => (await getWorker()).warmModelPack(...args),
    synthesizeTts: async (...args) => (await getWorker()).synthesizeTts(...args),
    cancelTts: async (...args) => (await getWorker()).cancelTts(...args),
    transcribeAudio: async (...args) => (await getWorker()).transcribeAudio(...args),
    createStreamingTranscriptionSession: async (...args) => (await getWorker()).createStreamingTranscriptionSession(...args),
    cancelStt: async (...args) => (await getWorker()).cancelStt(...args),
  };
}
