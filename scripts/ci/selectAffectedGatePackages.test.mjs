import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { selectAffectedGatePackages } from './selectAffectedGatePackages.mjs';

test('gate selection includes changed workspace consumers, including peer consumers and removed plugin paths', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'happier-gate-selection-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const writeManifest = async (directory, manifest) => {
    await mkdir(join(rootDir, directory), { recursive: true });
    await writeFile(join(rootDir, directory, 'package.json'), JSON.stringify(manifest));
  };
  await writeManifest('.', { private: true });
  await writeFile(join(rootDir, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n  - packages/plugins/*\n');
  await writeManifest('apps/cli', { name: '@happier-dev/cli', dependencies: { '@happier-dev/shared': '*' } });
  await writeManifest('apps/ui', { name: '@happier-dev/app', peerDependencies: { '@happier-dev/shared': '*' } });
  await writeManifest('apps/server', { name: '@happier-dev/server' });
  await writeManifest('apps/stack', { name: '@happier-dev/stack' });
  await writeManifest('packages/shared', { name: '@happier-dev/shared', scripts: { test: 'node --test' }, dependencies: { '@happier-dev/protocol': '*' } });
  await writeManifest('packages/protocol', { name: '@happier-dev/protocol' });
  await writeManifest('packages/plugins/agent', { name: '@happier-dev/plugins-agent', dependencies: { '@happier-dev/protocol': '*' } });

  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['packages/shared/src/value.ts'] }), ['cli', 'packages/shared', 'ui']);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['packages/protocol/src/wire.ts'] }), ['cli', 'packages/shared', 'plugins', 'protocol', 'ui']);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['apps/server/sources/route.ts'] }), ['server']);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['apps/stack/scripts/value.mjs'] }), ['stack']);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['packages/plugins/deleted/package.json'] }), ['cli', 'packages/shared', 'plugins', 'protocol', 'server', 'stack', 'ui']);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['pnpm-lock.yaml'] }), ['cli', 'packages/shared', 'plugins', 'protocol', 'server', 'stack', 'ui']);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir, changedPaths: ['docs/testing.md', '.project/plans/lane.md'] }), []);

  const output = join(rootDir, 'github-output');
  await writeFile(output, '');
  const loader = join(rootDir, 'preinstall-loader.mjs');
  // The Node dependency-resolution boundary models checkout before pnpm install.
  await writeFile(loader, [
    'export async function resolve(specifier, context, nextResolve) {',
    '  if (!specifier.startsWith(".") && !specifier.startsWith("node:") && !specifier.startsWith("file:") && !specifier.startsWith("/")) {',
    '    throw new Error(`Dependencies are not installed: ${specifier}`);',
    '  }',
    '  return nextResolve(specifier, context);',
    '}',
  ].join('\n'));
  execFileSync(process.execPath, ['--experimental-loader', pathToFileURL(loader).href, fileURLToPath(new URL('./selectAffectedGatePackages.mjs', import.meta.url))], {
    cwd: rootDir,
    env: { ...process.env, GITHUB_OUTPUT: output },
    input: 'apps/server/prisma/schema.prisma\0apps/server/sources/route.ts\0',
  });
  const lines = await readFile(output, 'utf8');
  assert.match(lines, /^packages=\["server"\]$/m);
  assert.match(lines, /^server_db_contract=true$/m);

  const unitOutput = join(rootDir, 'github-unit-output');
  execFileSync(process.execPath, ['--experimental-loader', pathToFileURL(loader).href, fileURLToPath(new URL('./selectAffectedGatePackages.mjs', import.meta.url))], {
    cwd: rootDir,
    env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_OUTPUT: unitOutput },
    input: 'pnpm-lock.yaml\0apps/server/prisma/schema.prisma\0',
  });
  const unitLines = await readFile(unitOutput, 'utf8');
  const matrixLine = unitLines.split('\n').find((line) => line.startsWith('unit_matrix='));
  assert.ok(matrixLine, 'the gate must emit runnable unit partitions, not one unpartitioned UI job');
  const { include } = JSON.parse(matrixLine.slice('unit_matrix='.length));
  const selectedPackages = JSON.parse(unitLines.split('\n').find((line) => line.startsWith('packages=')).slice('packages='.length));
  assert.deepEqual(selectedPackages, ['cli', 'packages/shared', 'plugins', 'protocol', 'server', 'stack', 'ui']);
  assert.match(unitLines, /^server_db_contract=true$/m);
  const manualOutput = join(rootDir, 'manual-output');
  execFileSync(process.execPath, [fileURLToPath(new URL('./selectAffectedGatePackages.mjs', import.meta.url))], {
    cwd: rootDir, env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_OUTPUT: manualOutput },
    input: 'packages/protocol/src/wire.ts\0',
  });
  const manualMatrix = JSON.parse((await readFile(manualOutput, 'utf8')).match(/^unit_matrix=(.+)$/m)[1]);
  assert.deepEqual(manualMatrix.include[0].unitPackages, ['cli', 'packages/shared', 'plugins'],
    'manual Protocol has its own full suite while affected consumers retain theirs');
  const wholeTreeOutput = join(rootDir, 'whole-tree-output');
  execFileSync(process.execPath, [fileURLToPath(new URL('./selectAffectedGatePackages.mjs', import.meta.url))], {
    cwd: rootDir, env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch', WHOLE_TREE: 'true', GITHUB_OUTPUT: wholeTreeOutput },
    input: 'pnpm-lock.yaml\0',
  });
  const wholeTree = await readFile(wholeTreeOutput, 'utf8');
  assert.deepEqual(JSON.parse(wholeTree.match(/^packages=(.+)$/m)[1]), selectedPackages);
  assert.deepEqual(JSON.parse(wholeTree.match(/^unit_matrix=(.+)$/m)[1]).include.map((row) => `${row.package} ${row.part}/${row.parts}`),
    Array.from({ length: 8 }, (_, index) => `ui ${index + 1}/8`), 'the partitioned host jobs run everything else');
  const automaticJobs = include.length + 1; // preparation owns compiler/artifacts; host units also own the selected DB contract
  assert.ok(automaticJobs <= 10, `the automatic v0.3 gate must use at most 10 jobs, received ${automaticJobs}`);
  assert.deepEqual(include.filter((row) => row.package !== 'ui'), [
    { package: 'group', packages: ['cli', 'packages/shared', 'plugins', 'protocol', 'server', 'stack'], unitPackages: ['cli', 'packages/shared', 'plugins', 'protocol', 'server', 'stack'], part: 1, parts: 1, selected: false },
  ]);
  assert.deepEqual([...new Set(include.flatMap((row) => row.packages))].sort(), selectedPackages,
    'partitioning must retain every selected package suite');
  const uiParts = include.filter((row) => row.package === 'ui');
  assert.equal(uiParts.length, 8, 'the capacity ruling assigns eight automatic UI jobs');
  assert.deepEqual(uiParts.map((row) => row.packages), Array.from({ length: 8 }, () => ['ui']));
  assert.deepEqual(uiParts.map((row) => row.part), [1, 2, 3, 4, 5, 6, 7, 8]);
  const { resolveVitestShardRange } = await import('../../apps/ui/scripts/runVitestShards.mjs');
  const covered = uiParts.flatMap(({ part, parts }) => {
    assert.equal(parts, uiParts.length);
    const range = resolveVitestShardRange({
      HAPPIER_UI_VITEST_PART: String(part), HAPPIER_UI_VITEST_PARTS: String(parts),
    }, 402);
    return Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index);
  });
  assert.deepEqual(covered, Array.from({ length: 402 }, (_, index) => index + 1),
    'the published matrix must execute every canonical UI shard exactly once');
});

test('the affected-unit plan drops packages no test reaches, narrows the grouped run, and sizes UI parts by measured share', async () => {
  const { planGateUnitMatrix } = await import('./selectAffectedGatePackages.mjs');
  const directories = { cli: ['apps/cli'], server: ['apps/server'], stack: ['apps/stack'], ui: ['apps/ui'] };
  const plan = (packages, units, uiWeights = new Map()) => planGateUnitMatrix({ packages, units, directories, uiWeights });
  // Server reached nothing; CLI has files; stack has no graph owner, so it stays whole.
  assert.deepEqual(plan(['cli', 'server', 'stack'], {
    'apps/cli': { full: false, files: ['apps/cli/src/a.test.ts'], total: 10 },
    'apps/server': { full: false, files: [], total: 10 },
  }).include, [{ package: 'group', packages: ['cli', 'stack'], unitPackages: ['cli', 'stack'], part: 1, parts: 1, selected: false }]);
  assert.deepEqual(plan(['cli'], { 'apps/cli': { full: false, files: ['apps/cli/src/a.test.ts'], total: 10 } }).include,
    [{ package: 'group', packages: ['cli'], unitPackages: ['cli'], part: 1, parts: 1, selected: true }]);
  // Two of 16 UI files, one of them measured as half the suite's time, need half of the eight parts.
  const all = Array.from({ length: 16 }, (_, index) => `apps/ui/sources/f${index}.test.ts`);
  const weights = new Map(all.map((file, index) => [file.slice('apps/ui/'.length), index === 0 ? 15 : 1]));
  const ui = plan(['ui'], { 'apps/ui': { full: false, files: all.slice(0, 2), total: 16 } }, weights).include;
  assert.deepEqual(ui.map(entry => `${entry.part}/${entry.parts}`), ['1/2', '2/2']);
  assert.equal(plan(['ui'], { 'apps/ui': { full: true, reason: 'setup' } }).include.length, 8);
  assert.equal(plan(['ui'], {}).include.length, 8);
});

test('an affected integration-only UI workspace keeps one run alongside grouped CLI units', async () => {
  const { planGateUnitMatrix } = await import('./selectAffectedGatePackages.mjs');
  const { include } = planGateUnitMatrix({
    packages: ['cli', 'ui'],
    integrationPackages: ['cli', 'ui'],
    directories: { cli: ['apps/cli'], ui: ['apps/ui'] },
    units: {
      'apps/cli': { full: false, files: ['apps/cli/src/a.test.ts'], total: 10 },
      'apps/ui': { full: false, files: [], total: 10 },
    },
    uiWeights: new Map(),
  });
  assert.equal(include.filter((row) => row.part === 1 && row.packages.includes('ui')).length, 1);
  assert.deepEqual(include.find((row) => row.package === 'ui').unitPackages, []);
  assert.equal(include.find((row) => row.package === 'group').selected, true);
});
