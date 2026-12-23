import { registerHooks } from 'node:module';

// Vitest's public runner receives a callback that includes test.extend setup.
// Observe where the pinned runner calls the test body, after fixture setup.
// Leave the dependency untouched and install this hook only in exact Node workers.
// A Node Worker that a test starts inherits this preload but may replace its env; only the
// Vitest worker carries the manifest, so other threads run unhooked.
const manifest = process.env.HAPPIER_EXACT_VITEST_MANIFEST;
const runnerPrefix = manifest ? new URL('./dist/chunks/run.', manifest).href : null;
if (runnerPrefix) registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.startsWith(runnerPrefix) || !url.endsWith('.js')) return loaded;

    const source = String(loaded.source);
    const registration = 'withFixtures(handler, { context })';
    const fixtures = /function withFixtures\(fn, options\) \{[\s\S]*?\n\}(?=\nfunction isAutoFixture)/;
    const fixtureSource = source.match(fixtures)?.[0];
    const invoke = /return fn\((context|\{\})\);/g;
    if (source.split(registration).length !== 2 || [...(fixtureSource ?? '').matchAll(invoke)].length !== 6) {
      throw new Error('Exact Vitest cannot identify the test body in this Vitest runner');
    }

    return {
      ...loaded,
      source: source
        .replace(registration, 'withFixtures(handler, { context, exactBody: exactTestBody(task, handler) })')
        .replace(fixtures, body => body.replace(invoke, 'return (options?.exactBody ?? fn)($1);'))
        + '\n' + exactTestBody.toString(),
    };
  },
});

function exactTestBody(task, fn) {
  const execution = task.meta.happierExactExecution = { entered: false, callbackErrors: 0 };
  return async context => {
    const existingErrors = task.result.errors?.length ?? 0;
    execution.entered = true;
    // This function is injected into the pinned runner. Skipped tests and
    // failed fixtures never get here. A missing listener keeps the full charge.
    const address = process.env.HAPPIER_ADMISSION_PROGRESS_ADDRESS;
    if (address) {
      delete process.env.HAPPIER_ADMISSION_PROGRESS_ADDRESS;
      const socket = process.getBuiltinModule('node:net').createConnection(address);
      socket.unref();
      socket.on('error', () => socket.destroy());
      socket.resume().end('{"kind":"slot-progress","testBodyStarted":true}\n');
    }
    try {
      return await fn(context);
    } catch (error) {
      execution.singleErrorThrown = error instanceof Error && !(error instanceof AggregateError);
      const errors = Array.isArray(error) ? error : [error];
      execution.callbackErrors += errors.reduce((count, item) =>
        count + (item instanceof AggregateError ? item.errors.length : 1), 0);
      throw error;
    } finally {
      execution.callbackErrors += (task.result.errors?.length ?? 0) - existingErrors;
    }
  };
}
