// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import childProcess from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import { chmod, link, mkdir, open, readFile, readlink, rename, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { COMMIT_GATE_DISK_LOW, CONTROLLER_DISK_FLOOR_BYTES } from '../../../../scripts/workspaces/commitGateDiskFloor.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { assertSourceBundleWriteBudget, activatePreparedSourceRuntimeSelection, reclaimPrivateSourceWebExports, reclaimSourceBundles, sourceBundleBuildLockPath, withSourceBundlePublication } from './build_source_runtime.mjs';
import { beginPendingSourceStart } from '../runtime/shared/pending_source_start.mjs';
import { withWorkspaceBundleLock } from '../../../../packages/cli-common/workspaceBundleLock.mjs';
import { startRunningStackOwner, writeRunningStackState } from '../testkit/core/running_stack_owner.mjs';
import { withJsonOwnerFileLock } from '../utils/proc/jsonOwnerFileLock.mjs';
import { withPatchedProcessEnv } from '../testkit/core/env_scope.mjs';

async function completedBundle(stacksRoot, name, completedMs = Date.now(), sourceCapture) {
  const directory = join(stacksRoot, 'source-bundles', `runtime-${name}`);
  const entrypoint = join(directory, 'entry.mjs');
  await mkdir(directory, { recursive: true });
  await writeFile(entrypoint, 'export const ready = true;');
  const recordPath = join(directory, 'source-bundle.json');
  await writeFile(recordPath, JSON.stringify({ component: 'server', entrypoint, sourceCapture }));
  await utimes(recordPath, completedMs / 1000, completedMs / 1000);
  return { directory, entrypoint };
}

test('publication prunes an unpinned runtime with a live local selection and inaccessible placed UI',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-publish-retention-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'producer');
    const consumer = join(stacksRoot, 'agent-qa-consumer');
    const live = await completedBundle(stacksRoot, 'live', 1000);
    await mkdir(join(consumer, 'source-runtime'), { recursive: true });
    const state = await writeRunningStackState(t, consumer);
    const remoteUi = { uiDir: fixture.path('worker/source-runtime/ui') };
    await writeFile(join(consumer, 'stack.runtime.json'), JSON.stringify({
      ...state, sourceUiLaunch: remoteUi, placement: { server: 'worker' },
      remoteTargets: { worker: { services: { server: true }, sourceUiLaunch: remoteUi } },
    }));
    const resolvePath = fs.realpathSync;
    t.mock.method(fs, 'realpathSync', (path, ...args) => {
      if (path === remoteUi.uiDir) throw Object.assign(new Error('worker paths are inaccessible'), { code: 'EACCES' });
      return resolvePath(path, ...args);
    });

    const treesRoot = join(stacksRoot, 'source-revision-trees');
    const revisions = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(40));
    await writeFile(join(consumer, 'source-runtime/selected-server.json'), JSON.stringify({
      entrypoint: live.entrypoint, guestPayload: { root: join(treesRoot, `${revisions[0]}.guest-payload`) },
    }));
    const listSync = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', (path, ...args) => path === '/proc' ? [] : listSync(path, ...args));

    const read = fs.promises.readFile;
    const list = fs.promises.readdir;
    const pid = '31415';
    t.mock.method(fs.promises, 'readdir', (path, ...args) =>
      path === '/proc' ? Promise.resolve([pid]) : list(path, ...args));
    t.mock.method(fs.promises, 'readFile', (path, ...args) => {
      if (path === `/proc/${pid}/status`) return Promise.resolve(`Uid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
      if (path === `/proc/${pid}/cmdline`) return Promise.reject(Object.assign(new Error('process exited'), { code: 'ESRCH' }));
      return read(path, ...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

    const publishBase = async index => {
      const base = join(treesRoot, revisions[index]);
      await mkdir(`${base}.guest-payload`, { recursive: true });
      await mkdir(base);
      await writeFile(join(base, '.happier-revision-tree.json'), JSON.stringify({
        builtAt: new Date(1000 * (index + 1)).toISOString(),
      }));
    };
    await publishBase(0);
    for (const [index, name] of ['obsolete', 'previous', 'current'].entries()) {
      await publishBase(index + 1);
      const bundle = await completedBundle(stacksRoot, name, 2000 + index * 1000);
      await chmod(bundle.directory, 0o555);
      await withSourceBundlePublication({ stackBaseDir, outputDir: bundle.directory }, async () => {});
    }
    const root = join(stacksRoot, 'source-bundles');
    assert.deepEqual((await fs.promises.readdir(root)).filter(name => name.startsWith('runtime-')).sort(),
      ['runtime-current', 'runtime-live', 'runtime-previous']);
    for (const [index, revision] of revisions.entries()) {
      const base = join(treesRoot, revision);
      assert.equal(existsSync(base), index !== 1, `revision ${index}`);
      assert.equal(existsSync(`${base}.guest-payload`), index !== 1, `guest payload ${index}`);
    }
  });


test('controller runtime allocation refuses below the shared emergency disk floor', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t);
  const output = fixture.path('source-bundles');
  const { spawnSync } = childProcess;
  let freeKiB = Math.ceil(CONTROLLER_DISK_FLOOR_BYTES / 1024);
  t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command !== 'df' || args.at(-1) !== fixture.root) return spawnSync(command, args, options);
    return { status: 0, stdout: `fixture 1000000000 0 ${freeKiB} 0% ${fixture.root}\n` };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  await assertSourceBundleWriteBudget(output, {}, 'standalone', { need: 'server' });
  freeKiB--;
  await assert.rejects(assertSourceBundleWriteBudget(output, {}, 'standalone', { need: 'server' }),
    { code: COMMIT_GATE_DISK_LOW, phase: 'source-bundle-disk', floorBytes: CONTROLLER_DISK_FLOOR_BYTES });
  assert.equal(existsSync(output), false);
  await assertSourceBundleWriteBudget(output, { HAPPIER_DEV_TARGET_EXECUTION: '1' }, 'standalone', { need: 'server' });
});

test('shared runtime reclaim pins cwd, fd and maps without pinning a hardlink in a different bundle',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-runtime-path-retention-' });
    const stacksRoot = fixture.path('stacks');
    const [cwd, fd, maps, obsolete] = await Promise.all(['cwd', 'fd', 'maps', 'obsolete']
      .map((name, index) => completedBundle(stacksRoot, name, 1000 + index)));
    await completedBundle(stacksRoot, 'previous', 1500);
    await completedBundle(stacksRoot, 'newest', 2000);
    const sharedPayload = join(obsolete.directory, 'nested', 'shared-payload');
    await mkdir(dirname(sharedPayload));
    await link(fd.entrypoint, sharedPayload);
    await chmod(fd.entrypoint, 0o444);
    await chmod(dirname(sharedPayload), 0o555);
    await chmod(obsolete.directory, 0o555);
    const fakePid = '31415';
    const proc = fixture.path('proc');
    await mkdir(join(proc, fakePid, 'fd'), { recursive: true });
    await writeFile(join(proc, fakePid, 'status'), `Uid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
    await writeFile(join(proc, fakePid, 'cmdline'), '/usr/bin/service\0');
    await symlink(cwd.directory, join(proc, fakePid, 'cwd'));
    await symlink(fd.entrypoint, join(proc, fakePid, 'fd/3'));
    await writeFile(join(proc, fakePid, 'maps'), `1000-2000 r--p 00000000 08:02 123 ${maps.entrypoint}\n`);
    // Redirect only the process-table boundary. No process environment is needed.
    for (const [owner, methods] of [[fs, ['readdirSync', 'readFileSync', 'readlinkSync', 'statSync']],
      [fs.promises, ['readdir', 'readFile']]]) {
      for (const method of methods) {
        const original = owner[method];
        t.mock.method(owner, method, (path, ...args) => original(
          /^\/proc(?:\/|$)/.test(String(path)) ? proc + String(path).slice(5) : path, ...args));
      }
    }
    // Some hosts report ENOTEMPTY for a failed recursive removal. Model that
    // filesystem result while keeping the sealed tree and hardlink real.
    const rmSync = fs.rmSync;
    let refused = false;
    t.mock.method(fs, 'rmSync', (path, options) => {
      if (!refused && String(path).startsWith(join(stacksRoot, 'source-bundles/.retired-runtime-obsolete-'))) {
        refused = true;
        throw Object.assign(new Error('sealed directory could not be removed'), { code: 'ENOTEMPTY' });
      }
      return rmSync(path, options);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    assert.deepEqual((await reclaimSourceBundles({ stacksRoot })).sharedRoots, [obsolete.directory]);
    assert.ok(existsSync(sharedPayload), 'preview keeps the sealed payload on disk');
    assert.deepEqual((await reclaimSourceBundles({ stacksRoot, dryRun: false })).sharedRoots, [obsolete.directory]);
    for (const { entrypoint } of [cwd, fd, maps]) assert.ok(existsSync(entrypoint));
    assert.equal((await stat(fd.entrypoint)).mode & 0o777, 0o444, 'cleanup preserves the live hardlink mode');
    assert.equal(existsSync(obsolete.directory), false);
  });

test('macOS shared runtime reclaim pins lsof cwd, fd and txt readers, including a reader lsof names by another hard link',
  { skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-runtime-darwin-retention-' });
    const stacksRoot = fixture.path('stacks');
    const [cwd, fd, maps, aliased, obsolete] = await Promise.all(['cwd', 'fd', 'maps', 'aliased', 'obsolete']
      .map((name, index) => completedBundle(stacksRoot, name, 1000 + index)));
    await completedBundle(stacksRoot, 'previous', 1500);
    await completedBundle(stacksRoot, 'newest', 2000);
    // macOS reports a vnode under whichever hard link was looked up last
    // (observed on mac-host 2026-12-13). The reader opened fd/entry.mjs.
    const aliasName = join(aliased.directory, 'shared-payload');
    await link(fd.entrypoint, aliasName);
    const held = await stat(fd.entrypoint, { bigint: true });
    const lsofFile = (name, path, { linked = false } = {}) => [`f${name}`,
      ...(linked ? [`D0x${held.dev.toString(16)}`, `i${held.ino}`, 'k2'] : ['D0x1', 'i7', 'k1']), `n${path}`];
    const fakePid = '31415';
    const lsof = ['p' + fakePid, ...lsofFile('cwd', cwd.directory), ...lsofFile('txt', maps.entrypoint),
      ...lsofFile('3', aliasName, { linked: true }), 'f0', 'n->0xabc', ''].join('\n');
    const original = childProcess.spawnSync;
    // Only the OS process-table boundary is modelled; retention, custody and filesystem stay real.
    t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
      if (command === 'lsof') return { status: 0, stdout: lsof, stderr: '' };
      if (command === 'ps' && args.includes('-U')) return { status: 0, stdout: ` ${fakePid} ${process.getuid()} S node\n`, stderr: '' };
      return original(command, args, options);
    });
    t.mock.property(process, 'platform', 'darwin');
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    assert.deepEqual((await reclaimSourceBundles({ stacksRoot, dryRun: false })).sharedRoots, [obsolete.directory]);
    for (const { entrypoint } of [cwd, fd, maps, aliased]) assert.ok(existsSync(entrypoint));
    assert.equal(existsSync(obsolete.directory), false);
  });

test('macOS shared runtime reclaim retains every runtime when a same-user process is absent from lsof',
  { skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-runtime-darwin-incomplete-' });
    const stacksRoot = fixture.path('stacks');
    const obsolete = await completedBundle(stacksRoot, 'obsolete', 1000);
    await completedBundle(stacksRoot, 'previous', 1500);
    await completedBundle(stacksRoot, 'newest', 2000);
    const original = childProcess.spawnSync;
    // This test's own live process is listed by ps but missing from lsof.
    t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
      if (command === 'lsof') return { status: 0, stdout: '', stderr: '' };
      if (command === 'ps' && args.includes('-U')) return { status: 0, stdout: `${process.pid} ${process.getuid()} S node\n`, stderr: '' };
      return original(command, args, options);
    });
    t.mock.property(process, 'platform', 'darwin');
    t.mock.method(console, 'error', () => {});
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const result = await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.equal(result.observationUnavailable, true);
    assert.ok(existsSync(obsolete.entrypoint));
  });

test('activating a prepared selection reclaims obsolete shared runtimes and preserves the selected bundle',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-runtime-activation-retention-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const obsolete = await completedBundle(stacksRoot, 'obsolete', 1000);
    const selected = await completedBundle(stacksRoot, 'selected', 2000);
    await completedBundle(stacksRoot, 'newest', 3000);
    const built = { identity: 'selected', entrypoint: selected.entrypoint, runtimeDir: join(selected.directory, 'apps/server') };
    await writeFile(join(selected.directory, 'source-bundle.json'), JSON.stringify({ ...built, component: 'server' }));
    await utimes(join(selected.directory, 'source-bundle.json'), 2, 2);
    const pending = await beginPendingSourceStart({ stackBaseDir, activation: true, repoDir: fixture.root });
    t.after(() => pending.dispose());
    await activatePreparedSourceRuntimeSelection({ stackBaseDir, components: { server: built }, pending });
    assert.equal(existsSync(obsolete.entrypoint), false);
    assert.ok(existsSync(selected.entrypoint));
  });

test('final source publication reclaims a superseded preparation when it releases the pending pin',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-final-activation-retention-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const superseded = await completedBundle(stacksRoot, 'superseded', 1000);
    await completedBundle(stacksRoot, 'previous', 1500);
    const serving = await completedBundle(stacksRoot, 'serving', 2000);
    const pending = await beginPendingSourceStart({ stackBaseDir, repoDir: fixture.root });
    t.after(() => pending.dispose());
    await pending.retainPreparation(superseded.directory);
    assert.deepEqual((await reclaimSourceBundles({ stacksRoot })).sharedRoots, []);
    assert.equal(await pending.publish(async () => serving.entrypoint), serving.entrypoint);
    assert.equal(existsSync(superseded.entrypoint), false);
    assert.ok(existsSync(serving.entrypoint));
  });

test('publishing a checkout product reclaims superseded checkout and committed products',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-publication-retention-' });
    const stacksRoot = fixture.path('stacks');
    const obsoleteCommit = await completedBundle(stacksRoot, 'old-commit', 1000, { revision: '1'.repeat(40) });
    const retainedCommit = await completedBundle(stacksRoot, 'previous-commit', 2000, { revision: '2'.repeat(40) });
    const obsoleteCheckout = await completedBundle(stacksRoot, 'old-checkout', 3000);
    const outputDir = join(stacksRoot, 'source-bundles', 'runtime-new-checkout');
    const entrypoint = join(outputDir, 'entry.mjs');
    await mkdir(outputDir);
    await writeFile(entrypoint, 'export const ready = true;');

    await withSourceBundlePublication({
      stackBaseDir: join(stacksRoot, 'producer'),
      outputDir,
      record: { component: 'server', entrypoint },
    }, async () => entrypoint);

    assert.equal(existsSync(obsoleteCheckout.directory), false, 'a superseded checkout retires at publication');
    assert.equal(existsSync(obsoleteCommit.directory), false, 'an older committed product shares the same retention budget');
    assert.ok(existsSync(retainedCommit.entrypoint), 'the previous slot keeps the newest committed build');
    assert.ok(existsSync(entrypoint), 'the new checkout product remains reusable');
  });

test('maintenance retains unselected compiled, source and web products of the latest two named cuts',
  { skip: process.platform !== 'linux' }, async t => {
    withPatchedProcessEnv(t, { HAPPIER_STACK_RETAINED_QA_CUTS: '' });
    const fixture = await createTempFixture(t, { prefix: 'hstack-named-retention-' });
    const stacksRoot = fixture.path('stacks');
    const stateDir = join(stacksRoot, 'repo-controller', 'qa-green');
    await mkdir(stateDir, { recursive: true });
    const revisions = ['1', '2', '3', '4', '5'].map(value => value.repeat(40));
    await writeFile(join(stateDir, 'checks.log'), [
      `2026-12-01 READY rev=${revisions[0]} phase=systemic_ruling`,
      `2026-12-02 NAMED rev=${revisions[1]}`,
      `2026-12-03 NAMED rev=${revisions[2]}`,
      // Proof of an older cut must not make it the newest named cut.
      `2026-12-04 READY rev=${revisions[0]} phase=systemic_ruling`,
    ].join('\n') + '\n');
    const products = [];
    for (const kind of ['runtime', 'bundle', 'web', 'private-bundle']) {
      for (const [index, revision] of revisions.entries()) {
        const directory = kind === 'private-bundle'
          ? join(stacksRoot, 'agent-qa-legacy', 'source-runtime', `bundle-${revision}`)
          : join(stacksRoot, 'source-bundles', `${kind}-${revision}`);
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'entry.mjs'), 'export {};');
        await writeFile(join(directory, 'source-bundle.json'), JSON.stringify({
          component: kind === 'web' ? 'ui' : kind === 'bundle' ? 'daemon' : 'server',
          sourceCapture: { revision }, entrypoint: join(directory, 'entry.mjs'),
        }));
        await utimes(join(directory, 'source-bundle.json'), index + 1, index + 1);
        products.push({ directory, index, kind });
      }
    }
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    for (const { directory, index, kind } of products) {
      assert.equal(existsSync(directory), index === 1 || index === 2 || index === 4 || (kind !== 'private-bundle' && index === 3),
        `${kind}: latest two named cuts and ordinary committed fallbacks survive`);
    }
    // Once another cut is named, the older protected cut is eligible again.
    await writeFile(join(stateDir, 'checks.log'), `2026-12-05 NAMED rev=${revisions[4]}\n`, { flag: 'a' });
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    for (const { directory, index, kind } of products) {
      assert.equal(existsSync(directory), index === 2 || index === 4 || (kind !== 'private-bundle' && index === 3),
        `${kind}: older named cut falls back to normal retention`);
    }
  });

test('remote retention consumes the controller named-cut result without a host-local naming record',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-remote-named-retention-' });
    const stacksRoot = fixture.path('stacks');
    const revision = 'a'.repeat(40);
    const protectedProduct = await completedBundle(stacksRoot, 'named', 1000, { revision });
    const obsolete = await completedBundle(stacksRoot, 'unnamed', 2000, { revision: 'b'.repeat(40) });
    const previous = await completedBundle(stacksRoot, 'previous', 2500, { revision: 'd'.repeat(40) });
    await completedBundle(stacksRoot, 'newest', 3000, { revision: 'c'.repeat(40) });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    withPatchedProcessEnv(t, { HAPPIER_STACK_RETAINED_QA_CUTS: JSON.stringify([revision]) });
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.equal(existsSync(protectedProduct.directory), true);
    assert.equal(existsSync(previous.directory), true);
    assert.equal(existsSync(obsolete.directory), false);
  });

test('maintenance retains a named revision base and a stopped clone serving that named revision',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-named-revision-bases-' });
    const stacksRoot = fixture.path('stacks');
    const treesRoot = join(stacksRoot, 'source-revision-trees');
    const named = 'a'.repeat(40);
    const cloneBase = 'b'.repeat(40);
    const obsolete = 'c'.repeat(40);
    const newest = 'd'.repeat(40);
    const clone = join(stacksRoot, 'agent-qa-legacy', 'source-runtime', 'tree-server-deadbeef');
    const previous = 'e'.repeat(40);
    for (const [index, revision] of [named, cloneBase, obsolete, previous, newest].entries()) {
      const base = join(treesRoot, revision);
      await mkdir(base, { recursive: true });
      await writeFile(join(base, '.happier-revision-tree.json'), JSON.stringify({
        revision, builtAt: new Date(index + 1).toISOString(),
      }));
    }
    const baseDir = join(treesRoot, cloneBase);
    await mkdir(clone, { recursive: true });
    await writeFile(join(clone, '.happier-revision-tree-ref.json'), JSON.stringify({ baseDir, revision: named }));
    await mkdir(`${baseDir}.refs`);
    await writeFile(join(`${baseDir}.refs`, 'clone.json'), JSON.stringify({ treeDir: clone }));
    withPatchedProcessEnv(t, { HAPPIER_STACK_RETAINED_QA_CUTS: JSON.stringify([named]) });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    const preview = await reclaimSourceBundles({ stacksRoot });
    assert.deepEqual(preview.revisions.bases, [join(treesRoot, obsolete)]);
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.ok(existsSync(join(treesRoot, named)));
    assert.ok(existsSync(clone));
    assert.ok(existsSync(join(treesRoot, newest)));
    assert.equal(existsSync(join(treesRoot, obsolete)), false);
  });

test('maintenance evaluates agent QA legacy bundles and preserves selection, previous and open readers',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-qa-runtime-retention-' });
    const stacksRoot = fixture.path('stacks');
    const sourceRoot = join(stacksRoot, 'agent-qa-retention', 'source-runtime');
    const bundles = {};
    for (const [index, name] of ['obsolete', 'opened', 'previous', 'selected'].entries()) {
      const directory = join(sourceRoot, `bundle-${name}`);
      await mkdir(directory, { recursive: true });
      const entrypoint = join(directory, 'entry.mjs');
      await writeFile(entrypoint, 'export const ready = true;');
      await writeFile(join(directory, 'source-bundle.json'), JSON.stringify({ component: 'server', entrypoint }));
      await utimes(join(directory, 'source-bundle.json'), index + 1, index + 1);
      bundles[name] = { directory, entrypoint };
    }
    await writeFile(join(sourceRoot, 'selected-server.json'), JSON.stringify(bundles.selected));
    const handle = await open(bundles.opened.entrypoint);
    t.after(() => handle.close());
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    const preview = await reclaimSourceBundles({ stacksRoot });
    assert.ok(preview.stacks.some(row => row.stack === 'agent-qa-retention'));
    assert.equal(existsSync(bundles.obsolete.directory), true);
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.equal(existsSync(bundles.obsolete.directory), false);
    for (const name of ['selected', 'previous', 'opened']) assert.equal(existsSync(bundles[name].directory), true, name);
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.equal(existsSync(bundles.previous.directory), true, 'repeat maintenance keeps the fallback');
  });

test('agent QA shared selections keep one preceding runtime after rollback settlement',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-shared-qa-previous-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'agent-qa-shared');
    const obsolete = await completedBundle(stacksRoot, 'obsolete', 1000);
    const previous = await completedBundle(stacksRoot, 'previous', 2000);
    const selected = await completedBundle(stacksRoot, 'selected', 3000);
    await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
    await writeRunningStackState(t, stackBaseDir);
    await writeFile(join(stackBaseDir, 'source-runtime/selected-server.json'), JSON.stringify(selected));
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.equal(existsSync(previous.directory), true, 'the previous completed runtime remains available');
    assert.equal(existsSync(selected.directory), true);
    assert.equal(existsSync(obsolete.directory), false);
  });

test('reload settlement reclaims retired bundles but retains selections, rollback, builds and open files',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-bundle-settlement-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const bundles = {};
    for (const name of ['retired', 'selected', 'rollback', 'building', 'opened', 'newest']) {
      bundles[name] = await completedBundle(stacksRoot, name, name === 'newest' ? Date.now() : 1000);
    }
    await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
    await writeRunningStackState(t, stackBaseDir);
    await writeFile(join(stackBaseDir, 'source-runtime/selected-server.json'), JSON.stringify(bundles.selected));
    const rollbackPath = join(stackBaseDir, 'source-runtime/rollback.json');
    await writeFile(rollbackPath, JSON.stringify({ selections: { server: bundles.rollback } }));
    const fingerprint = 'b'.repeat(64);
    await writeFile(join(bundles.building.directory, 'source-bundle.json'), JSON.stringify({
      component: 'server', entrypoint: bundles.building.entrypoint, reuseFingerprint: fingerprint,
    }));
    await utimes(join(bundles.building.directory, 'source-bundle.json'), 1, 1);
    const handle = await open(bundles.opened.entrypoint);
    t.after(() => handle.close());
    // Observe real descriptors in this process; other processes are outside this fixture.
    const asyncRead = fs.promises.readdir;
    const syncRead = fs.readdirSync;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) =>
      String(path) === '/proc' ? [String(process.pid)] : asyncRead(path, ...args));
    t.mock.method(fs, 'readdirSync', (path, ...args) =>
      String(path) === '/proc' ? [String(process.pid)] : syncRead(path, ...args));
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    const { settleSourceSelectionRollback } = await import('../runtime/shared/source_selection_rollback.mjs');
    await withWorkspaceBundleLock(async () => {
      await reclaimSourceBundles({ stacksRoot, dryRun: false });
      assert.equal(existsSync(bundles.opened.entrypoint), true, 'an open descriptor pins its bundle');
      assert.equal(existsSync(bundles.rollback.entrypoint), true, 'unsettled rollback pins its incumbent');
      await completedBundle(stacksRoot, 'previous', 2000);
      await settleSourceSelectionRollback({ stackBaseDir });
      assert.equal(existsSync(bundles.rollback.directory), false, 'settlement reclaims the released incumbent');
      for (const name of ['selected', 'building', 'opened', 'newest']) assert.equal(existsSync(bundles[name].entrypoint), true, name);
      assert.equal(existsSync(bundles.retired.directory), false);
    }, { lockPath: sourceBundleBuildLockPath(join(stacksRoot, 'source-bundles'), fingerprint) });
  });

test('shared bundle maintenance reclaims obsolete products without changing selections or private outputs',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-shared-bundle-maintenance-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const obsolete = await completedBundle(stacksRoot, 'obsolete', Date.now() - 20000);
    const oldRevision = await completedBundle(stacksRoot, 'old-revision', Date.now() - 19200, { revision: '1'.repeat(40) });
    const previousRevision = await completedBundle(stacksRoot, 'previous-revision', Date.now() - 19000, { revision: '3'.repeat(40) });
    const latestRevision = await completedBundle(stacksRoot, 'latest-revision', Date.now() - 18000, { revision: '2'.repeat(40) });
    const overlay = await completedBundle(stacksRoot, 'overlay', Date.now() - 17000, {
      revision: '2'.repeat(40), overlayDigest: 'a'.repeat(64),
    });
    const selected = await completedBundle(stacksRoot, 'selected', Date.now() - 10000);
    const newest = await completedBundle(stacksRoot, 'newest');
    const privateOutput = join(stackBaseDir, 'source-runtime/bundle-private/entry.mjs');
    await mkdir(dirname(privateOutput), { recursive: true });
    await writeFile(privateOutput, 'export const retained = true;');
    const selectionPath = join(stackBaseDir, 'source-runtime/selected-server.json');
    const selection = JSON.stringify({ entrypoint: selected.entrypoint });
    await writeFile(selectionPath, selection);
    // Selections pin shared bundles while their Stack runs.
    await writeRunningStackState(t, stackBaseDir);
    // Process discovery is the OS boundary; retain the real pin and retirement owners.
    const readdir = fs.promises.readdir;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) =>
      String(path) === '/proc' ? [] : await readdir(path, ...args));
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    // A host preview must not create even a temporary publication lock.
    let preview;
    const mkdirMock = t.mock.method(fs.promises, 'mkdir', async () => { throw new Error('dry-run attempted a filesystem write'); });
    syncBuiltinESMExports();
    try { preview = await reclaimSourceBundles({ stacksRoot }); }
    finally { mkdirMock.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(existsSync(obsolete.entrypoint), true, 'maintenance defaults to dry-run');
    const reclaimable = [obsolete.directory, oldRevision.directory, previousRevision.directory, overlay.directory].sort();
    assert.deepEqual(preview.sharedRoots.sort(), reclaimable, 'dry-run retains the newest committed fallback alongside live checkout products');
    const reclaimed = await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.deepEqual(reclaimed.sharedRoots.sort(), reclaimable);
    assert.equal(existsSync(obsolete.directory), false);
    assert.equal(existsSync(selected.entrypoint), true, 'selected older products remain pinned');
    assert.equal(existsSync(newest.entrypoint), true, 'newest completed fallback remains available');
    assert.equal(existsSync(latestRevision.entrypoint), true, 'a newer checkout build keeps the latest committed publication available');
    assert.equal(existsSync(previousRevision.entrypoint), false, 'only one committed fallback survives beside the new checkout');
    assert.equal(existsSync(privateOutput), true, 'shared maintenance does not nominate private products');
    assert.equal(await readFile(selectionPath, 'utf8'), selection);
  });

test('a stopped Stack releases its selection pins; a running Stack keeps them',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-stopped-stack-pins-' });
    const stacksRoot = fixture.path('stacks');
    const live = await completedBundle(stacksRoot, 'live', Date.now() - 30000);
    const stopped = await completedBundle(stacksRoot, 'stopped', Date.now() - 20000);
    const rollback = await completedBundle(stacksRoot, 'stopped-rollback', Date.now() - 25000);
    await completedBundle(stacksRoot, 'previous', Date.now() - 10000);
    const newest = await completedBundle(stacksRoot, 'newest');
    const { spawnSync } = await import('node:child_process');
    const deadPid = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    for (const [name, bundle] of [['agent-qa-running', live], ['agent-qa-stopped', stopped]]) {
      const stackBaseDir = join(stacksRoot, name);
      await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
      if (name === 'agent-qa-running') await writeRunningStackState(t, stackBaseDir);
      else await writeFile(join(stackBaseDir, 'stack.runtime.json'), JSON.stringify({ ownerPid: Number(deadPid), processes: {} }));
      await writeFile(join(stackBaseDir, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: bundle.entrypoint }));
    }
    const stoppedStack = join(stacksRoot, 'agent-qa-stopped');
    const stoppedSelection = join(stoppedStack, 'source-runtime/selected-server.json');
    const { recordSourceSelectionRollback } = await import('../runtime/shared/source_selection_rollback.mjs');
    const { releasePendingSourceSelection } = await import('../runtime/shared/pending_source_start.mjs');
    await writeFile(stoppedSelection, JSON.stringify({ entrypoint: rollback.entrypoint }));
    await recordSourceSelectionRollback({ stackBaseDir: stoppedStack });
    await writeFile(stoppedSelection, JSON.stringify({ entrypoint: stopped.entrypoint }));
    await releasePendingSourceSelection({ stackBaseDir: stoppedStack });
    assert.equal(existsSync(stopped.directory), false, 'terminal stop settles and reclaims its selection');
    assert.equal(existsSync(rollback.directory), false, 'terminal stop releases its rollback incumbent');
    // Process discovery is the OS boundary; retain the real pin and retirement owners.
    const readdir = fs.promises.readdir;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) =>
      String(path) === '/proc' ? [] : await readdir(path, ...args));
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    const preview = await reclaimSourceBundles({ stacksRoot, dryRun: true });
    assert.deepEqual(preview.sharedRoots, []);
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    const remaining = (await fs.promises.readdir(join(stacksRoot, 'source-bundles'))).filter(name => name.startsWith('runtime-')).sort();
    assert.deepEqual(remaining, ['runtime-live', 'runtime-newest', 'runtime-previous'],
      'the running Stack selection and two completed fallback products stay');
    assert.equal(existsSync(newest.entrypoint), true);
    // A later start of the stopped Stack treats its released selection as absent.
    const { readSelectedSourceRuntimeRecord } = await import('../runtime/shared/source_bundle_record.mjs');
    assert.equal(await readSelectedSourceRuntimeRecord({ stackBaseDir: join(stacksRoot, 'agent-qa-stopped'),
      component: 'server', required: false }), null);
  });

test('maintenance retires stopped source-runtime clones with their base and retains live, pending and out-of-scope clones',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-revision-retention-' });
    const stacksRoot = fixture.path('stacks');
    const treesRoot = join(stacksRoot, 'source-revision-trees');
    const scenarios = [
      ['stopped', 'source-runtime/tree-server-01234567'],
      ['running', 'source-runtime/tree-daemon-01234567'],
      ['pending', 'source-runtime/tree-server-01234567'],
      ['repo-remote-dev-fixture', 'source-runtime/tree-server-01234567'],
      ['other', 'db/tree-server-01234567'],
    ];
    const candidates = [];
    for (const [index, [stack, path]] of scenarios.entries()) {
      const base = join(treesRoot, String(index + 1).repeat(40));
      const stackDir = join(stacksRoot, stack);
      const tree = join(stackDir, path);
      await mkdir(`${base}.refs`, { recursive: true });
      await mkdir(base);
      await writeFile(join(base, '.happier-revision-tree.json'), JSON.stringify({ builtAt: '2026-01-01' }));
      await writeFile(join(base, 'payload'), Buffer.alloc(65536, 1));
      await mkdir(tree, { recursive: true });
      await link(join(base, 'payload'), join(tree, 'payload'));
      await writeFile(join(tree, '.happier-revision-tree-ref.json'), JSON.stringify({ baseDir: base, revision: basename(base) }));
      await writeFile(join(`${base}.refs`, 'clone.json'), JSON.stringify({ treeDir: tree }));
      if (stack === 'running') {
        const { ownerPid, processInstances, ...state } = await startRunningStackOwner(t, stackDir);
        await writeFile(join(stackDir, 'stack.runtime.json'), JSON.stringify({
          ...state, processes: { daemonPids: [ownerPid] }, processInstances: { processes: { daemonPids: [processInstances.owner] } },
        }));
      } else {
        await writeFile(join(stackDir, 'stack.runtime.json'), JSON.stringify({ processes: {} }));
      }
      if (stack === 'pending') {
        await writeFile(join(stackDir, 'source-runtime/start.pending.json'), JSON.stringify({ phase: 'selected' }));
      }
      candidates.push({ base, tree });
    }
    for (const [sha, builtAt] of [['e', '2026-01-02'], ['f', '2026-01-03']]) {
      const base = join(treesRoot, sha.repeat(40));
      await mkdir(base);
      await writeFile(join(base, '.happier-revision-tree.json'), JSON.stringify({ builtAt }));
    }
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    await withJsonOwnerFileLock(async () => {
      const busy = await reclaimSourceBundles({ stacksRoot, dryRun: false });
      assert.deepEqual(busy.revisions.bases, [], 'settlement holding a start lock skips this clone instead of waiting');
    }, { lockPath: join(dirname(candidates[0].tree), 'start.pending.json.lock') });
    const preview = await reclaimSourceBundles({ stacksRoot });
    assert.deepEqual(preview.revisions.bases, [candidates[0].base]);
    assert.ok(preview.revisions.bytes >= (await stat(join(candidates[0].base, 'payload'))).blocks * 512);
    for (const { base, tree } of candidates) assert.ok(existsSync(base) && existsSync(tree));
    const applied = await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.deepEqual(applied.revisions, preview.revisions);
    assert.equal(existsSync(candidates[0].base), false);
    assert.equal(existsSync(candidates[0].tree), false);
    for (const { base, tree } of candidates.slice(1)) assert.ok(existsSync(base) && existsSync(tree));
    for (const sha of ['e', 'f']) assert.ok(existsSync(join(treesRoot, sha.repeat(40))));
  });

test('a stale state with remote services and a recycled PID releases its selection; a live Stack keeps selection and rollback',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-stale-stack-pins-' });
    const stacksRoot = fixture.path('stacks');
    const liveSelected = await completedBundle(stacksRoot, 'live-selected', Date.now() - 40000);
    const liveRollback = await completedBundle(stacksRoot, 'live-rollback', Date.now() - 30000);
    const staleSelected = await completedBundle(stacksRoot, 'stale-selected', Date.now() - 20000);
    const staleRollback = await completedBundle(stacksRoot, 'stale-rollback', Date.now() - 25000);
    const activatingRollback = await completedBundle(stacksRoot, 'activating-rollback', Date.now() - 25000);
    await completedBundle(stacksRoot, 'previous', Date.now() - 10000);
    await completedBundle(stacksRoot, 'newest');
    const live = join(stacksRoot, 'agent-qa-live');
    const stale = join(stacksRoot, 'agent-qa-stale');
    for (const stack of [live, stale]) await mkdir(join(stack, 'source-runtime'), { recursive: true });
    await writeRunningStackState(t, live);
    await writeFile(join(live, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: liveSelected.entrypoint }));
    await writeFile(join(live, 'source-runtime/rollback.json'),
      JSON.stringify({ selections: { server: { entrypoint: liveRollback.entrypoint } } }));
    // A stale state from an earlier run: its owner PID was recycled by another
    // live process (this test runner), its daemon PID has no recorded start
    // witness, and its remote-target services were never cleared.
    await writeFile(join(stale, 'stack.runtime.json'), JSON.stringify({ stackName: 'agent-qa-stale', ownerPid: process.pid,
      processes: { daemonPid: process.pid }, processInstances: { owner: { pid: process.pid, fingerprint: 'linux-proc:1' } },
      startedAt: new Date().toISOString(),
      remoteTargets: { nl3: { services: { server: true, daemon: true }, runtimeMode: 'source-snapshot' } } }));
    await writeFile(join(stale, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: staleSelected.entrypoint }));
    await writeFile(join(stale, 'source-runtime/rollback.json'),
      JSON.stringify({ selections: { server: { entrypoint: staleRollback.entrypoint } } }));
    const activating = join(stacksRoot, 'agent-qa-activating');
    await mkdir(join(activating, 'source-runtime'), { recursive: true });
    await writeFile(join(activating, 'source-runtime/start.pending.json'), JSON.stringify({ phase: 'selected' }));
    await writeFile(join(activating, 'source-runtime/rollback.json'),
      JSON.stringify({ selections: { server: { entrypoint: activatingRollback.entrypoint } } }));
    // Process command discovery is the OS boundary; retain the real pin and liveness owners.
    const readdir = fs.promises.readdir;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) =>
      String(path) === '/proc' ? [] : await readdir(path, ...args));
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    await reclaimSourceBundles({ stacksRoot, dryRun: false });
    const remaining = (await fs.promises.readdir(join(stacksRoot, 'source-bundles'))).filter(name => name.startsWith('runtime-')).sort();
    assert.deepEqual(remaining, ['runtime-activating-rollback', 'runtime-live-rollback', 'runtime-live-selected',
      'runtime-newest', 'runtime-previous']);
    assert.equal(existsSync(staleSelected.directory), false);
  });

test('publication releases custody before process scans and recursive retirement',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-publication-retention-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const obsolete = await completedBundle(stacksRoot, 'obsolete', Date.now() - 10000);
    await completedBundle(stacksRoot, 'previous', Date.now() - 5000);
    const newest = await completedBundle(stacksRoot, 'newest');
    const interrupted = await completedBundle(stacksRoot, 'interrupted', Date.now() + 10000);
    const retiredDirectory = join(stacksRoot, 'source-bundles/.retired-runtime-interrupted');
    await rename(interrupted.directory, retiredDirectory);
    const partialRetirement = join(stacksRoot, 'source-bundles/.retired-runtime-partial');
    await mkdir(partialRetirement);
    await writeFile(join(partialRetirement, 'remaining.mjs'), 'export const abandoned = true;');
    await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
    const lockPath = join(stacksRoot, 'source-bundles/publication.lock');
    const readdir = fs.promises.readdir;
    const rmSync = fs.rmSync;
    const linkSync = fs.linkSync;
    const unlinkSync = fs.unlinkSync;
    const started = performance.now();
    const acquisitions = [];
    let held;
    let publishStarted;
    let publishFinished;
    let processScans = 0;
    let recursiveRetirements = 0;
    let scanHeldCustody = false;
    let retirementHeldCustody = false;
    t.mock.method(fs, 'linkSync', (from, to) => {
      const result = linkSync(from, to);
      if (String(to) === lockPath) {
        held = performance.now();
        acquisitions.push({ acquiredAtMs: held - started });
      }
      return result;
    });
    t.mock.method(fs, 'unlinkSync', path => {
      const result = unlinkSync(path);
      if (String(path) === lockPath && held !== undefined) acquisitions.at(-1).holdMs = performance.now() - held;
      return result;
    });
    // The filesystem/process census is the genuine OS boundary. Its cost
    // must never consume the publication owner's exclusive admission slot.
    t.mock.method(fs.promises, 'readdir', async (path, ...args) => {
      if (String(path) === '/proc') {
        processScans++;
        scanHeldCustody ||= existsSync(lockPath);
        return [];
      }
      return await readdir(path, ...args);
    });
    t.mock.method(fs, 'rmSync', (path, ...args) => {
      if (resolve(String(path)).startsWith(resolve(stacksRoot) + '/') && args[0]?.recursive) {
        recursiveRetirements++;
        retirementHeldCustody ||= existsSync(lockPath);
      }
      return rmSync(path, ...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    await withSourceBundlePublication({ stackBaseDir, outputDir: newest.directory }, async () => {
      publishStarted = performance.now();
      assert.equal(existsSync(lockPath), true, 'consumer selection stays inside publication custody');
      await writeFile(join(stackBaseDir, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: newest.entrypoint }));
      publishFinished = performance.now();
    });
    t.diagnostic(JSON.stringify({ acquisitions, recordMs: 0, reusedCompletion: true,
      publishMs: publishFinished - publishStarted, retainMs: performance.now() - publishFinished }));
    assert.equal(scanHeldCustody, false, 'process census runs after publication release');
    assert.equal(retirementHeldCustody, false, 'recursive retirement runs after publication release');
    assert.equal(processScans, 1);
    assert.equal(recursiveRetirements, 3);
    assert.equal(existsSync(obsolete.directory), false);
    assert.equal(existsSync(retiredDirectory), false, 'ordinary retention finishes an interrupted retirement without making it newest');
    assert.equal(existsSync(partialRetirement), false, 'retirement recovery does not require an already-removed completion record');
    assert.equal(existsSync(newest.entrypoint), true);
  });

test('a publication during reclamation pins a bundle before its retirement decision',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-publication-concurrent-pin-' });
    const stacksRoot = fixture.path('stacks');
    const firstStack = join(stacksRoot, 'first');
    const adoptingStack = join(stacksRoot, 'adopter');
    const candidate = await completedBundle(stacksRoot, 'candidate', Date.now() - 10000);
    await completedBundle(stacksRoot, 'previous', Date.now() - 5000);
    const newest = await completedBundle(stacksRoot, 'newest');
    for (const stack of [firstStack, adoptingStack]) {
      await mkdir(join(stack, 'source-runtime'), { recursive: true });
      // Selections are written by a running start/reload; they pin while it runs.
      await writeRunningStackState(t, stack);
    }
    const lockPath = join(stacksRoot, 'source-bundles/publication.lock');
    const readdir = fs.promises.readdir;
    let adopted = false;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) => {
      if (String(path) !== '/proc') return await readdir(path, ...args);
      assert.equal(existsSync(lockPath), false, 'another publication can enter during the process census');
      if (!adopted) {
        adopted = true;
        await withSourceBundlePublication({ stackBaseDir: adoptingStack, outputDir: candidate.directory }, async () => {
          await writeFile(join(adoptingStack, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: candidate.entrypoint }));
        });
      }
      return [];
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    await withSourceBundlePublication({ stackBaseDir: firstStack, outputDir: newest.directory }, async () => {
      await writeFile(join(firstStack, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: newest.entrypoint }));
    });
    assert.equal(adopted, true);
    const selected = JSON.parse(await readFile(join(adoptingStack, 'source-runtime/selected-server.json'), 'utf8'));
    assert.equal(selected.entrypoint, candidate.entrypoint);
    assert.equal(existsSync(candidate.entrypoint), true, 'a fresh selected pin survives the earlier retention snapshot');
  });

test('a concurrent publication and reclaim preserve separate revision graphs with shared sealed files',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-immutable-payload-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'publisher');
    const reader = join(stacksRoot, 'old-reader', 'source-runtime');
    await mkdir(reader, { recursive: true });
    const payloadPaths = ['apps/cli/authoring/node_modules/pkg/asset',
      'guest-payload/tools/asset', 'runtime-dependencies/0/node_modules/pkg/asset'];
    const bytes = randomBytes(1024 * 1024);
    async function revision(name, mode) {
      const directory = join(stacksRoot, 'source-bundles', `runtime-${name}`);
      const runtimeDir = join(directory, 'apps/cli');
      const entrypoint = join(runtimeDir, 'entry.mjs');
      for (const path of payloadPaths) {
        const asset = join(directory, path);
        await mkdir(dirname(asset), { recursive: true });
        await writeFile(asset, bytes, { mode: 0o755 });
        await symlink('asset', join(dirname(asset), 'relative-asset'));
      }
      await writeFile(join(directory, 'guest-payload', 'manifest'), name);
      await writeFile(join(directory, 'guest-payload', 'same-bytes-different-mode'), bytes, { mode });
      await writeFile(entrypoint, 'export const ready = true;');
      return { directory, record: { component: 'daemon', entrypoint, runtimeDir, cliDir: runtimeDir,
        guestPayload: { root: join(directory, 'guest-payload') }, runtimeDependencyClosure: { captured: true } } };
    }
    const first = await revision('old', 0o755);
    const second = await revision('new', 0o644);
    const selection = join(reader, 'selected-daemon.json');
    const pending = join(reader, 'start.pending.json');
    await writeFile(selection, JSON.stringify(first.record));
    await writeFile(pending, JSON.stringify({ phase: 'selected' }));
    const readdir = fs.promises.readdir;
    let pause;
    const observed = new Promise(resolve => { pause = resolve; });
    let resume;
    const paused = new Promise(resolve => { resume = resolve; });
    let pauseNextScan = false;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) => {
      if (String(path) !== '/proc') return await readdir(path, ...args);
      if (pauseNextScan) {
        pauseNextScan = false;
        pause();
        await paused;
      }
      return [];
    });
    syncBuiltinESMExports();
    t.after(() => { resume(); t.mock.restoreAll(); syncBuiltinESMExports(); });
    const { reclaimSourceBundles } = await import('./build_source_runtime.mjs');
    await withSourceBundlePublication({ stackBaseDir, outputDir: first.directory, record: first.record }, async () => {});
    const oldDate = new Date(Date.now() - 60000);
    await utimes(join(first.directory, 'source-bundle.json'), oldDate, oldDate);
    const beforeFiles = await Promise.all([first, second].flatMap(({ directory }) =>
      payloadPaths.map(path => stat(join(directory, path)))));
    const allocated = entries => [...new Map(entries.map(entry => [`${entry.dev}:${entry.ino}`, entry.blocks * 512])).values()]
      .reduce((total, value) => total + value, 0);

    pauseNextScan = true;
    const reclaiming = reclaimSourceBundles({ stacksRoot, dryRun: false });
    await observed;
    try {
      await withSourceBundlePublication({ stackBaseDir, outputDir: second.directory, record: second.record,
        retainedRuntime: first.record }, async () => {});
    } finally { resume(); }
    await reclaiming;

    const afterFiles = await Promise.all([first, second].flatMap(({ directory }) =>
      payloadPaths.map(path => stat(join(directory, path)))));
    for (let index = 0; index < payloadPaths.length; index++) {
      assert.deepEqual([afterFiles[index].dev, afterFiles[index].ino],
        [afterFiles[index + payloadPaths.length].dev, afterFiles[index + payloadPaths.length].ino],
        'digest-equal payloads share the same filesystem allocation');
    }
    assert.ok(allocated(afterFiles) < allocated(beforeFiles), 'sharing reduces allocated bytes');
    t.diagnostic(`six equal-size payload files across two retained revisions: ${allocated(beforeFiles)} → ${allocated(afterFiles)} allocated bytes`);
    for (const { directory } of [first, second]) {
      for (const path of payloadPaths) {
        const relativeAsset = join(dirname(join(directory, path)), 'relative-asset');
        assert.equal(await readlink(relativeAsset), 'asset');
        assert.deepEqual(await readFile(relativeAsset), bytes);
      }
      assert.equal(await readFile(join(directory, 'guest-payload', 'manifest'), 'utf8'),
        directory === first.directory ? 'old' : 'new');
    }
    const modes = await Promise.all([first, second].map(({ directory }) =>
      stat(join(directory, 'guest-payload', 'same-bytes-different-mode'))));
    assert.deepEqual(modes.map(entry => entry.mode & 0o777), [0o555, 0o444]);
    assert.notEqual(modes[0].ino, modes[1].ino);
    assert.ok(afterFiles.every(entry => (entry.mode & 0o777) === 0o555));

    const previous = await completedBundle(stacksRoot, 'previous');
    await writeFile(join(previous.directory, 'source-bundle.json'), JSON.stringify({ component: 'daemon', entrypoint: previous.entrypoint }));
    await unlink(pending);
    const retired = await reclaimSourceBundles({ stacksRoot, dryRun: false });
    assert.deepEqual(retired.sharedRoots, [first.directory]);
    assert.equal(existsSync(first.directory), false);
    for (const path of payloadPaths) {
      assert.deepEqual(await readFile(join(second.directory, path)), bytes);
      assert.equal((await stat(join(second.directory, path))).mode & 0o777, 0o555);
    }
  });

test('a refused hardlink publishes the private payload copy and logs the fallback',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-immutable-payload-link-refusal-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'publisher');
    const contents = 'installer payload';
    async function revision(name) {
      const directory = join(stacksRoot, 'source-bundles', `runtime-${name}`);
      const runtimeDir = join(directory, 'apps/cli');
      const guestRoot = join(directory, 'guest-payload');
      const payload = join(guestRoot, 'installer');
      const entrypoint = join(runtimeDir, 'entry.mjs');
      await mkdir(guestRoot, { recursive: true });
      await mkdir(runtimeDir, { recursive: true });
      await writeFile(payload, contents);
      await writeFile(entrypoint, 'export const ready = true;');
      return { directory, payload, record: { component: 'daemon', entrypoint, runtimeDir,
        guestPayload: { root: guestRoot } } };
    }
    const previous = await revision('previous');
    await withSourceBundlePublication({ stackBaseDir, outputDir: previous.directory, record: previous.record }, async () => {});
    const original = await stat(previous.payload);
    const next = await revision('next');
    const link = fs.promises.link;
    let refused = false;
    t.mock.method(fs.promises, 'link', async (from, to) => {
      if (from !== previous.payload) return await link(from, to);
      refused = true;
      throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
    });
    const diagnostics = t.mock.method(console, 'error', () => {});
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

    const result = await withSourceBundlePublication({ stackBaseDir, outputDir: next.directory,
      record: next.record, retainedRuntime: previous.record }, async () => 'published');
    assert.equal(refused, true);
    assert.equal(result, 'published');
    assert.equal(await readFile(next.payload, 'utf8'), contents);
    assert.notEqual((await stat(next.payload)).ino, original.ino);
    assert.ok(diagnostics.mock.calls.some(({ arguments: [line] }) =>
      /phase=publication-custody .*payloadShareRefused=1 .*status=published/.test(line)));
  });

test('private export qualification runs outside publication custody and honors a late selected pin',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-private-publication-retention-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const sourceRoot = join(stackBaseDir, 'source-runtime');
    await mkdir(join(stacksRoot, 'source-bundles'), { recursive: true });
    const old = new Date(Date.now() - 72 * 3600000);
    const newer = new Date(Date.now() - 48 * 3600000);
    const retiredCompletion = new Date(Date.now() - 36 * 3600000);
    for (const name of ['obsolete', 'late', 'green', 'retired']) {
      const directory = join(sourceRoot, name === 'retired' ? '.retired-web-interrupted' : `web-${name}`);
      const payload = join(directory, 'export');
      await mkdir(payload, { recursive: true });
      await writeFile(join(payload, 'index.html'), '<!doctype html>');
      const completed = name === 'green' ? newer : name === 'retired' ? retiredCompletion : old;
      for (const path of [join(payload, 'index.html'), payload, directory]) {
        await utimes(path, completed, completed);
      }
    }
    const lockPath = join(stacksRoot, 'source-bundles/publication.lock');
    const readdir = fs.promises.readdir;
    const readdirSync = fs.readdirSync;
    const linkSync = fs.linkSync;
    let qualified = false;
    let pinned = false;
    let qualificationHeldCustody = false;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) =>
      String(path) === '/proc' ? [] : await readdir(path, ...args));
    t.mock.method(fs, 'readdirSync', (path, ...args) => {
      if (String(path) !== '/proc') return readdirSync(path, ...args);
      qualificationHeldCustody ||= existsSync(lockPath);
      qualified = true;
      return [];
    });
    t.mock.method(fs, 'linkSync', (from, to) => {
      // Model a selection committed just ahead of retirement custody, after
      // all age/process qualification. Fresh canonical pins must win.
      if (String(to) === lockPath && qualified && !pinned) {
        pinned = true;
        fs.writeFileSync(join(sourceRoot, 'selected-ui.json'), JSON.stringify({ exportDir: join(sourceRoot, 'web-late/export') }));
      }
      return linkSync(from, to);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const result = await reclaimPrivateSourceWebExports({ stacksRoot, stackNames: ['consumer'], dryRun: false });
    assert.equal(qualified, true);
    assert.equal(qualificationHeldCustody, false, 'historical process census does not hold publication admission');
    assert.equal(pinned, true);
    assert.equal(existsSync(join(sourceRoot, 'web-late/export/index.html')), true);
    assert.equal(existsSync(join(sourceRoot, 'web-green/export/index.html')), true);
    assert.equal(existsSync(join(sourceRoot, 'web-obsolete')), false);
    assert.equal(existsSync(join(sourceRoot, '.retired-web-interrupted')), false);
    assert.equal(result.stacks[0].reclaimedRoots, 2);
  });

test('macOS private export retention decides each root from the lsof census instead of retaining all',
  { skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-private-darwin-retention-' });
    const stacksRoot = fixture.path('stacks');
    const sourceRoot = join(stacksRoot, 'consumer', 'source-runtime');
    await mkdir(join(stacksRoot, 'source-bundles'), { recursive: true });
    const old = new Date(Date.now() - 72 * 3600000);
    const newer = new Date(Date.now() - 48 * 3600000);
    for (const name of ['obsolete', 'held', 'green']) {
      const payload = join(sourceRoot, `web-${name}`, 'export');
      await mkdir(payload, { recursive: true });
      await writeFile(join(payload, 'index.html'), '<!doctype html>');
      const completed = name === 'green' ? newer : old;
      for (const path of [join(payload, 'index.html'), payload, dirname(payload)]) await utimes(path, completed, completed);
    }
    const held = await stat(join(sourceRoot, 'web-held/export/index.html'), { bigint: true });
    const lsof = ['p31415', 'fcwd', 'D0x1', 'i7', 'k1', `n${fixture.root}`,
      'f9', `D0x${held.dev.toString(16)}`, `i${held.ino}`, 'k1', `n${join(sourceRoot, 'web-held/export/index.html')}`, ''].join('\n');
    const original = childProcess.spawnSync;
    // Only the OS process-table boundary is modelled; age, records and custody stay real.
    t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
      if (command === 'lsof') return { status: 0, stdout: lsof, stderr: '' };
      if (command === 'ps' && args.includes('-U')) return { status: 0, stdout: `31415 ${process.getuid()} S node\n`, stderr: '' };
      return original(command, args, options);
    });
    t.mock.property(process, 'platform', 'darwin');
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const result = await reclaimPrivateSourceWebExports({ stacksRoot, stackNames: ['consumer'], dryRun: false });
    assert.equal(result.stacks[0].observationUnavailable, null);
    assert.equal(result.stacks[0].reclaimedRoots, 1);
    assert.equal(existsSync(join(sourceRoot, 'web-obsolete')), false);
    assert.equal(existsSync(join(sourceRoot, 'web-held/export/index.html')), true);
    assert.equal(existsSync(join(sourceRoot, 'web-green/export/index.html')), true);
  });

test('reclamation rechecks fingerprint custody acquired after nomination',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-publication-late-fingerprint-' });
    const stacksRoot = fixture.path('stacks');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const fingerprint = 'a'.repeat(64);
    const candidate = await completedBundle(stacksRoot, 'candidate', Date.now() - 10000);
    const recordPath = join(candidate.directory, 'source-bundle.json');
    await writeFile(recordPath, JSON.stringify({ component: 'server', entrypoint: candidate.entrypoint, reuseFingerprint: fingerprint }));
    const older = new Date(Date.now() - 10000);
    await utimes(recordPath, older, older);
    await completedBundle(stacksRoot, 'previous', Date.now() - 5000);
    const newest = await completedBundle(stacksRoot, 'newest');
    await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
    const readdir = fs.promises.readdir;
    let release;
    let lease;
    let leased = false;
    t.mock.method(fs.promises, 'readdir', async (path, ...args) => {
      if (String(path) !== '/proc') return await readdir(path, ...args);
      if (!leased) {
        const acquired = Promise.withResolvers();
        const completion = Promise.withResolvers();
        release = completion.resolve;
        lease = withWorkspaceBundleLock(async () => {
          leased = true;
          acquired.resolve();
          await completion.promise;
        }, { lockPath: sourceBundleBuildLockPath(join(stacksRoot, 'source-bundles'), fingerprint), wait: false });
        void lease.catch(acquired.reject);
        await acquired.promise;
      }
      return [];
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    try {
      await withSourceBundlePublication({ stackBaseDir, outputDir: newest.directory }, async () => {
        await writeFile(join(stackBaseDir, 'source-runtime/selected-server.json'), JSON.stringify({ entrypoint: newest.entrypoint }));
      });
      assert.equal(leased, true);
      assert.equal(existsSync(candidate.entrypoint), true, 'the newly acquired canonical build lock protects the unselected older graph');
    } finally {
      release?.();
      await lease;
    }
  });

for (const cleanupFails of [false, true]) {
  test(`failed publication retires outside custody and preserves ${cleanupFails ? 'both failures when cleanup fails' : 'the original failure'}`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-publication-failed-retirement-' });
    const stacksRoot = fixture.path('stacks');
    const bundleRoot = join(stacksRoot, 'source-bundles');
    const stackBaseDir = join(stacksRoot, 'consumer');
    const previous = await completedBundle(stacksRoot, 'previous');
    const failed = await completedBundle(stacksRoot, 'failed');
    await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
    const selectionPath = join(stackBaseDir, 'source-runtime/selected-server.json');
    await writeFile(selectionPath, JSON.stringify({ entrypoint: previous.entrypoint }));
    const selection = await readFile(selectionPath, 'utf8');
    const failure = new Error('publication failed');
    const cleanupFailure = Object.assign(new Error('retirement unavailable'), { code: 'EACCES' });
    const lockPath = join(bundleRoot, 'publication.lock');
    const renameSync = fs.renameSync;
    const rmSync = fs.rmSync;
    let hiddenUnderCustody = false;
    let cleanupHeldCustody = false;
    let cleanupAttempted = false;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (String(from) === failed.directory) {
        hiddenUnderCustody = existsSync(lockPath);
        assert.equal(dirname(String(to)), bundleRoot);
        assert.equal(String(to).startsWith(join(bundleRoot, '.retired-')), true);
      }
      return renameSync(from, to);
    });
    t.mock.method(fs, 'rmSync', (path, ...args) => {
      if (dirname(String(path)) === bundleRoot && args[0]?.recursive) {
        cleanupAttempted = true;
        cleanupHeldCustody ||= existsSync(lockPath);
        if (cleanupFails) throw cleanupFailure;
      }
      return rmSync(path, ...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    await assert.rejects(withSourceBundlePublication({ stackBaseDir, outputDir: failed.directory,
      record: { component: 'server', entrypoint: failed.entrypoint } }, async () => { throw failure; }), error => {
      if (!cleanupFails) return error === failure;
      assert.equal(error instanceof AggregateError, true);
      assert.deepEqual(error.errors, [failure, cleanupFailure]);
      return true;
    });
    assert.equal(hiddenUnderCustody, true, 'the failed product name is hidden before another adopter can enter');
    assert.equal(cleanupAttempted, true);
    assert.equal(cleanupHeldCustody, false, 'recursive failed-product cleanup runs after publication release');
    assert.equal(existsSync(failed.directory), false);
    assert.equal(existsSync(previous.entrypoint), true);
    assert.equal(await readFile(selectionPath, 'utf8'), selection);
  });
}
