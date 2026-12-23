// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { createHappierTempDir } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { startDevReloadCoordinator } from '../dev/devReloadCoordinator.mjs';
import { resolveRemoteCommandPolicy, renderNativeCommandPolicy } from './remote_commands.mjs';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { runCaptureResult, spawnProc } from '../proc/proc.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { PassThrough } from 'node:stream';
import { createSourceRevisionArchiveRequests } from './source_revision_archive_transport.mjs';
import { captureDevTargetSyncFixture } from '../../testkit/core/dev_target_sync.mjs';
import { buildNativeAdmissionFixtureEnv, holdNativeAdmissionFixtureMemory, installNativeAdmissionFixture } from '../../testkit/core/native_admission_fixture.mjs';
import { resolveSourceRevision } from '../../build/source_revision.mjs';
import { INSTALL_MARKER, revisionInstallDir } from '../../build/source_revision_install_disk.mjs';
import { inspectDependencyInputs } from '../proc/dependency_refresh.mjs';
import { prepareSourceRuntimeProducerOnTarget, createSourceRuntimeProducerReload } from './source_runtime_producer.mjs';

for (const outcome of ['success', 'worker-failure', 'upload-failure', 'cancelled']) {
test(`source revision upload is removed after ${outcome}`, async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-revision-upload-' });
  await fs.writeFile(fixture.path('package.json'), JSON.stringify({ workspaces: [] }));
  const target = { name: 'mirror', platform: 'posix', ssh: 'fixture-mirror', repoDir: fixture.path('remote-repo'),
    cliHomeDir: fixture.path('state') };
  const cancellation = new AbortController();
  let uploaded;
  let orphan;
  const prepare = prepareSourceRuntimeProducerOnTarget({ target, repoDir: fixture.root,
    producerStackBaseDir: fixture.path('producer'), producerStackName: 'producer', components: [],
    sourceRevisionDescriptorPath: fixture.path('revision.json.gz'), signal: cancellation.signal,
    env: { PATH: process.env.PATH, HAPPIER_STACK_STORAGE_DIR: fixture.root }, logger: { log() {}, error() {} },
  }, {
    runCaptureResult: ({ command, args }) => captureDevTargetSyncFixture(command, args),
    spawnProcess: input => {
      if (input.args.at(-1).includes('--remove-source-revision-upload')) {
        // SSH is the boundary; execute its actual cleanup entry against our temporary host.
        return spawnProc(input.label, process.execPath, [fileURLToPath(new URL('./source_revision_upload.mjs', import.meta.url)),
          '--remove-source-revision-upload', uploaded], input.env, { onLine: input.onLine, silent: true });
      }
      return { completion: Promise.resolve({ code: outcome === 'worker-failure' ? 1 : 0, signal: null }) };
    },
  }, { transferFile: async request => {
    uploaded = request.remotePath;
    await fs.mkdir(join(uploaded, '..'), { recursive: true });
    await fs.writeFile(uploaded, 'partial or complete upload');
    if (outcome === 'success') {
      orphan = join(uploaded, '..', 'source-revision-orphan.json.gz');
      await fs.writeFile(orphan, 'orphaned by an earlier interrupted upload');
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await fs.utimes(orphan, old, old);
    }
    if (outcome === 'cancelled') cancellation.abort(new Error('fixture cancellation'));
    if (outcome === 'upload-failure' || outcome === 'cancelled') throw new Error('fixture upload interrupted');
  } });
  if (outcome === 'success') assert.equal((await prepare).code, 0);
  else await assert.rejects(prepare, error => outcome === 'cancelled'
    ? error.message === 'fixture upload interrupted' : error.code === 'source_runtime_producer_unavailable');
  await assert.rejects(fs.access(uploaded), { code: 'ENOENT' });
  if (orphan) await assert.rejects(fs.access(orphan), { code: 'ENOENT' });
});
}

test('an unavailable producer source mirror settles as a typed recoverable failure', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-producer-unavailable-' });
  await fs.writeFile(fixture.path('package.json'), JSON.stringify({ workspaces: [] }));
  await assert.rejects(prepareSourceRuntimeProducerOnTarget({
    target: { name: 'nl3', platform: 'posix', ssh: 'fixture-nl3', repoDir: '/srv/source', cliHomeDir: '/srv/state' },
    repoDir: fixture.root, producerStackBaseDir: fixture.path('repo-source-fixture'), producerStackName: 'repo-source-fixture',
    components: [{ component: 'daemon' }], env: { HAPPIER_STACK_STORAGE_DIR: fixture.root },
  }, { runCaptureResult: async () => ({ ok: false, exitCode: 1, err: 'source mirror is offline' }) }), error => {
    assert.equal(error.code, 'source_runtime_producer_unavailable');
    assert.equal(error.target, 'nl3');
    assert.match(error.nextAction, /synchronization/);
    return true;
  });
});

test('remote producer dispatch carries the controller authority and requested host provider', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-producer-dispatch-' });
  await fs.writeFile(fixture.path('package.json'), JSON.stringify({ workspaces: [] }));
  const components = [{ component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }, { component: 'daemon' }];
  const producerStackName = 'repo-source-fixture';
  const env = { PATH: process.env.PATH, HAPPIER_STACK_STORAGE_DIR: fixture.root };
  const requests = [];
  for (const target of [
    { name: 'nl3', platform: 'posix', ssh: 'fixture-posix', repoDir: '/srv/source-fixture', cliHomeDir: '/srv/fixture-state' },
    { name: 'windows', platform: 'windows', ssh: 'fixture-windows', repoDir: 'C:\\source-fixture', cliHomeDir: 'C:\\fixture-state' },
  ]) {
    const result = await prepareSourceRuntimeProducerOnTarget({ target, repoDir: fixture.root,
      producerStackBaseDir: fixture.path(producerStackName), producerStackName, components,
      sourceCapturedAfter: '2026-11-09T00:00:00.000Z', env, logger: { log() {}, error() {} } }, {
      runCaptureResult: ({ command, args }) => captureDevTargetSyncFixture(command, args),
      spawnProcess: input => { requests.push(input); return { completion: Promise.resolve({ code: 0, signal: null }) }; },
    });
    assert.equal(result.code, 0);
  }
  assert.equal(requests.length, 2, 'one producer request per actual execution host');
  for (const request of requests) {
    const remoteCommand = request.args.at(-1);
    const encoded = /-EncodedCommand\s+([A-Za-z0-9+/=]+)/i.exec(remoteCommand)?.[1];
    const script = encoded ? Buffer.from(encoded, 'base64').toString('utf16le') : remoteCommand;
    assert.match(script, /HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK/);
    assert.match(script, /repo-source-fixture/);
    assert.match(script, /sqlite/);
    assert.match(script, /2026-11-09T00:00:00\.000Z/);
    assert.doesNotMatch(script, /--heavyweight-admission/);
  }
});

test('a cold remote App producer retains the reload priority and arrival at acquisition', {
  skip: process.platform !== 'linux', timeout: 10000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'cold-app-priority-' });
  const native = await installNativeAdmissionFixture({ root: fixture.root, totalCpuCores: 32 });
  const repoDir = fixture.path('native-owner');
  await fs.writeFile(join(repoDir, 'package.json'), '{"workspaces":[]}');
  await fs.writeFile(join(repoDir, 'apps/stack/bin/localSourceRuntimeBootstrap.mjs'), '');
  // The simulated worker substitutes a tiny payload for Expo. Its admission
  // adapter and the POSIX SSH command, custody and broker remain real.
  await fs.writeFile(join(repoDir, 'apps/stack/scripts/utils/dev_targets/source_runtime_producer.mjs'), `
    import { runWorkspaceBuildAdmission } from '../proc/workspace_build_admission.mjs';
    import { SOURCE_WEB_EXPORT_ADMISSION_CLASS } from './command_resources.mjs';
    const request = JSON.parse(process.argv[3]);
    const result = await runWorkspaceBuildAdmission({ repoDir: request.repoDir,
      launcherPath: ${JSON.stringify(native.launcher)}, admissionClass: SOURCE_WEB_EXPORT_ADMISSION_CLASS,
      command: process.execPath, args: ['-e', 'console.log(process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT)'],
      stdio: ['ignore', 'pipe', 'pipe'],
      onStdout: chunk => process.stdout.write(chunk), onStderr: chunk => process.stderr.write(chunk) });
    if (result.error) throw result.error;
    process.exitCode = result.status;
  `);
  const holder = await holdNativeAdmissionFixtureMemory(t, native, { totalKiB: 64 * 1024 * 1024, availableKiB: 1 });
  const workerEnv = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_STORAGE_DIR: fixture.root,
    HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST: '', HAPPIER_SOURCE_RELOAD_QUEUE_FIRST: '',
    HAPPIER_COMMIT_GATE_ARRIVED_AT: '' };
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, t.signal]);
  const target = { name: 'publisher', platform: 'posix', ssh: 'fixture-publisher', repoDir,
    cliHomeDir: fixture.path('remote'), remotePath: [dirname(process.execPath)] };
  const tasks = [];
  const start = ({ priority, arrivedAt, revision }) => {
    const stdout = [];
    let result, failure;
    const completion = prepareSourceRuntimeProducerOnTarget({ target, repoDir,
      producerStackBaseDir: fixture.path('producer'), producerStackName: 'producer', components: [],
      web: { revision, uiInputDigest: 'a'.repeat(64) }, signal,
      env: { ...workerEnv, HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST: '1',
        HAPPIER_SOURCE_RELOAD_QUEUE_FIRST: priority, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrivedAt) },
      logger: { log() {}, error() {} },
    }, {
      runCaptureResult: ({ command, args }) => command === 'ssh'
        ? runCaptureResult('bash', ['-c', args.at(-1)], { env: workerEnv, forwardParentSignals: false })
        : captureDevTargetSyncFixture(command, args),
      spawnProcess: input => spawnProc(input.label, 'bash', ['-c', input.args.at(-1)], workerEnv, {
        stdio: ['pipe', 'pipe', 'pipe'], ownedProcessGroup: true, silent: true,
        onLine: line => {
          input.onLine(line);
          if (line.stream === 'stdout') stdout.push(line.line);
        },
      }),
    }).then(value => { result = value; }, error => { failure = error; });
    const task = { completion, stdout, assertSettled: () => {
      assert.ifError(failure);
      assert.equal(result?.code, 0);
    }, assertPending: () => {
      assert.ifError(failure);
      assert.equal(result, undefined, 'the App must remain queued while memory is held');
    } };
    tasks.push(task);
    return task;
  };
  const queued = async count => {
    for (;;) {
      const sample = await native.brokerStatus();
      for (const task of tasks) task.assertPending();
      if (sample.waitingCount === count) return sample.head;
      await delay(10, undefined, { signal });
    }
  };
  try {
    const submittedAt = Date.now();
    const ordinaryArrival = submittedAt - 120_000;
    const reloadArrival = submittedAt - 60_000;
    const ordinary = start({ priority: '', arrivedAt: ordinaryArrival, revision: '1'.repeat(40) });
    const ordinaryHead = await queued(1);
    assert.equal(ordinaryHead.className, 'source-web-export');
    assert.equal(ordinaryHead.queueFirst === true, false, 'preparation priority alone cannot prioritize the App');
    const reload = start({ priority: '1', arrivedAt: reloadArrival, revision: '2'.repeat(40) });
    const reloadHead = await queued(2);
    assert.equal(reloadHead.className, 'source-web-export');
    assert.equal(reloadHead.queueFirst, true, 'the reload App must take precedence over the older ordinary App');
    await holder.release();
    await Promise.all(tasks.map(task => task.completion));
    for (const task of tasks) task.assertSettled();
    assert.deepEqual(ordinary.stdout, [String(ordinaryArrival)]);
    assert.deepEqual(reload.stdout, [String(reloadArrival)]);
  } finally {
    controller.abort();
    await Promise.allSettled(tasks.map(task => task.completion));
  }
});

test('rolling mirror production answers revision archive requests through its control pipe', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-producer-archive-' });
  await fs.writeFile(fixture.path('package.json'), JSON.stringify({ workspaces: [] }));
  const git = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '--quiet'); git('add', '-A'); git('commit', '--quiet', '-m', 'revision');
  const revision = git('rev-parse', 'HEAD').toString().trim();
  const uploaded = [];
  const answers = [];
  const result = await prepareSourceRuntimeProducerOnTarget({
    target: { name: 'mirror', platform: 'posix', ssh: 'fixture-mirror', repoDir: '/srv/source', cliHomeDir: '/srv/state' },
    repoDir: fixture.root, producerStackBaseDir: fixture.path('producer'), producerStackName: 'producer',
    components: [{ component: 'server' }], env: { PATH: process.env.PATH, HAPPIER_STACK_STORAGE_DIR: fixture.root },
    logger: { log() {}, error() {} },
  }, {
    runCaptureResult: ({ command, args }) => captureDevTargetSyncFixture(command, args),
    spawnProcess: input => {
      let settle;
      const completion = new Promise(resolve => { settle = resolve; });
      const stdin = new PassThrough();
      stdin.on('data', answer => { answers.push(answer.toString()); settle({ code: 0, signal: null }); });
      queueMicrotask(() => {
        if (!input.args.at(-1).includes('HAPPIER_REMOTE_EXEC_CONTROL_STDIN=1')) {
          settle({ code: 1, signal: null }); return;
        }
        input.onLine({ stream: 'stdout', line: `HSTACK_SOURCE_TREE_BASE_ARCHIVE ${JSON.stringify({ revision, path: '/srv/revision.tar.gz' })}` });
      });
      return { completion, stdin };
    },
  }, { transferFile: async request => {
    const files = execFileSync('tar', ['-tzf', request.localPath], { encoding: 'utf8' });
    assert.match(files, /package.json/);
    uploaded.push(request.remotePath);
  } });
  assert.equal(result.code, 0);
  assert.deepEqual(uploaded, ['/srv/revision.tar.gz']);
  assert.deepEqual(answers.map(line => JSON.parse(line.slice('base-archive '.length))), [{ path: '/srv/revision.tar.gz' }]);
});

test('a remote runtime producer pins its warm installation until the finite build settles', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-producer-install-reader-' });
  const repoDir = fixture.path('mirror');
  await fs.mkdir(repoDir);
  await fs.writeFile(join(repoDir, 'package.json'), '{"name":"mirror","workspaces":[]}');
  await fs.writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages: []\n');
  const git = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '--quiet');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'revision');
  const { descriptorPath } = await resolveSourceRevision({ repoDir, outputDir: fixture.path('upload'), fullTree: true });
  const { installIdentity } = await inspectDependencyInputs({ installDir: repoDir });
  const installDir = revisionInstallDir(fixture.path('source-revision-trees'), installIdentity);
  await fs.mkdir(join(installDir, 'node_modules'), { recursive: true });
  await fs.writeFile(join(installDir, INSTALL_MARKER), JSON.stringify({ installIdentity, binPaths: [] }));

  const preload = fixture.path('observe-finite-worker.mjs');
  // Observe physical reader registration at the OS process boundary where the
  // already selected installation is handed to the queued compiler.
  await fs.writeFile(preload, `
    import childProcess from 'node:child_process';
    import { existsSync, readdirSync, readFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const refs = ${JSON.stringify(`${installDir}.refs`)};
    for (const method of ['spawn', 'fork']) {
      const start = childProcess[method];
      childProcess[method] = (command, args, ...rest) => {
        const finiteBuild = args?.some(arg => String(arg).includes('workspace_build_admission.mjs') || String(arg).includes('build_source_runtime.mjs'));
        if (!finiteBuild) return start(command, args, ...rest);
        const readers = existsSync(refs) ? readdirSync(refs) : [];
        const active = readers.some(file => JSON.parse(readFileSync(join(refs, file), 'utf8')).pid === process.pid);
        throw Object.assign(new Error('finite worker test refusal'), { code: active ? 'EFIXTURE_BUILD_REFUSED' : 'EFIXTURE_INSTALL_UNPINNED' });
      };
    }
    syncBuiltinESMExports();
  `);
  const worker = fileURLToPath(new URL('./source_runtime_producer.mjs', import.meta.url));
  const sourceLoader = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
  const result = await runCaptureResult(process.execPath, ['--conditions=happier-source', '--import', sourceLoader,
    '--import', preload, worker, '--worker', JSON.stringify({
      repoDir, stackBaseDir: fixture.path('producer'), components: [{ component: 'daemon' }], sourceRevision: { descriptorPath },
    })], { env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_SOURCE_MIRROR: '1',
    HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_STACK_STACK: 'producer', HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'producer',
    HAPPIER_STACK_STORAGE_DIR: fixture.root } });
  assert.equal(result.exitCode, 1, result.err);
  assert.match(result.err, /EFIXTURE_BUILD_REFUSED/u);
  assert.deepEqual(await fs.readdir(`${installDir}.refs`), [], 'producer releases the install after a finite build refusal');
});

test('revision archive waits settle on their controller answer or control pipe closure', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const control = createInterface({ input });
  const request = createSourceRevisionArchiveRequests({ control, output });
  try {
    const answered = request({ revision: 'revision', path: '/archive/answered' });
    input.write(`base-archive ${JSON.stringify({ path: '/archive/answered' })}\n`);
    await answered;
    const refused = request({ revision: 'revision', path: '/archive/refused' });
    input.write(`base-archive ${JSON.stringify({ path: '/archive/refused', error: 'upload unavailable' })}\n`);
    await assert.rejects(refused, /upload unavailable/);
    const pending = request({ revision: 'revision', path: '/archive/pending' });
    control.close();
    await assert.rejects(pending, /control pipe closed/);
  } finally { control.close(); input.destroy(); output.destroy(); }
});

test('rolling production keeps local activation and other hosts moving through a worker refusal', {
  timeout: 10_000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-producer-targets-' });
  const scratch = await createTempFixture(t);
  withPatchedProcessEnv(t, { TMPDIR: scratch.root, TMP: scratch.root, TEMP: scratch.root });
  const purpose = 'hstack-source-revision';
  const descriptorWitness = new URL('../../../../../packages/cli-common/tempDirOwnership.mjs', import.meta.url).href;
  const orphan = process.platform === 'win32' ? null : execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { createHappierTempDir } from ${JSON.stringify(descriptorWitness)};
    console.log(createHappierTempDir({ purpose: ${JSON.stringify(purpose)} }));`], { encoding: 'utf8' }).trim();
  const live = orphan && createHappierTempDir({ purpose });
  if (orphan) {
    await fs.writeFile(join(orphan, 'descriptor.json.gz'), 'expired');
    await fs.writeFile(join(live, 'descriptor.json.gz'), 'in use');
  }
  await fs.writeFile(fixture.path('package.json'), JSON.stringify({ workspaces: [] }));
  const gitIn = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'rev');
  const finitePriorityEnv = {
    HAPPIER_SOURCE_RELOAD_QUEUE_FIRST: '1',
    HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST: '1',
  };
  const finiteArrivedAt = String(Date.now() - 60_000);
  const syncSourceDir = fixture.path('primary-checkout');
  const services = { server: false, daemon: false, expo: false };
  const targets = ['windows', 'nl3', 'mac-disabled'].map(name => ({ name, platform: 'posix', ssh: name,
    repoDir: `/srv/${name}`, cliHomeDir: `/state/${name}` }));
  const requests = [], failures = [], uploads = [], localAttempts = [];
  const firstWorker = Promise.withResolvers();
  let activeRevision;
  const workerEntered = Promise.withResolvers();
  const peerFailed = Promise.withResolvers();
  const workerRefused = Promise.withResolvers();
  let firstWorkerRequest;
  const producer = await createSourceRuntimeProducerReload({ repoDir: fixture.root, syncSourceDir, stackBaseDir: fixture.path('repo-source-fixture'),
    stackName: 'repo-source-fixture', servicePlans: targets.map(target => ({ target, services,
      commands: target.name !== 'mac-disabled' })),
    localServicePlan: services,
    localComponents: [{ component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }, { component: 'daemon' }],
    remoteComponents: [{ component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }, { component: 'daemon' }],
    env: { PATH: process.env.PATH, HAPPIER_STACK_STORAGE_DIR: fixture.root,
      HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-source-fixture', ...finitePriorityEnv,
      HAPPIER_COMMIT_GATE_ARRIVED_AT: finiteArrivedAt },
    logger: { log() {}, error(message) {
      if (message.includes('unavailable')) {
        failures.push(message);
        peerFailed.resolve();
      }
      if (message.includes('reason=') && message.includes('code="HSTACK_DISK_UNAVAILABLE"')) workerRefused.resolve();
      if (message.startsWith('[source-producer:local]')) localAttempts.push(message);
    } },
  }, {
    runCaptureResult: ({ command, args, env }) => env.HAPPIER_STACK_SYNC_SOURCE_DIR === syncSourceDir
      ? captureDevTargetSyncFixture(command, args)
      : { ok: false, exitCode: 1, err: 'unable to locate requested sessions: did not match any sessions' },
    spawnProcess: input => {
      if (input.args.at(-1).includes('--remove-source-revision-upload')) return { completion: Promise.resolve({ code: 0 }) };
      requests.push(input);
      if (input.args.includes('nl3') && requests.filter(request => request.args.includes('nl3')).length === 1) {
        firstWorkerRequest = input;
        workerEntered.resolve();
        return { completion: firstWorker.promise };
      }
      return { completion: Promise.resolve({ code: input.args.includes('windows') ? 255 : 0, signal: null }) };
    },
  }, { transferFile: async upload => { uploads.push(upload); } });
  assert.deepEqual(producer.descriptors.map(descriptor => descriptor.paths[0]), [join(fixture.root, '.git/logs/HEAD')],
    'the producer follows HEAD, not other lanes\' checkout edits');
  let watch;
  const coordinator = startDevReloadCoordinator({
    descriptors: [...producer.descriptors, { id: 'local-runtime', target: 'server', paths: [fixture.path('.git/logs/HEAD')] }],
    executors: [producer.executor, { target: 'server', async restart() {
      activeRevision = gitIn('rev-parse', 'HEAD').toString().trim();
    } }],
    logger: { log() {}, warn() {}, error(message) { assert.fail(message); } },
  }, {
    watchDebouncedImpl(options) { watch = options; return { close() {} }; },
  });
  t.after(async () => { firstWorker.resolve({ code: 1 }); await coordinator.close(); });
  const initial = coordinator.requestReload('source-runtime');
  await workerEntered.promise;
  await peerFailed.promise;
  assert.deepEqual(localAttempts, [], 'the controller has no placed runtime role to build');
  assert.equal(uploads.length, 2, 'each eligible host receives the controller\'s revision description');
  if (orphan) {
    await assert.rejects(fs.stat(orphan), { code: 'ENOENT' });
    assert.equal(await fs.readFile(join(live, 'descriptor.json.gz'), 'utf8'), 'in use');
    await fs.stat(uploads[0].localPath);
  }
  assert.ok(requests.every(request => request.args.some(arg => arg.includes('"descriptorPath"'))));
  assert.equal(requests.length, 2, 'eligible command hosts each receive one request; disabled mac receives none');
  assert.ok(requests.some(request => request.args.includes('nl3')), 'commands-only nl3 is prepared without a runtime service');
  assert.ok(requests.every(request => !request.args.includes('mac-disabled')));
  // Owner 2026-11-13/11-14: the HEAD advance also publishes the one shared web
  // export, once, on the primary producer host (nl3) where QA Stacks serve it.
  const webRequests = requests.filter(request => request.args.some(arg => /"uiInputDigest":"[a-f0-9]{64}"/.test(arg)));
  assert.equal(webRequests.length, 1, 'a HEAD advance requests exactly one shared web publication');
  assert.ok(webRequests[0].args.includes('nl3'));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /source_runtime_producer_unavailable/);

  const headLog = producer.descriptors[0].paths[0];
  const advance = async label => {
    gitIn('commit', '--quiet', '--allow-empty', '-m', label);
    const revision = gitIn('rev-parse', 'HEAD').toString().trim();
    const refreshing = watch.onChange({ eventType: 'change', watchPath: headLog, filename: 'HEAD' });
    const activated = await Promise.race([
      Promise.resolve(initial).then(() => refreshing).then(() => activeRevision),
      delay(2_000, undefined, { ref: false }).then(() => activeRevision),
    ]);
    assert.equal(activated, revision, 'a pending worker must not block local runtime activation');
    return revision;
  };
  await advance('next revision');
  const latest = await advance('latest revision');
  assert.equal(requests.filter(request => request.args.includes('nl3')).length, 1, 'a queued host keeps one active publication');

  firstWorkerRequest.onLine({ stream: 'stderr',
    line: 'HSTACK_SOURCE_RELOAD_REFUSAL={"phase":"source-producer","code":"HSTACK_DISK_UNAVAILABLE","retryable":true}' });
  firstWorker.resolve({ code: 1, signal: null });
  await workerRefused.promise;
  for (let attempt = 0; requests.length < 5 && attempt < 200; attempt++) await delay(25);
  assert.equal(requests.filter(request => request.args.includes('nl3')).length, 2);
  const nextWeb = requests.slice(2).find(request => request.args.at(-1).includes(`"revision":"${latest}"`));
  assert.ok(nextWeb?.args.includes('nl3'), 'the formerly queued worker skips the intermediate revision');
  assert.equal(requests.filter(request => request.args.includes('windows')).length, 3,
    'an independently settled peer receives later requests while nl3 waits');
  for (const request of [webRequests[0], nextWeb]) {
    const remoteCommand = request.args.at(-1);
    for (const key of Object.keys(finitePriorityEnv)) {
      assert.ok(!remoteCommand.includes(`${key}=`), `rolling App publication must start without inherited ${key}`);
      assert.equal(request.env[key], undefined, `rolling worker subprocesses must start without inherited ${key}`);
    }
    // Remote command preparation can stamp a new arrival for this turn.
    assert.ok(!remoteCommand.includes(finiteArrivedAt), 'rolling App publication must discard the finite request arrival');
    assert.equal(request.env.HAPPIER_COMMIT_GATE_ARRIVED_AT, undefined);
  }
});

test('describing a new revision leaves the launcher event loop free', { timeout: 240_000 }, async t => {
  // The launcher hosts the Stack proxy; a synchronous input scan in it freezes
  // the public address (observed 2026-12-22: 15 s per origin commit).
  const fixture = await createTempFixture(t, { prefix: 'source-producer-scan-' });
  await fs.writeFile(fixture.path('package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await fs.mkdir(fixture.path('apps/server/sources'), { recursive: true });
  await fs.writeFile(fixture.path('apps/server/package.json'), JSON.stringify({ name: '@fixture/server', version: '1.0.0' }));
  await Promise.all(Array.from({ length: 12_000 }, (_, index) => fs.writeFile(
    fixture.path(`apps/server/sources/f${index}.ts`),
    `${index ? `import './f${index - 1}';\n` : ''}export const value${index} = ${index};\n`)));
  const gitIn = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'rev');
  const target = { name: 'nl3', platform: 'posix', ssh: 'nl3', repoDir: '/srv/nl3', cliHomeDir: '/state/nl3' };
  const services = { server: false, daemon: false, expo: false };
  const uploaded = Promise.withResolvers();
  const components = [{ component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }];
  const producer = await createSourceRuntimeProducerReload({ repoDir: fixture.root, syncSourceDir: fixture.path('primary-checkout'),
    stackBaseDir: fixture.path('repo-source-fixture'), stackName: 'repo-source-fixture',
    servicePlans: [{ target, services, commands: true }], localServicePlan: services, localComponents: [],
    remoteComponents: components,
    env: { PATH: process.env.PATH, HAPPIER_STACK_STORAGE_DIR: fixture.root,
      HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-source-fixture' },
    logger: { log() {}, error(message) { if (message.includes('unavailable')) uploaded.reject(new Error(message)); } },
  }, {
    runCaptureResult: ({ command, args }) => captureDevTargetSyncFixture(command, args),
    spawnProcess: input => {
      if (input.args.at(-1).includes('--remove-source-revision-upload')) return { completion: Promise.resolve({ code: 0 }) };
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  }, { transferFile: async upload => {
    const descriptor = await fs.stat(upload.localPath);
    assert.ok(descriptor.size > 0);
    uploaded.resolve();
  } });
  const coordinator = startDevReloadCoordinator({ descriptors: producer.descriptors, executors: [producer.executor],
    logger: { log() {}, warn() {}, error() {} } }, { watchDebouncedImpl() { return { close() {} }; } });
  t.after(() => coordinator.close());
  let last = performance.now();
  let longestStall = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    longestStall = Math.max(longestStall, now - last);
    last = now;
  }, 10);
  t.after(() => clearInterval(ticker));
  await coordinator.requestReload('source-runtime');
  await uploaded.promise;
  assert.ok(longestStall < 300, `the launcher event loop stalled for ${Math.round(longestStall)} ms while describing the revision`);
});

test('source producer transport leaves finite compiler admission at the producer', async t => {
  const root = fileURLToPath(new URL('../../../../../', import.meta.url)).replace(/\/$/, '');
  const args = ['node', '--conditions=happier-source', '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs',
    './apps/stack/scripts/utils/dev_targets/source_runtime_producer.mjs', '--worker', '{}'];
  const policy = resolveRemoteCommandPolicy(args, { cwd: root });
  assert.equal(policy.selfPublisher, '1', 'a rolling coordinator must not reserve capacity before its finite producer');
  assert.equal(policy.kind, 'source-test', 'the source preloaded worker consumes no emitted workspace closure');
  if (process.platform === 'win32') return;
  const fixture = await createTempFixture(t, { prefix: 'source-producer-policy-' });
  const artifact = fixture.path('policy.sh');
  await fs.writeFile(artifact, renderNativeCommandPolicy());
  const native = spawnSync('/bin/sh', ['-c', '. "$1"; repo_root=$2; invoked_cwd=$2; shift 2; resolve_native_command_policy "$@"; printf "%s,%s" "$policy_kind" "$policy_selfPublisher"',
    'policy', artifact, root, ...args], { encoding: 'utf8' });
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.stdout, 'source-test,1');
});

test('source changes start rolling production and coalesce 24 edits to the latest capture', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-runtime-producer-watch-' });
  const source = fixture.path('entry.ts');
  await fs.writeFile(source, 'export const value = 0;');
  let watchOptions;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let builds = 0;
  let active = 0;
  let maxActive = 0;
  let timers = 0;
  const captured = [];
  const failures = [];
  const coordinator = startDevReloadCoordinator({
    descriptors: [{ id: 'runtime-source', target: 'source-runtime', paths: [source] }],
    // The compiler is the system boundary. Source observation and scheduling stay real.
    executors: [{ target: 'source-runtime', async build() {
      builds += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      captured.push(await fs.readFile(source, 'utf8'));
      entered();
      if (builds === 1) await held;
      active -= 1;
    } }],
    logger: { log() {}, warn() {}, error(message) { failures.push(message); } },
  }, {
    watchDebouncedImpl(options) { watchOptions = options; return { close() {} }; },
    setTimeoutImpl(...args) { timers += 1; return setTimeout(...args); },
  });
  t.after(async () => { release(); await coordinator.close(); });
  const event = { eventType: 'change', watchPath: source, filename: 'entry.ts' };
  await watchOptions.onChange(event);
  assert.equal(builds, 0, 'an unchanged source notification does not compile');
  await fs.writeFile(source, 'export const value = 1;');
  const initial = watchOptions.onChange(event);
  await Promise.race([started, initial]);
  assert.equal(builds, 1, 'the dev owner starts production for the source-runtime target');
  for (let value = 2; value <= 25; value += 1) {
    await fs.writeFile(source, `export const value = ${value};`);
    watchOptions.onObservation({ eventType: 'change', watchPath: source, filename: 'entry.ts' });
  }
  release();
  await initial;
  assert.equal(builds, 2, 'one latest-source trailing pass replaces 24 queued source edits');
  assert.equal(maxActive, 1, 'rolling compilation stays serial');
  assert.deepEqual(captured, ['export const value = 1;', 'export const value = 25;']);
  await watchOptions.onChange(event);
  assert.equal(builds, 2, 'settled unchanged notifications do not rebuild');
  assert.equal(timers, 0, 'source events and completion need no extra coordinator timer');
  assert.deepEqual(failures, []);
});
