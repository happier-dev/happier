// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { waitForProcessExit } from '../../testkit/stack_stop_sweeps_testkit.mjs';
import { resolveBorrowedExpoRuntime } from './borrowed_expo.mjs';
import { beginPendingSourceStart, readPendingSourceRestart } from './pending_source_start.mjs';
import { spawnBackgroundStackRunner } from '../../stack/background_runner.mjs';

test('the replacement runner publishes a typed terminal result when its controller dies in the selected gap',
  { timeout: 20000, skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-restart-controller-exit-' });
    const parentPath = fixture.path('controller.mjs');
    const targetPath = fixture.path('dev.mjs');
    const stackBaseDir = fixture.path('stacks', 'expo-producer');
    await writeFile(targetPath, `import {writeFile} from 'node:fs/promises';
      await writeFile(${JSON.stringify(fixture.path('imported'))}, 'unexpected import before activation');`);
    await writeFile(parentPath, `
      import { once } from 'node:events';
      import { beginPendingSourceStart } from ${JSON.stringify(new URL('./pending_source_start.mjs', import.meta.url).href)};
      import { spawnBackgroundStackRunner } from ${JSON.stringify(new URL('../../stack/background_runner.mjs', import.meta.url).href)};
      const pending = await beginPendingSourceStart({ stackBaseDir: ${JSON.stringify(stackBaseDir)}, repoDir: process.cwd() });
      const runner = spawnBackgroundStackRunner(${JSON.stringify(targetPath)}, [], { rootDir: process.cwd(),
        env: process.env, logFd: 'ignore', restart: { stackBaseDir: ${JSON.stringify(stackBaseDir)}, requestId: pending.requestId } });
      await (runner.ready ?? once(runner.child, 'spawn'));
      await pending.publishSelection(async () => {});
      process.send({ pid: runner.child.pid });
      setInterval(() => {}, 1000);
    `);
    const parent = spawn(process.execPath, [parentPath], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (parent.exitCode == null && parent.signalCode == null) parent.kill('SIGKILL'); });
    const [message] = await once(parent, 'message');
    t.after(() => { try { process.kill(message.pid, 'SIGKILL'); } catch {} });
    await assert.rejects(readFile(fixture.path('imported')), { code: 'ENOENT' });
    const query = { rootDir: process.cwd(), producerStackName: 'expo-producer',
      env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') } };
    assert.equal((await resolveBorrowedExpoRuntime(query)).status, 'restarting');
    const waiting = resolveBorrowedExpoRuntime({ ...query, waitForRestart: true, signal: t.signal });
    const exited = once(parent, 'exit');
    parent.kill('SIGKILL');
    await exited;
    await waitForProcessExit({ pid: message.pid, timeoutMs: 10000, label: 'replacement after controller exit' });
    const terminal = JSON.parse(await readFile(fixture.path('stacks', 'expo-producer', 'source-runtime', 'start.pending.json'), 'utf8'));
    assert.equal(terminal.restart?.state, 'failed');
    assert.equal(terminal.restart?.failure?.code, 'ESOURCERESTARTCONTROLLEREXITED');
    assert.equal((await waiting).failure.code, 'ESOURCERESTARTCONTROLLEREXITED');
  });

test('the same gated replacement imports its runtime after activation with the selected environment', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-activation-' });
  const targetPath = fixture.path('dev.mjs');
  const resultPath = fixture.path('selected-port');
  await writeFile(targetPath, `import {writeFile} from 'node:fs/promises';
    await writeFile(${JSON.stringify(resultPath)}, process.env.HAPPIER_STACK_SERVER_PORT);`);
  const pending = await beginPendingSourceStart({ stackBaseDir: fixture.root, repoDir: process.cwd() });
  t.after(() => pending.dispose());
  const runner = spawnBackgroundStackRunner(targetPath, [], { rootDir: process.cwd(), env: process.env,
    logFd: 'ignore', restart: { stackBaseDir: fixture.root, requestId: pending.requestId } });
  t.after(() => { if (runner.child.exitCode == null && runner.child.signalCode == null) runner.child.kill('SIGKILL'); });
  const exited = once(runner.child, 'exit');
  await runner.ready;
  await pending.publishSelection(async () => {});
  await assert.rejects(readFile(resultPath), { code: 'ENOENT' });
  await runner.activate({ ...process.env, HAPPIER_STACK_SERVER_PORT: '43123' });
  assert.equal((await exited)[0], 0);
  await runner.completeRestart();
  assert.equal(await readFile(resultPath, 'utf8'), '43123');
  assert.equal((await readPendingSourceRestart({ stackBaseDir: fixture.root })).state, 'ready');
});

test('the existing runtime owner IPC observer publishes restart failure after controller handoff',
  { timeout: 30000, skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-restart-handed-off-exit-' });
    const parentPath = fixture.path('dev-owner.mjs');
    const stackBaseDir = fixture.path('stacks', 'expo-producer');
    await writeFile(parentPath, `
      import { beginPendingSourceStart, registerSourceRestartRunner } from ${JSON.stringify(new URL('./pending_source_start.mjs', import.meta.url).href)};
      import { recordStackRuntimeStart } from ${JSON.stringify(new URL('../../utils/stack/runtime_state.mjs', import.meta.url).href)};
      import { spawnStackOwnerDeathWatchdog } from ${JSON.stringify(new URL('../../utils/stack/owner_death_watchdog.mjs', import.meta.url).href)};
      const baseDir = ${JSON.stringify(stackBaseDir)};
      const runtimeStatePath = baseDir + '/stack.runtime.json';
      const runtime = await recordStackRuntimeStart(runtimeStatePath, { stackName: 'expo-producer', script: 'dev.mjs', ownerPid: process.pid, processes: {}, ports: {} });
      const pending = await beginPendingSourceStart({ stackBaseDir: baseDir, repoDir: process.cwd() });
      await registerSourceRestartRunner({ stackBaseDir: baseDir, requestId: pending.requestId, runnerPid: process.pid });
      const observer = spawnStackOwnerDeathWatchdog({ rootDir: ${JSON.stringify(new URL('../../../', import.meta.url).pathname)},
        stackName: 'expo-producer', baseDir, runtimeStatePath, ownerPid: process.pid, ownerStartedAt: runtime.startedAt, env: process.env });
      process.send({ pid: observer.pid });
      setInterval(() => {}, 1000);
    `);
    const parent = spawn(process.execPath, [parentPath], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (parent.exitCode == null && parent.signalCode == null) parent.kill('SIGKILL'); });
    const [message] = await once(parent, 'message');
    t.after(() => { try { process.kill(message.pid, 'SIGKILL'); } catch {} });
    const exited = once(parent, 'exit');
    parent.kill('SIGKILL');
    await exited;
    await t.waitFor(async () => assert.match(await readFile(fixture.path('stacks', 'expo-producer', 'logs', 'owner-death-watchdog.log'), 'utf8'), /is gone; sweeping/), { timeout: 10000 });
    assert.equal((await readPendingSourceRestart({ stackBaseDir })).state, 'failed');
    assert.equal((await readPendingSourceRestart({ stackBaseDir })).failure.code, 'ESOURCERESTARTRUNNEREXITED');
  });


test('a pending handoff adopts the existing owner observer before importing delayed runtime startup',
  { timeout: 30000, skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-restart-pending-handoff-' });
    const parentPath = fixture.path('controller.mjs');
    const targetPath = fixture.path('delayed-dev.mjs');
    const stackBaseDir = fixture.path('stacks', 'expo-producer');
    await writeFile(targetPath, `// Runtime startup has not reached its usual watchdog spawn.
setInterval(() => {}, 1000);`);
    await writeFile(parentPath, `
      import { beginPendingSourceStart } from ${JSON.stringify(new URL('./pending_source_start.mjs', import.meta.url).href)};
      import { spawnBackgroundStackRunner } from ${JSON.stringify(new URL('../../stack/background_runner.mjs', import.meta.url).href)};
      import { recordStackRuntimeStart } from ${JSON.stringify(new URL('../../utils/stack/runtime_state.mjs', import.meta.url).href)};
      const baseDir = ${JSON.stringify(stackBaseDir)};
      const runtimeStatePath = baseDir + '/stack.runtime.json';
      const pending = await beginPendingSourceStart({ stackBaseDir: baseDir, repoDir: process.cwd() });
      const runner = spawnBackgroundStackRunner(${JSON.stringify(targetPath)}, [], { rootDir: ${JSON.stringify(new URL('../../../', import.meta.url).pathname)},
        env: process.env, logFd: 'ignore', restart: { stackBaseDir: baseDir, requestId: pending.requestId } });
      await runner.ready;
      await pending.publishSelection(async () => {});
      const runtime = await recordStackRuntimeStart(runtimeStatePath, { stackName: 'expo-producer', script: 'dev.mjs', ownerPid: runner.child.pid, ports: {} });
      const adopted = await runner.activate(process.env, { stackName: 'expo-producer', runtimeStatePath, ownerStartedAt: runtime.startedAt });
      runner.release();
      process.send({ pid: runner.child.pid, observerPid: adopted?.observerPid });
      process.disconnect();
    `);
    const parent = spawn(process.execPath, [parentPath], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (parent.exitCode == null && parent.signalCode == null) parent.kill('SIGKILL'); });
    const [message] = await once(parent, 'message');
    t.after(() => { try { process.kill(message.pid, 'SIGKILL'); } catch {} });
    t.after(() => { if (message.observerPid) { try { process.kill(message.observerPid, 'SIGKILL'); } catch {} } });
    await once(parent, 'exit');
    const query = { rootDir: process.cwd(), producerStackName: 'expo-producer',
      env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') } };
    assert.equal((await resolveBorrowedExpoRuntime(query)).status, 'restarting');
    const waiting = resolveBorrowedExpoRuntime({ ...query, waitForRestart: true, signal: t.signal });
    process.kill(message.pid, 'SIGKILL');
    await waitForProcessExit({ pid: message.pid, timeoutMs: 10000, label: 'pending successor' });
    await t.waitFor(async () => assert.equal((await readPendingSourceRestart({ stackBaseDir })).state, 'failed'), { timeout: 5000 });
    assert.equal((await waiting).failure.code, 'ESOURCERESTARTRUNNEREXITED');
  });


test('normal dev startup reuses the observer already adopted for the same runtime owner', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-observer-reuse-' });
  const { spawnStackOwnerDeathWatchdog } = await import('../../utils/stack/owner_death_watchdog.mjs');
  const { recordStackRuntimeStart } = await import('../../utils/stack/runtime_state.mjs');
  const runtimeStatePath = fixture.path('stack.runtime.json');
  const runtime = await recordStackRuntimeStart(runtimeStatePath, { stackName: 'expo-producer', script: 'dev.mjs', ownerPid: process.pid, ports: {} });
  const input = { rootDir: new URL('../../../', import.meta.url).pathname, stackName: 'expo-producer', baseDir: fixture.root,
    runtimeStatePath, ownerPid: process.pid, ownerStartedAt: runtime.startedAt, env: process.env };
  const observer = spawnStackOwnerDeathWatchdog(input);
  t.after(() => { if (observer.exitCode == null && observer.signalCode == null) observer.kill('SIGKILL'); });
  await observer.ready;
  const adopted = spawnStackOwnerDeathWatchdog(input);
  t.after(() => { if (adopted.exitCode == null && adopted.signalCode == null) adopted.kill('SIGKILL'); });
  assert.equal(adopted.pid, observer.pid, 'one runtime has one existing owner observer across activation and normal dev startup');
});


test('replacement exit before IPC readiness rejects its owner instead of admitting a borrowed wait', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-restart-before-ready-' });
  const preload = fixture.path('exit-before-ready.mjs');
  await writeFile(preload, 'process.exit(7);');
  const pending = await beginPendingSourceStart({ stackBaseDir: fixture.root, repoDir: process.cwd() });
  t.after(() => pending.dispose());
  const runner = spawnBackgroundStackRunner(fixture.path('unused-runtime.mjs'), [], { rootDir: process.cwd(),
    env: { ...process.env, NODE_OPTIONS: `--import=${preload}` }, logFd: 'ignore',
    restart: { stackBaseDir: fixture.root, requestId: pending.requestId } });
  t.after(() => { if (runner.child.exitCode == null && runner.child.signalCode == null) runner.child.kill('SIGKILL'); });
  await assert.rejects(runner.ready, error => error.code === 'ESOURCERESTARTRUNNEREXITED');
  assert.equal((await readPendingSourceRestart({ stackBaseDir: fixture.root }))?.state, 'failed');
});
