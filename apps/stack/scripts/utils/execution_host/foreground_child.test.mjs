import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

import { releaseChildFromLauncher, runForegroundChild, spawnChildWithLauncherLifeline } from './foreground_child.mjs';

test('foreground child forwarding keeps the wrapper alive until delegated cleanup closes', async () => {
  let signalHandler;
  let closeChild;
  const kills = [];
  const child = {
    once(event, listener) {
      if (event === 'close') closeChild = listener;
      return this;
    },
    kill(signal) {
      kills.push(signal);
    },
  };

  const running = runForegroundChild({
    command: '/usr/bin/node',
    args: ['child.mjs'],
    options: { stdio: 'inherit' },
    boundary: {
      spawn() { return child; },
      onSignal(handler) {
        signalHandler = handler;
        return () => {};
      },
    },
  });

  signalHandler('SIGINT');
  assert.deepEqual(kills, ['SIGINT']);

  let settled = false;
  void running.then(() => { settled = true; });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.equal(settled, false, 'the wrapper must wait for descendant cleanup instead of exiting on the signal');

  closeChild(255, null);
  assert.deepEqual(await running, { exitCode: null, signal: 'SIGINT' });
});


test('an interruption from a shared terminal reaches the child once', async () => {
  const interrupt = async (detached, signal) => {
    let onSignal;
    let close;
    const kills = [];
    const running = runForegroundChild({ command: 'node', args: [], options: { stdio: 'inherit', detached }, boundary: {
      spawn: () => ({ once(event, listener) { if (event === 'close') close = listener; }, kill: value => { kills.push(value); } }),
      onSignal(handler) { onSignal = handler; return () => {}; },
      sharesTerminal: () => true,
    } });
    onSignal(signal);
    close(0, null);
    assert.deepEqual(await running, { exitCode: null, signal });
    return kills;
  };
  assert.deepEqual(await interrupt(false, 'SIGINT'), []);
  assert.deepEqual(await interrupt(true, 'SIGINT'), ['SIGINT']);
  assert.deepEqual(await interrupt(false, 'SIGTERM'), ['SIGTERM']);
});

test('SIGINT reaches the CLI group only for a detached terminal wrapper that shares it', async () => {
  const cases = [
    { terminal: true, forwardToGroup: true, target: 'group' },
    { terminal: false, forwardToGroup: true, target: 'pid' },
    { terminal: true, forwardToGroup: false, target: 'pid' },
  ];
  for (const { terminal, forwardToGroup, target } of cases) {
    const deliveries = [];
    const child = Object.assign(new EventEmitter(), { kill: signal => deliveries.push(['pid', signal]) });
    let deliverSignal;
    const running = runForegroundChild({
      command: process.execPath,
      args: [],
      options: { stdio: 'inherit', detached: true },
      forwardTerminalInterruptToDetachedGroup: forwardToGroup,
      boundary: {
        spawn: () => child,
        sharesTerminal: () => terminal,
        interruptDetachedGroup: () => deliveries.push(['group', 'SIGINT']),
        onSignal(handler) {
          deliverSignal = handler;
          return () => {};
        },
      },
    });
    deliverSignal('SIGINT');
    child.emit('close', 0, null);
    assert.deepEqual(await running, { exitCode: null, signal: 'SIGINT' });
    assert.deepEqual(deliveries, [[target, 'SIGINT']], `terminal=${terminal}, forwardToGroup=${forwardToGroup}`);
  }
});

test('the public Stack launcher forwards interruption and waits for external-command cleanup', { skip: process.platform === 'win32' ? 'POSIX SIGINT cleanup contract' : false }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-foreground-signal-' });
  const bin = fixture.path('bin');
  const pidFile = fixture.path('pid');
  const cleanup = fixture.path('cleanup');
  await mkdir(bin, { recursive: true });
  const executable = join(bin, 'xcrun');
  // xcrun is an external OS boundary. It models cleanup that must finish after
  // SIGINT, while the real public Stack launcher remains in the path.
  await writeFile(executable, '#!/usr/bin/env node\n' + `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on('SIGINT', () => { fs.writeFileSync(${JSON.stringify(cleanup)}, 'done'); process.exit(255); });
console.log('FIXTURE_READY');
// Finite external work also lets a broken launcher reach an assertion.
setTimeout(() => process.exit(0), 5000);
`);
  await chmod(executable, 0o755);
  const child = spawn(process.execPath, [new URL('../../../bin/hstack.mjs', import.meta.url).pathname, 'mobile:devices'], {
    detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_STACK_CLI_ROOT_DISABLE: '1', HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES: '0', HAPPIER_STACK_UPDATE_CHECK: '0', HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1' },
  });
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
  try {
    let output = '';
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => { output += chunk; if (output.includes('FIXTURE_READY')) resolve(); });
      closed.then(() => { if (!output.includes('FIXTURE_READY')) reject(new Error('external fixture did not start')); });
    });
    child.kill('SIGINT');
    const result = await closed;
    assert.equal(result.signal, 'SIGINT', 'interruption must survive a transport reporting its own exit code');
    assert.equal(existsSync(cleanup), true, 'host interruption must reach the command and await its cleanup');
  } finally {
    child.kill('SIGKILL');
    if (existsSync(pidFile)) {
      const pid = Number(await readFile(pidFile, 'utf8'));
      try { process.kill(pid, 'SIGTERM'); } catch { /* already exited */ }
    }
    await closed;
  }
});

test('a terminal interrupt forwarded by hstack reaches the foreground tool once', { skip: process.platform !== 'linux', timeout: 20_000 }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-tools-foreground-' });
  const home = fixture.path('home');
  await mkdir(home);
  const preload = fixture.path('tool.mjs');
  // Substitute only the tool process, which otherwise needs a PR and a sandbox.
  await writeFile(preload, `
    if (process.argv[1]?.endsWith('/scripts/review_pr.mjs')) {
      let interrupts = 0;
      process.on('SIGINT', () => {
        if (++interrupts === 1) setTimeout(() => {
          console.log('TOOL_INTERRUPTS=' + interrupts);
          process.exit(0);
        }, 100);
      });
      console.log('TOOL_READY=' + process.pid);
      await new Promise(resolve => setTimeout(resolve, 3000));
      console.log('TOOL_INTERRUPTS=0');
      process.exit(0);
    }
  `);
  const driver = String.raw`
import errno, os, pty, re, select, signal, sys, time

launcher, terminal = pty.fork()
if launcher == 0:
    os.execv(sys.argv[1], sys.argv[1:])

output = b''
tool = None
interrupted = False
try:
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        ready, _, _ = select.select([terminal], [], [], deadline - time.monotonic())
        if not ready:
            break
        try:
            data = os.read(terminal, 4096)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not data:
            break
        output += data
        if not interrupted and (match := re.search(rb'TOOL_READY=(\d+)\r?\n', output)):
            tool = int(match[1])
            # Write Ctrl+C to the controlling PTY. The outer launcher gets the
            # group signal and its real dispatcher must reach the detached tool.
            os.write(terminal, b'\x03')
            interrupted = True
    if not interrupted or b'TOOL_INTERRUPTS=1' not in output:
        raise AssertionError(output.decode(errors='replace'))
finally:
    if tool is not None:
        try: os.kill(tool, signal.SIGKILL)
        except ProcessLookupError: pass
    try: os.kill(launcher, signal.SIGKILL)
    except ProcessLookupError: pass
    os.waitpid(launcher, 0)
    os.close(terminal)
`;
  const child = spawn('python3', ['-c', driver, process.execPath,
    new URL('../../../bin/hstack.mjs', import.meta.url).pathname, 'tools', 'review-pr'], {
    env: {
      ...process.env,
      HOME: home,
      NODE_OPTIONS: `--import=${preload}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
      HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES: '0',
      HAPPIER_STACK_UPDATE_CHECK: '0',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
});

test('a Node foreground child observes its launcher being killed as a hangup', { skip: process.platform === 'win32' ? 'SIGKILL of a POSIX launcher' : false, timeout: 20_000 }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-foreground-lifeline-' });
  const launcher = fixture.path('launcher.mjs');
  const payload = fixture.path('payload.mjs');
  // The payload stands in for a retained foreground command (a QA browser
  // holder): it runs until its owner hangs up, then reports that it saw it.
  const pidFile = fixture.path('payload.pid');
  await writeFile(payload, `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
process.on('SIGHUP', () => { process.stdout.write('HANGUP\\n'); process.exit(129); });
require('node:fs').writeFileSync(process.env.PAYLOAD_PID_FILE, String(process.pid));
process.stdout.write('PAYLOAD_READY\\n');
setInterval(() => {}, 1 << 30);
`);
  await writeFile(launcher, `
import { runForegroundChild } from ${JSON.stringify(new URL('./foreground_child.mjs', import.meta.url).href)};
await runForegroundChild({ command: process.execPath, args: [${JSON.stringify(payload)}],
  options: { stdio: 'inherit', detached: true } });
`);
  const child = spawn(process.execPath, [launcher], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PAYLOAD_PID_FILE: pidFile } });
  let payloadPid;
  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
    // Stop only the payload this test recorded, so a RED run leaves nothing behind.
    if (payloadPid) try { process.kill(payloadPid, 'SIGKILL'); } catch {}
  });
  let output = '';
  const seen = text => new Promise(resolve => {
    const check = () => { if (output.includes(text)) { child.stdout.off('data', onData); resolve(); } };
    const onData = chunk => { output += chunk; check(); };
    child.stdout.on('data', onData);
    check();
  });
  await seen('PAYLOAD_READY');
  payloadPid = Number(await readFile(pidFile, 'utf8'));
  // An agent tool that cancels with SIGKILL gives the launcher no chance to
  // forward a signal; the detached payload is in its own process group.
  process.kill(child.pid, 'SIGKILL');
  await Promise.race([seen('HANGUP'), new Promise((_, reject) => setTimeout(
    () => reject(new Error('payload outlived its killed launcher without a hangup')), 10_000).unref())]);
});

test('a Node background runner starts after a release buffered before the lifeline loads', { timeout: 15_000 }, async t => {
  const preload = `data:text/javascript,${encodeURIComponent(`
    import { once } from 'node:events';
    process.channel.ref();
    process.send('preload-ready');
    // The marker arrives over the same IPC channel while the public message
    // has no listener. It is handled separately by Node and orders the fixture.
    await once(process, 'internalMessage');
  `)}`;
  const child = spawnChildWithLauncherLifeline(process.execPath, ['--input-type=module', '-e', `
    import { once } from 'node:events';
    if (process.connected) await once(process, 'disconnect');
    console.log('RUNNER_STARTED');
  `], {
    env: { ...process.env, NODE_OPTIONS: `--import=${preload}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  const closed = once(child, 'close');
  let output = '';
  let stderr = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.once('message', message => {
    assert.equal(message, 'preload-ready');
    releaseChildFromLauncher(child);
    child.send({ cmd: 'NODE_HAPPIER_TEST_PRELOAD_RESUME' });
  });
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(output.trim(), 'RUNNER_STARTED');
});

for (const { scenario, release, remote = false } of [
  { scenario: 'stops when its starter dies before handoff', release: false },
  { scenario: 'survives handoff', release: true },
  { scenario: 'on a remote worker survives observer loss', release: false, remote: true },
]) {
  test(`a background Stack runner ${scenario}`, {
    skip: process.platform === 'win32', timeout: 15_000,
  }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-background-handoff-' });
    const runner = fixture.path('runner.mjs');
    const launcher = fixture.path('launcher.mjs');
    const pidFile = fixture.path('runner.pid');
    const logPath = fixture.path('runner.log');
    await writeFile(runner, `import fs from 'node:fs';
process.on('SIGHUP', () => { console.log('HANGUP'); process.exit(129); });
process.on('SIGUSR2', () => { console.log('ALIVE'); });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
console.log('READY');
setInterval(() => {}, 1000);
`);
    await writeFile(launcher, `
import { openSync } from 'node:fs';
import { spawnBackgroundStackRunner } from ${JSON.stringify(new URL('../../stack/background_runner.mjs', import.meta.url).href)};
const { release } = spawnBackgroundStackRunner(${JSON.stringify(runner)}, [], {
  rootDir: process.cwd(),
  env: { ...process.env, HAPPIER_DEV_TARGET_EXECUTION: ${JSON.stringify(remote ? '1' : '0')} },
  logFd: openSync(${JSON.stringify(logPath)}, 'a'),
});
${release ? 'release();' : ''}
`);
    const parent = spawn(process.execPath, [launcher], { stdio: 'ignore' });
    const exited = new Promise((resolve, reject) => {
      parent.once('error', reject);
      parent.once('exit', resolve);
    });
    let pid;
    t.after(() => {
      parent.kill('SIGKILL');
      if (pid) try { process.kill(pid, 'SIGKILL'); } catch {}
    });
    const waitFor = async (predicate, detail) => {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail(detail);
    };
    const logged = text => existsSync(logPath) && readFileSync(logPath, 'utf8').includes(text);
    await waitFor(() => logged('READY'), 'fixture runner did not start');
    pid = Number(await readFile(pidFile, 'utf8'));
    if (release) assert.equal(await exited, 0);
    else {
      parent.kill('SIGKILL');
      await exited;
    }
    if (release || remote) {
      // Prove the runner can do more work after the starter has left.
      process.kill(pid, 'SIGUSR2');
      await waitFor(() => logged('ALIVE'), 'runner did not survive release of starter custody');
    } else {
      await waitFor(() => logged('HANGUP'), 'unreleased runner survived its killed starter');
    }
  });
}
