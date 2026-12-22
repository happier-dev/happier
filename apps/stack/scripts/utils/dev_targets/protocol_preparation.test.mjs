// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { access, chmod, cp, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareCommandProtocolExports } from './native_execution_projection.mjs';
import { prepareRevisionInstall } from '../../build/source_revision_install.mjs';
import { basisTreesRoot } from '../../build/source_revision_install_disk.mjs';
import { inspectDependencyRefresh, isDependencyRefreshLockActive, publishDependencyRefreshMarker, readSharedValidationView, resolveDependencyRefreshLockPath, withDependencyRefresh, withDependencyRefreshLock } from '../proc/dependency_refresh.mjs';
import { inspectWorkerDiskBudget } from './worker_disk_budget.mjs';
import { createAdmissionBroker } from '../proc/admission_broker.mjs';
import { runAdmittedTask, runHostAdmittedTask } from '../proc/admission_client.mjs';
import { readSlotAddress } from '../proc/admission_socket.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture } from '../../testkit/core/native_admission_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';

const entry = fileURLToPath(new URL('./native_execution_projection.mjs', import.meta.url));

test('a queued replica uses a matching revision install published before its grant', {
  skip: process.platform !== 'linux',
  timeout: 15_000,
}, async t => {
  const root = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const { admissionRoot } = await installNativeAdmissionFixture({ root });
  const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
  const totalMemoryKiB = 64 * 1024 * 1024;
  const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: path => ({ device: path, availableBytes: 60_000_000_000, totalBytes: 60_000_000_000 }),
  });
  let availableMemoryKiB = 1;
  const sampleResources = async () => ({ availableMemoryKiB, totalMemoryKiB });
  const broker = createAdmissionBroker({
    root: admissionRoot, oldLockPath: join(root, 'legacy-admission.lock'),
    sampleResources,
    readHostMemory: () => ({ hostAvailableMemoryKiB: availableMemoryKiB, hostTotalMemoryKiB: totalMemoryKiB }),
    readCpuCapacity: () => 16,
    readRotationalDisk: () => true,
    readIoFullPressure: () => 0,
    admitDisk: disk,
    checkDisk: disk,
  });
  await broker.start();
  t.after(() => broker.close());
  const installSlots = new Set();
  const slots = watch(admissionRoot, (_event, file) => {
    if (file && readSlotAddress(admissionRoot, file)) installSlots.add(file);
  });
  t.after(() => slots.close());
  const fixtureEnv = buildNativeAdmissionFixtureEnv();
  const installLog = join(root, 'install-log');
  const { binDir } = writeFakeBin({ root, name: 'pnpm', content: `#!${process.execPath}
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
if (!process.argv.includes('install')) process.exit(97);
appendFileSync(${JSON.stringify(installLog)}, 'install\\n');
mkdirSync('node_modules', { recursive: true });
writeFileSync('node_modules/witness.cjs', 'module.exports = "published installation";');
` });
  const env = {
    ...fixtureEnv, PATH: [binDir, dirname(process.execPath), fixtureEnv.PATH].join(delimiter),
    HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: root,
    HAPPIER_STACK_HOME_DIR: join(root, 'home'), HAPPIER_STACK_STORAGE_DIR: join(root, 'storage'),
    HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: admissionRoot, HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: 'fixture',
    HAPPIER_STACK_PM_CACHE_BASE_DIR: join(root, 'cache'), HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0',
    HAPPIER_BUILD_DEPENDENCY_CUSTODY: '', npm_execpath: '', npm_node_execpath: '',
  };
  const setup = async (name, version = '1.0.0') => {
    const checkout = join(root, name);
    await mkdir(checkout);
    await writeFile(join(checkout, 'package.json'), JSON.stringify({
      private: true, packageManager: 'pnpm@12.14.0',
      scripts: { postinstall: `node prepare-${version}.cjs` },
    }));
    await writeFile(join(checkout, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    await writeFile(join(checkout, 'pnpm-lock.yaml'), '# same lockfile\n');
    return checkout;
  };
  const publisher = await setup('publisher');
  const repoDir = await setup('replica');
  const changed = await setup('changed', '2.0.0');
  const stop = new AbortController();
  const signal = AbortSignal.any([t.signal, stop.signal]);
  const validate = checkout => withRemoteValidationDependencies({
    repoDir: checkout, env, signal, log: () => {},
  }, async ({ borrowed }) => {
    assert.equal(borrowed, true);
    const { default: value } = await import(pathToFileURL(join(checkout, 'node_modules/witness.cjs')).href);
    return value;
  });
  const pending = validate(repoDir).then(value => ({ value }), error => ({ error }));
  const waitForQueue = async () => {
    while (broker.status().waitingCount === 0) await delay(10, undefined, { signal });
  };
  let cold;
  try {
    await Promise.race([waitForQueue(), pending.then(() => assert.fail('the cold replica must queue'))]);
    const publication = await prepareRevisionInstall({
      baseDir: publisher, treesRoot: basisTreesRoot(env), workspaceDirs: [],
      env: { ...env, HAPPIER_DEV_TARGET_EXECUTION: '0' }, signal,
    });
    assert.equal(publication.prepared, true);
    const noReuse = Symbol('replica still needs a grant');
    const result = await Promise.race([pending, delay(2_000, noReuse, { ref: false, signal })]);
    if (result === noReuse) availableMemoryKiB = totalMemoryKiB;
    const { value, error } = await pending;
    if (error) throw error;
    assert.equal(value, 'published installation');
    assert.equal(await readFile(installLog, 'utf8'), 'install\n');
    assert.equal(installSlots.size, 0, 'matching replica must finish without a dependency-install grant');
    assert.notEqual(result, noReuse, 'matching replica must run while the install broker remains unavailable');

    cold = validate(changed).then(value => ({ value }), error => ({ error }));
    await Promise.race([waitForQueue(), cold.then(() => assert.fail('changed manifest must still queue'))]);
    availableMemoryKiB = totalMemoryKiB;
    const different = await cold;
    if (different.error) throw different.error;
    assert.equal(different.value, 'published installation');
    assert.equal(await readFile(installLog, 'utf8'), 'install\ninstall\n');
    assert.equal(installSlots.size, 1, 'changed install inputs still take one dependency-install grant');
  } finally {
    stop.abort();
    await Promise.allSettled([pending, cold]);
  }
});

test('a cold validation basis gives up the disk turn while waiting for a replica writer',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const root = await mkdtemp('/var/tmp/hstack-');
    t.after(() => rm(root, { recursive: true, force: true }));
    const native = await installNativeAdmissionFixture({ root });
    const requestedClasses = [];
    const totalMemoryKiB = 64 * 1024 * 1024;
    let availableMemoryKiB = totalMemoryKiB;
    let stagingCapacity = 21_000_000_000;
    const storage = join(root, 'storage');
    const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: path => {
        const capacity = path === join(storage, 'source-revision-trees') ? stagingCapacity : 60_000_000_000;
        return { device: path, availableBytes: capacity, totalBytes: capacity };
      },
    });
    const broker = createAdmissionBroker({
      root: native.admissionRoot,
      oldLockPath: join(root, 'legacy-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB, totalMemoryKiB }),
      readHostMemory: () => ({ hostAvailableMemoryKiB: availableMemoryKiB, hostTotalMemoryKiB: totalMemoryKiB }),
      readCpuCapacity: () => 16,
      readRotationalDisk: () => true,
      readIoFullPressure: () => 0,
      admitDisk: request => {
        requestedClasses.push(request.resourceClass);
        return disk(request);
      },
      checkDisk: disk,
    });
    await broker.start();
    t.after(() => broker.close());
    const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
    const { renderCommandReplicaOwner } = await import('./remote_commands.mjs');
    const repoDir = join(root, 'basis');
    const workerRepoDir = join(root, 'incompatible-lender');
    const installLog = join(root, 'install-log');
    const postinstallLog = join(root, 'ui-postinstall-log');
    const uiOutput = 'node_modules/react-native-enriched-markdown/lib/module/web/streamingReveal.js';
    const baseEnv = buildNativeAdmissionFixtureEnv();
    const { binDir } = writeFakeBin({ root, name: 'pnpm', content: `#!${process.execPath}
const { appendFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
if (process.argv[2] === '--version') { console.log('12.14.0'); process.exit(0); }
if (process.argv.includes('postinstall:real')) {
  const linuxProcess = pid => {
    const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
    const [, parent, group] = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
    return { parent, group };
  };
  const leaf = linuxProcess(process.pid);
  let ancestor = leaf.parent;
  // The evaluator runs at the basis, while pnpm runs in the revision staging tree.
  while (Number(ancestor) > 1 && readlinkSync('/proc/' + ancestor + '/cwd') !== ${JSON.stringify(repoDir)}) {
    ancestor = linuxProcess(ancestor).parent;
  }
  writeFileSync(${JSON.stringify(postinstallLog)}, JSON.stringify({
    evaluatorGroup: Number(ancestor) > 1 ? linuxProcess(ancestor).group : null,
    postinstallGroup: leaf.group,
    slot: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT || null,
    writer: existsSync(process.env.FIXTURE_DEPENDENCY_WRITER),
  }));
  const output = ${JSON.stringify(uiOutput)};
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, 'prepared by UI postinstall');
  process.exit(0);
}
if (process.argv[2] !== 'install') process.exit(97);
appendFileSync(${JSON.stringify(installLog)}, JSON.stringify({
  slot: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT || null,
  writer: existsSync(process.env.FIXTURE_DEPENDENCY_WRITER),
}) + '\\n');
mkdirSync('node_modules', { recursive: true });
writeFileSync('node_modules/installed.txt', 'basis dependency');
` });
    const baseInstallEnv = {
      ...baseEnv, PATH: [binDir, dirname(process.execPath), baseEnv.PATH].join(delimiter),
      HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: root,
      HAPPIER_STACK_HOME_DIR: join(root, 'home'), HAPPIER_STACK_STORAGE_DIR: storage,
      HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '20000000000',
      HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0',
      HAPPIER_STACK_PM_CACHE_BASE_DIR: join(root, 'cache'), HAPPIER_STACK_ENV_FILE: '',
      HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: native.admissionRoot,
      HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: 'fixture',
      HAPPIER_BUILD_DEPENDENCY_CUSTODY: '', HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0',
      npm_execpath: '', npm_node_execpath: '',
    };
    baseInstallEnv.FIXTURE_DEPENDENCY_WRITER = resolveDependencyRefreshLockPath(repoDir, baseInstallEnv);
    for (const checkout of [repoDir, workerRepoDir]) {
      await mkdir(checkout);
      await writeFile(join(checkout, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
      await writeFile(join(checkout, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
      await writeFile(join(checkout, 'pnpm-lock.yaml'), `# ${checkout}\n`);
    }
    await mkdir(join(repoDir, '.happier'));
    await writeFile(join(repoDir, '.happier/command-replica.json'), renderCommandReplicaOwner({ repoDir, executorRepoDir: workerRepoDir }));
    const uiDir = join(repoDir, 'apps/ui');
    await mkdir(uiDir, { recursive: true });
    await writeFile(join(uiDir, 'package.json'), JSON.stringify({
      name: '@happier-dev/app', scripts: { 'postinstall:real': 'node postinstall.mjs' },
    }));
    const cancellation = new AbortController();
    const invoke = async (env = baseInstallEnv) => await withRemoteValidationDependencies({
      repoDir, workerRepoDir, env, signal: AbortSignal.any([t.signal, cancellation.signal]), log: () => {},
    }, async ({ borrowed, env: payloadEnv }) => {
      assert.equal(borrowed, true);
      assert.equal(payloadEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, undefined);
      const { slot } = JSON.parse(await readFile(installLog, 'utf8'));
      const slotPrefix = 'slot-' + Number(slot).toString(36) + '-';
      assert.equal((await readdir(native.admissionRoot)).some(name => name.startsWith(slotPrefix)), false,
        'the basis install slot listener must close before payload dispatch');
      assert.equal(isDependencyRefreshLockActive({ installDir: repoDir, env }), true, 'the mounted view retains its writer');
      assert.equal(await readFile(join(repoDir, uiOutput), 'utf8'), 'prepared by UI postinstall');
      return await readFile(join(repoDir, 'node_modules/installed.txt'), 'utf8');
    });
    await assert.rejects(invoke(), { code: 'HSTACK_DISK_UNAVAILABLE' });
    // Exact phase workers already own their validation slot when preparing a basis.
    await runHostAdmittedTask({ className: 'focused-validation', repoDir, env: baseInstallEnv },
      async admittedEnv => {
        await assert.rejects(invoke(admittedEnv), { code: 'HSTACK_DISK_UNAVAILABLE' });
      });
    await assert.rejects(access(installLog), { code: 'ENOENT' });
    assert.equal(isDependencyRefreshLockActive({ installDir: repoDir, env: baseInstallEnv }), false);
    stagingCapacity = 60_000_000_000;
    availableMemoryKiB = 1;
    requestedClasses.length = 0;
    let settled = false;
    const cold = invoke().then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
    const replicaHeld = Promise.withResolvers();
    const releaseReplica = Promise.withResolvers();
    const coldWaitingForReplica = Promise.withResolvers();
    const write = process.stderr.write;
    t.mock.method(process.stderr, 'write', function (chunk, ...args) {
      const message = String(chunk);
      if (message.includes(baseInstallEnv.FIXTURE_DEPENDENCY_WRITER) && message.includes('waiting for dependency refresh lock')) {
        coldWaitingForReplica.resolve();
      }
      return write.call(this, chunk, ...args);
    });
    let warm, precedingValidation;
    try {
      while (!settled && broker.status().waitingCount === 0) await delay(10, undefined, { signal: t.signal });
      if (settled) {
        const { error } = await cold;
        const launches = await readFile(installLog, 'utf8').catch(cause => {
          if (cause.code === 'ENOENT') return '';
          throw cause;
        });
        if (error && !launches) throw error;
        assert.fail(`basis installation ran before admission: ${launches.trim()}`);
      }
      assert.equal(broker.status().waitingCount, 1, 'a mismatched lender must send the real basis install to admission');
      assert.equal(isDependencyRefreshLockActive({ installDir: repoDir, env: baseInstallEnv }), false);
      await assert.rejects(access(installLog), { code: 'ENOENT' });
      // Another replica validation can acquire the view while the cold run is
      // queued for capacity. It retains the writer through its read payload.
      precedingValidation = withDependencyRefreshLock({ installDir: repoDir, env: baseInstallEnv, signal: t.signal }, async () => {
        replicaHeld.resolve();
        await releaseReplica.promise;
      });
      await replicaHeld.promise;
      availableMemoryKiB = totalMemoryKiB;
      await Promise.race([
        coldWaitingForReplica.promise,
        cold.then(() => assert.fail('the cold run must wait for the replica writer')),
      ]);
      await assert.rejects(access(installLog), { code: 'ENOENT' });
      const unrelatedResult = await runAdmittedTask({
        root: native.admissionRoot, machine: 'fixture', className: 'source-replica', floorKiB: 1024,
        repoDir: workerRepoDir, env: baseInstallEnv, signal: t.signal, noWait: true,
        cacheBaseDir: baseInstallEnv.HAPPIER_STACK_PM_CACHE_BASE_DIR, requiredAdditionalBytes: 4096,
      }, async () => 'independent writer admitted');
      assert.equal(unrelatedResult, 'independent writer admitted');
      releaseReplica.resolve();
      await precedingValidation;
      const { value, error } = await cold;
      if (error) throw error;
      assert.equal(value, 'basis dependency');
      const installed = await readFile(installLog, 'utf8');
      const launch = JSON.parse(installed);
      assert.ok(launch.slot);
      assert.equal(launch.writer, true);
      const postinstall = JSON.parse(await readFile(postinstallLog, 'utf8'));
      assert.ok(postinstall.evaluatorGroup, 'the UI package manager runs below the basis evaluator');
      assert.equal(postinstall.postinstallGroup, postinstall.evaluatorGroup,
        'the evaluator must drain its UI package manager in the same process group');
      assert.equal(postinstall.slot, launch.slot, 'UI postinstall inherits the basis installer grant');
      assert.equal(postinstall.writer, true);
      assert.ok(requestedClasses.includes('dependency-install'));
      const completedRequestCount = requestedClasses.length;
      while (broker.status().activeCount > 0) await delay(10, undefined, { signal: t.signal });
      availableMemoryKiB = 1;
      warm = invoke();
      assert.equal(await warm, 'basis dependency');
      assert.equal(await readFile(installLog, 'utf8'), installed);
      assert.equal(requestedClasses.length, completedRequestCount, 'warm reuse requires no installer admission');
    } finally {
      cancellation.abort();
      releaseReplica.resolve();
      await Promise.allSettled([cold, warm, precedingValidation]);
    }
  });

for (const mode of ['live', 'artifact']) {
  test(`protocol preparation uses the target generator in ${mode} mode`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'hstack-protocol-target-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const packageRoot = join(root, 'packages/protocol');
    await mkdir(join(packageRoot, 'scripts'), { recursive: true });
    await mkdir(join(packageRoot, 'src'));
    const manifest = '{"name":"target-protocol","exports":{"./historical":"./src/index.ts"}}\n';
    await writeFile(join(packageRoot, 'package.json'), manifest);
    await writeFile(join(packageRoot, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"},"include":["src/**/*.ts"]}');
    await writeFile(join(packageRoot, 'src/index.ts'), 'export const target = true;');
    await writeFile(join(packageRoot, 'export-aliases.json'), '{}');
    await writeFile(join(packageRoot, 'scripts/generate-exports.mjs'), `
      import { writeFile } from 'node:fs/promises';
      import { delimiter, dirname, join } from 'node:path';
      export async function prepareProtocolExports({ packageRoot, publicationMode }) {
        await writeFile(join(packageRoot, 'target-generator.json'), JSON.stringify({ packageRoot, publicationMode }));
      }
    `);
    const result = spawnSync(process.execPath, [entry, '--prepare-protocol-exports', root,
      ...(mode === 'artifact' ? ['--artifact'] : [])], { encoding: 'utf8',
      env: { ...process.env, CI: '', HAPPIER_DEV_TARGET_EXECUTION: '', npm_lifecycle_event: '' } });
    assert.equal(result.status, 0, result.stderr);
    // The primary generator rewrites this valid manifest in live mode.
    assert.equal(await readFile(join(packageRoot, 'package.json'), 'utf8'), manifest);
    assert.deepEqual(JSON.parse(await readFile(join(packageRoot, 'target-generator.json'), 'utf8')),
      { packageRoot, publicationMode: mode });
  });
}

test('protocol preparation leaves a Yarn checkout without a generator unchanged when executor Protocol dist is missing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-protocol-no-generator-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), '{"private":true,"packageManager":"yarn@1.22.22"}');
  const packageRoot = join(root, 'packages/protocol');
  await mkdir(packageRoot, { recursive: true });
  const manifest = '{"exports":{"./historical":"./historical.js"}}\n';
  await writeFile(join(packageRoot, 'package.json'), manifest);
  // Model an executor whose cli-common is ahead of its Protocol publication.
  const missingDist = join(root, 'missing-dist.mjs');
  await writeFile(missingDist, `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(specifier, context, nextResolve) {
        return nextResolve(specifier === '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1'
          ? new URL('./dist/connectivity/iroh/endpointDescriptorV1.js', import.meta.url).href : specifier, context);
      }
    });
  `);
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(missingDist).href, entry, '--prepare-protocol-exports', root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(packageRoot, 'package.json'), 'utf8'), manifest);
});

// Only the external installer is replaced: dependency admission, readiness,
// publication and the target generator all run through their real owners.
test('different basis lockfiles share only their own install across sibling commands', {
  skip: process.platform === 'win32' ? 'POSIX installer executable fixture' : false,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-protocol-cold-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
  await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  for (const name of ['stack', 'ui', 'server']) {
    await mkdir(join(root, 'apps', name), { recursive: true });
    await writeFile(join(root, 'apps', name, 'package.json'), '{}');
  }
  const protocol = join(root, 'packages/protocol');
  await mkdir(join(protocol, 'scripts'), { recursive: true });
  await writeFile(join(protocol, 'package.json'), '{"name":"@happier-dev/protocol","type":"module"}');
  await writeFile(join(protocol, 'scripts/generate-exports.mjs'), `
    import { once } from 'node:events';
    import { stat, writeFile } from 'node:fs/promises';
    import { ready } from 'generator-tool';
    export async function prepareProtocolExports({ packageRoot, signal, env }) {
      const { ino } = await stat(new URL('../../node_modules/generator-tool/index.js', 'file://' + packageRoot + '/'));
      await writeFile(packageRoot + '/prepared', JSON.stringify({ ready, ino }));
      if (env.FIXTURE_WAIT_FOR_ABORT === '1') await once(signal, 'abort');
    }
  `);
  const bin = join(root, 'bin');
  await mkdir(bin);
  const installLog = join(root, 'install.log');
  const storage = join(root, 'stack-state');
  await writeFile(join(bin, 'pnpm'), `#!${process.execPath}
    const fs = require('node:fs');
    if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
    if (!process.argv.includes('install')) process.exit(8);
    const dep = process.cwd() + '/node_modules/generator-tool';
    if (fs.existsSync(dep)) process.exit(27); // A warm reader must not reinstall.
    fs.mkdirSync(dep, { recursive: true });
    fs.writeFileSync(dep + '/package.json', JSON.stringify({type:'module',exports:'./index.js'}));
    const lockfile = fs.readFileSync('pnpm-lock.yaml', 'utf8');
    fs.appendFileSync(${JSON.stringify(installLog)}, JSON.stringify(lockfile) + String.fromCharCode(10));
    fs.writeFileSync(dep + '/index.js', 'export const ready = ' + JSON.stringify(lockfile) + ';');
  `);
  await chmod(join(bin, 'pnpm'), 0o755);
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH,
    HAPPIER_STACK_STORAGE_DIR: storage, HAPPIER_STACK_HOME_DIR: join(root, 'home'),
      CI: '', HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_STACK_SKIP_REFRESH_DEPS: '',
      HAPPIER_STACK_DISABLE_REFRESH_DEPS: '', npm_execpath: '', npm_lifecycle_event: '' };
  const prepare = repository => spawnSync(process.execPath, [entry, '--prepare-protocol-exports', repository], {
    encoding: 'utf8', env,
  });
  const lender = await mkdtemp(join(tmpdir(), 'hstack-protocol-lender-'));
  t.after(() => rm(lender, { recursive: true, force: true }));
  await cp(root, lender, { recursive: true });
  const tool = join(lender, 'node_modules/generator-tool');
  await mkdir(tool, { recursive: true });
  await writeFile(join(tool, 'package.json'), JSON.stringify({ type: 'module', exports: './index.js' }));
  await writeFile(join(tool, 'index.js'), 'export const ready = true;');
  await mkdir(join(lender, 'node_modules/@tools/probe'), { recursive: true });
  const { installIdentity } = await inspectDependencyRefresh({ installDir: lender });
  await publishDependencyRefreshMarker({ installDir: lender, identity: installIdentity });
  const options = { repository: root, executorRepository: lender };
  await prepareCommandProtocolExports(options);
  assert.deepEqual(JSON.parse(await readFile(join(protocol, 'prepared'), 'utf8')), {
    ready: true, ino: (await stat(join(tool, 'index.js'))).ino,
  });
  await assert.rejects(access(join(root, 'node_modules')), { code: 'ENOENT' });
  await assert.rejects(access(join(protocol, 'node_modules')), { code: 'ENOENT' });

  await rm(join(protocol, 'prepared'));
  const cancellation = new AbortController();
  const preparation = assert.rejects(
    prepareCommandProtocolExports({ ...options, env: { ...process.env, FIXTURE_WAIT_FOR_ABORT: '1' }, signal: cancellation.signal }), { name: 'AbortError' },
  );
  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      const prepared = await access(join(protocol, 'prepared')).then(() => true, () => false);
      if (prepared) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await access(join(protocol, 'prepared'));
    assert.equal((await stat(join(root, 'node_modules/generator-tool/index.js'))).ino,
      (await stat(join(tool, 'index.js'))).ino);
    const successor = prepareCommandProtocolExports(options).then(
      () => ({ completed: true }), error => ({ error }),
    );
    cancellation.abort();
    await preparation;
    assert.deepEqual(await successor, { completed: true });
  } finally {
    cancellation.abort();
    await preparation;
  }
  await assert.rejects(access(join(root, 'node_modules')), { code: 'ENOENT' });
  await assert.rejects(access(join(protocol, 'node_modules')), { code: 'ENOENT' });
  assert.match(await readFile(join(tool, 'index.js'), 'utf8'), /ready/u);

  const sameBasis = await mkdtemp(join(tmpdir(), 'hstack-protocol-same-basis-'));
  t.after(() => rm(sameBasis, { recursive: true, force: true }));
  await cp(root, sameBasis, { recursive: true });
  const basisLock = 'lockfileVersion: 9\nsettings: { excludeLinksFromLockfile: true }\n';
  for (const checkout of [root, sameBasis]) await writeFile(join(checkout, 'pnpm-lock.yaml'), basisLock);
  await symlink(join(lender, 'node_modules'), join(sameBasis, 'node_modules'), 'dir');
  const fresh = prepare(root);
  assert.equal(fresh.status, 0, fresh.stderr);
  const prepared = JSON.parse(await readFile(join(protocol, 'prepared'), 'utf8'));
  assert.equal(prepared.ready, basisLock);
  const cached = prepare(sameBasis);
  assert.equal(cached.status, 0, cached.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(sameBasis, 'packages/protocol/prepared'), 'utf8')), prepared);
  assert.equal(await readFile(installLog, 'utf8'), JSON.stringify(basisLock) + '\n');
  assert.equal(await readlink(join(sameBasis, 'node_modules')), join(lender, 'node_modules'));
  assert.equal(await readFile(join(tool, 'index.js'), 'utf8'), 'export const ready = true;');
  await assert.rejects(access(join(root, 'node_modules')), { code: 'ENOENT' });
});

// A private sibling worktree borrows its owner's node_modules. Publication
// imports the lender's tools as installed; the worker replica installs its
// own tree, so routing such a worktree needs no controller-side install.
test('borrowed sibling publishes exports with its lender tools without installing', {
  skip: process.platform === 'win32' ? 'POSIX installer executable fixture' : false,
}, async t => {
  const base = await mkdtemp(join(tmpdir(), 'hstack-protocol-borrowed-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const lender = join(base, 'owner');
  const tool = join(lender, 'node_modules', 'generator-tool');
  await mkdir(tool, { recursive: true });
  await writeFile(join(tool, 'package.json'), JSON.stringify({ type: 'module', exports: './index.js' }));
  await writeFile(join(tool, 'index.js'), 'export const ready = "lender";');
  const root = join(base, 'worktree');
  await mkdir(root);
  await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
  await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await symlink(join('..', 'owner', 'node_modules'), join(root, 'node_modules'));
  const protocol = join(root, 'packages/protocol');
  await mkdir(join(protocol, 'scripts'), { recursive: true });
  await writeFile(join(protocol, 'package.json'), '{"name":"@happier-dev/protocol","type":"module"}');
  await writeFile(join(protocol, 'scripts/generate-exports.mjs'), `
    import { writeFile } from 'node:fs/promises';
    import { ready } from 'generator-tool';
    export async function prepareProtocolExports({ packageRoot }) {
      await writeFile(packageRoot + '/prepared', String(ready));
    }
  `);
  const bin = join(base, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'pnpm'), '#!/bin/sh\nexit 9\n'); // The borrowed tree is never installed into.
  await chmod(join(bin, 'pnpm'), 0o755);
  for (const name of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'packages/protocol/package.json']) {
    await mkdir(join(lender, name, '..'), { recursive: true });
    await writeFile(join(lender, name), await readFile(join(root, name)));
  }
  const { installIdentity } = await inspectDependencyRefresh({ installDir: lender });
  await publishDependencyRefreshMarker({ installDir: lender, identity: installIdentity });
  const result = spawnSync(process.execPath, [entry, '--prepare-protocol-exports', root], {
    encoding: 'utf8', env: { ...process.env, PATH: bin + delimiter + process.env.PATH,
      CI: '', HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_STACK_SKIP_REFRESH_DEPS: '',
      HAPPIER_STACK_DISABLE_REFRESH_DEPS: '', npm_execpath: '', npm_lifecycle_event: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(protocol, 'prepared'), 'utf8'), 'lender');
});

test('cold worker dependency installation preserves the disk owner floor refusal and leaves admitted loans usable', {
  skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
}, async t => {
  const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
  const { root } = await createTempFixture(t, { prefix: 'hstack-dependency-floor-' });
  const commandTemp = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(commandTemp, { recursive: true, force: true }));
  const workerRepoDir = join(root, 'worker'), repoDir = join(root, 'replica');
  const bin = join(root, 'bin');
  await Promise.all([workerRepoDir, repoDir, bin].map(path => mkdir(path)));
  for (const repo of [workerRepoDir, repoDir]) {
    await writeFile(join(repo, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
    await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages: []\n');
    await writeFile(join(repo, 'pnpm-lock.yaml'), '# matching installation\n');
  }
  await mkdir(join(workerRepoDir, 'node_modules'));
  await writeFile(join(workerRepoDir, 'node_modules/installed-tool'), 'admitted dependency');
  const installerStarted = join(root, 'installer-started');
  await writeFile(join(bin, 'pnpm'), `#!/bin/sh\nif [ "$1" = --version ]; then printf '12.14.0\\n'; exit 0; fi\nprintf invoked > '${installerStarted}'\nexit 91\n`, { mode: 0o700 });
  const native = await installNativeAdmissionFixture({ root });
  const memoryKiB = 64 * 1024 * 1024;
  const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: 'fixture', availableBytes: 65_536, totalBytes: 1_000_000_000 }),
  });
  const broker = createAdmissionBroker({ root: native.admissionRoot, oldLockPath: join(root, 'legacy.lock'),
    sampleResources: async () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }),
    readHostMemory: () => ({ hostAvailableMemoryKiB: memoryKiB, hostTotalMemoryKiB: memoryKiB }),
    readCpuCapacity: () => 16, admitDisk: disk, checkDisk: disk });
  await broker.start();
  t.after(() => broker.close());
  const env = { ...buildNativeAdmissionFixtureEnv(), PATH: bin + delimiter + process.env.PATH,
    HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: native.admissionRoot,
    HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: 'fixture', HAPPIER_STACK_HOME_DIR: join(root, 'home'),
    HAPPIER_STACK_STORAGE_DIR: join(root, 'storage'), HAPPIER_STACK_PM_CACHE_BASE_DIR: join(root, 'cache'),
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: commandTemp,
    HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '131072' };
  const { installIdentity } = await inspectDependencyRefresh({ installDir: workerRepoDir, env });
  await publishDependencyRefreshMarker({ installDir: workerRepoDir, identity: installIdentity });
  const call = run => withRemoteValidationDependencies({ repoDir, workerRepoDir, env, log: () => {} }, run);
  await call(async ({ borrowed }) => {
    assert.equal(borrowed, true);
    assert.equal(await readFile(join(repoDir, 'node_modules/installed-tool'), 'utf8'), 'admitted dependency');
  });
  await writeFile(join(repoDir, 'pnpm-lock.yaml'), '# cold dependency identity\n');
  await assert.rejects(call(() => assert.fail('refused installation must never launch validation')),
    { code: 'HSTACK_DISK_UNAVAILABLE' });
  await assert.rejects(access(installerStarted), { code: 'ENOENT' });
  await assert.rejects(stat(join(repoDir, 'node_modules')), { code: 'ENOENT' });
  assert.equal(await readFile(join(workerRepoDir, 'node_modules/installed-tool'), 'utf8'), 'admitted dependency');
});

test('finite worker validation keeps private links and caches and recovers interrupted views', {
  skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
}, async t => {
  const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
  const root = await mkdtemp(join(tmpdir(), 'hstack-finite-reader-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lender = join(root, 'worker');
  const packet = join(root, 'packet');
  const commandTemp = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(commandTemp, { recursive: true, force: true }));
  const packageDir = 'packages/example';
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: join(root, 'home'),
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: commandTemp };
  for (const repo of [lender, packet]) {
    await mkdir(join(repo, packageDir), { recursive: true });
    await writeFile(join(repo, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
    await writeFile(join(repo, 'pnpm-lock.yaml'), '# same worker installation\n');
    await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    await writeFile(join(repo, packageDir, 'package.json'), JSON.stringify({ name: '@happier-dev/example' }));
    await writeFile(join(repo, packageDir, 'owner'), repo);
  }
  const lenderTool = join(lender, 'node_modules', '@tools', 'configured', 'index.cjs');
  await mkdir(dirname(lenderTool), { recursive: true });
  await writeFile(lenderTool, 'module.exports = 42;');
  const selected = await inspectDependencyRefresh({ installDir: lender, env });
  await publishDependencyRefreshMarker({ installDir: lender, identity: selected.installIdentity });

  const packetModules = join(packet, 'node_modules');
  const packageModules = join(packet, packageDir, 'node_modules');
  const verifyBorrow = async ({ borrowed, env: packetEnv }) => {
    assert.equal(borrowed, true);
    assert.equal(packetEnv.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR, lender);
    assert.equal((await stat(join(packetModules, '@tools/configured/index.cjs'))).ino, (await stat(lenderTool)).ino);
    assert.equal(await readFile(join(packetModules, '@happier-dev/example/owner'), 'utf8'), packet);
    await mkdir(join(packageModules, '.cache'));
    assert.deepEqual(await readdir(join(packet, packageDir)).then(names => names.sort()), ['node_modules', 'owner', 'package.json']);
  };
  const checkRetired = async () => {
    await assert.rejects(stat(packetModules), { code: 'ENOENT' });
    await assert.rejects(stat(packageModules), { code: 'ENOENT' });
    assert.equal(await readFile(lenderTool, 'utf8'), 'module.exports = 42;');
  };
  const call = (run, signal) => withRemoteValidationDependencies({
    repoDir: packet, workerRepoDir: lender, env, signal, log: () => {},
  }, run);
  await call(verifyBorrow);
  await checkRetired();

  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const first = call(async options => {
    await verifyBorrow(options);
    ready.resolve();
    await release.promise;
  });
  await ready.promise;
  let secondStarted = false;
  const second = call(async options => {
    secondStarted = true;
    if (options.borrowed) await verifyBorrow(options);
    return options.borrowed;
  });
  // A second request must queue behind custody and cannot dispatch a
  // bootstrap through the first request's mounted tools.
  await new Promise(resolve => setTimeout(resolve, 25));
  const ranConcurrently = secondStarted;
  release.resolve();
  const [, borrowedAgain] = await Promise.all([first, second]);
  assert.equal(borrowedAgain, true);
  assert.equal(ranConcurrently, false);
  await checkRetired();

  const controller = new AbortController();
  const failure = new Error('cancelled by existing run owner');
  await assert.rejects(call(async options => {
    await verifyBorrow(options);
    controller.abort(failure);
    controller.signal.throwIfAborted();
  }, controller.signal), error => error === failure);
  await checkRetired();

  const lenderCache = join(lender, 'node_modules', '.vite');
  await mkdir(lenderCache);
  await writeFile(join(lenderCache, 'before'), 'worker cache bytes');
  const snapshot = async directory => Object.fromEntries(await Promise.all((await readdir(directory, { recursive: true, withFileTypes: true }))
    .map(async entry => {
      const path = join(entry.parentPath, entry.name);
      const content = entry.isFile() ? await readFile(path, 'base64') : entry.isSymbolicLink() ? await readlink(path) : null;
      return [path.slice(directory.length), content];
    })));
  await writeFile(join(packet, 'reader.test.mjs'), "import { test, expect } from 'vitest'; test('reader', () => expect(42).toBe(42));");
  const vitest = fileURLToPath(new URL('../../../../../node_modules/vitest/vitest.mjs', import.meta.url));
  await symlink(dirname(vitest), join(lender, 'node_modules', 'vitest'), 'dir');
  const before = await snapshot(lender);
  await call(async ({ borrowed, env }) => {
    assert.equal(borrowed, true);
    const result = spawnSync(process.execPath, [vitest, 'run', 'reader.test.mjs', '--maxWorkers=1'], {
      cwd: packet, env, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const writes = await snapshot(join(packetModules, '.vite'));
    assert.ok(Object.keys(writes).some(path => path.endsWith('/results.json')));
  });
  assert.deepEqual(await snapshot(lender), before, 'real Vitest must leave the lender byte-unchanged');
  await checkRetired();

  const installLog = join(root, 'worker-installs');
  const pnpm = join(root, 'pnpm');
  await writeFile(pnpm, `#!${process.execPath}
    const fs = require('node:fs');
    if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
    if (!process.argv.includes('install')) process.exit(8);
    const lockfile = fs.readFileSync('pnpm-lock.yaml', 'utf8');
    fs.appendFileSync(${JSON.stringify(installLog)}, lockfile);
    const tool = 'node_modules/@tools/configured';
    fs.mkdirSync(tool, { recursive: true });
    fs.writeFileSync(tool + '/index.cjs', lockfile);
  `, { mode: 0o755 });
  env.PATH = root + delimiter + env.PATH;
  env.HAPPIER_STACK_STORAGE_DIR = join(root, 'stack-state');
  const basisLock = '# different dependencies\n';
  await writeFile(join(packet, 'pnpm-lock.yaml'), basisLock);
  const secondPacket = join(root, 'second-packet');
  await cp(packet, secondPacket, { recursive: true });
  for (const repoDir of [packet, secondPacket]) {
    await withRemoteValidationDependencies({ repoDir, workerRepoDir: lender, env }, async ({ borrowed }) => {
      assert.equal(borrowed, true);
      assert.equal(await readFile(join(repoDir, 'node_modules/@tools/configured/index.cjs'), 'utf8'), basisLock);
      assert.equal(await readFile(join(repoDir, 'node_modules/@happier-dev/example/owner'), 'utf8'), packet);
    });
    await assert.rejects(stat(join(repoDir, 'node_modules')), { code: 'ENOENT' });
  }
  assert.equal(await readFile(installLog, 'utf8'), basisLock, 'second basis does not run pnpm');
  await checkRetired();
  await writeFile(join(packet, 'pnpm-lock.yaml'), '# same worker installation\n');

  const interruptedTemp = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(interruptedTemp, { recursive: true, force: true }));
  const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { withRemoteValidationDependencies } from ${JSON.stringify(new URL('./remote_validation_dependency_view.mjs', import.meta.url).href)};
    const [repoDir, workerRepoDir] = process.argv.slice(1);
    await withRemoteValidationDependencies({ repoDir, workerRepoDir }, ({ borrowed }) => {
      if (!borrowed) process.exit(3);
      process.kill(process.pid, 'SIGKILL');
    });
  `, packet, lender], { env: { ...env, TMPDIR: interruptedTemp, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: interruptedTemp }, encoding: 'utf8' });
  assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr || interrupted.stdout);
  assert.ok((await stat(packetModules)).isDirectory());
  const refreshed = await withDependencyRefresh({
    installDir: packet, env: { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '0' },
  }, async () => {
    await checkRetired();
    await mkdir(packetModules);
    await writeFile(join(packetModules, 'private-install'), 'fresh ordinary preparation');
  });
  assert.equal(refreshed.refreshed, true);
  assert.equal(await readFile(join(packetModules, 'private-install'), 'utf8'), 'fresh ordinary preparation');
  assert.deepEqual(await snapshot(lender), before);
  await assert.rejects(stat(interruptedTemp), { code: 'ENOENT' });
});

test('a parked worker command shares its pinned view and delays replacing its checkout view', {
  skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
  timeout: 15_000,
}, async t => {
  const { renderCommandReplicaOwner } = await import('./remote_commands.mjs');
  const { root } = await createTempFixture(t, { prefix: 'hstack-shared-reader-' });
  const worker = join(root, 'worker');
  const firstReplica = join(root, 'first');
  const otherReplica = join(root, 'other');
  const launcher = fileURLToPath(new URL('./remote_validation_dependency_view.mjs', import.meta.url));
  const prepare = async (repo, identity) => {
    await mkdir(join(repo, '.happier'), { recursive: true });
    await writeFile(join(repo, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
    await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    await writeFile(join(repo, 'pnpm-lock.yaml'), '# ' + identity);
    await writeFile(join(repo, '.happier/command-replica.json'), renderCommandReplicaOwner({ repoDir: repo, executorRepoDir: worker }));
    const protocol = join(repo, 'packages/protocol');
    await mkdir(join(protocol, 'scripts'), { recursive: true });
    await writeFile(join(protocol, 'package.json'), '{"name":"@happier-dev/protocol","type":"module"}');
    await writeFile(join(protocol, 'scripts/generate-exports.mjs'), `
      import witness from '@fixture/witness';
      import { writeFile } from 'node:fs/promises';
      export const prepareProtocolExports = ({ packageRoot }) => writeFile(packageRoot + '/prepared', witness);
    `);
  };
  await prepare(worker, 'first installation');
  await prepare(firstReplica, 'first installation');
  await prepare(otherReplica, 'second installation');
  const installLog = join(root, 'install-log');
  const { binDir } = writeFakeBin({ root, name: 'pnpm', content: `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
if (!process.argv.includes('install')) process.exit(97);
const value = fs.readFileSync('pnpm-lock.yaml', 'utf8');
fs.appendFileSync(${JSON.stringify(installLog)}, value + '\\n');
fs.mkdirSync('node_modules/@fixture/witness', { recursive: true });
fs.writeFileSync('node_modules/@fixture/witness/package.json', '{"name":"witness","version":"1.0.0","main":"index.cjs"}');
fs.writeFileSync('node_modules/@fixture/witness/index.cjs', 'module.exports = ' + JSON.stringify(value));
` });
  const env = {
    ...process.env, PATH: [binDir, dirname(process.execPath), process.env.PATH].join(delimiter),
    HAPPIER_STACK_HOME_DIR: join(root, 'home'), HAPPIER_STACK_STORAGE_DIR: join(root, 'storage'),
    HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0', HAPPIER_STACK_SKIP_REFRESH_DEPS: '0',
    HAPPIER_DEV_TARGET_EXECUTION: '0', HAPPIER_BUILD_DEPENDENCY_CUSTODY: '', npm_execpath: '', npm_node_execpath: '',
  };
  for (const repoDir of [firstReplica, otherReplica]) {
    await prepareRevisionInstall({ baseDir: repoDir, treesRoot: basisTreesRoot(env), workspaceDirs: ['packages/protocol'], env, signal: t.signal });
  }
  const fixture = `
    const { execFileSync } = require('node:child_process');
    const { readFileSync } = require('node:fs');
    execFileSync(process.execPath, [${JSON.stringify(entry)}, '--prepare-protocol-exports', process.cwd()], { stdio: 'inherit' });
    const read = () => readFileSync(require.resolve('@fixture/witness'), 'utf8');
    console.log(require('@fixture/witness'));
    const before = read();
    if (process.argv[1] === 'park') {
      process.stdin.resume();
      process.stdin.on('end', () => { if (read() !== before) process.exitCode = 89; });
    }
  `;
  const start = async (repo, mode) => {
    const scratch = await mkdtemp('/var/tmp/hstack-');
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const child = spawn(process.execPath, [launcher, repo, worker, '--', process.execPath, '-e', fixture, mode], {
      cwd: repo, env: { ...env, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch },
    });
    let stdout = '';
    let stderr = '';
    const ready = Promise.withResolvers();
    child.stdout.on('data', data => {
      stdout += data;
      if (stdout.includes('\n')) ready.resolve(stdout.trim());
    });
    child.stderr.on('data', data => { stderr += data; });
    const completed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => {
        ready.resolve(null);
        resolve({ code, stdout: stdout.trim(), stderr });
      });
    });
    return { ready: ready.promise, completed, release: () => child.stdin.end(), cancel: () => child.kill('SIGTERM') };
  };
  const parked = await start(firstReplica, 'park');
  let compatible;
  let different;
  let replacement;
  try {
    const started = await parked.ready;
    if (started === null) assert.fail((await parked.completed).stderr);
    assert.equal(started, '# first installation');
    const writerActiveDuringPayload = isDependencyRefreshLockActive({ installDir: firstReplica, env });
    compatible = await start(firstReplica, 'read');
    compatible.release();
    different = await start(otherReplica, 'read');
    different.release();
    const pending = Symbol('compatible command waited for the parked payload');
    const results = await Promise.race([Promise.all([compatible.completed, different.completed]), delay(4_000, pending, { ref: false })]);
    assert.notEqual(results, pending, 'a matching command must finish while the first payload stays parked');
    assert.equal(writerActiveDuringPayload, false, 'the payload must hold shared dependency custody');
    assert.equal(results[0].code, 0, results[0].stderr);
    assert.equal(results[0].stdout, '# first installation');
    assert.equal(results[1].code, 0, results[1].stderr);
    assert.equal(results[1].stdout, '# second installation');
    assert.equal((await inspectDependencyRefresh({ installDir: firstReplica, env })).required, true,
      'an ordinary read must not claim the borrowed publication as its own');
    assert.equal(await readFile(join(firstReplica, 'packages/protocol/prepared'), 'utf8'), '# first installation');

    const cancelled = await start(firstReplica, 'park');
    try {
      assert.equal(await cancelled.ready, '# first installation');
    } finally {
      cancelled.cancel();
    }
    const cancellation = await cancelled.completed;
    assert.equal(cancellation.code, 1, cancellation.stderr);
    assert.match(cancellation.stderr, /ABORT_ERR/u);

    await writeFile(join(firstReplica, 'pnpm-lock.yaml'), '# second installation');
    replacement = await start(firstReplica, 'read');
    replacement.release();
    const waitForWriter = async () => {
      while (!isDependencyRefreshLockActive({ installDir: firstReplica, env })) await delay(25, null, { signal: t.signal });
    };
    await Promise.race([waitForWriter(), replacement.ready.then(() => assert.fail('an incompatible view mounted while a reader was active'))]);
  } finally {
    parked.release();
    await Promise.allSettled([parked.completed, compatible?.completed, different?.completed, replacement?.completed]);
  }
  assert.equal((await parked.completed).code, 0, (await parked.completed).stderr);
  const replaced = await replacement.completed;
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.equal(replaced.stdout, '# second installation');
  assert.equal(await readFile(join(firstReplica, 'packages/protocol/prepared'), 'utf8'), '# second installation');
  assert.equal(await readFile(installLog, 'utf8'), '# first installation\n# second installation\n');

  const protocolModules = join(firstReplica, 'packages/protocol/node_modules');
  const remove = fsPromises.rm;
  const failRetirement = t.mock.method(fsPromises, 'rm', async (path, ...args) => {
    await remove(path, ...args);
    // Interrupt the real checkout writer after one mounted scope disappeared.
    if (path === protocolModules) throw Object.assign(new Error('interrupted mount retirement'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(withDependencyRefresh({ installDir: firstReplica, env, signal: t.signal }, async () => {
      assert.fail('refresh must not run through a partially retired view');
    }), { code: 'EIO' });
  } finally {
    failRetirement.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal((await readSharedValidationView(firstReplica)).ready, false,
    'the published root must stop admitting viewers before any scope disappears');
  const recovered = await start(firstReplica, 'read');
  recovered.release();
  const recovery = await recovered.completed;
  assert.equal(recovery.code, 0, recovery.stderr);
  assert.equal(recovery.stdout, '# second installation');

  await withDependencyRefresh({ installDir: firstReplica, env, signal: t.signal }, async () => {
    await assert.rejects(access(protocolModules), { code: 'ENOENT' });
    await mkdir(join(firstReplica, 'node_modules'));
  });
  assert.equal((await inspectDependencyRefresh({ installDir: firstReplica, env })).required, false);
});

for (const basis of ['matching', 'changed', 'linked']) {
  test(`a command replica with ${basis} legacy dependencies uses shared installs and restores its original paths`, {
    skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
  }, async t => {
    const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
    const { renderCommandReplicaOwner } = await import('./remote_commands.mjs');
    const { root } = await createTempFixture(t, { prefix: 'hstack-dependency-legacy-' });
    const commandTemp = await mkdtemp('/var/tmp/hstack-');
    t.after(() => rm(commandTemp, { recursive: true, force: true }));
    const workerRepoDir = join(root, 'worker'), repoDir = join(root, 'replica');
    const packageDir = 'packages/example';
    for (const repo of [workerRepoDir, repoDir]) {
      await mkdir(join(repo, packageDir), { recursive: true });
      await writeFile(join(repo, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
      await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
      await writeFile(join(repo, 'pnpm-lock.yaml'), '# matching installation\n');
      await writeFile(join(repo, packageDir, 'package.json'), '{"name":"@happier-dev/example"}');
      await writeFile(join(repo, packageDir, 'owner'), repo);
    }
    await mkdir(join(repoDir, '.happier'));
    await writeFile(join(repoDir, '.happier/command-replica.json'), renderCommandReplicaOwner({ repoDir, executorRepoDir: workerRepoDir }));
    const workerTool = join(workerRepoDir, 'node_modules/external-tool/index.cjs');
    await mkdir(dirname(workerTool), { recursive: true });
    await writeFile(workerTool, 'shared installation');
    const toolManifest = JSON.stringify({ name: 'external-tool', version: '1.0.0' });
    await writeFile(join(dirname(workerTool), 'package.json'), toolManifest);
    const env = { ...process.env, HAPPIER_STACK_HOME_DIR: join(root, 'home'),
      HAPPIER_STACK_STORAGE_DIR: join(root, 'storage'), HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      HAPPIER_REMOTE_EXEC_COMMAND_TEMP: commandTemp };
    const { installIdentity } = await inspectDependencyRefresh({ installDir: workerRepoDir, env });
    await publishDependencyRefreshMarker({ installDir: workerRepoDir, identity: installIdentity });
    const originals = ['', packageDir].map(dir => join(repoDir, dir, 'node_modules/legacy-tool'));
    for (const original of originals) {
      await mkdir(dirname(original), { recursive: true });
      await writeFile(original, 'original private installation');
    }
    if (basis === 'linked') {
      await writeFile(join(workerRepoDir, 'node_modules/legacy-tool'), 'original private installation');
      await rm(join(repoDir, 'node_modules'), { recursive: true });
      await symlink(join(workerRepoDir, 'node_modules'), join(repoDir, 'node_modules'), 'dir');
    }
    const originalInodes = await Promise.all(originals.map(path => stat(path).then(info => info.ino)));
    let retainedOriginals = originals;
    if (basis === 'changed') {
      const { moveInPlaceInstallationIntoGeneration, retainDependencyGeneration } = await import('../proc/dependency_generations.mjs');
      const generation = await moveInPlaceInstallationIntoGeneration(repoDir);
      retainDependencyGeneration(`${resolveDependencyRefreshLockPath(repoDir, env)}.readers`, generation.name, [process.pid]);
      retainedOriginals = ['', packageDir].map(dir => join(generation.genRoot, dir, 'node_modules/legacy-tool'));
    }
    const installs = join(root, 'installs');
    await writeFile(join(root, 'pnpm'), `#!${process.execPath}
      const fs = require('node:fs');
      if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
      if (!process.argv.includes('install')) process.exit(8);
      fs.appendFileSync(${JSON.stringify(installs)}, process.cwd() + String.fromCharCode(10));
      if (process.cwd() === ${JSON.stringify(repoDir)}) process.exit(97);
      fs.mkdirSync('node_modules/external-tool', { recursive: true });
      fs.writeFileSync('node_modules/external-tool/index.cjs', 'shared installation');
      fs.writeFileSync('node_modules/external-tool/package.json', ${JSON.stringify(toolManifest)});
    `, { mode: 0o755 });
    env.PATH = root + delimiter + env.PATH;
    if (basis === 'changed') await writeFile(join(repoDir, 'pnpm-lock.yaml'), '# changed installation\n');
    const failure = new Error('payload failed');
    for (const fail of [false, true]) {
      const operation = withRemoteValidationDependencies({ repoDir, workerRepoDir, env, log: () => {} }, async ({ borrowed, env: validationEnv }) => {
        assert.equal(borrowed, true, 'legacy paths must not dispatch the private installer');
        assert.equal(await readFile(join(repoDir, 'node_modules/external-tool/index.cjs'), 'utf8'), 'shared installation');
        assert.equal(await readFile(join(repoDir, 'node_modules/@happier-dev/example/owner'), 'utf8'), repoDir);
        for (const original of basis === 'linked' ? originals.slice(1) : originals) {
          await assert.rejects(access(original), { code: 'ENOENT' });
        }
        if (basis === 'changed') {
          assert.deepEqual(await Promise.all(retainedOriginals.map(path => stat(path).then(info => info.ino))), originalInodes);
          for (const original of retainedOriginals) assert.equal(await readFile(original, 'utf8'), 'original private installation');
        }
        const admission = spawnSync(process.execPath, ['--input-type=module', '-e', `
          import { withDependencyConsumption } from ${JSON.stringify(new URL('../proc/dependency_refresh.mjs', import.meta.url).href)};
          import assert from 'node:assert/strict';
          import { join } from 'node:path';
          import { resolveInstalledRuntimePackage } from ${JSON.stringify(new URL('../../../../../packages/cli-common/workspaceRuntimeDependencies.mjs', import.meta.url).href)};
          const [repoDir, packageDir] = process.argv.slice(1);
          await withDependencyConsumption({ installDir: repoDir, wait: false }, () => {
            const request = {
              packageName: 'external-tool',
              resolveFromPackageJsonPath: join(repoDir, packageDir, 'package.json'),
            };
            assert.equal(resolveInstalledRuntimePackage({ ...request, dereferenceRootDir: repoDir }).packageJson.version, '1.0.0');
            assert.throws(() => resolveInstalledRuntimePackage({
              ...request, dereferenceRootDir: join(repoDir, packageDir),
            }), /outside the caller-approved root/u);
          });
        `, repoDir, packageDir], { env: validationEnv, encoding: 'utf8' });
        assert.equal(admission.status, 0, admission.stderr || admission.stdout);
        if (fail) throw failure;
      });
      if (fail) await assert.rejects(operation, error => error === failure);
      else await operation;
      assert.deepEqual(await Promise.all(originals.map(path => stat(path).then(info => info.ino))), originalInodes);
      for (const original of originals) assert.equal(await readFile(original, 'utf8'), 'original private installation');
    }
    const installationDirs = await readFile(installs, 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error));
    if (basis !== 'changed') assert.equal(installationDirs, '');
    else {
      assert.equal(installationDirs.trim().split('\n').length, 1, 'changed identity installs only once');
      assert.notEqual(installationDirs.trim(), repoDir);
    }
    if (basis === 'matching') {
      const interruptedTemp = await mkdtemp('/var/tmp/hstack-');
      t.after(() => rm(interruptedTemp, { recursive: true, force: true }));
      const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { withRemoteValidationDependencies } from ${JSON.stringify(new URL('./remote_validation_dependency_view.mjs', import.meta.url).href)};
        const [repoDir, workerRepoDir] = process.argv.slice(1);
        await withRemoteValidationDependencies({ repoDir, workerRepoDir }, ({ borrowed }) => {
          if (!borrowed) process.exit(3);
          process.kill(process.pid, 'SIGKILL');
        });
      `, repoDir, workerRepoDir], {
        env: { ...env, TMPDIR: interruptedTemp, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: interruptedTemp }, encoding: 'utf8',
      });
      assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr || interrupted.stdout);
      const holders = (await readdir(join(repoDir, '.happier'))).filter(name => name.startsWith('dependency-view-'));
      assert.equal(holders.length, 1);
      const preserved = originals.map((_, index) => join(repoDir, '.happier', holders[0], `.held-${index}`, 'legacy-tool'));
      assert.deepEqual(await Promise.all(preserved.map(path => stat(path).then(info => info.ino))), originalInodes);
      for (const original of preserved) assert.equal(await readFile(original, 'utf8'), 'original private installation');
      await withRemoteValidationDependencies({ repoDir, workerRepoDir, env, log: () => {} }, async ({ borrowed }) => {
        assert.equal(borrowed, true);
        assert.equal(await readFile(join(repoDir, 'node_modules/external-tool/index.cjs'), 'utf8'), 'shared installation');
      });
      await assert.rejects(access(join(repoDir, 'node_modules')), { code: 'ENOENT' });
      assert.deepEqual(await Promise.all(preserved.map(path => stat(path).then(info => info.ino))), originalInodes);
      for (const original of preserved) assert.equal(await readFile(original, 'utf8'), 'original private installation');
    }
  });
}

test('a replica on another filesystem shares worker dependencies without a private install', {
  skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
}, async t => {
  const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
  const { root } = await createTempFixture(t, { prefix: 'hstack-dependency-filesystems-' });
  const commandTemp = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(commandTemp, { recursive: true, force: true }));
  const repoDir = await mkdtemp('/dev/shm/hstack-dependency-replica-');
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  assert.notEqual((await stat(repoDir)).dev, (await stat(commandTemp)).dev,
    'fixture must exercise two real filesystems');
  const workerRepoDir = join(root, 'worker');
  const packageDir = 'packages/example';
  for (const repo of [workerRepoDir, repoDir]) {
    await mkdir(join(repo, packageDir), { recursive: true });
    await writeFile(join(repo, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
    await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    await writeFile(join(repo, 'pnpm-lock.yaml'), '# compatible dependency inputs\n');
    await writeFile(join(repo, packageDir, 'package.json'), '{"name":"@happier-dev/example"}');
    await writeFile(join(repo, packageDir, 'owner'), repo);
  }
  const tool = join(workerRepoDir, 'node_modules/external-tool/index.cjs');
  await mkdir(dirname(tool), { recursive: true });
  await writeFile(tool, 'module.exports = 42;');
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: join(root, 'home'),
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: commandTemp };
  const { installIdentity } = await inspectDependencyRefresh({ installDir: workerRepoDir, env });
  await publishDependencyRefreshMarker({ installDir: workerRepoDir, identity: installIdentity });
  await withRemoteValidationDependencies({ repoDir, workerRepoDir, env, log: () => {} }, async ({ borrowed }) => {
    assert.equal(borrowed, true, 'a matching install must not dispatch the private installer');
    const mountedTool = await stat(join(repoDir, 'node_modules/external-tool/index.cjs'));
    const installedTool = await stat(tool);
    assert.deepEqual([mountedTool.dev, mountedTool.ino], [installedTool.dev, installedTool.ino]);
    assert.equal(await readFile(join(repoDir, 'node_modules/@happier-dev/example/owner'), 'utf8'), repoDir);
  });
  await assert.rejects(access(join(repoDir, 'node_modules')), { code: 'ENOENT' });
  await assert.rejects(access(join(repoDir, packageDir, 'node_modules')), { code: 'ENOENT' });
  assert.equal(await readFile(tool, 'utf8'), 'module.exports = 42;');
});

test('paired exact validation reuses private Prisma outputs only for matching generator inputs', {
  skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
}, async t => {
  const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
  const { installServerGeneratorFixture, readGeneratedClientFields } = await import('../../testkit/core/server_generator_fixture.mjs');
  const { revisionInstallDir } = await import('../../build/source_revision_install.mjs');
  const root = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, PATH: root + delimiter + process.env.PATH, npm_execpath: '', npm_node_execpath: '',
    HAPPIER_STACK_HOME_DIR: join(root, 'home'), HAPPIER_STACK_STORAGE_DIR: join(root, 'storage'),
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: root, HSTACK_TEST_GENERATOR_LOG: join(root, 'generations') };
  const basis = join(root, 'basis');
  await installServerGeneratorFixture(basis);
  await writeFile(join(basis, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
  await writeFile(join(basis, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(join(basis, 'pnpm-lock.yaml'), '# compatible dependency inputs\n');
  await writeFile(join(basis, 'apps/server/package.json'), '{"name":"@happier-dev/server","scripts":{"generate:providers":"node scripts/generateClients.ts"}}');
  const { installIdentity } = await inspectDependencyRefresh({ installDir: basis, env });
  const install = revisionInstallDir(join(env.HAPPIER_STACK_STORAGE_DIR, 'source-revision-trees'), installIdentity);
  await mkdir(join(install, 'node_modules'), { recursive: true });
  await cp(join(basis, 'apps/server/node_modules/@prisma'), join(install, 'node_modules/@prisma'), { recursive: true, dereference: true });
  await writeFile(join(install, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [], workspaceLinks: {} }));
  // Substitute the package-manager child and the external Prisma compiler. Keep
  // the real view, provider launcher, schema stamp decision and output layout.
  await writeFile(join(root, 'pnpm'), `#!${process.execPath}
    if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
    if (!process.argv.includes('generate:providers')) process.exit(24);
    const { readStaleServerGeneratedClients } = await import('${new URL('../../build/server_generated_clients.mjs', import.meta.url).href}');
    const { generateServerClients } = await import('${new URL('../../testkit/core/server_generator_fixture.mjs', import.meta.url).href}');
    const { existsSync, readFileSync } = await import('node:fs');
    const read = path => existsSync(path) ? readFileSync(path) : null;
    if (process.env.HAPPIER_BUILD_DB_PROVIDERS !== 'all') process.exit(25);
    (await import('node:fs')).appendFileSync(process.env.HSTACK_TEST_GENERATOR_LOG + '.checks', 'x');
    if (readStaleServerGeneratedClients({ repoDir: process.cwd(), readSchema: read, readStamp: read }).length) {
      await generateServerClients(process.cwd());
    }
  `, { mode: 0o755 });
  const run = async (name, expected, scoped = false) => {
    const scratch = scoped ? await mkdtemp('/var/tmp/hstack-') : root;
    if (scoped) t.after(() => rm(scratch, { recursive: true, force: true }));
    const repoDir = join(scratch, name);
    await cp(basis, repoDir, { recursive: true, filter: path => !path.endsWith('/node_modules') });
    const proc = join(repoDir, 'apps/stack/scripts/utils/proc');
    await mkdir(proc, { recursive: true });
    await symlink(fileURLToPath(new URL('../proc/pm.mjs', import.meta.url)), join(proc, 'pm.mjs'));
    await withRemoteValidationDependencies({ repoDir, componentRelativeDir: 'apps/cli',
      env: { ...env, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch },
      retainGeneratedClients: !scoped && name === 'RED', reuseWorkerClients: scoped }, async ({ borrowed }) => {
      assert.equal(borrowed, true);
      assert.deepEqual(await readGeneratedClientFields(repoDir), { default: expected, sqlite: ['id'], mysql: ['id'] });
      await writeFile(join(repoDir, 'apps/server/generated/default-client/index.js'), 'mutated by test');
    });
    await rm(repoDir, { recursive: true });
  };
  await run('RED', ['id']);
  await writeFile(join(basis, 'unrelated.ts'), 'export const value = true;');
  await run('GREEN', ['id']);
  const generations = async () => (await readFile(env.HSTACK_TEST_GENERATOR_LOG, 'utf8')).trim().split('\n').length;
  assert.equal(await generations(), 1, 'unchanged clients survive RED checkout removal without inheriting its test writes');
  await run('RED', ['id']);
  await writeFile(join(basis, 'apps/server/prisma/schema.prisma'), 'model Machine {\n  owner String\n}\n');
  await run('GREEN', ['owner']);
  await run('RED', ['owner']);
  await writeFile(join(basis, 'apps/server/scripts/generateClients.ts'), '\n// generator edit\n', { flag: 'a' });
  await run('GREEN', ['owner']);
  assert.equal(await generations(), 5, 'schema and generator edits each require generation');

  await run('RED', ['owner'], true);
  env.HAPPIER_BUILD_DB_PROVIDERS = 'sqlite';
  await run('GREEN', ['owner'], true);
  await run('BASELINE', ['owner'], true);
  assert.equal(await generations(), 6, 'separate command scratch reuses a pristine seed before each test writes');
  assert.equal(await readFile(env.HSTACK_TEST_GENERATOR_LOG + '.checks', 'utf8'), 'x'.repeat(9),
    'every checkout still runs its own provider freshness check');
  await writeFile(join(basis, 'apps/server/scripts/generateClients.ts'), '\n// new generator\n', { flag: 'a' });
  await run('GREEN', ['owner'], true);
  assert.equal(await generations(), 7, 'a different generator cannot reuse the worker seed');
  env.PRISMA_GENERATE_NO_ENGINE = '1';
  await run('GREEN', ['owner'], true);
  assert.equal(await generations(), 8, 'an overridden Prisma toolchain must prepare its own outputs');
});

test('borrowed server validation refreshes Prisma from the basis schema before launching', {
  skip: process.platform !== 'linux' ? 'Linux command scratch custody' : false,
}, async t => {
  const { withRemoteValidationDependencies } = await import('./remote_validation_dependency_view.mjs');
  const root = await mkdtemp(join(tmpdir(), 'hstack-finite-server-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const commandTemp = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(commandTemp, { recursive: true, force: true }));
  const workerRepoDir = join(root, 'worker');
  const repoDir = join(root, 'basis');
  const componentRelativeDir = 'apps/server';
  for (const [repo, schema] of [[workerRepoDir, 'worker-model'], [repoDir, 'basis-model']]) {
    const server = join(repo, componentRelativeDir);
    await mkdir(join(server, 'scripts'), { recursive: true });
    await writeFile(join(repo, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
    await writeFile(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    await writeFile(join(repo, 'pnpm-lock.yaml'), '# compatible dependency inputs\n');
    await writeFile(join(server, 'package.json'), '{"name":"@happier-dev/server","scripts":{"generate:providers":"node generate.cjs"}}');
    await writeFile(join(server, 'schema'), schema);
    await cp(new URL('../../../../server/scripts/prismaInstallLayout.mjs', import.meta.url),
      join(server, 'scripts/prismaInstallLayout.mjs'));
  }
  const installed = join(workerRepoDir, 'node_modules', '@prisma', 'client');
  await mkdir(installed, { recursive: true });
  await writeFile(join(installed, 'package.json'), '{"name":"@prisma/client"}');
  const workerGenerated = join(workerRepoDir, 'node_modules', '.prisma', 'client', 'index.js');
  await mkdir(dirname(workerGenerated), { recursive: true });
  await writeFile(workerGenerated, 'worker-model');
  const pnpm = join(root, 'pnpm');
  // Only the package-manager child is replaced. Layout, custody and view cleanup are real.
  await writeFile(pnpm, `#!${process.execPath}
    const fs = require('node:fs');
    const path = require('node:path');
    if (process.argv.includes('--version')) { console.log('12.14.0'); process.exit(0); }
    if (!process.argv.includes('generate:providers')) process.exit(24);
    const server = path.resolve('apps/server');
    fs.appendFileSync(path.join(server, 'launches'), process.argv.includes('--check') ? 'check ' : 'prepare ');
    const output = path.join(server, 'generated/default-client/index.js');
    const bytes = fs.readFileSync(path.join(server, 'schema'), 'utf8');
    if (process.argv.includes('--check')) process.exit(fs.existsSync(output) && fs.readFileSync(output, 'utf8') === bytes ? 0 : 1);
    if (!fs.existsSync(process.env.FIXTURE_DEPENDENCY_LOCK)) process.exit(25);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, bytes);
  `, { mode: 0o755 });
  const env = { ...process.env, PATH: root + delimiter + process.env.PATH, npm_execpath: '', npm_node_execpath: '',
    HAPPIER_STACK_HOME_DIR: join(root, 'home'), HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: commandTemp };
  env.FIXTURE_DEPENDENCY_LOCK = resolveDependencyRefreshLockPath(repoDir, env);
  const { installIdentity } = await inspectDependencyRefresh({ installDir: workerRepoDir, env });
  await publishDependencyRefreshMarker({ installDir: workerRepoDir, identity: installIdentity });

  for (const schema of ['basis-model', 'edited-model']) {
    await writeFile(join(repoDir, componentRelativeDir, 'schema'), schema);
    await withRemoteValidationDependencies({ repoDir, workerRepoDir, componentRelativeDir, env }, async ({ borrowed }) => {
      assert.equal(borrowed, true);
      assert.equal(await readFile(join(repoDir, componentRelativeDir, 'generated/default-client/index.js'), 'utf8'), schema);
    });
    await assert.rejects(stat(join(repoDir, 'node_modules')), { code: 'ENOENT' });
    assert.equal(await readFile(workerGenerated, 'utf8'), 'worker-model');
  }
  assert.equal(await readFile(join(repoDir, componentRelativeDir, 'launches'), 'utf8'), 'prepare prepare ',
    'one generator launch per borrowed basis, including its own freshness decision');
});
