import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';

type WorkWaiter<TProgress> = Readonly<{
  signal?: AbortSignal;
  reportProgress?: (progress: TProgress) => void;
}>;

type InFlightWork<TResult, TProgress> = {
  controller: AbortController;
  result: Promise<TResult>;
  waiters: Set<WorkWaiter<TProgress>>;
  latestProgress?: { value: TProgress };
};

/** Shares active work while at least one caller still needs it. */
export function createSharedInferenceWork<TResult, TProgress = never>() {
  const flights = new Map<string, InFlightWork<TResult, TProgress>>();

  function retirement(key: string): Promise<unknown> | undefined {
    const flight = flights.get(key);
    return flight?.controller.signal.aborted ? flight.result.catch(() => undefined) : undefined;
  }

  function publish(waiter: WorkWaiter<TProgress>, progress: TProgress): void {
    if (waiter.signal?.aborted) return;
    try {
      waiter.reportProgress?.(progress);
    } catch {
      // A caller's progress observer cannot interrupt work another caller needs.
    }
  }

  async function run(
    key: string,
    start: (signal: AbortSignal, reportProgress: (progress: TProgress) => void) => Promise<TResult>,
    waiter: WorkWaiter<TProgress> = {},
  ): Promise<TResult> {
    const retiring = retirement(key);
    if (retiring) await raceWithAbort(retiring, waiter.signal);
    waiter.signal?.throwIfAborted();

    let running = flights.get(key);
    if (!running) {
      const controller = new AbortController();
      const work: InFlightWork<TResult, TProgress> = {
        controller,
        waiters: new Set(),
        result: Promise.resolve().then(() => start(controller.signal, progress => {
          work.latestProgress = { value: progress };
          for (const listener of work.waiters) publish(listener, progress);
        })).finally(() => {
          if (flights.get(key) === work) flights.delete(key);
        }),
      };
      flights.set(key, work);
      running = work;
    }
    const flight = running;
    const { signal } = waiter;
    return await new Promise<TResult>((resolve, reject) => {
      const leave = () => {
        signal?.removeEventListener('abort', abort);
        flight.waiters.delete(waiter);
      };
      const abort = () => {
        leave();
        if (flight.waiters.size === 0 && flights.get(key) === flight) {
          flight.controller.abort();
          // The last caller waits for rollback before releasing its lease.
          void flight.result.then(() => reject(signal?.reason), reject);
        } else {
          reject(signal?.reason);
        }
      };
      flight.waiters.add(waiter);
      signal?.addEventListener('abort', abort, { once: true });
      void flight.result.then(
        result => {
          if (signal?.aborted) return;
          leave();
          resolve(result);
        },
        error => {
          if (signal?.aborted) return;
          leave();
          reject(error);
        },
      );
      if (flight.latestProgress) publish(waiter, flight.latestProgress.value);
    });
  }

  return { run, retirement, forget: (key: string) => flights.delete(key) };
}
