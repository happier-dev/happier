// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

function runFixture(checkout, worktree, files, installDir = process.env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR ?? checkout, overrides = {}) {
  const runner = new URL('./rollingChangedTestsRunner.mjs', import.meta.url);
  const request = { worktree, installDir, tree: 'fixture', files };
  const env = { ...process.env, ...overrides };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runChangedTests } from ${JSON.stringify(runner.href)};
    const report = await runChangedTests(${JSON.stringify(request)});
    console.log('RESULT ' + JSON.stringify(report));
  `], { cwd: checkout, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.split('\n').find(line => line.startsWith('RESULT ')).slice(7));
  return { report, output: result.stdout + result.stderr };
}

test('changed Node tests load authored TypeScript only for the source-condition suite', async t => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const worktree = await mkdtemp(join(tmpdir(), 'happier-changed-node-'));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  const root = join(worktree, 'apps/stack');
  await mkdir(root, { recursive: true });
  await mkdir(join(worktree, 'packages'));
  await symlink(join(checkout, 'packages/cli-common'), join(worktree, 'packages/cli-common'), 'junction');
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: '@fixture/stack', type: 'module', exports: { '.': { 'happier-source': './source.ts', default: './published.js' } },
  }));
  await writeFile(join(root, 'source.ts'), 'export { value } from "./authored.js";');
  await writeFile(join(root, 'authored.ts'), 'export const value: string = "authored";');
  await writeFile(join(root, 'published.js'), 'export const value = "published";');
  const files = [];
  for (const [mode, expected] of [['source-condition', 'authored'], ['source', 'published']]) {
    const file = 'apps/stack/' + mode + '.test.mjs';
    await writeFile(join(worktree, file), `// @happier-test-preparation ${mode}
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { value } from '@fixture/stack';
test('uses the requested export', () => assert.equal(value, '${expected}'));`);
    files.push(file);
  }
  const { report, output } = runFixture(checkout, worktree, files, worktree);
  assert.deepEqual(report.rows, files.map(file => ({ file, status: 'pass' })), output);
});

test('only the packed author Node suite consumes its checked workspace prerequisite', async t => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const packed = 'packages/tests/scripts/plugin-platform/run-packed-author-ui-compat.test.mjs';
  const peer = 'packages/tests/scripts/other.test.mjs';
  for (const [command, expected] of [['node prepare.mjs', 'pass'], ['node missing.mjs', 'unavailable'], [undefined, 'fail']]) {
    const worktree = await mkdtemp(join(tmpdir(), 'happier-changed-packed-'));
    t.after(() => rm(worktree, { recursive: true, force: true }));
    await mkdir(dirname(join(worktree, packed)), { recursive: true });
    await symlink(join(checkout, 'scripts'), join(worktree, 'scripts'), 'junction');
    await writeFile(join(worktree, 'packages/tests/package.json'), JSON.stringify({
      name: '@happier-dev/tests', scripts: { 'test:prepare:packed-author-fixture': command },
    }));
    await writeFile(join(worktree, 'packages/tests/prepare.mjs'),
      "import { writeFileSync } from 'node:fs'; writeFileSync('ready.mjs', 'export default true;', { flag: 'wx' });");
    await writeFile(join(worktree, peer),
      "import test from 'node:test'; import { existsSync } from 'node:fs'; test('unprepared', () => { if (existsSync('ready.mjs')) throw Error(); });");
    await writeFile(join(worktree, packed), "import test from 'node:test'; import '../../ready.mjs'; test('loaded', () => {});");
    const { report, output } = runFixture(checkout, worktree, [peer, packed], worktree);
    assert.deepEqual(report.rows.map(row => row.status), ['pass', expected], output);
  }
});

test('changed Node tests can load validation preparation from a borrowed checkout', async t => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const fixture = await mkdtemp(join(tmpdir(), 'happier-changed-borrowed-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const installDir = join(fixture, 'lender');
  const worktree = join(fixture, 'capture');
  const tooling = 'apps/stack/scripts/utils';
  const file = 'apps/stack/preparation.test.mjs';
  const packageDir = join(installDir, 'node_modules/@fixture/borrowed');
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(packageDir, 'index.js'), 'module.exports = "lender";');
  await mkdir(join(worktree, tooling, 'dev_targets'), { recursive: true });
  await writeFile(join(worktree, 'package.json'), '{"name":"capture","packageManager":"pnpm@10.29.2"}');
  await writeFile(join(worktree, 'apps/stack/package.json'), '{"name":"@fixture/stack","type":"module"}');
  await cp(join(checkout, tooling, 'dev_targets/remote_validation_preparation.mjs'),
    join(worktree, tooling, 'dev_targets/remote_validation_preparation.mjs'));
  for (const [source, target] of [
    [join(tooling, 'proc'), join(tooling, 'proc')],
    [join(tooling, 'dev_targets/remote_validation_workspace.mjs'), join(tooling, 'dev_targets/remote_validation_workspace.mjs')],
  ]) {
    await symlink(join(checkout, source), join(worktree, target), target.endsWith('.mjs') ? 'file' : 'junction');
  }
  await writeFile(join(worktree, file), `// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import borrowed from '@fixture/borrowed';
import { prepareRemoteValidationWorkspace } from './scripts/utils/dev_targets/remote_validation_preparation.mjs';
test('uses borrowed dependencies through the preparation entry point', async () => {
  assert.equal(borrowed, 'lender');
  assert.equal((await prepareRemoteValidationWorkspace({ validationKind: 'source-test' })).ok, true);
});`);
  const { report, output } = runFixture(checkout, worktree, [file], installDir, { HAPPIER_DEV_TARGET_EXECUTION: '1' });
  assert.deepEqual(report.rows, [{ file, status: 'pass' }], output);
});

test('changed tests share the judged Server client preparation and preserve independent CLI results', async t => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const fixture = await mkdtemp(join(tmpdir(), 'happier-changed-prisma-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const files = [
    'apps/cli/src/home.composed.test.ts',
    'apps/cli/src/independent.test.ts',
    'apps/server/sources/client.integration.spec.ts',
    'apps/ui/sources/client.real.integration.test.tsx',
  ];
  const requiresClient = testImport => `
    import { test, expect } from 'vitest';
    import { readClient } from '${testImport}';
    test('reads the judged schema client', async () => expect(await readClient()).toBe('judged-schema'));
  `;
  // Only the package-manager process is replaced. Its fixture writes to its cwd,
  // so using the lending installation or running twice is observable.
  const packageManager = join(fixture, 'pnpm.mjs');
  await writeFile(packageManager, `
    import assert from 'node:assert/strict';
    import { appendFile, mkdir, writeFile } from 'node:fs/promises';
    assert.ok(process.argv.includes('generate:providers'));
    await appendFile('provider-invocations.txt', 'x');
    if (process.env.FIXTURE_PRISMA_REFUSES === '1') process.exit(37);
    await mkdir('apps/server/generated/sqlite-client', { recursive: true });
    await writeFile('apps/server/generated/sqlite-client/client.txt', 'judged-schema', { flag: 'wx' });
  `);
  const inputs = {
    'package.json': '{"name":"verification-fixture","type":"module","workspaces":["apps/*"]}',
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
    'packages/protocol/src/features/catalog.ts': await readFile(join(checkout, 'packages/protocol/src/features/catalog.ts')),
    'apps/server/package.json': JSON.stringify({ name: '@happier-dev/server', type: 'module', scripts: {
      'test:integration': 'vitest run -c vitest.integration.config.ts', 'generate:providers': 'prisma-generate-fixture',
    } }),
    'apps/server/vitest.integration.config.ts': "export default { test: { include: ['sources/*.integration.spec.ts'] } };",
    'apps/server/scripts/prismaInstallLayout.mjs': await readFile(join(checkout, 'apps/server/scripts/prismaInstallLayout.mjs')),
    'apps/server/sources/testkit/client.ts': `
      import { readFile } from 'node:fs/promises';
      export const readClient = () => readFile(new URL('../../generated/sqlite-client/client.txt', import.meta.url), 'utf8');
    `,
    'apps/cli/package.json': '{"name":"@fixture/cli","type":"module","scripts":{"test":"vitest run"}}',
    'apps/cli/vitest.config.ts': "export default { test: { include: ['src/*.test.ts'] } };",
    'apps/ui/package.json': '{"name":"@fixture/ui","type":"module","scripts":{"test:integration":"vitest run -c vitest.integration.config.ts"}}',
    'apps/ui/vitest.integration.config.ts': "export default { test: { include: ['sources/*.integration.test.tsx'] } };",
    [files[0]]: requiresClient('./home.composed.testkit'),
    'apps/cli/src/home.composed.testkit.ts': "export { readClient } from '../../server/sources/testkit/client';",
    [files[1]]: "import { test, expect } from 'vitest'; test('ordinary CLI', () => expect(true).toBe(true));",
    [files[2]]: requiresClient('./testkit/client'),
    [files[3]]: requiresClient('../../server/sources/testkit/client'),
  };
  for (const [mode, statuses] of [
    ['ready', ['pass', 'pass', 'pass', 'pass']],
    ['refused', ['unavailable', 'pass', 'unavailable', 'unavailable']],
    ['independent', ['pass']],
  ]) {
    const worktree = join(fixture, mode);
    for (const [file, contents] of Object.entries(inputs)) {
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
    const selection = mode === 'independent' ? [files[1]] : files;
    const { report, output } = runFixture(checkout, worktree, selection, undefined, {
      npm_execpath: packageManager, FIXTURE_PRISMA_REFUSES: mode === 'ready' ? '0' : '1',
    });
    assert.deepEqual(report.rows.map(row => row.status), statuses, output);
    const invocations = join(worktree, 'provider-invocations.txt');
    if (mode === 'independent') await assert.rejects(readFile(invocations), { code: 'ENOENT' });
    else assert.equal(await readFile(invocations, 'utf8'), 'x');
    for (const row of report.rows.filter(row => row.status === 'unavailable')) {
      assert.match(row.detail, /Server provider preparation|generate:providers/u);
    }
  }
});

test('the exact-tree runner uses the owning projects and separates assertion and collection failures', async t => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const worktree = await mkdtemp(join(tmpdir(), 'happier-changed-vitest-'));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  const files = [
    ...['passing', 'assertion', 'collection', 'isolated'].map(name => `apps/cli/src/${name}.test.ts`),
    'apps/server/sources/generated-client.integration.spec.ts',
    'apps/cli/src/native.global.test.ts',
    'apps/ui/sources/components/atmosphere/backdrop.test.ts',
    'apps/ui/sources/components/atmosphere/backdropSecond.test.ts',
    'apps/cli/src/once.other.test.ts',
    'apps/cli/src/worker.other.test.ts',
    'apps/cli/src/healthy.other.test.ts',
    'apps/cli/src/second.global.test.ts',
    'apps/cli/src/first.shared.test.ts',
    'apps/cli/src/second.shared.test.ts',
  ];
  const treeFiles = {
    'package.json': '{"name":"verification-fixture","type":"module","workspaces":["apps/*"]}',
    'packages/protocol/src/features/catalog.ts': await readFile(join(checkout, 'packages/protocol/src/features/catalog.ts')),
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
    'apps/cli/package.json': '{"name":"@fixture/cli","type":"module","scripts":{"test":"vitest run"}}',
    'apps/cli/vitest.config.ts': `export default { test: { projects: [
      { test: { name: 'selected', include: ['src/*.test.ts'], exclude: ['src/*.global.test.ts', 'src/*.shared.test.ts', 'src/*.other.test.ts'], globalSetup: './count-global-setup.ts' }, define: { FIXTURE_OWNER: '"selected"' } },
      { test: { name: 'other', include: ['src/*.other.test.ts'] } },
      { test: { name: 'native', include: ['src/*.global.test.ts'], globalSetup: './global-setup.ts' } },
      { test: { name: 'shared', include: ['src/*.shared.test.ts'], isolate: false } },
      { test: { name: 'transient', include: ['src/transient/*.test.ts'] } },
      { test: { name: 'mixed', include: ['src/mixed/*.test.ts'] } },
    ] } };`,
    'apps/cli/count-global-setup.ts': "import { appendFileSync } from 'node:fs'; export default function setup() { appendFileSync('selected-setup-count.txt', 'started\\n'); }",
    [files[0]]: "import { expect, test } from 'vitest'; test('uses the owner', () => { expect(FIXTURE_OWNER).toBe('selected'); expect(globalThis.__isolatedFile).toBeUndefined(); globalThis.__isolatedFile = 'passing'; });",
    [files[1]]: "import { expect, test } from 'vitest'; test('real red', () => expect(1).toBe(2));",
    [files[2]]: "import './unavailable-setup.ts'; import { test } from 'vitest'; test('cannot collect', () => {});",
    [files[3]]: "import { expect, test } from 'vitest'; test('isolates files in the same project', () => { expect(globalThis.__isolatedFile).toBeUndefined(); globalThis.__isolatedFile = 'second'; });",
    'apps/server/package.json': '{"name":"@fixture/server","type":"module","scripts":{"test:integration":"vitest run -c vitest.integration.config.ts"}}',
    'apps/server/vitest.integration.config.ts': "export default { test: { include: ['sources/*.integration.spec.ts'] } };",
    [files[4]]: `import { beforeAll, test } from 'vitest';
beforeAll(() => { throw new Error('fixture worker is missing a generated client'); });
test('cannot reach the body', () => { throw new Error('unreachable'); });`,
    [files[5]]: "import { test } from 'vitest'; test('cannot start', () => {});",
    'apps/cli/global-setup.ts': `import { appendFileSync } from 'node:fs';
export default function setup() {
  appendFileSync('failed-setup-count.txt', 'x');
  throw new Error('native helper absent');
}`,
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
    [files[6]]: "import { expect, test } from 'vitest'; import { core } from './backdropWorkletCore.generated'; test('reads generated worklet', () => expect(core).toBe('exact-tree artifact'));",
    [files[7]]: "import { expect, test } from 'vitest'; import { core } from './backdropWorkletCore.generated'; test('shares generated worklet', () => expect(core).toBe('exact-tree artifact'));",
    [files[8]]: `import { appendFileSync, existsSync } from 'node:fs';
import { expect, test } from 'vitest';
test('first execution fails', () => {
  const repeated = existsSync('attempts.txt');
  appendFileSync('attempts.txt', 'x');
  expect(repeated).toBe(true);
});`,
    // Vitest can attach a test path to an Error object but not to a primitive rejection.
    [files[9]]: `import { test } from 'vitest';
test('reports an unhandled worker error', async () => {
  void Promise.reject('unattributed worker rejection');
  await new Promise(resolve => setImmediate(resolve));
});`,
    [files[10]]: "import { test } from 'vitest'; test('unaffected by a worker error in another file', () => {});",
    [files[11]]: "import { test } from 'vitest'; test('cannot start either', () => {});",
    ...Object.fromEntries(files.slice(-2).map(file => [file,
      "import { expect, test } from 'vitest'; test('preserves independent runs for non-isolated projects', () => { expect(globalThis.__sharedFile).toBeUndefined(); globalThis.__sharedFile = true; });"])),
  };
  // A clean isolated replay cannot explain an earlier pathless rejection.
  // An unrelated confirmed assertion in that same project cannot explain it either.
  const ambiguous = [];
  for (const project of ['transient', 'mixed']) {
    const worker = `apps/cli/src/${project}/worker.test.ts`;
    const peer = `apps/cli/src/${project}/peer.test.ts`;
    ambiguous.push(worker, peer);
    treeFiles[peer] = treeFiles[files[10]];
    treeFiles[worker] = `import { existsSync, writeFileSync } from 'node:fs';
import { test } from 'vitest';
test('rejects on the first run only', async () => {
  if (existsSync('${project}.attempt')) return;
  writeFileSync('${project}.attempt', 'x');
  void Promise.reject('unattributed worker rejection');
  await new Promise(resolve => setImmediate(resolve));
});`;
  }
  const confirmed = 'apps/cli/src/mixed/assertion.test.ts';
  treeFiles[confirmed] = treeFiles[files[1]];
  files.push(...ambiguous, confirmed);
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
  const { report, output } = runFixture(checkout, worktree, files);
  assert.deepEqual(report.rows.map(({ file, status }) => [relative(worktree, join(worktree, file)).replaceAll('\\', '/'), status]),
    [[files[0], 'pass'], [files[1], 'fail'], [files[2], 'unavailable'], [files[3], 'pass'], [files[4], 'unavailable'], [files[5], 'unavailable'],
      [files[6], 'pass'], [files[7], 'pass'], [files[8], 'fail'], [files[9], 'unavailable'],
      [files[10], 'pass'], [files[11], 'unavailable'], [files[12], 'pass'], [files[13], 'pass'],
      ...ambiguous.map(file => [file, 'unavailable']), [confirmed, 'fail']], output);
  for (const row of report.rows.filter(row => ambiguous.includes(row.file))) {
    assert.match(row.detail, /unattributed worker rejection/u);
  }
  assert.match(report.rows[4].detail, /fixture worker is missing a generated client/u);
  assert.match(report.rows[5].detail, /native helper absent/u);
  assert.match(report.rows[9].detail, /unattributed worker rejection/u);
  assert.equal(await readFile(join(worktree, 'apps/cli/attempts.txt'), 'utf8'), 'x', 'a recorded assertion must not be retried');
  assert.equal(await readFile(join(worktree, 'apps/cli/failed-setup-count.txt'), 'utf8'), 'x', 'failed project setup applies to every file');
  const starts = (await readFile(join(worktree, 'apps/cli/selected-setup-count.txt'), 'utf8')).trim().split('\n').length;
  assert.equal(starts, 1, 'compatible files should start the owning Vitest project once');

  // The same passing files need the checked CLI's native setup once it declares the tool.
  // This fixture deliberately lacks the setup module, so neither file may be reported green.
  await writeFile(join(worktree, 'apps/cli/package.json'), JSON.stringify({
    ...JSON.parse(treeFiles['apps/cli/package.json']), happierSourceTestTools: ['go'],
  }));
  // Observe the actual preparation child before the absent setup stops it.
  // A worker can have both an explicit Cargo cache and a Home-relative Rust pin.
  const workerHome = join(worktree, 'worker-home');
  const cargo = join(worktree, 'custom-cargo');
  const probe = join(worktree, 'observe-worker.mjs');
  const observed = join(worktree, 'native-environment.json');
  await mkdir(workerHome);
  await writeFile(probe, `import { writeFileSync } from 'node:fs';
if (process.argv[1]?.endsWith('native_custody_preparation.mjs') && process.argv.includes('--worker')) {
  const { HOME, CARGO_HOME, RUSTUP_HOME } = process.env;
  writeFileSync(${JSON.stringify(observed)}, JSON.stringify({ HOME, CARGO_HOME, RUSTUP_HOME }), { flag: 'wx' });
}`);
  const blocked = runFixture(checkout, worktree, [files[0], files[3]], undefined, {
    HOME: workerHome, USERPROFILE: workerHome, CARGO_HOME: cargo, RUSTUP_HOME: undefined,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(probe).href].filter(Boolean).join(' '),
  });
  assert.deepEqual(blocked.report.rows.map(row => row.status), ['unavailable', 'unavailable'], blocked.output);
  const native = JSON.parse(await readFile(observed, 'utf8'));
  assert.notEqual(native.HOME, workerHome);
  assert.equal(native.CARGO_HOME, cargo);
  assert.equal(native.RUSTUP_HOME, join(workerHome, '.rustup'));
  for (const row of blocked.report.rows) {
    assert.match(row.detail, /native process custody preparation/iu);
    assert.match(row.detail, /source-runtime/u);
    assert.match(row.detail, /registerSourceRuntime\.mjs/u);
  }
});

test('changed tests yield the disk writer once their checkout is mounted', { skip: process.platform !== 'linux' }, async t => {
  // nl1 2026-12-23: a changed-tests run held the only rotational-writer turn
  // for 84 minutes while its tests wrote nothing.
  const { createAdmissionBroker } = await import('../../apps/stack/scripts/utils/proc/admission_broker.mjs');
  const { runAdmittedTask } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { existsSync } = await import('node:fs');
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const fixture = await mkdtemp('/var/tmp/hstack-changed-writer-');
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const worktree = join(fixture, 'worktree');
  const scratch = join(fixture, 'scratch');
  const root = join(fixture, 'admission');
  await mkdir(join(worktree, 'apps/stack'), { recursive: true });
  await mkdir(scratch, { mode: 0o700 });
  await mkdir(root, { mode: 0o700 });
  await writeFile(join(worktree, 'apps/stack/package.json'), '{"name":"@fixture/stack","type":"module"}');
  const file = 'apps/stack/case.test.mjs';
  await writeFile(join(worktree, file), "import test from 'node:test'; test('runs', () => {});");
  const broker = createAdmissionBroker({ root, readRotationalDisk: () => true,
    readCpuCapacity: () => 4, readCpuPressure: () => 0, readIoFullPressure: () => 0,
    sampleResources: () => ({ availableMemoryKiB: 64 * 1024 ** 2, totalMemoryKiB: 64 * 1024 ** 2 }) });
  t.after(() => broker.close());
  await broker.start();
  const runner = new URL('./rollingChangedTestsRunner.mjs', import.meta.url);
  const request = { worktree, installDir: worktree, tree: 'fixture', files: [file] };
  await runAdmittedTask({ root, repoDir: worktree, cacheBaseDir: worktree, machine: 'fixture', floorKiB: 10,
    className: 'focused-validation', noWait: true, env: { ...process.env, TMPDIR: scratch, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_DEV_TARGET_EXECUTION: '1' } }, async granted => {
    assert.ok(granted.HAPPIER_ADMISSION_DISK_SLOT);
    const env = { ...granted };
    delete env.NODE_TEST_CONTEXT;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { runChangedTests } from ${JSON.stringify(runner.href)};
      console.log('RESULT ' + JSON.stringify(await runChangedTests(${JSON.stringify(request)})));
    `], { cwd: checkout, env });
    assert.deepEqual(JSON.parse(stdout.split('\n').find(line => line.startsWith('RESULT ')).slice(7)).rows, [{ file, status: 'pass' }]);
    assert.equal(existsSync(join(scratch, `.admission-disk-idle-${process.pid}`)), true, 'the writer turn was yielded');
  });
});
