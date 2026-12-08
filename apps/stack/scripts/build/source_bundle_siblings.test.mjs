// @happier-test-preparation source
import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, open, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { withWorkspaceBundleLock } from '../../../../packages/cli-common/workspaceBundleLock.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { reclaimSourceBundles, sourceBundleBuildLockPath, withSourceBundlePublication } from './build_source_runtime.mjs';

test('bundle retention reaps obsolete Cargo digests and metadata while retaining newest, referenced and live inputs',
  { skip: process.platform !== 'linux' }, async t => {
    // Environment is an OS boundary. Retention uses real descriptors and maps,
    // while no test reads another process's potentially secret environment.
    const readFileSync = fs.readFileSync;
    fs.readFileSync = (path, ...args) => /^\/proc\/\d+\/environ$/.test(String(path)) ? '' : readFileSync(path, ...args);
    syncBuiltinESMExports();
    t.after(() => { fs.readFileSync = readFileSync; syncBuiltinESMExports(); });
    const fixture = await createTempFixture(t, { prefix: 'hstack-bundle-siblings-' });
    const stacksRoot = fixture.path('stacks');
    const bundleRoot = join(stacksRoot, 'source-bundles');
    const cargoRoot = join(bundleRoot, 'iroh-cargo-target/source-runtime');
    const names = ['obsolete', 'referenced', 'held', 'newest'].map((_, index) => String(index + 1).repeat(64));
    for (const [index, name] of names.entries()) {
      const directory = join(cargoRoot, name);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'artifact'), name);
      await utimes(directory, index + 1, index + 1);
    }
    const runtime = join(bundleRoot, 'runtime-retained');
    await mkdir(runtime);
    const fingerprint = 'd'.repeat(64);
    await writeFile(join(runtime, 'source-bundle.json'), JSON.stringify({ component: 'server', irohInputDigest: names[1], reuseFingerprint: fingerprint }));
    const stale = join(bundleRoot, 'candidate-stale.json');
    const retained = join(bundleRoot, 'candidate-retained.json');
    await writeFile(stale, JSON.stringify({ outputName: 'runtime-gone' }));
    await writeFile(retained, JSON.stringify({ outputName: 'runtime-retained' }));
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const oldLock = sourceBundleBuildLockPath(bundleRoot, 'a'.repeat(64));
    const recentLock = sourceBundleBuildLockPath(bundleRoot, 'b'.repeat(64));
    for (const path of [oldLock, recentLock]) await writeFile(path, JSON.stringify({ pid: 2147483647 }));
    await utimes(oldLock, old, old);
    const held = await open(join(cargoRoot, names[2], 'artifact'));
    try {
      const activeLock = sourceBundleBuildLockPath(bundleRoot, 'c'.repeat(64));
      await withWorkspaceBundleLock(async () => {
        await utimes(activeLock, old, old);
        await reclaimSourceBundles({ stacksRoot, dryRun: false });
        assert.equal(existsSync(activeLock), true, 'old lock still protects a live builder');
        assert.equal(existsSync(join(cargoRoot, names[0])), true, 'an unfinished builder can still select any Cargo digest');
      }, { lockPath: activeLock, staleAfterMs: Infinity });
      await writeFile(stale, JSON.stringify({ outputName: 'runtime-gone' }));
      await writeFile(oldLock, JSON.stringify({ pid: 2147483647 }));
      await utimes(oldLock, old, old);
      const preview = await reclaimSourceBundles({ stacksRoot });
      assert.equal(preview.siblings.cargo.reclaimableRoots, 1);
      assert.deepEqual(preview.siblings.reclaimableFiles.sort(), [stale, oldLock].sort());
      assert.deepEqual(preview.siblings.reclaimedFiles, []);
      assert.equal(existsSync(join(cargoRoot, names[0])), true, 'preview never removes a cache');
      const applied = await reclaimSourceBundles({ stacksRoot, dryRun: false });
      assert.deepEqual(applied.siblings.cargo.reclaimedNames, [names[0]]);
      assert.deepEqual(applied.siblings.reclaimedFiles.sort(), preview.siblings.reclaimableFiles.sort());
      assert.equal(existsSync(join(cargoRoot, names[0])), false, 'obsolete unreferenced digest retires');
      for (const name of names.slice(1)) assert.equal(existsSync(join(cargoRoot, name)), true, name);
      assert.equal(existsSync(stale), false, 'missing output no longer leaves a candidate');
      assert.equal(existsSync(retained), true);
      assert.equal(existsSync(oldLock), false, 'unlocked metadata older than a day retires');
      assert.equal(existsSync(recentLock), true);
    } finally { await held.close(); }
    await withWorkspaceBundleLock(() => withWorkspaceBundleLock(() => withSourceBundlePublication({
      stackBaseDir: join(stacksRoot, 'producer'), outputDir: runtime,
    }, async () => {}), { lockPath: sourceBundleBuildLockPath(bundleRoot, fingerprint), staleAfterMs: Infinity }),
    { lockPath: sourceBundleBuildLockPath(bundleRoot, 'producer'), staleAfterMs: Infinity });
    assert.equal(existsSync(join(cargoRoot, names[2])), false, 'released descriptors no longer retain obsolete Cargo inputs');
  });
