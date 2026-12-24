import assert from 'node:assert/strict';
import { access, chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';

// Owner 2026-11-18 (P03-LOCAL-GUARD): the controller does not run agents' test
// suites under explicit --local; they run routed. Other local commands, placed
// worker payloads, nested payloads and CI keep their existing local execution.
const repoRoot = resolve(import.meta.dirname, '..', '..', '..');
const launcher = join(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec');
const placementEnvironment = ['CI', 'HAPPIER_DEV_TARGET_EXECUTION', 'HAPPIER_HSTACK_EXECUTION',
  'HAPPIER_HSTACK_DISPATCH_CONTROL', 'NODE_TEST_CONTEXT', 'HAPPIER_EXEC_CONFIG_PATH', 'HAPPIER_PREFERRED_EXECUTION',
  'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN', 'HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT', 'HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE',
  'HAPPIER_HSTACK_LOCAL_ADMISSION_REQUIRED', 'npm_node_execpath', 'npm_execpath'];

async function fixture(t, { includeLocal = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hstack-local-tests-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  await mkdir(bin);
  const marker = join(root, 'payload-started');
  // The controller routes: its Stack execution projection places commands on a target.
  await mkdir(join(root, 'stacks', 'repo-controller'), { recursive: true });
  await writeFile(join(root, 'stacks', 'repo-controller', 'dev-target-exec-v1.sh'),
    `HSTACK_EXEC_PROJECTION_VERSION='2'\ncommand_mode='auto'\ninclude_local='${includeLocal ? 1 : 0}'\ntarget_count='1'\ntarget_1_name='worker'\n`);
  // The controller is the Linux development host; runners are external tools.
  for (const [name, body] of [['uname', 'printf "Linux\\n"'],
    ['vitest', `: > ${JSON.stringify(marker)}`], ['jest', `: > ${JSON.stringify(marker)}`], ['agent-browser', `: > ${JSON.stringify(marker)}`]]) {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !placementEnvironment.includes(key)));
  const run = (args, extraEnv = {}, executorOptions = ['--local'], checkout = { launcher, cwd: repoRoot }, spawnCommand = spawnSync) => spawnCommand('/bin/sh', [checkout.launcher, ...executorOptions, ...args], {
    // No per-call ceiling: on a busy worker the local admission census alone
    // exceeded 60 s (nl1, 99 active reservations); the test runner owns timeouts.
    cwd: checkout.cwd, encoding: 'utf8',
    env: { ...env, HOME: root, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'), PATH: `${bin}:${process.env.PATH}`,
      // These cases describe an ordinary checkout, also when this one runs direct tests.
      HSTACK_DIRECT_TEST: 'running', ...extraEnv },
  });
  const started = () => access(marker).then(() => true, () => false);
  return { run, started, root };
}

test('controller --local refuses test runners and names the routed form', { skip: process.platform === 'win32' }, async t => {
  const { run, started } = await fixture(t);
  for (const args of [['--', 'vitest', 'run', 'a.test.ts'], ['--', 'jest', 'a.test.ts'],
    ['--', 'bash', '-c', 'cd apps/ui && vitest run a.test.tsx']]) {
    const refused = run(args);
    assert.equal(refused.status, 1, args.join(' ') + '\n' + refused.stderr);
    assert.match(refused.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
    assert.match(refused.stderr, /hstack-exec -- /);
    assert.equal(await started(), false, args.join(' '));
  }
});

test('a host that does not route keeps --local test runs local', { skip: process.platform === 'win32' }, async t => {
  const { run, root } = await fixture(t);
  await writeFile(join(root, 'stacks', 'repo-controller', 'dev-target-exec-v1.sh'),
    "HSTACK_EXEC_PROJECTION_VERSION='2'\ncommand_mode='local'\ntarget_count='1'\n");
  const result = run(['--', 'vitest', 'run', 'a.test.ts'], { HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' });
  assert.doesNotMatch(result.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
});

test('controller --local requires a reason before another command can run', { skip: process.platform === 'win32' }, async t => {
  const { run } = await fixture(t);
  const refused = run(['--', 'printf', 'local-ok']);
  assert.equal(refused.status, 64, refused.stderr);
  assert.match(refused.stderr, /HSTACK_LOCAL_REASON_REQUIRED/);
  assert.equal(refused.stdout, '');
  const blank = run(['--local-reason=   ', '--', 'printf', 'local-ok']);
  assert.equal(blank.status, 64, blank.stderr);
  assert.equal(blank.stdout, '');
  const result = run(['--local-reason=reads the controller kernel', '--', 'printf', 'local-ok']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'local-ok');
  assert.match(result.stderr, /reads the controller kernel/);
  const worker = run(['--', 'printf', 'already-placed'], { HAPPIER_DEV_TARGET_EXECUTION: '1' });
  assert.equal(worker.status, 0, worker.stderr);
  assert.equal(worker.stdout, 'already-placed');
});

test('controller --local keeps a tracked-file regeneration run local and says why', { skip: process.platform === 'win32' }, async t => {
  const { run } = await fixture(t, { includeLocal: true });
  // The decision is the contract; the payload then enters ordinary local
  // validation preparation, which this fixture does not exercise.
  const result = run(['--local-reason=regenerates tracked files in the authoritative checkout',
    '--', 'env', 'UPDATE_AUTOMATION_VERB_MATRIX=1', 'vitest', 'run', 'a.test.ts'],
    { HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' });
  assert.doesNotMatch(result.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  assert.match(result.stderr, /regenerates tracked files/);
});

// Escape hatch (P03 ORCH 2026-11-18): a named reason and at most two existing
// test files. The reason and files land in the execution-provenance audit log.
test('--allow-local-test runs up to two named files locally and records why', { skip: process.platform === 'win32' }, async t => {
  const { run, root } = await fixture(t);
  const files = ['apps/stack/scripts/controller_local_test_refusal.test.mjs',
    'apps/stack/scripts/utils/dev_targets/remote_commands.focused.test.mjs'];
  const allowed = run(['--allow-local-test=bisecting a hang', '--', 'vitest', 'run', ...files], { HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' });
  assert.doesNotMatch(allowed.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  assert.match(allowed.stderr, /allowed by --allow-local-test: bisecting a hang/);
  const rows = (await readFile(join(root, 'stacks', 'repo-controller', 'dev-target-command-load-native', 'provenance.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.at(-1).localTestOverride, { reason: 'bisecting a hang', files });
  assert.equal(rows.at(-1).target, 'local');
});

test('--allow-local-test still refuses suites, globs, directories and a third file', { skip: process.platform === 'win32' }, async t => {
  const { run, started } = await fixture(t);
  const file = 'apps/stack/scripts/controller_local_test_refusal.test.mjs';
  for (const payload of [['vitest', 'run'], ['vitest', 'run', 'apps/stack/scripts'], ['vitest', 'run', 'apps/stack/scripts/*.test.mjs'],
    ['vitest', 'run', file, 'apps/stack/scripts/heavyweight_reservations.test.mjs', 'apps/stack/scripts/utils/dev_targets/protocol_preparation.test.mjs'],
    ['vitest', 'run', 'apps/stack/scripts/missing.test.mjs'], ['bash', '-c', `vitest run ${file}`]]) {
    const refused = run(['--allow-local-test=why', '--', ...payload]);
    assert.equal(refused.status, 1, payload.join(' ') + '\n' + refused.stderr);
    assert.match(refused.stderr, /HSTACK_LOCAL_TEST_REFUSED/, payload.join(' '));
  }
  for (const reason of ['', '   ']) {
    const invalid = run([`--allow-local-test=${reason}`, '--', 'vitest', 'run', 'missing.test.mjs']);
    assert.equal(invalid.status, 64, invalid.stderr);
  }
  assert.equal(await started(), false);
});

test('includeLocal:false refuses browser work and the test exception covers only tooling self-tests', { skip: process.platform === 'win32' }, async t => {
  const { run, started } = await fixture(t);
  const browser = run(['--local-reason=browser debugging', '--', 'agent-browser', 'open', 'about:blank']);
  assert.match(browser.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  const appFile = 'apps/ui/sources/components/projects/deployments/DeploymentEnvironmentCollection.test.tsx';
  assert.equal(await access(join(repoRoot, appFile)).then(() => true, () => false), true, 'the product test must exist');
  const appTest = run(['--allow-local-test=debug', '--', 'vitest', 'run', appFile]);
  assert.match(appTest.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  const generatorTest = run(['--', 'env', 'UPDATE_AUTOMATION_VERB_MATRIX=1', 'vitest', 'run', appFile]);
  assert.match(generatorTest.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  const nested = run(['--', 'vitest', 'run', appFile], { HAPPIER_HSTACK_EXECUTION: '1' }, []);
  assert.match(nested.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  const localAdmission = run(['--heavyweight-admission', '--class=focused-validation', '--', 'vitest', 'run', appFile], {}, []);
  assert.match(localAdmission.stderr, /HSTACK_LOCAL_TEST_REFUSED/);
  assert.equal(await started(), false);
});

// P03 ORCH 2026-12-23: a clean shared checkout answers named tests on this host.
async function directFixture(t) {
  const { run, root } = await fixture(t);
  const checkout = join(root, 'clean');
  await mkdir(join(checkout, 'apps'), { recursive: true });
  // The launcher resolves its checkout from its own real path.
  await cp(join(repoRoot, 'apps/stack'), join(checkout, 'apps/stack'), { recursive: true,
    filter: source => !/\/(node_modules|dist)$/.test(source) });
  await cp(join(repoRoot, 'scripts'), join(checkout, 'scripts'), { recursive: true });
  for (const name of ['package.json', 'pnpm-workspace.yaml']) await cp(join(repoRoot, name), join(checkout, name));
  for (const name of ['apps/cli', 'packages', 'node_modules']) await symlink(join(repoRoot, name), join(checkout, name));
  for (const args of [['init', '-q'], ['config', 'happier.directTests', 'true']])
    assert.equal(spawnSync('git', args, { cwd: checkout }).status, 0);
  await writeFile(join(checkout, 'scripts/direct.test.mjs'), `import test from 'node:test';
import { writeFileSync } from 'node:fs';
test('direct', () => { writeFileSync(${JSON.stringify(join(root, 'ran'))}, process.cwd()); });\n`);
  const direct = (args, extraEnv, spawnCommand) => run(args, { HSTACK_DIRECT_TEST: '', ...extraEnv }, [], { launcher: join(checkout, 'apps/stack/bin/hstack-exec'), cwd: checkout }, spawnCommand);
  return { checkout, direct, root };
}

test('a direct-test checkout runs its named test here and ignores an inherited Stack configuration', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  const result = direct(['--', 'node', '--test', 'scripts/direct.test.mjs'],
    { HAPPIER_EXEC_CONFIG_PATH: join(root, 'stacks/repo-controller/dev-targets.json'), HAPPIER_HSTACK_EXECUTION: '1' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(await readFile(join(root, 'ran'), 'utf8'), checkout);
  // A command that is no test keeps its ordinary rules.
  const other = direct(['--', 'printf', 'plain']);
  assert.equal(other.stdout, 'plain', other.stderr);
});

test('a test that starts its own Vitest elsewhere keeps the modules of the other direct tests', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  await writeFile(join(checkout, 'scripts/direct.test.mjs'), `import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
test('nested', () => {
  const cache = process.env.VITEST_FS_MODULE_CACHE_PATH;
  const entry = join(cache, 'module-of-another-test');
  writeFileSync(entry, 'x');
  // What a Vitest run of the checkout records about its lockfile.
  try { writeFileSync(join(cache, '_metadata.json'), JSON.stringify({ lockfileHash: '12345678' })); } catch {}
  const project = ${JSON.stringify(join(root, 'project'))};
  mkdirSync(join(project, 'node_modules'), { recursive: true });
  symlinkSync(${JSON.stringify(join(repoRoot, 'node_modules/vitest'))}, join(project, 'node_modules/vitest'));
  writeFileSync(join(project, 'a.test.mjs'), "import { it } from 'vitest'; it('runs', () => {});");
  const nested = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run'], { cwd: project, encoding: 'utf8',
    env: { ...process.env, VITEST_FS_MODULE_CACHE: '1' } });
  assert.equal(nested.status, 0, nested.stdout + nested.stderr);
  assert.ok(existsSync(entry), 'the entry of another test is still there');
});\n`);
  const result = direct(['--', 'node', '--test', 'scripts/direct.test.mjs']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('a direct-test checkout refuses whole suites and type checks', { skip: process.platform !== 'linux' }, async t => {
  const { direct, root } = await directFixture(t);
  for (const args of [['--cwd=apps/cli', '--', 'vitest', 'run'], ['--cwd=apps/cli', '--', 'pnpm', 'typecheck']]) {
    const refused = direct(args);
    assert.equal(refused.status, 1, args.join(' ') + refused.stderr);
    assert.match(refused.stderr, /HSTACK_DIRECT_TESTS_ONLY/, args.join(' '));
  }
  await assert.rejects(access(join(root, 'ran')));
});

test('a direct-test checkout refuses a test configuration that first builds every package', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  const started = join(root, 'prepared');
  await symlink(join(repoRoot, 'apps/ui'), join(checkout, 'apps/ui'));
  // The preparation process is the boundary: a build would start in it.
  await writeFile(join(checkout, 'apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(started)}, '');\n`);
  for (const config of ['vitest.slow.config.ts', 'vitest.missing.config.ts']) {
    const refused = direct(['--', 'pnpm', '--dir', 'apps/cli', 'exec', 'vitest', 'run', '--config', config, 'src/a.slow.test.ts']);
    assert.equal(refused.status, 1, config + refused.stderr);
    assert.match(refused.stderr, /HSTACK_DIRECT_TESTS_ONLY/, config);
  }
  await assert.rejects(access(started));
});

test('a direct test repeats the source preparation only after one of its recorded files changed', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  const input = join(root, 'input.ts');
  const prepared = join(root, 'prepared');
  await writeFile(input, 'one');
  await writeFile(prepared, '');
  // The preparation process is the boundary: it reports what it read and produced.
  await writeFile(join(checkout, 'apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs'), `
import { appendFileSync, writeFileSync } from 'node:fs';
const record = process.argv.find(value => value.startsWith('--record='));
appendFileSync(${JSON.stringify(prepared)}, 'x');
await new Promise(resolve => setTimeout(resolve, 2000));
if (record) writeFileSync(record.slice('--record='.length), ${JSON.stringify(input + '\n')});\n`);
  await mkdir(join(checkout, 'apps/ui/bin'), { recursive: true });
  // The fixture borrows this checkout's installation.
  await mkdir(join(checkout, '.git/direct-tests'), { recursive: true });
  for (const name of ['scripts', 'vitest.config.ts']) await symlink(join(repoRoot, 'apps/ui', name), join(checkout, 'apps/ui', name));
  await writeFile(join(checkout, 'apps/ui/package.json'), '{"name":"@happier-dev/app","type":"module"}');
  await writeFile(join(checkout, 'apps/ui/bin/vitest'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(join(checkout, 'apps/ui/a.test.ts'), '');
  await writeFile(join(checkout, '.git/direct-tests/installed'), '');
  const run = () => {
    const result = direct(['--cwd=apps/ui', '--', './bin/vitest', 'run', 'a.test.ts']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return readFile(prepared, 'utf8');
  };
  assert.equal(await run(), 'x');
  assert.equal(await run(), 'x', 'nothing changed');
  await writeFile(input, 'two');
  assert.equal(await run(), 'xx', 'an input changed');
  await rm(input);
  assert.equal(await run(), 'xxx', 'an input disappeared');
  await writeFile(input, 'three');
  assert.equal(await run(), 'xxxx');
  await writeFile(input, 'four');
  // Runs that start together wait for one preparation: each would use the same gigabytes.
  const together = [1, 2].map(() => once(direct(['--cwd=apps/ui', '--', './bin/vitest', 'run', 'a.test.ts'], {}, spawn), 'exit'));
  assert.deepEqual(await Promise.all(together), [[0, null], [0, null]]);
  assert.equal(await readFile(prepared, 'utf8'), 'xxxxx', 'one preparation served both');
});

test('--worker sends a whole group to the workers with the open edits of the checkout', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: checkout, encoding: 'utf8' });
  assert.equal(git('add', 'package.json').status, 0);
  assert.equal(git('commit', '-qm', 'base').status, 0);
  const command = ['--worker', '--', 'pnpm', '--dir', 'packages/protocol', 'exec', 'vitest', 'run', 'src/actions'];
  const unset = direct(command);
  assert.equal(unset.status, 1, unset.stdout + unset.stderr);
  assert.match(unset.stderr, /happier\.workerConfig/);
  // Without a reachable worker the run ends after it captured the folder.
  assert.equal(git('config', 'happier.workerConfig', join(root, 'missing/dev-targets.json')).status, 0);
  const sent = direct(command);
  assert.notEqual(sent.status, 0);
  const tree = /HSTACK_FOCUSED_WORKTREE base=\S+ tree=(\S+)/.exec(sent.stderr)?.[1];
  assert.ok(tree, sent.stdout + sent.stderr);
  assert.match(git('show', `${tree}:scripts/direct.test.mjs`).stdout, /writeFileSync/);
  assert.equal(git('ls-files', 'scripts').stdout, '', 'the checkout index stays as it was');
  // Launcher options may stand on either side of --worker.
  const inPackage = direct(['--worker', '--cwd=packages/protocol', '--', 'pnpm', 'exec', 'vitest', 'run', 'src/actions']);
  assert.doesNotMatch(inPackage.stderr, /--cwd=packages/, inPackage.stderr);
  assert.match(inPackage.stderr, /HSTACK_FOCUSED_WORKTREE/);
  const unknown = direct(['--worker', '--unknown', '--', 'pnpm', 'exec', 'vitest', 'run', 'src/actions']);
  assert.equal(unknown.status, 64, unknown.stderr);
});

test('a checkout that names its workers finds them while another checkout owns the shared projection', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  await symlink(join(repoRoot, 'apps/ui'), join(checkout, 'apps/ui'));
  const stack = join(root, 'stacks/repo-shared');
  await mkdir(stack, { recursive: true });
  const config = join(stack, 'dev-targets.json');
  await writeFile(config, JSON.stringify({ version: 3,
    targets: [{ name: 'worker', platform: 'posix', ssh: 'worker-host', repoDir: checkout, cliHomeDir: join(root, 'worker'), remotePath: ['/usr/bin', '/bin'] }],
    runtimePlacement: { server: { mode: 'local' }, expo: { mode: 'local' }, daemon: { mode: 'local' } },
    commandExecution: { mode: 'auto', targets: ['worker'], includeLocal: false, fallback: 'error' } }));
  const shared = join(stack, 'dev-target-exec-v1.sh');
  const sibling = "HSTACK_EXEC_PROJECTION_VERSION='3'\nprojection_repo_root='/another/checkout'\ncommand_mode='auto'\ntarget_count='0'\n";
  await writeFile(shared, sibling);
  assert.equal(spawnSync('git', ['config', 'happier.workerConfig', config], { cwd: checkout }).status, 0);
  const listed = direct(['--execution-worker-endpoints=focused-validation-cli']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout.split('\0')[0], 'worker', listed.stderr);
  assert.equal(await readFile(shared, 'utf8'), sibling, 'the other checkout keeps its projection');
});

test('direct tests start in order of arrival once memory is free', { skip: process.platform !== 'linux' }, async t => {
  const { checkout, direct, root } = await directFixture(t);
  const keepFree = gigabytes => assert.equal(spawnSync('git', ['config', 'happier.directTestFreeMemory', gigabytes], { cwd: checkout }).status, 0);
  keepFree('1000000');
  const start = () => {
    const child = direct(['--', 'node', '--test', 'scripts/direct.test.mjs'], {}, spawn);
    child.output = '';
    child.exited = once(child, 'exit');
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { child.output += text; });
    child.says = async pattern => { while (!pattern.test(child.output)) await once(child.stderr, 'data'); };
    t.after(() => child.kill('SIGKILL'));
    return child;
  };
  const first = start();
  await first.says(/you are next; waiting for memory/);
  const second = start();
  await second.says(/waiting, 1 before you/);
  const third = start();
  await third.says(/waiting, 2 before you/);
  await assert.rejects(access(join(root, 'ran')));
  // A waiter that is killed gives its place to the next one.
  first.kill('SIGKILL');
  await second.says(/you are next; waiting for memory/);
  assert.doesNotMatch(third.output, /you are next/);
  keepFree('0');
  for (const child of [second, third]) assert.deepEqual(await child.exited, [0, null], child.output);
});
