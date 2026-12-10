// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { createMinimalMonorepoFixture } from '../../testkit/core/minimal_monorepo_layout.mjs';
import { allocateAvailableLocalhostPort } from '../../testkit/core/ephemeral_port.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { sanitizeStackTestRunnerEnv } from '../test/test_env.mjs';
import { ensureDevExpoServer, resolveExpoMetroGenerationRoot } from './expo_dev.mjs';
import { createDevDependencyReload, startDevReloadCoordinator } from './devReloadCoordinator.mjs';
import { moveInPlaceInstallationIntoGeneration, readCurrentDependencyGeneration, resolveDependencyGenerationContainer } from '../proc/dependency_generations.mjs';
import { resolveDependencyRefreshMarkerPath, withDependencyRefresh, withDependencyRefreshLock, markDependencyMutation } from '../proc/dependency_refresh.mjs';
import { waitForExpoMetroRunning } from '../expo/expo.mjs';
import { killProcessTree } from '../proc/proc.mjs';
import { watchDebounced } from '../proc/watch.mjs';

test('completed generation publications replace the owned Expo while output-only repairs preserve it',
  { timeout: 120000, skip: process.platform === 'win32' }, async t => {
  const fixture = await createMinimalMonorepoFixture(t, { prefix: 'metro-live-generation-' });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n - apps/*\n');
  await writeFile(fixture.path('pnpm-lock.yaml'), '# fixture\n');
  const env = { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root }),
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
    HAPPIER_STACK_EXPO_DEV_PORT: String(await allocateAvailableLocalhostPort()),
    HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'stable' };
  const port = Number(env.HAPPIER_STACK_EXPO_DEV_PORT);
  if (process.platform === 'linux') {
    // Reproduce the socket table result from the incident while a real listener
    // remains bound. Once its process exits, use the normal bind admission.
    const { binDir } = writeFakeBin({ root: fixture.root, name: 'ss', content: `#!${process.execPath}
const socket = require('node:net').connect(${port}, '127.0.0.1');
socket.once('error', () => {});
socket.once('connect', () => {
  console.log('LISTEN 0 128 127.0.0.1:${port} 0.0.0.0:*');
  socket.destroy();
});
` });
    env.PATH = [binDir, env.PATH].join(delimiter);
  }
  const publicationEnv = { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' };
  const executable = join(fixture.uiDir, 'node_modules/.bin/expo');
  await mkdir(join(executable, '..'), { recursive: true });
  // Only the Expo executable substitutes for the external process boundary.
  await writeFile(executable, `#!${process.execPath}\nrequire('node:http').createServer((req,res)=>res.end('packager-status:running')).listen(Number(process.argv[process.argv.indexOf('--port')+1]),'127.0.0.1');\n`);
  await chmod(executable, 0o755);
  await mkdir(fixture.path('node_modules'), { recursive: true });
  await withDependencyRefresh({ installDir: fixture.root, env: publicationEnv }, async () => {});
  await moveInPlaceInstallationIntoGeneration(fixture.root);
  const children = [];
  const options = { startUi: true, uiDir: fixture.uiDir, autostart: { baseDir: fixture.root }, baseEnv: env,
    stackMode: true, stackName: 'metro-generation', envPath: fixture.path('env'), children,
    quiet: true, spawnOptions: { silent: true } };
  let serving, coordinator, observer, published;
  t.after(async () => {
    await coordinator?.close();
    await serving?.close?.();
    for (const child of children) await killProcessTree(child, 'SIGKILL');
    await Promise.all(children.map(child => child.completion));
  });
  serving = await ensureDevExpoServer(options);
  const delayIncumbentExit = (incumbent, { reportGroupExited }) => {
    // The group signal probe can report exit before the supervisor receives
    // the child's own exit event and while socket ownership is inconclusive.
    const kill = process.kill;
    let pendingKill;
    let reportedGroupExited = false;
    const mock = t.mock.method(process, 'kill', (pid, signal) => {
      if (pid === -incumbent.pid) {
        if (signal === 0) {
          if (reportGroupExited && pendingKill) {
            reportedGroupExited = true;
            throw Object.assign(new Error('No such process group'), { code: 'ESRCH' });
          }
          return kill(pid, signal);
        }
        if (signal === 'SIGKILL' && !pendingKill) {
          pendingKill = setTimeout(() => kill(pid, signal), 1500);
        }
        return true;
      }
      return kill(pid, signal);
    });
    t.after(() => clearTimeout(pendingKill));
    incumbent.once('exit', () => mock.mock.restore());
    return () => {
      assert.ok(pendingKill, 'the fixture must reach the final stop signal');
      assert.equal(reportedGroupExited, reportGroupExited);
    };
  };
  const expectedGenerationRoot = join(resolveDependencyGenerationContainer(fixture.root), readCurrentDependencyGeneration(fixture.root));
  assert.equal(resolveExpoMetroGenerationRoot({ installDir: fixture.root }), expectedGenerationRoot,
    'Expo selects the generation root for its Metro lifetime');
  const reload = await createDevDependencyReload({ repoDir: fixture.root, env,
    reloadExpo: async () => {
      await serving.close?.();
      serving = await ensureDevExpoServer(options);
    } });
  const reloadErrors = [];
  coordinator = startDevReloadCoordinator({
    descriptors: [reload.descriptor, ...(reload.expo ? [reload.expo.descriptor] : [])],
    executors: [reload.executor, ...(reload.expo ? [reload.expo.executor] : [])],
    debounceMs: 0, pollIntervalMs: 0, logger: { log() {}, warn() {}, error(message) { reloadErrors.push(message); } } },
    { watchDebouncedImpl(options) {
      observer = options;
      return watchDebounced({ ...options, onChange: async event => {
        await options.onChange(event);
        published?.();
        published = null;
      } });
    } });
  await observer.readSignature();
  const notify = () => observer.onChange({ eventType: 'change',
    watchPath: resolveDependencyRefreshMarkerPath(fixture.root), filename: '.happier-stack-dependencies-ready' });
  for (let index = 0; index < 3; index++) {
    const before = serving.pid;
    let assertStopBoundary;
    if (process.platform === 'linux' && index < 2) {
      assert.equal((await waitForExpoMetroRunning({ port, env })).ok, true);
      // Exercise apparent stop success first, then the existing timeout case.
      assertStopBoundary = delayIncumbentExit(serving.proc, { reportGroupExited: index === 0 });
    }
    const publicationObserved = new Promise(resolve => { published = resolve; });
    await withDependencyRefresh({ installDir: fixture.root, env: publicationEnv, force: true, generationInstall: true },
      async ({ installCwd }) => {
        const nextExecutable = join(installCwd, 'apps/ui/node_modules/.bin/expo');
        await mkdir(join(nextExecutable, '..'), { recursive: true });
        await writeFile(nextExecutable, await readFile(executable));
        await chmod(nextExecutable, 0o755);
        // pnpm always writes its root state; a publication without an installed tree is refused.
        await mkdir(join(installCwd, 'node_modules'), { recursive: true });
        await writeFile(join(installCwd, 'node_modules', '.modules.yaml'), '');
      });
    // Join the real native publication event and the complete owner replacement.
    await publicationObserved;
    assertStopBoundary?.();
    assert.deepEqual(reloadErrors, [], 'each publication must replace Expo on its first attempt');
    assert.notEqual(serving.pid, before, 'a newly published physical generation must replace the old Metro');
    const replacementGeneration = readCurrentDependencyGeneration(fixture.root);
    assert.equal(resolveExpoMetroGenerationRoot({ installDir: fixture.root }),
      join(resolveDependencyGenerationContainer(fixture.root), replacementGeneration),
      'replacement Expo selects the new generation root before Metro loads');
    assert.equal(serving.port, port);
    assert.equal((await waitForExpoMetroRunning({ port, env })).ok, true);
    assert.equal(children.at(-2).exitCode !== null || children.at(-2).signalCode !== null, true);
    await notify();
    assert.equal(children.length, index + 2, 'duplicate publication events must not restart Expo again');
  }
  for (const output of ['ui-dependency-outputs', 'server-generated-client:prisma']) {
    await withDependencyRefreshLock({ installDir: fixture.root, env: publicationEnv },
      () => markDependencyMutation({ installDir: fixture.root, env: publicationEnv, output }));
    await notify();
    assert.equal(children.length, 4, 'output-only publication preserves the serving Metro');
  }
});
