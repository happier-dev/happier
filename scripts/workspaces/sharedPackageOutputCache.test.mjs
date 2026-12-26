// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

import * as owner from './ensureWorkspacePackagesBuilt.mjs';

function createWorkspaceCheckoutFixture(parentDir, checkoutName, packageName, sourceCode = 'export const value: number = 1;\n') {
  const root = join(parentDir, checkoutName);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture-monorepo', private: true }));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  for (const app of ['ui', 'cli', 'server']) {
    mkdirSync(join(root, 'apps', app), { recursive: true });
    writeFileSync(join(root, 'apps', app, 'package.json'), JSON.stringify({ name: `@fixture/${app}`, private: true }));
  }
  const pkgDir = join(root, 'packages', 'shared');
  mkdirSync(join(pkgDir, 'src'), { recursive: true });
  writeFileSync(join(pkgDir, 'src', 'index.ts'), sourceCode);
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: packageName,
    types: './dist/index.d.ts',
    scripts: { build: 'fixture-build' },
  }));
  return { root, pkgDir };
}

function listCacheEntryDirs(storeDir) {
  if (!existsSync(storeDir)) return [];
  return readdirSync(storeDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
    .map(entry => join(storeDir, entry.name))
    .sort();
}

function createFixtureBoundary(builds) {
  return {
    async prepareEnv(_, sourceEnv) { return sourceEnv; },
    async runPackageBuild(dir, { env }) {
      const input = await readFile(join(dir, 'src/index.ts'), 'utf8');
      const mode = env[owner.WORKSPACE_BUILD_MODE_ENV] ?? 'strict';
      builds.push({ input, mode });
      await writeFile(join(env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, 'index.d.ts'), `// mode=${mode}\n${input}`);
      await writeFile(join(env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, 'stable.d.ts'), 'export declare const stable: boolean;\n');
    },
  };
}

test('the worker disk floor applies at package capture and shared-output restore, not current output', async t => {
  const workDir = mkdtempSync(join(tmpdir(), 'happier-shared-output-floor-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const packageName = '@fixture/shared-floor';
  const publisher = createWorkspaceCheckoutFixture(workDir, 'publisher', packageName);
  const reader = createWorkspaceCheckoutFixture(workDir, 'reader', packageName);
  const builds = [];
  const workspaceBuildBoundary = createFixtureBoundary(builds);
  const prepare = (checkout, floor, options) => owner.ensureWorkspacePackagesBuiltByName(checkout.root, [packageName], {
    env: { ...process.env, HAPPIER_STACK_CANONICAL_HOME_DIR: join(workDir, 'host-state'),
      HAPPIER_WORKER_DISK_FLOOR_BYTES: String(floor) },
    workspaceBuildBoundary, quiet: true, buildMode: 'source-dev', ...options,
  });
  const blocked = Number.MAX_SAFE_INTEGER;
  await t.test('an inherited batch cannot start a cold capture', async () => {
    let started = false;
    await assert.rejects(prepare(publisher, blocked, {
      inheritedAdmission: true, onPackageBuildStart: () => { started = true; },
    }), { code: 'WORKER_DISK_FLOOR_NOT_MET' });
    assert.equal(started, false);
    assert.equal(builds.length, 0);
    assert.equal(existsSync(join(publisher.pkgDir, 'dist/index.d.ts')), false);
  });
  await prepare(publisher, 1, { inheritedAdmission: true });
  await t.test('a copy without compiler admission refuses before publication', async () => {
    await assert.rejects(prepare(reader, blocked), { code: 'WORKER_DISK_FLOOR_NOT_MET' });
    assert.equal(existsSync(join(reader.pkgDir, 'dist/index.d.ts')), false);
  });
  await prepare(reader, 1);
  assert.deepEqual((await prepare(reader, blocked)).built, []);
  assert.equal(readFileSync(join(reader.pkgDir, 'dist/index.d.ts'), 'utf8'),
    readFileSync(join(publisher.pkgDir, 'dist/index.d.ts'), 'utf8'));
  assert.equal(builds.length, 1);
});

test('A1: sharedOutput caches qa-runtime (sharing with source-dev) and isolates strict under a mode-keyed entry', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'happier-shared-output-a1-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const hostState = join(workDir, 'host-state');
  const env = { ...process.env, HAPPIER_STACK_CANONICAL_HOME_DIR: hostState };
  const storeDir = join(hostState, 'cache', 'workspace-package-output');

  const qaFirst = createWorkspaceCheckoutFixture(workDir, 'qa-first', '@fixture/shared-a1');
  const qaSecond = createWorkspaceCheckoutFixture(workDir, 'qa-second', '@fixture/shared-a1');
  const sourceDevThird = createWorkspaceCheckoutFixture(workDir, 'srcdev-third', '@fixture/shared-a1');
  const strictFirst = createWorkspaceCheckoutFixture(workDir, 'strict-first', '@fixture/shared-a1');
  const strictSecond = createWorkspaceCheckoutFixture(workDir, 'strict-second', '@fixture/shared-a1');

  const builds = [];
  const reasons = [];
  const workspaceBuildBoundary = createFixtureBoundary(builds);
  const runBuild = (checkout, buildMode) => owner.ensureWorkspacePackagesBuiltByName(checkout.root, ['@fixture/shared-a1'], {
    env,
    workspaceBuildBoundary,
    quiet: true,
    buildMode,
    onPackageBuildResult: (event) => { reasons.push({ buildMode, reason: event.reason }); },
  });

  // 1. Cold qa-runtime build populates sharedOutput.
  const firstQaRes = await runBuild(qaFirst, 'qa-runtime');
  assert.deepEqual(firstQaRes.built, ['@fixture/shared-a1']);
  assert.equal(builds.length, 1);
  assert.equal(reasons.at(-1)?.reason, 'rebuilt');

  // 2. Repeated equal input in qa-runtime MUST hit sharedOutput without compiling.
  const secondQaRes = await runBuild(qaSecond, 'qa-runtime');
  assert.deepEqual(secondQaRes.built, [], 'repeated equal qa-runtime input must reuse sharedOutput');
  assert.equal(builds.length, 1, 'repeated equal qa-runtime input must not invoke compiler');
  assert.equal(reasons.at(-1)?.reason, 'shared-output-reused');
  assert.equal(readFileSync(join(qaSecond.pkgDir, 'dist', 'index.d.ts'), 'utf8'),
    readFileSync(join(qaFirst.pkgDir, 'dist', 'index.d.ts'), 'utf8'));

  // 3. Equivalent source-dev build shares the qa-runtime cache key.
  const srcDevRes = await runBuild(sourceDevThird, 'source-dev');
  assert.deepEqual(srcDevRes.built, [], 'source-dev must share the qa-runtime cache entry');
  assert.equal(builds.length, 1);
  assert.equal(reasons.at(-1)?.reason, 'shared-output-reused');

  const entriesAfterQa = listCacheEntryDirs(storeDir);
  assert.equal(entriesAfterQa.length, 1, 'qa-runtime and source-dev share one cache key');

  // 4. Strict build on the exact same inputs MUST NOT reuse qa-runtime; it builds under its own key.
  const firstStrictRes = await runBuild(strictFirst, 'strict');
  assert.deepEqual(firstStrictRes.built, ['@fixture/shared-a1'], 'strict mode must not reuse unchecked qa-runtime cache');
  assert.equal(builds.length, 2);
  assert.equal(reasons.at(-1)?.reason, 'rebuilt');
  const strictRecord = JSON.parse(readFileSync(join(strictFirst.pkgDir, 'dist', owner.BUILD_INPUT_RECORD), 'utf8'));
  assert.equal(strictRecord.buildMode, 'strict');

  const entriesAfterStrict = listCacheEntryDirs(storeDir);
  assert.equal(entriesAfterStrict.length, 2, 'strict mode must use a distinct buildMode-keyed cache entry');

  // 5. Repeated equal input in strict mode MUST hit the strict sharedOutput entry.
  const secondStrictRes = await runBuild(strictSecond, 'strict');
  assert.deepEqual(secondStrictRes.built, [], 'repeated equal strict input must reuse strict sharedOutput');
  assert.equal(builds.length, 2, 'repeated equal strict input must not invoke compiler');
  assert.equal(reasons.at(-1)?.reason, 'shared-output-reused');
  const reusedStrictRecord = JSON.parse(readFileSync(join(strictSecond.pkgDir, 'dist', owner.BUILD_INPUT_RECORD), 'utf8'));
  assert.equal(reusedStrictRecord.buildMode, 'strict');
});

test('A7: copySharedPackageOutput uses O(1) latest pointer without scanning 1,000+ sibling cache dirs', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'happier-shared-output-a7-o1-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const hostState = join(workDir, 'host-state');
  const env = { ...process.env, HAPPIER_STACK_CANONICAL_HOME_DIR: hostState };
  const storeDir = join(hostState, 'cache', 'workspace-package-output');

  const first = createWorkspaceCheckoutFixture(workDir, 'first', '@fixture/o1-pkg', 'export const v = 1;\n');
  const second = createWorkspaceCheckoutFixture(workDir, 'second', '@fixture/o1-pkg', 'export const v = 2;\n');
  const builds = [];
  const workspaceBuildBoundary = createFixtureBoundary(builds);

  // Publish v1 in source-dev so sharedOutput is active even before A1,
  // isolating A7's O(1) latest pointer from A1.
  await owner.ensureWorkspacePackagesBuiltByName(first.root, ['@fixture/o1-pkg'], {
    env, workspaceBuildBoundary, quiet: true, buildMode: 'source-dev',
  });
  const [firstCacheDir] = listCacheEntryDirs(storeDir);
  assert.ok(firstCacheDir, 'first publication must create a shared cache entry');

  // Seed 1,000 unrelated recent 64-hex cache dirs PLUS a trap dir whose receipt
  // path is a directory (triggers EISDIR if any O(N) directory scan reads sibling dirs).
  for (let i = 0; i < 1000; i += 1) {
    const dummyName = i.toString(16).padStart(64, '0');
    const dummyDir = join(storeDir, dummyName);
    mkdirSync(dummyDir, { recursive: true });
    writeFileSync(join(dummyDir, owner.BUILD_INPUT_RECORD), JSON.stringify({ packageName: `@other/pkg-${i}`, outputs: [] }));
  }
  const trapDir = join(storeDir, 'f'.repeat(64));
  mkdirSync(join(trapDir, owner.BUILD_INPUT_RECORD), { recursive: true });

  // Publish v2 through the latest pointer and reuse the publisher's proof
  // for unchanged files instead of rereading their bodies.
  const priorFile = join(firstCacheDir, 'stable.d.ts');
  const read = fs.readFileSync;
  let priorBodyReads = 0;
  fs.readFileSync = (...args) => {
    if (args[0] === priorFile) priorBodyReads++;
    return read(...args);
  };
  syncBuiltinESMExports();
  try {
    await owner.ensureWorkspacePackagesBuiltByName(second.root, ['@fixture/o1-pkg'], {
      env, workspaceBuildBoundary, quiet: true, buildMode: 'source-dev',
    });
  } finally {
    fs.readFileSync = read;
    syncBuiltinESMExports();
  }
  assert.equal(priorBodyReads, 0, 'unchanged prior output is verified without reading its body');

  const allPackageCacheDirs = listCacheEntryDirs(storeDir).filter((dir) => {
    const receipt = join(dir, owner.BUILD_INPUT_RECORD);
    try {
      return statSync(receipt).isFile() && JSON.parse(readFileSync(receipt, 'utf8')).packageName === '@fixture/o1-pkg';
    } catch {
      return false;
    }
  });
  assert.equal(allPackageCacheDirs.length, 2, 'second publication must produce a new cache entry');
  const secondCacheDir = allPackageCacheDirs.find(dir => dir !== firstCacheDir);
  assert.ok(secondCacheDir);
  assert.equal(
    statSync(join(secondCacheDir, 'stable.d.ts')).ino,
    statSync(join(firstCacheDir, 'stable.d.ts')).ino,
    'O(1) latest pointer must still hardlink unchanged output files from the prior entry',
  );
  // The same path and size are insufficient to reuse proof after mutation.
  writeFileSync(priorFile, 'export declare const stable: unknown;\n');
  const third = createWorkspaceCheckoutFixture(workDir, 'third', '@fixture/o1-pkg', 'export const v = 3;\n');
  await owner.ensureWorkspacePackagesBuiltByName(third.root, ['@fixture/o1-pkg'], {
    env, workspaceBuildBoundary, quiet: true, buildMode: 'source-dev',
  });
  const thirdEntry = await owner.readSharedPackageOutputLatestEntry(storeDir, '@fixture/o1-pkg');
  const thirdOutput = join(storeDir, thirdEntry, 'stable.d.ts');
  assert.equal(readFileSync(thirdOutput, 'utf8'), 'export declare const stable: boolean;\n');
  assert.notEqual(statSync(thirdOutput).ino, statSync(priorFile).ino);
});

test('A7: latest pointer is written atomically only after complete materialization and never advances on failure', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'happier-shared-output-a7-atomic-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const hostState = join(workDir, 'host-state');
  const env = { ...process.env, HAPPIER_STACK_CANONICAL_HOME_DIR: hostState };
  const storeDir = join(hostState, 'cache', 'workspace-package-output');

  assert.equal(typeof owner.publishSharedPackageOutput, 'function', 'publishSharedPackageOutput must be exported');
  assert.equal(typeof owner.readSharedPackageOutputLatestEntry, 'function', 'readSharedPackageOutputLatestEntry must be exported');

  // Case 1: Initial failed materialization must NOT create a latest pointer.
  const sourceA = join(workDir, 'source-a');
  await mkdir(sourceA, { recursive: true });
  await writeFile(join(sourceA, 'index.d.ts'), 'export const a = 1;\n');
  const recordA = { packageName: '@fixture/atomic-pkg', outputs: [] };
  const entryA = join(storeDir, 'a'.repeat(64));

  await assert.rejects(
    owner.publishSharedPackageOutput(sourceA, entryA, recordA, {
      buildIntoTempThenReplaceImpl: async (target, buildFn) => {
        const staging = join(workDir, 'failed-staging-a');
        await mkdir(staging, { recursive: true });
        await buildFn(staging);
        throw new Error('simulated rename failure before target materialization');
      },
    }),
    /simulated rename failure/,
  );
  assert.equal(existsSync(entryA), false, 'failed materialization must not create target entry');
  assert.equal(await owner.readSharedPackageOutputLatestEntry(storeDir, '@fixture/atomic-pkg'), null,
    'latest pointer must not be created when initial materialization fails');

  // Case 2: Successful publication creates entryA and advances pointer to entryA.
  const first = createWorkspaceCheckoutFixture(workDir, 'first', '@fixture/atomic-pkg', 'export const v = 1;\n');
  const builds = [];
  const workspaceBuildBoundary = createFixtureBoundary(builds);
  await owner.ensureWorkspacePackagesBuiltByName(first.root, ['@fixture/atomic-pkg'], {
    env, workspaceBuildBoundary, quiet: true, buildMode: 'qa-runtime',
  });
  const [publishedEntryA] = listCacheEntryDirs(storeDir);
  assert.ok(publishedEntryA);
  assert.equal(
    await owner.readSharedPackageOutputLatestEntry(storeDir, '@fixture/atomic-pkg'),
    basename(publishedEntryA),
    'completed publication must advance latest pointer to the materialized entry',
  );

  // Case 3: Subsequent failed materialization (atomic swap error) MUST leave pointer on publishedEntryA.
  const entryB = join(storeDir, 'b'.repeat(64));
  await assert.rejects(
    owner.publishSharedPackageOutput(sourceA, entryB, recordA, {
      buildIntoTempThenReplaceImpl: async (target, buildFn) => {
        const staging = join(workDir, 'failed-staging-b');
        await mkdir(staging, { recursive: true });
        await buildFn(staging);
        throw new Error('simulated mid-swap crash');
      },
    }),
    /simulated mid-swap crash/,
  );
  assert.equal(existsSync(entryB), false);
  assert.equal(
    await owner.readSharedPackageOutputLatestEntry(storeDir, '@fixture/atomic-pkg'),
    basename(publishedEntryA),
    'failed materialization must NEVER advance latest pointer past the last materialized entry',
  );

  // Case 4: Subsequent failed compiler build MUST also leave pointer on publishedEntryA.
  const failing = createWorkspaceCheckoutFixture(workDir, 'failing', '@fixture/atomic-pkg', 'export const v = 999;\n');
  await assert.rejects(
    owner.ensureWorkspacePackagesBuiltByName(failing.root, ['@fixture/atomic-pkg'], {
      env,
      quiet: true,
      buildMode: 'strict',
      workspaceBuildBoundary: {
        async prepareEnv(_, sourceEnv) { return sourceEnv; },
        async runPackageBuild() { throw new Error('simulated compiler error'); },
      },
    }),
    /simulated compiler error/,
  );
  assert.equal(
    await owner.readSharedPackageOutputLatestEntry(storeDir, '@fixture/atomic-pkg'),
    basename(publishedEntryA),
    'compiler failure must leave latest pointer on the last materialized entry',
  );
});
