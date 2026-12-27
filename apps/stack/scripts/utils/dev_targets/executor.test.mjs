// @happier-test-preparation source
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { runCaptureResult } from '../proc/proc.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { resolveMutagenSessionName } from './mutagen_project.mjs';
import { resolveDevTargetMutagenRuntime } from './mutagen_runtime.mjs';
import { readyDevTargetSyncResult as readyListResult } from '../../testkit/core/dev_target_sync.mjs';

import {
  DevTargetSourceNotReadyError, inspectDevTargetStorage, inspectDevTargetSync, prepareDevTargetSourceCommand,
  runDevTargetDependencyBootstrap, runDevTargetCommand, syncDevTarget,
} from './executor.mjs';

const sourceDir = '/home/dev/source';
const target = {
  name: 'linux',
  platform: 'posix',
  ssh: 'linux-ssh',
  repoDir: '/home/dev/happier',
  cliHomeDir: '/home/dev/.happier/linux',
};

test('worker storage status reports live disk space without a timer record', async () => {
  const disk = {
    admitted: true, reason: 'ready', commandClass: 'runtime-build',
    filesystems: [{ availableBytes: 200_000_000_000, totalBytes: 1_000_000_000_000 }],
  };
  const status = await inspectDevTargetStorage({ target }, {
    runCaptureResult: async ({ args }) => ({
      ok: true,
      out: JSON.stringify(args.at(-1).includes('worker_disk_budget.mjs')
        ? disk
        : { disk: { state: 'observed', ...disk }, maintenance: { state: 'stale' } }),
    }),
  });
  assert.deepEqual(status, { state: 'observed', disk: { state: 'observed', ...disk } });
});

test('a placed reload runs its admitted tooling', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-placed-reload-' });
  const toolingRepoDir = '/home/dev/committed-stack-tooling';
  const entry = './apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs';
  let command;
  const result = await runDevTargetCommand({
    target, toolingRepoDir, stackBaseDir: fixture.root, syncAlreadyVerified: true, controlStdin: true,
    commandArgs: ['node', '--conditions=happier-source',
      '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs', entry, '--worker', '{}'],
  }, {
    spawnProcess: input => {
      command = input.args.at(-1);
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  });
  assert.equal(result.code, 0);
  assert.ok(command.includes(toolingRepoDir));
  assert.ok(command.includes(entry));
});

test('explicit sync rescans scan-only problems through the existing flush before admission', async () => {
  const initial = readyListResult();
  const sessions = JSON.parse(initial.out);
  sessions[0].successfulCycles = 0;
  sessions[0].status = 'waiting-for-rescan';
  sessions[0].alpha.scanned = false;
  sessions[0].beta.scanned = false;
  sessions[0].alpha.scanProblems = [{ path: 'apps/ui/sources/text/translations/es.ts', error: 'hashed size mismatch: 847308 != 28672' }];
  initial.out = JSON.stringify(sessions);
  let flushed = false;
  const result = await syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, {
    runCaptureResult: async ({ args }) => {
      if (args.includes('flush')) { flushed = true; return { ok: true, exitCode: 0, out: '', err: '' }; }
      return flushed ? readyListResult() : initial;
    },
  });
  assert.equal(flushed, true);
  assert.equal(result.state, 'ready');
});

test('explicit sync rescans stale scan errors and still refuses persistent errors on Windows', async t => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', originalPlatformDescriptor));
  const initial = readyListResult();
  const sessions = JSON.parse(initial.out);
  sessions[0].alpha.scanProblems = [{ path: 'source/removed-link', error: 'invalid symbolic link: target is absolute' }];
  initial.out = JSON.stringify(sessions);
  for (const persistent of [false, true]) {
    let flushes = 0;
    const sync = () => syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, {
      runCaptureResult: async ({ args }) => {
        if (args.includes('flush')) {
          flushes += 1;
          return { ok: true, exitCode: 0, out: '', err: '' };
        }
        return persistent || flushes === 0 ? initial : readyListResult();
      },
    });
    if (persistent) await assert.rejects(sync, /source\/removed-link.*invalid symbolic link/);
    else assert.equal((await sync()).state, 'ready');
    assert.equal(flushes, persistent ? 2 : 1, 'one causal flush and at most one fresh rescan');
  }
});

test('explicit sync recovers a staged relocation collision through the existing flush', async () => {
  const initial = readyListResult();
  const sessions = JSON.parse(initial.out);
  sessions[0].beta.transitionProblems = [{ path: 'apps/website/src/i18n/generated/slices/en.json',
    error: 'unable to relocate staged file: file exists' }];
  initial.out = JSON.stringify(sessions);
  let flushed = false;
  const result = await syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, {
    runCaptureResult: async ({ args }) => {
      if (args.includes('flush')) { flushed = true; return { ok: true, exitCode: 0, out: '', err: '' }; }
      return flushed ? readyListResult() : initial;
    },
  });
  assert.equal(flushed, true);
  assert.equal(result.state, 'ready');
});

function transitionProblemListResult() {
  return {
    ok: true,
    exitCode: 0,
    out: JSON.stringify([{
      name: 'happier-linux', paused: false, status: 'watching', successfulCycles: 7,
      alpha: {
        connected: true,
        scanned: true,
        transitionProblems: [{ path: 'src/index.ts', error: 'apply failed' }],
        excludedTransitionProblems: 0,
      },
      beta: { connected: true, scanned: true },
    }]),
    err: '',
  };
}

test('dependency bootstrap delegates to the cancellable remote command owner', async () => {
  const calls = [];
  const controller = new AbortController();
  const result = await runDevTargetDependencyBootstrap({
    target,
    stackBaseDir: '/tmp/stack',
    syncAlreadyVerified: true,
    defaultBuildMode: 'qa-runtime',
    signal: controller.signal,
    env: { TEST_ENV: 'project' },
  }, {
    runCommand: async (options) => {
      calls.push(options);
      return { code: 0, signal: null };
    },
  });

  assert.deepEqual(result, { code: 0, signal: null });
  const { onLine, ...invocation } = calls[0];
  assert.deepEqual(invocation, {
    target,
    stackBaseDir: '/tmp/stack',
    commandArgs: [
      'node',
      './apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs',
      '--execution-placement=remote',
      '--validation-kind=runtime',
      '--component-relative-dir=.',
      '--default-build-mode=qa-runtime',
    ],
    environment: {
      HAPPIER_STACK_PM_CACHE_BASE_DIR: '/home/dev/.happier/linux/cache',
    },
    signal: controller.signal,
    syncAlreadyVerified: true,
    env: { TEST_ENV: 'project' },
  });
});

test('remote exec flushes the live replica after health inspection and before SSH launch', async () => {
  const calls = [];
  const result = await runDevTargetCommand(
    {
      target,
      stackBaseDir: '/tmp/stack',
      commandArgs: ['cat', 'package.json'],
      env: { PATH: '/test/bin' },
    },
    {
      runCaptureResult: async ({ command, args }) => {
        calls.push([command, ...args]);
        if (args.includes('list')) return readyListResult();
        return { ok: true, exitCode: 0, out: '', err: '' };
      },
      spawnProcess: ({ command, args }) => {
        calls.push([command, ...args]);
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
    },
  );

  assert.equal(result.code, 0);
  assert.equal(calls.filter((call) => call.includes('flush')).length, 1);
  assert.match(calls[0][0], /hstack-dev-target-control$/);
  assert.ok(calls[0].includes('list'));
  const flushIndex = calls.findIndex((call) => call.includes('flush'));
  const sshIndex = calls.findIndex((call) => call[0] === 'ssh');
  assert.ok(flushIndex > 0 && flushIndex < sshIndex);
  assert.match(calls[flushIndex][0], /hstack-dev-target-control$/);
  assert.deepEqual(calls[flushIndex].slice(1, 4), [
    '--sync-flush',
    'happier-linux',
    '--',
  ]);
  const sshCall = calls.find((call) => call[0] === 'ssh');
  assert.ok(sshCall);
  assert.ok(sshCall.includes('BatchMode=yes'));
  assert.ok(sshCall.includes('ConnectTimeout=10'));
});

test('a POSIX explicit flush leaves post-flush admission to the native owner', async () => {
  const calls = [];
  await runDevTargetCommand(
    {
      target,
      stackBaseDir: '/tmp/stack',
      commandArgs: ['yarn', 'typecheck'],
      flush: true,
      env: {},
    },
    {
      runCaptureResult: async ({ command, args }) => {
        calls.push([command, ...args]);
        if (args.includes('list')) return readyListResult();
        return { ok: true, exitCode: 0, out: '', err: '' };
      },
      spawnProcess: ({ command, args }) => {
        calls.push([command, ...args]);
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
      runDependencyBootstrap: async () => ({ code: 0, signal: null }),
    },
  );

  assert.match(calls[0][0], /hstack-dev-target-control$/);
  assert.ok(calls[0].includes('list'));
  assert.match(calls[1][0], /hstack-dev-target-control$/);
  assert.ok(calls[1].includes('flush'));
  assert.equal(calls[2][0], 'ssh');
  assert.equal(calls.filter((call) => call.includes('list')).length, 1);
});

test('the Windows adapter inspects fresh post-flush state and blocks a transition problem', async (t) => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
  t.after(() => {
    if (originalPlatformDescriptor) Object.defineProperty(process, 'platform', originalPlatformDescriptor);
  });
  let sshLaunched = false;
  let listCalls = 0;
  await assert.rejects(
    () => runDevTargetCommand(
      { target, stackBaseDir: '/tmp/stack', commandArgs: ['cat', 'package.json'], env: {} },
      {
        runCaptureResult: async ({ args }) => {
          if (args.includes('list')) {
            listCalls += 1;
            return listCalls === 1 ? readyListResult() : transitionProblemListResult();
          }
          return { ok: true, exitCode: 0, out: '', err: '' };
        },
        spawnProcess: () => {
          sshLaunched = true;
          return { completion: Promise.resolve({ code: 0, signal: null }) };
        },
      },
    ),
    /transition|synchronization is unhealthy/i,
  );
  assert.equal(sshLaunched, false, 'no SSH dispatch after a problem-bearing post-flush inspection');
  assert.equal(listCalls, 3, 'the Windows adapter re-evaluates after its one fresh rescan');
  for (const problemFamily of ['transitionProblems', 'scanProblems']) {
    for (const persistent of [false, true]) {
      let flushes = 0;
      let launched = false;
      const dispatch = () => runDevTargetCommand(
        { target, stackBaseDir: '/tmp/stack', commandArgs: ['cat', 'package.json'], env: {} },
        {
          runCaptureResult: async ({ args }) => {
            if (args.includes('flush')) flushes += 1;
            if (args.includes('list')) {
              const result = readyListResult();
              if (flushes === 1 || (persistent && flushes > 0)) {
                const sessions = JSON.parse(result.out);
                sessions[0].beta[problemFamily] = [{ path: 'source', error: problemFamily === 'scanProblems'
                  ? 'hashed size mismatch: 1 != 2' : 'unable to validate existing file: modification detected' }];
                result.out = JSON.stringify(sessions);
              }
              return result;
            }
            return { ok: true, exitCode: 0, out: '', err: '' };
          },
          spawnProcess: () => {
            launched = true;
            return { completion: Promise.resolve({ code: 0, signal: null }) };
          },
        },
      );
      if (persistent) await assert.rejects(dispatch, /synchronization is unhealthy/);
      else await dispatch();
      assert.equal(flushes, 2, 'the native-less adapter allows only one fresh retry');
      assert.equal(launched, !persistent, 'dispatch requires clean final evidence');
    }
  }
});

test('independent remote commands launch concurrently without an executor queue', async () => {
  const releases = [];
  let launches = 0;
  const deps = {
    runCaptureResult: async () => readyListResult(),
    spawnProcess: () => {
      launches += 1;
      let release;
      const completion = new Promise((resolve) => {
        release = () => resolve({ code: 0, signal: null });
      });
      releases.push(release);
      return { completion };
    },
  };

  const first = runDevTargetCommand({
    target, stackBaseDir: '/tmp/stack', commandArgs: ['test-a'], env: {},
  }, deps);
  const second = runDevTargetCommand({
    target, stackBaseDir: '/tmp/stack', commandArgs: ['test-b'], env: {},
  }, deps);

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(launches, 2, 'the second command must launch while the first command is still running');
  releases.forEach((release) => release());
  await Promise.all([first, second]);
});

test('sync status and explicit sync use the target session in the stack Mutagen daemon', async () => {
  const calls = [];
  const deps = {
    runCaptureResult: async ({ command, args, env }) => {
      calls.push({ command, args, env });
      if (args.includes('list')) return readyListResult();
      return { ok: true, exitCode: 0, out: '', err: '' };
    },
  };
  const inspected = await inspectDevTargetSync({
    target, stackBaseDir: '/tmp/stack', env: { PATH: '/test/bin' },
  }, deps);
  assert.equal(inspected.state, 'ready');

  const synced = await syncDevTarget({
    target, stackBaseDir: '/tmp/stack', env: { PATH: '/test/bin' },
  }, deps);
  assert.equal(synced.state, 'ready');
  const flushCall = calls.find((call) => call.args.includes('flush'));
  assert.ok(flushCall);
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: '/tmp/stack', env: { PATH: '/test/bin' } });
  assert.ok(calls.every((call) => call.env.MUTAGEN_DATA_DIRECTORY === runtime.dataDir));
});

test('explicit repository sync lists and flushes the same scoped session', async () => {
  const sessionName = resolveMutagenSessionName(target.name, sourceDir);
  const flushed = [];
  const result = await syncDevTarget({
    target,
    stackName: 'lane-stack',
    stackBaseDir: '/tmp/stack',
    sourceDir,
    env: { HAPPIER_STACK_SYNC_SOURCE_DIR: sourceDir + '-other' },
  }, {
    runCaptureResult: async ({ args }) => {
      const [, operation, selectedSession] = args.slice(args.indexOf('sync'));
      if (operation === 'list') {
        assert.equal(selectedSession, sessionName);
        return readyListResult(sessionName);
      }
      assert.equal(operation, 'flush');
      flushed.push(selectedSession);
      return { ok: true, exitCode: 0, out: '', err: '' };
    },
  });
  assert.equal(result.sessionName, sessionName);
  assert.deepEqual(flushed, [sessionName]);
});

test('missing scoped synchronization names the Stack and source in its recovery command', async () => {
  const sessionName = resolveMutagenSessionName(target.name, sourceDir);
  await assert.rejects(prepareDevTargetSourceCommand({
    target,
    stackBaseDir: '/tmp/producer-stack',
    env: { HAPPIER_STACK_STACK: 'invoking-stack', HAPPIER_STACK_SYNC_SOURCE_DIR: sourceDir },
  }, {
    runCaptureResult: async ({ args }) => {
      assert.equal(args[args.indexOf('sync') + 1], 'list');
      assert.ok(args.includes(sessionName));
      return {
        ok: false,
        exitCode: 1,
        err: `Error: unable to locate requested sessions: specification "${sessionName}" did not match any sessions`,
      };
    },
  }), error => {
    assert.ok(error instanceof DevTargetSourceNotReadyError);
    assert.ok(error.message.includes(`${sessionName} synchronization is missing`));
    assert.ok(error.message.includes(`hstack dev-targets sync-service start --detached --stack='invoking-stack' --repo='${sourceDir}'`));
    return true;
  });
});

test('sync inspection reports a missing named session as missing rather than unavailable', async () => {
  const inspected = await inspectDevTargetSync({
    target,
    stackBaseDir: '/tmp/stack',
    env: {},
  }, {
    runCaptureResult: async () => ({
      ok: false,
      exitCode: 1,
      out: '',
      err: 'Error: unable to locate requested sessions: specification "happier-linux" did not match any sessions',
    }),
  });

  assert.deepEqual(inspected, {
    state: 'missing',
    sessionName: 'happier-linux',
  });
});

test('sync inspection accepts a bounded timeout for automatic health probes', async () => {
  let receivedTimeoutMs = null;
  const result = await inspectDevTargetSync({
    target,
    stackBaseDir: '/tmp/stack',
    env: {},
    timeoutMs: 5_000,
  }, {
    runCaptureResult: async ({ timeoutMs }) => {
      receivedTimeoutMs = timeoutMs;
      return readyListResult();
    },
  });
  assert.equal(result.state, 'ready');
  assert.equal(receivedTimeoutMs, 5_000);
});

test('explicit sync applies its bounded timeout to both status and flush operations', async () => {
  const timeouts = [];
  await syncDevTarget({
    target,
    stackBaseDir: '/tmp/stack',
    env: {},
    timeoutMs: 120_000,
  }, {
    runCaptureResult: async ({ args, timeoutMs }) => {
      timeouts.push({ operation: args.includes('list') ? 'list' : 'flush', timeoutMs });
      return args.includes('list')
        ? readyListResult()
        : { ok: true, exitCode: 0, out: '', err: '' };
    },
  });
  assert.deepEqual(timeouts, [
    { operation: 'list', timeoutMs: 120_000 },
    { operation: 'flush', timeoutMs: 120_000 },
  ]);
});

test('explicit sync waits through an active first synchronization while ordinary exec stays closed', async () => {
  const calls = [];
  const synchronizingResult = {
    ok: true,
    exitCode: 0,
    out: JSON.stringify([{
      name: 'happier-linux', paused: false, status: 'scanning', successfulCycles: 0,
      alpha: { connected: true, scanned: false },
      beta: { connected: true, scanned: false },
    }]),
    err: '',
  };
  let listCalls = 0;
  const deps = {
    runCaptureResult: async ({ args }) => {
      calls.push(args);
      if (!args.includes('list')) return { ok: true, exitCode: 0, out: '', err: '' };
      listCalls += 1;
      return listCalls === 1 ? synchronizingResult : readyListResult();
    },
  };

  await syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, deps);
  assert.equal(calls.some((args) => args.includes('flush')), true);
  await assert.rejects(
    () => runDevTargetCommand(
      { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} },
      {
        runCaptureResult: async () => synchronizingResult,
        spawnProcess: () => { throw new Error('must not launch'); },
      },
    ),
    /synchronizing/i,
  );
});

test('explicit exec admits a no-watch first cycle only through its mandatory flush', async () => {
  const unseeded = { ...readyListResult(), out: JSON.stringify([{
    name: 'happier-linux', paused: false, status: 'watching',
    alpha: { connected: true, scanned: false, watch: { mode: 'no-watch' } },
    beta: { connected: true, scanned: false, watch: { mode: 'no-watch' } },
  }]) };
  let flushed = false;
  const deps = {
    runCaptureResult: async ({ args }) => {
      if (args.includes('list')) return unseeded;
      flushed = true;
      return { ok: true, exitCode: 0, out: '', err: '' };
    },
    spawnProcess: () => {
      assert.equal(flushed, true, 'payload must follow the causal flush');
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  };
  const options = { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} };
  assert.equal((await runDevTargetCommand(options, deps)).code, 0);
  flushed = false;
  await assert.rejects(runDevTargetCommand({ ...options, flush: false }, deps), /needs-flush/);
  assert.equal(flushed, false);
});

test('remote exec refuses paused, unhealthy, and missing synchronization sessions', async () => {
  for (const [state, session] of [
    ['paused', { name: 'happier-linux', paused: true, status: 0 }],
    ['unhealthy', { name: 'happier-linux', paused: false, status: 5, lastError: 'broken' }],
    ['missing', null],
  ]) {
    await assert.rejects(
      () => runDevTargetCommand(
        { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} },
        {
          runCaptureResult: async () => ({
            ok: true, exitCode: 0, out: JSON.stringify(session ? [session] : []), err: '',
          }),
          spawnProcess: () => {
            throw new Error('SSH must not launch');
          },
        },
      ),
      new RegExp(state, 'i'),
    );
  }

  await assert.rejects(
    () => runDevTargetCommand(
      { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} },
      {
        runCaptureResult: async () => ({
          ok: false, exitCode: 1, out: '', err: 'daemon unavailable',
        }),
      },
    ),
    /unavailable: daemon unavailable/i,
  );
});

for (const signal of ['SIGINT', 'SIGHUP']) {
test(`remote exec ${signal} awaits cancellation without a subordinate deadline before stopping SSH and removes signal listeners`, async () => {
  const signalSource = new EventEmitter();
  let releaseCompletion;
  let stopped = null;
  const calls = [];
  const child = {
    completion: new Promise((resolve) => {
      releaseCompletion = resolve;
    }),
  };
  const execution = runDevTargetCommand(
    { target, stackBaseDir: '/tmp/stack', commandArgs: ['long-test'], env: {} },
    {
      runCaptureResult: async ({ command, args, timeoutMs }) => {
        calls.push([command, ...args]);
        if (args.includes('list')) return readyListResult();
        // Process/transport boundary: a healthy cancellation may outlast any
        // imposed local deadline; the containing execution still owns it.
        if (command === 'ssh' && Number.isFinite(timeoutMs)) {
          return { ok: false, exitCode: null, out: '', err: 'local cancellation deadline expired' };
        }
        return { ok: true, exitCode: 0, out: '', err: '' };
      },
      spawnProcess: () => child,
      signalSource,
      createExecutionId: () => '018f0f52-5fe8-7a9f-8ef5-f81f20572791',
      stopProcess: async (ownedChild, signal) => {
        calls.push(['stop-local-ssh']);
        stopped = { ownedChild, signal };
        releaseCompletion({ code: null, signal });
      },
    },
  );

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(signalSource.listenerCount(signal), 1, 'cancellation must be owned before a signal arrives');
  signalSource.emit(signal);
  assert.equal(signalSource.listenerCount(signal), 1, 'repeated interrupts stay owned during cleanup');
  signalSource.emit(signal);
  const result = await execution;
  assert.deepEqual(stopped, { ownedChild: child, signal });
  assert.match(calls[0][0], /hstack-dev-target-control$/);
  assert.ok(calls[0].includes('list'));
  assert.match(calls[1][0], /hstack-dev-target-control$/);
  assert.ok(calls[1].includes('flush'));
  assert.deepEqual(calls.slice(2).map((call) => call[0]), ['ssh', 'stop-local-ssh']);
  assert.match(calls[2].at(-1), /018f0f52-5fe8-7a9f-8ef5-f81f20572791/);
  assert.equal(result.signal, signal);
  assert.equal(signalSource.listenerCount('SIGINT'), 0);
  assert.equal(signalSource.listenerCount('SIGTERM'), 0);
  assert.equal(signalSource.listenerCount('SIGHUP'), 0);
});
}

test('JavaScript cancellation acknowledges remote custody after a repeated controller signal', { skip: process.platform === 'win32' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-cancel-events-' });
  // SSH is the OS transport boundary; its cancellation reply comes from the
  // real custody producer rather than a handwritten event fixture.
  writeFakeBin({ root, name: 'ssh', content: `#!/bin/sh
# A controller wrapper can relay another signal while this SSH is waiting.
kill -TERM "$PPID"
exec /bin/bash "$CUSTODY_SOURCE" run "$CUSTODY_RECORD" js-cancel-events /bin/bash -c 'sleep 300 & exit 0'
` });
  const script = `
    import { runDevTargetCommand } from ${JSON.stringify(new URL('./executor.mjs', import.meta.url).href)};
    let complete;
    const child = { completion: new Promise(resolve => { complete = resolve; }) };
    await runDevTargetCommand({
      target: ${JSON.stringify(target)}, stackBaseDir: ${JSON.stringify(root)},
      commandArgs: ['long-test'], syncAlreadyVerified: true, env: process.env,
    }, {
      spawnProcess: () => { setImmediate(() => process.emit('SIGTERM')); return child; },
      stopProcess: async () => { complete({ code: null, signal: 'SIGTERM' }); },
    });
  `;
  const result = await runCaptureResult(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, TMPDIR: root,
      CUSTODY_SOURCE: new URL('./remote_execution_custody.sh', import.meta.url).pathname,
      CUSTODY_RECORD: join(root, 'remote-exec/js-cancel-events.pid') },
  });
  assert.equal(result.exitCode, 0, result.err);
  assert.equal(result.out, '', 'cancellation diagnostics must not enter payload stdout');
  const eventPrefix = '[hstack-exec] custody_signal ';
  const events = result.err.split('\n').filter(line => line.includes(eventPrefix))
    .map(line => JSON.parse(line.slice(line.indexOf(eventPrefix) + eventPrefix.length)));
  assert.ok(events.some(event => event.signal === 'TERM' && event.syscall_result === 0), result.err);
  for (const event of events) {
    assert.equal(event.execution_id, 'js-cancel-events');
    assert.equal(event.initiating_execution_id, 'js-cancel-events');
    // The producer can also report escalation and unsuccessful attempts on retiring targets.
    assert.ok(['TERM', 'KILL'].includes(event.signal));
  }
});

test('remote cancellation failure still stops local SSH and reports unconfirmed cleanup', async () => {
  const signalSource = new EventEmitter();
  let releaseCompletion;
  let stopped = false;
  const child = {
    completion: new Promise((resolve) => {
      releaseCompletion = resolve;
    }),
  };
  const execution = runDevTargetCommand(
    { target, stackBaseDir: '/tmp/stack', commandArgs: ['long-test'], env: {} },
    {
      runCaptureResult: async ({ args }) => {
        if (args.includes('list')) return readyListResult();
        if (args.includes('flush')) return { ok: true, exitCode: 0, out: '', err: '' };
        return { ok: false, exitCode: 255, out: '', err: 'connection lost' };
      },
      spawnProcess: () => child,
      signalSource,
      createExecutionId: () => '018f0f52-5fe8-7a9f-8ef5-f81f20572791',
      stopProcess: async (_ownedChild, signal) => {
        stopped = true;
        releaseCompletion({ code: null, signal });
      },
    },
  );

  await new Promise((resolve) => setImmediate(resolve));
  signalSource.emit('SIGTERM');
  await assert.rejects(execution, /remote cancellation was not confirmed: connection lost/i);
  assert.equal(stopped, true);
});

test('remote exec passes explicit TTY ownership to the process launcher', async () => {
  let launchedWithTty = null;
  await runDevTargetCommand(
    { target, stackBaseDir: '/tmp/stack', commandArgs: ['interactive'], tty: true, env: {} },
    {
      runCaptureResult: async () => readyListResult(),
      spawnProcess: ({ tty }) => {
        launchedWithTty = tty;
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
    },
  );
  assert.equal(launchedWithTty, true);
});
