// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveBorrowedExpoRuntime } from '../../runtime/shared/borrowed_expo.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { ensureMinimalMonorepoLayout } from '../../testkit/core/minimal_monorepo_layout.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { allocateAvailableLocalhostPort } from '../../testkit/core/ephemeral_port.mjs';
import { sanitizeStackTestRunnerEnv } from '../test/test_env.mjs';
import { moveInPlaceInstallationIntoGeneration } from '../proc/dependency_generations.mjs';
import { withDependencyRefresh } from '../proc/dependency_refresh.mjs';
import { resolveRemoteStackStatePaths } from '../dev_targets/remote_commands.mjs';
import { killProcessTree } from '../proc/proc.mjs';

test('noninteractive stack dev moves only Expo to the exact target and retires the route while retaining its Home',
  { timeout: 120000, skip: process.platform === 'win32' }, async t => {
  const temporary = await createTempFixture(t, { prefix: 'hstack-dev-publication-', registerCleanup: false });
  const fixture = { ...temporary, ...await ensureMinimalMonorepoLayout(temporary.root) };
  let stopOwner = async () => {};
  t.after(async () => { await stopOwner(); await fixture.cleanup(); });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  await writeFile(fixture.path('pnpm-lock.yaml'), '# fixture\n');
  const launches = fixture.path('expo-launches');
  const executable = join(fixture.uiDir, 'node_modules/.bin/expo');
  await mkdir(join(executable, '..'), { recursive: true });
  // External process boundary only: a real listening child records each start.
  const expoScript = `#!${process.execPath}\nconst fs=require('node:fs');require('node:http').createServer((req,res)=>res.end('packager-status:running')).listen(Number(process.argv[process.argv.indexOf('--port')+1]),'127.0.0.1',()=>fs.appendFileSync(${JSON.stringify(launches)},process.pid+'\\n'));\n`;
  await writeFile(executable, expoScript);
  await chmod(executable, 0o755);
  const env = { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir: fixture.root }),
    HAPPIER_STACK_STACK: 'main', HAPPIER_STACK_RUNTIME_MODE: 'source', HAPPIER_STACK_TOOLING_PACKAGES: 'live',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0', HAPPIER_STACK_EXPO_TAILSCALE: '0',
    HAPPIER_STACK_TAILSCALE_SERVE: '0', HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL: '0',
    HAPPIER_STACK_EXPO_DEV_PORT: String(await allocateAvailableLocalhostPort()),
    HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'stable' };
  const publicationEnv = { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' };
  await withDependencyRefresh({ installDir: fixture.root, env: publicationEnv },
    () => mkdir(fixture.path('node_modules'), { recursive: true }));
  await moveInPlaceInstallationIntoGeneration(fixture.root);
  const server = createServer((_req, res) => { res.writeHead(503); res.end('{}'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const serverUrl = `http://127.0.0.1:${server.address().port}`;
  const stackDir = join(env.HAPPIER_STACK_STORAGE_DIR, 'main');
  await mkdir(stackDir, { recursive: true });
  const target = {
    name: 'fixture-nl3', platform: 'posix', ssh: 'fixture-nl3',
    repoDir: fileURLToPath(new URL('../../../../../', import.meta.url)),
    cliHomeDir: fixture.path('worker-home'),
    remotePath: [dirname(process.execPath), '/usr/bin', '/bin'],
  };
  const producerStack = 'shared-expo-exact';
  const producer = resolveRemoteStackStatePaths(target, { stackName: producerStack, runtimeMode: 'controlled' });
  const pinnedSource = { revision: 'a'.repeat(40), installIdentity: 'fixture-exact-install' };
  const workerMetro = createServer((req, res) => res.end(req.url === '/status' ? 'packager-status:running' : 'worker Metro'));
  workerMetro.listen(0, '127.0.0.1');
  await once(workerMetro, 'listening');
  t.after(() => {
    workerMetro.closeAllConnections();
    return new Promise(resolve => workerMetro.close(resolve));
  });
  const workerPort = workerMetro.address().port;
  await mkdir(producer.stackBaseDir, { recursive: true });
  await writeFile(join(producer.stackBaseDir, 'stack.runtime.json'), JSON.stringify({
    stackName: producerStack, ownerPid: process.pid, processes: { expoPid: process.pid },
    expo: { status: 'ready', webEnabled: true, webPort: workerPort, pinnedSource },
  }));
  await writeFile(join(stackDir, 'dev-targets.json'), JSON.stringify({ version: 3, targets: [target] }));
  // The fake SSH transport runs the real worker command against worker storage.
  // Its forward sends HTTP to the independently owned worker Metro fixture.
  const { binDir } = writeFakeBin({
    root: fixture.root, name: 'ssh', content: `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const net = require('node:net');
const args = process.argv.slice(2);
if (!args.includes('-N')) {
  const result = spawnSync('/bin/bash', ['-c', args.at(-1)], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
const [listenHost, port, targetHost, targetPort] = args[args.indexOf('-L') + 1].split(':');
net.createServer(client => {
  const remote = net.connect(Number(targetPort), targetHost);
  client.on('error', () => remote.destroy());
  remote.on('error', () => client.destroy());
  client.pipe(remote).pipe(client);
}).listen(Number(port), listenHost, () => console.error('debug1: Entering interactive session.'));
`,
  });
  env.PATH = `${binDir}:${env.PATH}`;
  env.HAPPIER_STACK_ENV_FILE = join(stackDir, 'env');
  await writeFile(env.HAPPIER_STACK_ENV_FILE, Object.entries(env)
    .filter(([key]) => key.startsWith('HAPPIER_STACK_')).map(([key,value]) => `${key}=${value}`).join('\n'));
  const entry = fileURLToPath(new URL('../../../bin/hstack.mjs', import.meta.url));
  const loader = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
  const owner = spawn(process.execPath, ['--conditions=happier-source', '--import', loader,
    entry, 'stack', 'dev', 'main', '--no-server', '--no-daemon', '--no-browser', '--no-dev-targets',
    `--server-url=${serverUrl}`], { cwd: fixture.root, env, detached: true, stdio: ['ignore','pipe','pipe'] });
  t.diagnostic(`fixture=${fixture.root} wrapper=${owner.pid}`);
  let output = '';
  owner.once('exit', (code, signal) => t.diagnostic(`dev wrapper exit ${code}/${signal}`));
  owner.stdout.on('data', chunk => { output += chunk; });
  owner.stderr.on('data', chunk => { output += chunk; });
  const completion = once(owner, 'exit');
  stopOwner = async () => {
    const state = JSON.parse(await readFile(join(stackDir, 'stack.runtime.json'), 'utf8').catch(() => '{}'));
    if (state.ownerPid) await killProcessTree({ pid: state.ownerPid }, 'SIGKILL');
    await killProcessTree(owner, 'SIGKILL');
    await completion;
    owner.stdout.destroy(); owner.stderr.destroy();
    const pids = (await readFile(launches, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
    for (const pid of pids) await killProcessTree({ pid }, 'SIGKILL');
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  };
  const readLaunches = async () => (await readFile(launches, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
  await t.waitFor(async () => {
    assert.equal(owner.exitCode, null, output);
    assert.equal((await readLaunches()).length, 1, output);
  }, { timeout: 90000 });
  await withDependencyRefresh({ installDir: fixture.root, env: publicationEnv, force: true, generationInstall: true },
    async ({ installCwd }) => {
      const next = join(installCwd, 'apps/ui/node_modules/.bin/expo');
      await mkdir(join(next, '..'), { recursive: true });
      await writeFile(next, expoScript); await chmod(next, 0o755);
      // pnpm always writes its root state; a publication without an installed tree is refused.
      await mkdir(join(installCwd, 'node_modules'), { recursive: true });
      await writeFile(join(installCwd, 'node_modules', '.modules.yaml'), '');
    });
  await t.waitFor(async () => assert.equal((await readLaunches()).length, 2,
    `the real dev owner must replace Expo before external server readiness; output:\n${output}`), { timeout: 10000 });
  assert.equal(owner.exitCode, null, output);
  assert.match(output, /dependency publication.*Expo/);
  const readRuntime = async () => JSON.parse(await readFile(join(stackDir, 'stack.runtime.json'), 'utf8'));
  const incumbent = await readRuntime();
  const placement = async (action, ...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--conditions=happier-source', '--import', loader,
      entry, 'dev-targets', 'placement', action, 'expo', ...args, '--stack=main', '--json'], { cwd: fixture.root, env });
    return JSON.parse(stdout);
  };
  const selection = `${target.name}/${producerStack}`;
  await assert.rejects(placement('apply', selection, `--rev=${'b'.repeat(40)}`), error => {
    assert.ok(error.stdout, error.stderr);
    const refusal = JSON.parse(error.stdout);
    assert.equal(refusal.code, 'EEXPOPRODUCERUNAVAILABLE', refusal.error);
    return true;
  });
  const localUrl = `http://127.0.0.1:${env.HAPPIER_STACK_EXPO_DEV_PORT}/status`;
  assert.equal(await (await fetch(localUrl)).text(), 'packager-status:running');

  const applied = await placement('apply', selection, `--rev=${pinnedSource.revision}`);
  const borrower = await resolveBorrowedExpoRuntime({ rootDir: fixture.root, producerStackName: 'main', env });
  assert.equal(borrower.running, true);
  assert.equal(borrower.remoteTarget, target.name);
  assert.equal(borrower.port, applied.port);
  assert.deepEqual(borrower.pinnedSource, pinnedSource);
  const forwardUrl = `http://127.0.0.1:${applied.port}`;
  assert.equal(await (await fetch(forwardUrl)).text(), 'worker Metro');
  await assert.rejects(fetch(localUrl));

  await placement('retire');
  const retired = await readRuntime();
  assert.equal(retired.ownerPid, incumbent.ownerPid);
  assert.deepEqual(retired.serverConnection, incumbent.serverConnection);
  assert.equal(retired.placement.expo, 'disabled');
  assert.equal(retired.processes.expoPid, null);
  await assert.rejects(fetch(forwardUrl));
  assert.equal(await (await fetch(`http://127.0.0.1:${workerPort}`)).text(), 'worker Metro');
  assert.equal((await fetch(serverUrl)).status, 503);
});
