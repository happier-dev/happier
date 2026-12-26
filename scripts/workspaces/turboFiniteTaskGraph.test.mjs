import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';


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
