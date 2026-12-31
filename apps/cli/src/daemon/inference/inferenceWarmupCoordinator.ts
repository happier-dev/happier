import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';

type InferenceWarmEntry<TModel> = Readonly<{
  model: TModel;
  releaseTimer: ReturnType<typeof setTimeout> | null;
  loadedBytes: number;
  lastUsedTick: number;
}>;

type InFlightWarm<TModel> = {
  controller: AbortController;
  result: Promise<TModel>;
  waiters: number;
};

export type InferenceWarmupCoordinator<TModel> = Readonly<{
  warm: (modelId: string, loader: (signal: AbortSignal) => Promise<TModel>, signal?: AbortSignal) => Promise<TModel>;
  release: (modelId: string, options?: Readonly<{ skipOnRelease?: boolean }>) => Promise<void>;
  isWarm: (modelId: string) => boolean;
  /** Total caller-accounted bytes across currently warm models. */
  loadedBytes: () => number;
}>;

/**
 * Coordinates warm-model residency for a single inference owner.
 *
 * Two independent eviction pressures act on the warm set:
 *  - Idle residency: a per-model timer releases a model after `residencyMs` of no use.
 *  - Byte budget: when `maxLoadedBytes` is positive, loading a new model evicts the
 *    least-recently-used model(s) until the total caller-accounted loaded bytes are within
 *    budget. A model reported as in-use (`isInUse`) is never evicted mid-inference.
 *
 * `maxLoadedBytes <= 0` (the default) disables the byte budget entirely. The caller defines
 * the accounting through `resolveLoadedBytes`; this coordinator does not measure memory.
 */
export function createInferenceWarmupCoordinator<TModel>(params?: Readonly<{
  residencyMs?: number;
  maxLoadedBytes?: number;
  resolveLoadedBytes?: (modelId: string, model: TModel) => number;
  isInUse?: (modelId: string) => boolean;
  scheduleRelease?: typeof setTimeout;
  cancelRelease?: typeof clearTimeout;
  onRelease?: (modelId: string, model: TModel) => Promise<void> | void;
}>): InferenceWarmupCoordinator<TModel> {
  const residencyMs = params?.residencyMs ?? Number.POSITIVE_INFINITY;
  const maxLoadedBytes = params?.maxLoadedBytes ?? 0;
  const resolveLoadedBytes = params?.resolveLoadedBytes ?? (() => 0);
  const isInUse = params?.isInUse ?? (() => false);
  const scheduleRelease = params?.scheduleRelease ?? setTimeout;
  const cancelRelease = params?.cancelRelease ?? clearTimeout;
  const onRelease = params?.onRelease;
  const warmByModelId = new Map<string, InFlightWarm<TModel>>();
  const readyByModelId = new Map<string, InferenceWarmEntry<TModel>>();
  const releaseVersionByModelId = new Map<string, number>();
  let useTick = 0;

  function nextUseTick(): number {
    useTick += 1;
    return useTick;
  }

  function readReleaseVersion(modelId: string): number {
    return releaseVersionByModelId.get(modelId) ?? 0;
  }

  function currentLoadedBytes(): number {
    let total = 0;
    for (const entry of readyByModelId.values()) {
      total += entry.loadedBytes;
    }
    return total;
  }

  function schedule(modelId: string, model: TModel): ReturnType<typeof setTimeout> | null {
    if (!Number.isFinite(residencyMs)) {
      return null;
    }

    return scheduleRelease(() => {
      // Defense-in-depth (L2): the idle timer must never evict a model mid-inference. If a lease is
      // active when the timer fires, re-arm it for another residency window instead of releasing —
      // symmetric with the memory-budget LRU's isInUse skip. The model is freed only once genuinely
      // idle. lastUsedTick is preserved so re-arming does not falsely refresh LRU recency.
      const current = readyByModelId.get(modelId);
      if (current && isInUse(modelId)) {
        readyByModelId.set(modelId, {
          model: current.model,
          releaseTimer: schedule(modelId, current.model),
          loadedBytes: current.loadedBytes,
          lastUsedTick: current.lastUsedTick,
        });
        return;
      }
      readyByModelId.delete(modelId);
      void Promise.resolve(onRelease?.(modelId, model)).catch(() => undefined);
    }, residencyMs);
  }

  function reschedule(modelId: string, model: TModel): void {
    const current = readyByModelId.get(modelId);
    if (current?.releaseTimer) {
      cancelRelease(current.releaseTimer);
    }
    readyByModelId.set(modelId, {
      model,
      releaseTimer: schedule(modelId, model),
      loadedBytes: Math.max(0, Math.trunc(resolveLoadedBytes(modelId, model))),
      lastUsedTick: nextUseTick(),
    });
  }

  function enforceLoadedByteBudget(): void {
    if (maxLoadedBytes <= 0) {
      return;
    }
    while (currentLoadedBytes() > maxLoadedBytes) {
      let lruModelId: string | null = null;
      let lruEntry: InferenceWarmEntry<TModel> | null = null;
      for (const [modelId, entry] of readyByModelId) {
        if (isInUse(modelId)) {
          continue;
        }
        if (!lruEntry || entry.lastUsedTick < lruEntry.lastUsedTick) {
          lruModelId = modelId;
          lruEntry = entry;
        }
      }
      if (!lruModelId || !lruEntry) {
        // Every over-budget model is currently in use; do not evict mid-inference.
        return;
      }
      if (lruEntry.releaseTimer) {
        cancelRelease(lruEntry.releaseTimer);
      }
      readyByModelId.delete(lruModelId);
      void Promise.resolve(onRelease?.(lruModelId, lruEntry.model)).catch(() => undefined);
    }
  }

  function beginWarm(modelId: string, loader: (signal: AbortSignal) => Promise<TModel>): InFlightWarm<TModel> {
    const controller = new AbortController();
    const releaseVersionAtStart = readReleaseVersion(modelId);
    const result = (async () => {
      const model = await loader(controller.signal);
      if (readReleaseVersion(modelId) !== releaseVersionAtStart) {
        await onRelease?.(modelId, model);
        return model;
      }
      reschedule(modelId, model);
      enforceLoadedByteBudget();
      return model;
    })().finally(() => {
      if (warmByModelId.get(modelId)?.result === result) warmByModelId.delete(modelId);
    });
    const inFlight = { controller, result, waiters: 0 };
    warmByModelId.set(modelId, inFlight);
    return inFlight;
  }

  return {
    warm: async (modelId, loader, signal) => {
      const retiring = warmByModelId.get(modelId);
      if (retiring?.controller.signal.aborted) {
        // A new caller arrives during the previous load's rollback. Let that
        // load release the native model before starting this caller's load.
        await raceWithAbort(retiring.result.catch(() => undefined), signal);
      }
      signal?.throwIfAborted();
      const ready = readyByModelId.get(modelId);
      if (ready) {
        reschedule(modelId, ready.model);
        return ready.model;
      }

      const inFlight = warmByModelId.get(modelId) ?? beginWarm(modelId, loader);
      inFlight.waiters += 1;
      return await new Promise<TModel>((resolve, reject) => {
        const leave = () => {
          signal?.removeEventListener('abort', abort);
          inFlight.waiters -= 1;
        };
        const abort = () => {
          leave();
          if (inFlight.waiters === 0 && warmByModelId.get(modelId) === inFlight) {
            inFlight.controller.abort();
            // The final caller retains its lifecycle lease through native rollback.
            void inFlight.result.then(() => reject(signal?.reason), reject);
          } else {
            reject(signal?.reason);
          }
        };
        signal?.addEventListener('abort', abort, { once: true });
        void inFlight.result.then(
          (model) => {
            if (signal?.aborted) return;
            leave();
            resolve(model);
          },
          (error: unknown) => {
            if (signal?.aborted) return;
            leave();
            reject(error);
          },
        );
      });
    },
    release: async (modelId, options) => {
      const ready = readyByModelId.get(modelId);
      if (ready?.releaseTimer) {
        cancelRelease(ready.releaseTimer);
      }
      readyByModelId.delete(modelId);
      warmByModelId.delete(modelId);
      releaseVersionByModelId.set(modelId, readReleaseVersion(modelId) + 1);
      if (ready && options?.skipOnRelease !== true) {
        await onRelease?.(modelId, ready.model);
      }
    },
    isWarm: (modelId) => readyByModelId.has(modelId),
    loadedBytes: () => currentLoadedBytes(),
  };
}
