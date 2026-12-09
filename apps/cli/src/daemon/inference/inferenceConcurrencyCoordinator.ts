export type InferenceConcurrencyCoordinator = Readonly<{
  runExclusive: <T>(modelId: string, work: () => Promise<T>, options?: InferenceConcurrencyRunOptions) => Promise<T>;
  /** Retain a model between streaming operations without occupying a compute slot. */
  runWithModelLease: <T>(modelId: string, work: (runOperation: InferenceOperationRunner) => Promise<T>, options?: InferenceConcurrencyRunOptions) => Promise<T>;
  runLifecycleExclusive: <T>(modelId: string, work: () => Promise<T>, options?: InferenceConcurrencyRunOptions) => Promise<T>;
}>;

export type InferenceOperationRunner = <T>(work: () => Promise<T>) => Promise<T>;

export type InferenceConcurrencyRunOptions = Readonly<{
  signal?: AbortSignal | null;
}>;

type ModelWaiter = {
  mode: 'shared' | 'exclusive';
  resolve: () => void;
  cleanup: () => void;
};

type ModelConcurrencyState = {
  activeShared: number;
  activeOperations: number;
  operationWaiters: Set<() => void>;
  exclusiveActive: boolean;
  waiters: Set<ModelWaiter>;
};

function createInferenceCancelledError(): Error {
  return Object.assign(new Error('inference_cancelled'), { code: 'cancelled' });
}

function normalizePerModelConcurrency(input: number | null | undefined): number {
  if (!Number.isFinite(input)) {
    return 1;
  }
  return Math.max(1, Math.trunc(input as number));
}

export function createInferenceConcurrencyCoordinator(params?: Readonly<{
  perModelConcurrency?: number | null;
}>): InferenceConcurrencyCoordinator {
  const perModelConcurrency = normalizePerModelConcurrency(params?.perModelConcurrency);
  const stateByModelId = new Map<string, ModelConcurrencyState>();

  function getOrCreateState(modelId: string): ModelConcurrencyState {
    const existing = stateByModelId.get(modelId);
    if (existing) {
      return existing;
    }
    const created: ModelConcurrencyState = {
      activeShared: 0,
      activeOperations: 0,
      operationWaiters: new Set(),
      exclusiveActive: false,
      waiters: new Set(),
    };
    stateByModelId.set(modelId, created);
    return created;
  }

  function maybeDeleteState(modelId: string, state: ModelConcurrencyState): void {
    if (!state.exclusiveActive && state.activeShared === 0 && state.waiters.size === 0
      && state.activeOperations === 0 && state.operationWaiters.size === 0) {
      stateByModelId.delete(modelId);
    }
  }

  function drainWaiters(modelId: string, state: ModelConcurrencyState): void {
    if (state.exclusiveActive) {
      return;
    }
    if (state.waiters.size === 0) {
      maybeDeleteState(modelId, state);
      return;
    }

    const nextWaiter = state.waiters.values().next().value;
    if (!nextWaiter) {
      maybeDeleteState(modelId, state);
      return;
    }

    if (nextWaiter.mode === 'exclusive') {
      if (state.activeShared > 0 || state.activeOperations > 0) {
        return;
      }
      state.waiters.delete(nextWaiter);
      state.exclusiveActive = true;
      nextWaiter.cleanup();
      nextWaiter.resolve();
      return;
    }

    for (const waiter of state.waiters) {
      if (waiter.mode !== 'shared' || state.exclusiveActive) {
        break;
      }
      state.waiters.delete(waiter);
      state.activeShared += 1;
      waiter.cleanup();
      waiter.resolve();
    }
  }

  function rejectIfAborted(signal: AbortSignal | null | undefined): void {
    if (signal?.aborted) {
      throw createInferenceCancelledError();
    }
  }

  async function waitForTurn(
    modelId: string,
    state: ModelConcurrencyState,
    mode: 'shared' | 'exclusive',
    signal: AbortSignal | null | undefined,
  ): Promise<void> {
    rejectIfAborted(signal);
    await new Promise<void>((resolve, reject) => {
      let waiter: ModelWaiter | null = null;
      let abortListener: (() => void) | null = null;
      const cleanup = () => {
        if (signal && abortListener) {
          signal.removeEventListener('abort', abortListener);
        }
      };
      abortListener = () => {
        if (!waiter) {
          return;
        }
        if (state.waiters.delete(waiter)) {
          cleanup();
          reject(createInferenceCancelledError());
          drainWaiters(modelId, state);
          maybeDeleteState(modelId, state);
        }
      };
      waiter = {
        mode,
        resolve,
        cleanup,
      };
      if (signal) {
        signal.addEventListener('abort', abortListener, { once: true });
      }
      state.waiters.add(waiter);
    });
  }

  async function runWithModelLease<T>(modelId: string, work: (runOperation: InferenceOperationRunner) => Promise<T>, options?: InferenceConcurrencyRunOptions): Promise<T> {
    const signal = options?.signal ?? null;
    rejectIfAborted(signal);
    const state = getOrCreateState(modelId);
    if (!state.exclusiveActive && state.waiters.size === 0) {
      state.activeShared += 1;
    } else {
      await waitForTurn(modelId, state, 'shared', signal);
    }

    let leaseOpen = true;
    try {
      rejectIfAborted(signal);
      // Existing leases must be able to finish even if model removal has queued.
      // Compute admission is independent of lifecycle admission for that reason.
      return await work(async <R>(operation: () => Promise<R>): Promise<R> => {
        if (!leaseOpen) throw createInferenceCancelledError();
        rejectIfAborted(signal);
        if (state.activeOperations < perModelConcurrency) {
          state.activeOperations += 1;
        } else {
          await new Promise<void>((resolve, reject) => {
            const admit = () => {
              signal?.removeEventListener('abort', abort);
              resolve();
            };
            const abort = () => {
              if (!state.operationWaiters.delete(admit)) return;
              signal?.removeEventListener('abort', abort);
              reject(createInferenceCancelledError());
            };
            state.operationWaiters.add(admit);
            signal?.addEventListener('abort', abort, { once: true });
          });
        }
        try {
          if (!leaseOpen) throw createInferenceCancelledError();
          rejectIfAborted(signal);
          return await operation();
        } finally {
          const next = state.operationWaiters.values().next().value;
          if (next) {
            state.operationWaiters.delete(next);
            next();
          } else {
            state.activeOperations -= 1;
          }
          drainWaiters(modelId, state);
          maybeDeleteState(modelId, state);
        }
      });
    } finally {
      leaseOpen = false;
      state.activeShared = Math.max(0, state.activeShared - 1);
      drainWaiters(modelId, state);
      maybeDeleteState(modelId, state);
    }
  }

  async function runLifecycleExclusive<T>(modelId: string, work: () => Promise<T>, options?: InferenceConcurrencyRunOptions): Promise<T> {
    const signal = options?.signal ?? null;
    rejectIfAborted(signal);
    const state = getOrCreateState(modelId);
    if (!state.exclusiveActive && state.activeShared === 0 && state.activeOperations === 0 && state.waiters.size === 0) {
      state.exclusiveActive = true;
    } else {
      await waitForTurn(modelId, state, 'exclusive', signal);
    }

    try {
      rejectIfAborted(signal);
      return await work();
    } finally {
      state.exclusiveActive = false;
      drainWaiters(modelId, state);
      maybeDeleteState(modelId, state);
    }
  }

  return {
    runExclusive: async <T>(modelId: string, work: () => Promise<T>, options?: InferenceConcurrencyRunOptions): Promise<T> => await runWithModelLease(modelId, runOperation => runOperation(work), options),
    runWithModelLease,
    runLifecycleExclusive,
  };
}
