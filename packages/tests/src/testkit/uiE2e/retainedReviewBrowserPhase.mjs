import { EventEmitter } from 'node:events';

export async function runRetainedReviewBrowserPhase(steps, {
  runSession, connect, onStep, signalSource = process, reportCleanupError = console.error,
}) {
  const signals = new EventEmitter();
  const stopped = new AbortController();
  let body;
  let outcome;
  const stop = signal => {
    if (!outcome) stopped.abort();
    signals.emit(signal);
  };
  const interrupt = () => stop('SIGINT');
  const terminate = () => stop('SIGTERM');
  signalSource.on('SIGINT', interrupt);
  signalSource.on('SIGTERM', terminate);
  try {
    await runSession({
      signalSource: signals,
      onReady(seat) {
        body = runSteps(seat).then(value => {
          outcome = { value };
        }, error => {
          outcome = { error };
        }).finally(interrupt);
      },
    }).catch(error => {
      if (!outcome || stopped.signal.aborted) throw error;
      reportCleanupError(error);
    });
  } finally {
    if (!outcome) stopped.abort();
    try {
      // Chromium can retire before the active step finishes a daemon start.
      // Join it before the journey inspects its cleanup handles.
      await body;
    } finally {
      signalSource.off('SIGINT', interrupt);
      signalSource.off('SIGTERM', terminate);
    }
  }
  stopped.signal.throwIfAborted();
  if ('error' in outcome) throw outcome.error;
  return outcome.value;

  async function runSteps(seat) {
    const browser = await connect(seat.cdpUrl);
    return await withClose(browser, async () => {
      const results = [];
      for (const [index, { storageState, run }] of steps.entries()) {
        stopped.signal.throwIfAborted();
        onStep?.(index);
        const context = await browser.newContext({ storageState });
        results.push(await withClose(context, async () => {
          const page = await context.newPage();
          stopped.signal.throwIfAborted();
          return await run(page);
        }, reportCleanupError));
      }
      return results;
    }, reportCleanupError);
  }
}

async function withClose(resource, run, reportCleanupError) {
  try {
    return await run();
  } finally {
    try {
      await resource.close();
    } catch (error) {
      reportCleanupError(error);
    }
  }
}
