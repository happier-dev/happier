// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('the exact-tree runner uses the owning projects and separates assertion and collection failures', async t => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const worktree = await mkdtemp(join(tmpdir(), 'happier-changed-vitest-'));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  const files = [
    ...['passing', 'assertion', 'collection'].map(name => `apps/cli/src/${name}.test.ts`),
    'apps/server/sources/generated-client.integration.spec.ts',
    'apps/cli/src/native.global.test.ts',
    'apps/ui/sources/components/atmosphere/backdrop.test.ts',
    'apps/ui/sources/components/atmosphere/backdropSecond.test.ts',
  ];
  const treeFiles = {
    'package.json': '{"name":"verification-fixture","type":"module","workspaces":["apps/*"]}',
    'packages/protocol/src/features/catalog.ts': await readFile(join(checkout, 'packages/protocol/src/features/catalog.ts')),
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
    'apps/cli/package.json': '{"name":"@fixture/cli","type":"module","scripts":{"test":"vitest run"}}',
    'apps/cli/vitest.config.ts': `export default { test: { projects: [
      { test: { name: 'selected', include: ['src/*.test.ts'], exclude: ['src/*.global.test.ts'] }, define: { FIXTURE_OWNER: '"selected"' } },
      { test: { name: 'other', include: ['src/*.other.test.ts'] } },
      { test: { name: 'native', include: ['src/*.global.test.ts'], globalSetup: './global-setup.ts' } },
    ] } };`,
    [files[0]]: "import { expect, test } from 'vitest'; test('uses the owner', () => expect(FIXTURE_OWNER).toBe('selected'));",
    [files[1]]: "import { expect, test } from 'vitest'; test('real red', () => expect(1).toBe(2));",
    [files[2]]: "import './unavailable-setup.ts'; import { test } from 'vitest'; test('cannot collect', () => {});",
    'apps/server/package.json': '{"name":"@fixture/server","type":"module","scripts":{"test:integration":"vitest run -c vitest.integration.config.ts"}}',
    'apps/server/vitest.integration.config.ts': "export default { test: { include: ['sources/*.integration.spec.ts'] } };",
    [files[3]]: `import { beforeAll, test } from 'vitest';
beforeAll(() => { throw new Error('fixture worker is missing a generated client'); });
test('cannot reach the body', () => { throw new Error('unreachable'); });`,
    [files[4]]: "import { test } from 'vitest'; test('cannot start', () => {});",
    'apps/cli/global-setup.ts': "export default function setup() { throw new Error('native helper absent'); }",
    'apps/ui/package.json': '{"name":"@fixture/ui","type":"module","scripts":{"test":"vitest run"}}',
    'apps/ui/vitest.config.ts': "export default { test: { include: ['sources/**/*.test.ts'] } };",
    // The checked tree supplies its own producer. The lease-free fixture
    // exposes duplicate preparation and writes generated output only there.
    'apps/ui/scripts/prepareSourceUiAssets.mjs': `
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export async function prepareSourceUiAssets({ uiPackageDir }) {
  await writeFile(join(uiPackageDir, 'sources/components/atmosphere/backdropWorkletCore.generated.js'),
    'export const core = "exact-tree artifact";', { flag: 'wx' });
}`,
    [files[5]]: "import { expect, test } from 'vitest'; import { core } from './backdropWorkletCore.generated'; test('reads generated worklet', () => expect(core).toBe('exact-tree artifact'));",
    [files[6]]: "import { expect, test } from 'vitest'; import { core } from './backdropWorkletCore.generated'; test('shares generated worklet', () => expect(core).toBe('exact-tree artifact'));",
  };
  for (const [file, contents] of Object.entries(treeFiles)) {
    const target = join(worktree, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  await mkdir(join(worktree, 'scripts'));
  await cp(join(checkout, 'scripts/testing'), join(worktree, 'scripts/testing'), { recursive: true });
  for (const dir of ['workspaces', 'ci']) {
    await symlink(join(checkout, 'scripts', dir), join(worktree, 'scripts', dir), 'junction');
  }
  await mkdir(join(worktree, 'apps/stack'));
  await symlink(join(checkout, 'apps/stack/scripts'), join(worktree, 'apps/stack/scripts'), 'junction');
  const runner = new URL('./rollingChangedTestsRunner.mjs', import.meta.url);
  const installDir = process.env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR ?? checkout;
  const request = { worktree, installDir, tree: 'fixture', files };
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runChangedTests } from ${JSON.stringify(runner.href)};
    const report = await runChangedTests(${JSON.stringify(request)});
    console.log('RESULT ' + JSON.stringify(report));
  `], { cwd: checkout, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.split('\n').find(line => line.startsWith('RESULT ')).slice(7));
  assert.deepEqual(report.rows.map(({ file, status }) => [relative(worktree, join(worktree, file)).replaceAll('\\', '/'), status]),
    [[files[0], 'pass'], [files[1], 'fail'], [files[2], 'unavailable'], [files[3], 'unavailable'], [files[4], 'unavailable'],
      [files[5], 'pass'], [files[6], 'pass']], result.stdout);
  assert.match(report.rows[3].detail, /fixture worker is missing a generated client/u);
  assert.match(report.rows[4].detail, /native helper absent/u);
});
