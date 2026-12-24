import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { resolvePnpmCommandInvocation } from './execPnpmCommand.mjs';
import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture } from '../../apps/stack/scripts/testkit/core/native_admission_fixture.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(repoRoot, relativePath), 'utf8'));
}

test('ordinary build and typecheck graphs do not reach the Action drift producer', async () => {
  const turbo = await readJson('turbo.json');
  const reachable = new Set();
  const visit = name => {
    if (reachable.has(name)) return;
    reachable.add(name);
    for (const dependency of turbo.tasks[name]?.dependsOn ?? []) visit(dependency.replace(/^\^/u, ''));
  };
  visit('typecheck:finite');
  visit('build:finite');
  assert.equal(reachable.has('generated:finite'), false,
    'schema drift belongs to its explicit check, never ordinary compilation');
});

test('root typecheck packages expose cacheable finite implementations without re-entering hstack', async () => {
  const packagePaths = [
    'packages/terminal-native/package.json',
    'packages/plugin-ui/package.json',
    'apps/ui/package.json',
    'apps/cli/package.json',
    'apps/server/package.json',
    'packages/tests/package.json',
  ];
  const manifests = await Promise.all(packagePaths.map(readJson));
  for (const manifest of manifests) {
    assert.equal(typeof manifest.scripts?.['typecheck:source:finite'], 'string', manifest.name);
    assert.doesNotMatch(manifest.scripts['typecheck:source:finite'], /hstack-exec/u, manifest.name);
  }

  const publicationManifests = await Promise.all([
    readJson('packages/plugin-sdk/package.json'),
    readJson('packages/sdk/package.json'),
  ]);
  for (const manifest of publicationManifests) {
    assert.equal(typeof manifest.scripts?.['typecheck:finite'], 'string', manifest.name);
    assert.doesNotMatch(manifest.scripts['typecheck:finite'], /hstack-exec/u, manifest.name);
  }

});

test('finite typecheck cache and strict child environments preserve the public dispatch permission', async () => {
  const turbo = await readJson('turbo.json');
  for (const task of ['typecheck:finite', 'typecheck:source:finite']) {
    assert.ok(turbo.tasks[task].env?.includes('HAPPIER_TYPECHECK_DISPATCHED'), task);
  }
});

test('Turbo strict tasks reuse their admitted ancestor without a second reservation',
  { skip: process.platform !== 'linux' }, async (t) => {
    const fixture = await createTempFixture(t, { prefix: 'happier-turbo-admission-' });
    const native = await installNativeAdmissionFixture({ root: fixture.root });
    const turbo = await readJson('turbo.json');
    const rootPackage = await readJson('package.json');
    await mkdir(fixture.path('packages', 'leaf'), { recursive: true });
    await mkdir(fixture.path('bin'));
    // Substitute only the worker's OS memory sample. Turbo's environment
    // filtering, ancestry checks, locks and reservation logic remain real.
    await writeFile(fixture.path('bin', 'awk'), `#!/bin/sh
case "$*" in
  */proc/meminfo*) printf '41943040 41943040\\n' ;;
  */proc/loadavg*|*/proc/pressure/*) printf '0\\n' ;;
  *) exec /usr/bin/awk "$@" ;;
esac
`);
    await chmod(fixture.path('bin', 'awk'), 0o755);
    await writeFile(fixture.path('package.json'), JSON.stringify({
      name: 'turbo-admission-fixture', private: true,
      packageManager: rootPackage.packageManager,
    }));
    await writeFile(fixture.path('pnpm-lock.yaml'), '# pnpm lockfile v1\n');
    await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    await writeFile(fixture.path('turbo.json'), JSON.stringify({
      ...turbo,
      tasks: { 'build:finite': { cache: false } },
    }));
    await writeFile(fixture.path('packages', 'leaf', 'package.json'), JSON.stringify({
      name: 'admission-leaf', version: '1.0.0', private: true,
      scripts: { 'build:finite': 'node leaf.mjs' },
    }));
    const observation = fixture.path('observed.json');
    const payload = fixture.path('payload.json');
    await writeFile(fixture.path('packages', 'leaf', 'leaf.mjs'), `
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { requestAdmissionSample } from ${JSON.stringify(pathToFileURL(native.admissionClientPath).href)};
const env = process.env;
const before = await requestAdmissionSample(env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT);
writeFileSync(${JSON.stringify(observation)}, JSON.stringify({
  root: env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT,
  machine: env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE,
  slot: env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT,
  floor: Number(env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB),
  sampleCount: before.sampleCount,
  worker: env.HAPPIER_DEV_TARGET_EXECUTION,
  unrelated: env.HAPPIER_UNRELATED_ADMISSION_FIXTURE,
}));
const result = spawnSync(${JSON.stringify(native.launcher)}, [
  '--heavyweight-admission', '--class=compilation', '--machine=local', '--no-wait', '--',
  process.execPath, '--input-type=module', '-e', ${JSON.stringify(`import fs from 'node:fs';
import { requestAdmissionSample } from ${JSON.stringify(pathToFileURL(native.admissionClientPath).href)};
const status = await requestAdmissionSample(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT);
fs.writeFileSync(${JSON.stringify(payload)}, JSON.stringify({
  slot: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT,
  floor: Number(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB),
  activeCount: status.activeCount,
  waitingCount: status.waitingCount,
  sampleCount: status.sampleCount,
}));`)},
], { env, stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
`);
    const env = {
      ...buildNativeAdmissionFixtureEnv(),
      PATH: `${fixture.path('bin')}:${process.env.PATH}`,
      HAPPIER_DEV_TARGET_EXECUTION: '1',
      HAPPIER_UNRELATED_ADMISSION_FIXTURE: 'must-not-pass',
      TURBO_TELEMETRY_DISABLED: '1',
    };
    const result = spawnSync(native.launcher, [
      '--heavyweight-admission', '--class=compilation', '--machine=worker', '--',
      process.execPath, path.join(repoRoot, 'node_modules/turbo/bin/turbo'),
      'run', 'build:finite', '--filter=admission-leaf', '--env-mode=strict', '--force', '--no-daemon',
    ], { cwd: fixture.root, env, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const observed = JSON.parse(await readFile(observation, 'utf8'));
    assert.equal(observed.root, native.admissionRoot);
    assert.equal(observed.worker, '1');
    assert.equal(typeof observed.machine, 'string');
    assert.equal(observed.unrelated, undefined, 'retain strict filtering for unrelated environment');
    const executed = JSON.parse(await readFile(payload, 'utf8'));
    assert.equal(typeof observed.slot, 'string');
    assert.ok(observed.floor > 0);
    assert.equal(executed.slot, observed.slot, 'nested compiler retains its admitted ancestor slot');
    assert.equal(executed.floor, observed.floor);
    assert.equal(executed.activeCount, 1);
    assert.equal(executed.waitingCount, 0);
    assert.equal(executed.sampleCount, observed.sampleCount, 'nested work triggers zero resource decisions');
    const completed = await native.brokerStatus();
    assert.equal(completed.activeCount, 0);
    assert.equal(completed.waitingCount, 0);
  });

test('source-only typecheck projects persist compiler state outside authored and packaged files', async () => {
  const projects = [
    ['apps/cli/tsconfig.json', 'node_modules/.cache/tsc/cli.typecheck.tsbuildinfo'],
    ['apps/server/tsconfig.json', 'node_modules/.cache/tsc/server.typecheck.tsbuildinfo'],
    ['packages/tests/tsconfig.json', 'node_modules/.cache/tsc/tests.typecheck.tsbuildinfo'],
    ['packages/terminal-native/tsconfig.json', 'node_modules/.cache/tsc/terminal-native.typecheck.tsbuildinfo'],
  ];
  for (const [relativePath, buildInfoPath] of projects) {
    const config = await readFile(path.join(repoRoot, relativePath), 'utf8');
    assert.match(config, /"incremental"\s*:\s*true/u, relativePath);
    assert.match(config, new RegExp(`"tsBuildInfoFile"\\s*:\\s*"${buildInfoPath.replaceAll('.', '\\.')}`), relativePath);
  }
});

test('public package test typechecks keep incremental state separate from emitted builds', async () => {
  const projects = [
    ['packages/plugin-sdk/tsconfig.tests.json', 'node_modules/.cache/tsc/plugin-sdk.tests.typecheck.tsbuildinfo'],
    ['packages/sdk/tsconfig.tests.json', 'node_modules/.cache/tsc/sdk.tests.typecheck.tsbuildinfo'],
  ];
  for (const [relativePath, buildInfoPath] of projects) {
    const config = await readJson(relativePath);
    assert.equal(config.compilerOptions.incremental, true, relativePath);
    assert.equal(config.compilerOptions.tsBuildInfoFile, buildInfoPath, relativePath);
  }
});

test('alternate production typecheck projects do not overwrite the full-project compiler state', async () => {
  const projects = [
    ['apps/cli/tsconfig.build.json', 'node_modules/.cache/tsc/cli.build.typecheck.tsbuildinfo'],
    ['apps/server/tsconfig.runtime.json', 'node_modules/.cache/tsc/server.runtime.typecheck.tsbuildinfo'],
  ];
  for (const [relativePath, buildInfoPath] of projects) {
    const config = await readJson(relativePath);
    assert.equal(config.compilerOptions?.tsBuildInfoFile, buildInfoPath, relativePath);
  }
});

test('external plugin development does not depend on Turbo', async () => {
  const authoringFiles = [
    'apps/cli/src/plugins/daemon/pathChangePreparer.ts',
    'apps/cli/src/plugins/daemon/developmentCandidateMaterializer.ts',
    'apps/cli/src/plugins/authoring/toolchain.ts',
  ];
  const contents = await Promise.all(authoringFiles.map((file) => readFile(path.join(repoRoot, file), 'utf8')));
  assert.equal(contents.some((content) => /\bturbo\b/i.test(content)), false);
});

test('CI invokes the activated finite public-package graph once', async () => {
  const workflow = await readFile(path.join(repoRoot, '.github/workflows/tests.yml'), 'utf8');
  assert.match(workflow, /pnpm run check:public-sdk:finite/u);
  assert.match(workflow, /key: turbo-public-sdk-\$\{\{ runner\.os \}\}-\$\{\{ github\.sha \}\}/u);
  assert.match(workflow, /key: turbo-typecheck-\$\{\{ runner\.os \}\}-\$\{\{ github\.sha \}\}/u);
  assert.match(workflow, /apps\/cli\/node_modules\/\.cache\/tsc\/\*\.tsbuildinfo/u);
  assert.match(workflow, /packages\/plugin-sdk\/node_modules\/\.cache\/tsc\/\*\.tsbuildinfo/u);
  assert.doesNotMatch(workflow, /plugin-sdk prepare:declarations/u);
  assert.doesNotMatch(workflow, /plugin-sdk check:api-governance/u);
  assert.doesNotMatch(workflow, /plugin-ui check:api-governance/u);
  assert.doesNotMatch(workflow, /plugin-sdk test\s*$/mu);
  assert.doesNotMatch(workflow, /plugin-ui test\s*$/mu);
  assert.doesNotMatch(workflow, /@happier-dev\/sdk test\s*$/mu);
});
