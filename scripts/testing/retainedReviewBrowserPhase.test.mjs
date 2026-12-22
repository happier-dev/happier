// @happier-test-preparation source
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { captureDevTargetSyncFixture } from '../../apps/stack/scripts/testkit/core/dev_target_sync.mjs';
import { fakeChromeCommandLine } from '../../apps/stack/scripts/testkit/core/fake_chrome_command_line.mjs';
import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { runQaBrowserSession, runQaBrowserWorker } from '../../apps/stack/scripts/utils/dev_targets/qa_browser.mjs';
import { createAdmissionBroker } from '../../apps/stack/scripts/utils/proc/admission_broker.mjs';
import { runHostAdmittedTask, watchAdmissionSamples } from '../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { runRetainedReviewBrowserPhase } from '../../packages/tests/src/testkit/uiE2e/retainedReviewBrowserPhase.mjs';

class ReadyCdpSocket extends EventTarget {
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }

  send(payload) {
    const { id, method } = JSON.parse(payload);
    assert.equal(method, 'Browser.getVersion');
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ id, result: { product: 'fixture' } }),
    })));
  }

  close() {}
}

async function fixture(t, { contextCloseError, connectionCloseError, workerExitCode = 0 } = {}) {
  const { root, cleanup } = await createTempFixture(t, { prefix: 'retained-browser-phase-', registerCleanup: false });
  // Scratch and the broker belong only to this fixture; the validation job has
  // a separate inherited reservation.
  const originalTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = root;
  const memoryKiB = 64 * 1024 * 1024;
  const broker = createAdmissionBroker({
    root, oldLockPath: join(root, 'legacy.lock'), readCpuCapacity: () => 16,
    sampleResources: async () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }),
  });
  const children = [];
  t.after(async () => {
    for (const { stdin } of children) stdin.end();
    await Promise.allSettled(children.map(({ completion }) => completion));
    await broker.close();
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    await cleanup();
  });
  await broker.start();
  const port = await fakeChromeCommandLine(t);
  const started = [];
  const completed = [];
  const contexts = [];
  const signalSource = new EventEmitter();
  let endWorker;
  const sessionEnded = Promise.withResolvers();
  const options = {
    signalSource,
    async runSession(callbacks) {
      await runQaBrowserSession({
        target: { name: 'review-fixture', platform: 'posix', ssh: 'fixture', repoDir: process.cwd(), cliHomeDir: root },
        stackName: 'review-fixture', stackBaseDir: root, sessionName: 'phase',
        url: 'http://127.0.0.1:3080/', onReady: callbacks.onReady,
      }, {
        signalSource: callbacks.signalSource,
        async capture(command, args) {
          if (args.at(-1)?.includes('HSTACK_SHARED_LOOPBACK')) {
            return { ok: true, exitCode: 0, out: 'HSTACK_SHARED_LOOPBACK\n', err: '' };
          }
          return captureDevTargetSyncFixture(command, args) ?? { ok: true, exitCode: 0, out: '', err: '' };
        },
        // Substitute only SSH and the external Chromium launch. The managed
        // controller, worker, custody pipe and independent broker are real.
        spawnProcess(_label, command, _args, launchEnv, adapter) {
          assert.equal(command, 'ssh');
          const input = new PassThrough();
          endWorker = () => input.end();
          started.push(input);
          const completion = runQaBrowserWorker({
            sessionName: 'phase', input, env: { ...launchEnv, HAPPIER_REMOTE_EXEC_CONTROL_STDIN: '1',
              HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: root, HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: 'review-fixture',
              HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: '', HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN: '',
              HAPPIER_STACK_PM_CACHE_BASE_DIR: '' },
            writeReady: ready => adapter.onLine({ stream: 'stdout', line: `HSTACK_QA_BROWSER=${JSON.stringify(ready)}` }),
          }, {
            signalSource: new EventEmitter(), admit: runHostAdmittedTask,
            async capture(_command, args) {
              if (args.includes('open')) {
                await writeFile(join(args[args.indexOf('--profile') + 1], 'DevToolsActivePort'),
                  `${port}\n/devtools/browser/review-fixture\n`);
              }
              return { ok: true, exitCode: 0 };
            },
          }).then(() => { completed.push(input); return { code: workerExitCode }; });
          const child = { stdin: input, completion };
          children.push(child);
          return child;
        },
        WebSocketImpl: ReadyCdpSocket,
        fetchImpl: async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://localhost/devtools/browser/review-fixture' }) }),
      }).finally(sessionEnded.resolve);
    },
    async connect() {
      return {
        async newContext({ storageState }) {
          const page = { storage: new Map(storageState?.origins[0]?.localStorage.map(({ name, value }) => [name, value])) };
          const context = {
            async newPage() { return page; },
            async close() {
              this.closed = true;
              if (contextCloseError) throw contextCloseError;
            },
            closed: false,
          };
          contexts.push(context);
          return context;
        },
        async close() { if (connectionCloseError) throw connectionCloseError; },
      };
    },
  };
  async function waitForRelease() {
    for await (const sample of watchAdmissionSamples(root)) {
      if (sample.activeCount === 0) return;
    }
    assert.fail('the fixture broker ended before releasing capacity');
  }
  return { options, started, completed, contexts, broker, waitForRelease, signalSource,
    sessionEnded: sessionEnded.promise, exitWorker: () => endWorker() };
}

const accountState = account => ({
  cookies: [],
  origins: [{ origin: 'http://127.0.0.1:3080', localStorage: [{ name: 'account', value: account }] }],
});

test('one managed admission serves adjacent fresh Account contexts and retires before a later phase',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
  const { options, started, completed, contexts, broker, waitForRelease } = await fixture(t);
  function open(account) {
    return { storageState: accountState(account), async run(page) {
      assert.equal(broker.status().activeCount, 1);
      assert.equal(page.storage.get('account'), account);
      assert.equal(page.storage.has('scratch'), false);
      page.storage.set('scratch', account);
      return account;
    } };
  }
  const unsigned = { run(page) {
    assert.equal(page.storage.size, 0, 'signup starts in an empty context');
    page.storage.set('account', 'disposable-signup');
    return 'unsigned';
  } };
  assert.deepEqual(await runRetainedReviewBrowserPhase([open('owner'), open('viewer'), unsigned, open('owner')], options),
    ['owner', 'viewer', 'unsigned', 'owner']);
  assert.ok(contexts.every(context => context.closed), 'each step closes its fresh context');
  assert.equal(completed.length, 1, 'one admitted worker runs the consecutive steps');
  await waitForRelease();
  assert.deepEqual(await runRetainedReviewBrowserPhase([open('owner')], options), ['owner']);
  await waitForRelease();
  assert.equal(started.length, 2, 'a later phase acquires its own browser');
});

for (const termination of ['worker exit', 'controller cancellation']) {
  test(`retained browser phase drains an in-flight side effect after ${termination} releases capacity`,
    { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const { options, started, exitWorker, signalSource, sessionEnded, waitForRelease } = await fixture(t);
    const first = Promise.withResolvers();
    const startup = Promise.withResolvers();
    let daemon;
    let cleaningUp = false;
    let stopped = false;
    let next = false;
    const result = runRetainedReviewBrowserPhase([
      { async run() {
        first.resolve();
        await startup.promise;
        daemon = { stop() { stopped = true; } };
      } },
      { run() { next = true; } },
    ], options).finally(() => {
      cleaningUp = true;
      daemon?.stop();
    });
    const rejected = assert.rejects(result, termination === 'worker exit'
      ? { code: 'qa-browser-worker-exited' } : { name: 'AbortError' });
    await first.promise;
    if (termination === 'worker exit') exitWorker();
    else signalSource.emit('SIGTERM');
    try {
      await sessionEnded;
      await waitForRelease();
      await new Promise(setImmediate);
      assert.equal(cleaningUp, false, 'journey cleanup still owns the pending daemon start');
    } finally {
      startup.resolve();
      await rejected;
    }
    assert.equal(stopped, true, 'journey cleanup stops the daemon published by the active step');
    assert.equal(next, false);
    assert.equal(started.length, 1);
  });
}

test('retained browser phase reports cleanup failures beside a successful result',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
  const contextCloseError = new Error('fixture context close failed');
  const connectionCloseError = new Error('fixture CDP close failed');
  const { options, waitForRelease } = await fixture(t, { contextCloseError, connectionCloseError, workerExitCode: 23 });
  const reported = [];
  const result = await runRetainedReviewBrowserPhase([
    { run() { return 'review added'; } },
  ], { ...options, reportCleanupError: error => reported.push(error) });
  assert.deepEqual(result, ['review added']);
  assert.equal(reported.length, 3);
  assert.equal(reported[0], contextCloseError);
  assert.equal(reported[1], connectionCloseError);
  assert.match(reported[2].message, /remote QA browser worker failed \(23\)/);
  await waitForRelease();
});

test('retained browser phase preserves a step failure and closes its context and admission',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
  const { options, contexts, completed, waitForRelease } = await fixture(t);
  const failure = new Error('Review step failed');
  const result = runRetainedReviewBrowserPhase([
    { run() { throw failure; } },
    { run() { assert.fail('a failed phase must not advance'); } },
  ], options);
  await assert.rejects(result, error => error === failure);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].closed, true);
  assert.equal(completed.length, 1);
  await waitForRelease();
});
