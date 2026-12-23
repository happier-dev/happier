// @happier-test-preparation source
import assert from 'node:assert/strict';
import { access, chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createConnection, createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { writeFakeBin } from './testkit/core/fake_bin_harness.mjs';
import { prepareCommandRepository, renderNativeExecutionProjection } from './utils/dev_targets/native_execution_projection.mjs';
import { buildRemoteExecCommand, parseExecutionWorkerConnections, posixQuote, resolveHeavyweightMemoryFloorKiB, resolvePackageCommandPolicy } from './utils/dev_targets/remote_commands.mjs';
import { buildNativeAdmissionFixtureEnv, holdNativeAdmissionFixtureMemory, installCliNativeCustodySourceFixture, installNativeAdmissionControllerFixture, installNativeAdmissionFixture, rustToolchainFakeBins } from './testkit/core/native_admission_fixture.mjs';
import { flushDevTargetSync } from './utils/dev_targets/sync_project.mjs';
import { syncDevTarget } from './utils/dev_targets/executor.mjs';
import { resolveDevTargetMutagenRuntime } from './utils/dev_targets/mutagen_runtime.mjs';
import { resolveControlledQaBrowserTarget } from './utils/dev_targets/service_placement.mjs';
import { resolveRemoteStackStorageDir } from './utils/dev_targets/stack_paths.mjs';
import { HOST_OBSERVATION_PROGRAMS } from './utils/dev_targets/host_observation.mjs';
import { renderMutagenProject, resolveMutagenSessionName } from './utils/dev_targets/mutagen_project.mjs';
import { resolveTypeScriptCliInvocation } from '../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';
import { inspectDependencyRefresh, publishDependencyRefreshMarker, resolveDependencyRefreshLockPath, withDependencyRefresh, withDependencyRefreshLock } from './utils/proc/dependency_refresh.mjs';
import { isPidAlive } from './utils/proc/pids.mjs';
import { brokerAddress, createAdmissionBroker, readAdmissionMemorySample } from './utils/proc/admission_broker.mjs';
import { requestAdmissionSample } from './utils/proc/admission_client.mjs';
import { killProcessTree } from './utils/proc/proc.mjs';
import { terminateProcessPid } from './utils/proc/terminate.mjs';
import { readProcessInstanceFingerprintSync } from '../../../packages/cli-common/processInstance.mjs';

const repoRoot = resolve(import.meta.dirname, '..', '..', '..');
const launcher = process.env.HAPPIER_TEST_NATIVE_ADMISSION_LAUNCHER || join(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec');

// Bootstrap progress is independent of the admitted command's stdout contract.
function payloadOutput(stdout) {
  return stdout.replace(/^pnpm \d+\.\d+\.\d+ ready(?:; root archive integrity verified)?\r?\n/gm, '');
}

// OS boundary: systemd 259 expands command operands by default, including
// shell programs. Count that extra interpretation rather than testing flags.
const systemdOperandExpansionProbe = `if [ "\${TEST_LITERAL_SCOPE_PROBE-}" = 1 ]; then exec ${JSON.stringify(process.execPath)} --input-type=module -e '${[
  'import { existsSync, writeFileSync } from "node:fs";',
  'const [literal, ...args] = process.argv.slice(1); let expansions = 0;',
  'const operands = literal === "1" ? args : args.map(arg => arg.replace(/\\$(?:\\{([^}]*)\\}|([A-Za-z_]\\w*))/g, (_, braced, plain) => { expansions++; return process.env[braced ?? plain] ?? ""; }));',
  'writeFileSync(process.env.TEST_SCOPE_EXPANSIONS, String(expansions), { flag: "a" });',
  'const command = operands[0].includes("/") ? operands[0] : process.env.PATH.split(":").map(dir => dir + "/" + operands[0]).find(existsSync) ?? operands[0];',
  'process.execve(command, operands, process.env);',
].join(' ')}' "$literal_arguments" "$@"; fi`;

// Measured cksum fixture key for `probe-command  ` (empty build target/components).
const probeCommandCacheKey = '1086556756';
const repoToken = repoRoot.split('/').at(-1)
  .toLowerCase()
  .replace(/[^a-z0-9-]+/g, '-')
  .replace(/-+/g, '-')
  .replace(/^-|-$/g, '') || 'repo';
const executionNeutralEnv = Object.fromEntries(
  Object.entries(buildNativeAdmissionFixtureEnv()).filter(([key]) => ![
    'HAPPIER_DEV_TARGET_EXECUTION',
    'HAPPIER_PREFERRED_EXECUTION',
    'HAPPIER_EXEC_CONFIG_PATH',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE',
    'HAPPIER_HSTACK_DISPATCH_CONTROL',
    'HAPPIER_HSTACK_EXECUTION',
    'HAPPIER_HSTACK_LOCAL_ADMISSION_REQUIRED',
    'HAPPIER_TYPECHECK_DISPATCHED',
    'HAPPIER_STACK_CLI_HOME_DIR',
    'HAPPIER_HOME_DIR',
    'HAPPIER_STACK_PM_CACHE_BASE_DIR',
    // Synthetic package-manager fixtures must not inherit the suite's Yarn
    // executable and escape their external process boundary.
    'npm_node_execpath',
    'npm_execpath',
  ].includes(key)),
);

// hstack-exec sends a payload's remote script as a frame: on SSH stdin ahead
// of the lifetime pipe, or for --tty in a file uploaded first. Most SSH fakes
// observe or replay the remote command from argv, so restore the argv form for
// them: perform the upload, read the frame, quote the script back onto
// custody's final operand and re-execute. Custody's own stdin framing and
// the argv limit it avoids are covered with rawTransport fakes.
const sshScriptFrameDecoder = `hstack_frame_last=; for hstack_frame_argument do hstack_frame_last=$hstack_frame_argument; done
case "$hstack_frame_last" in
  "umask 077 && mkdir -p -- "*" && cat > "*) exec /bin/sh -c "$hstack_frame_last" ;;
esac
case "$hstack_frame_last" in
  *HAPPIER_REMOTE_EXEC_SCRIPT_STDIN=1*|*HAPPIER_REMOTE_EXEC_SCRIPT_FILE=*)
    # The login shell receives one quoted command. Put the script inside it,
    # where custody expects bash -c's operand, before quoting that command again.
    hstack_frame_last=$(printf '%s' "$hstack_frame_last" | sed "1s/^exec bash -lc '//;\\$s/'\\$//;s/'\\"'\\"'/'/g")
    case "$hstack_frame_last" in
      *HAPPIER_REMOTE_EXEC_SCRIPT_STDIN=1*) hstack_frame_marker='HAPPIER_REMOTE_EXEC_SCRIPT_STDIN=1 ' ;;
      *) hstack_frame_file=$(printf '%s' "$hstack_frame_last" | sed -n "s/.*HAPPIER_REMOTE_EXEC_SCRIPT_FILE='\\([^']*\\)' .*/\\1/p")
         hstack_frame_marker="HAPPIER_REMOTE_EXEC_SCRIPT_FILE='$hstack_frame_file' "
         exec 7<&0 < "$hstack_frame_file"; rm -f -- "$hstack_frame_file" ;;
    esac
    IFS= read -r hstack_frame_bytes || exit 255
    hstack_frame_script=$(dd bs=1 count="$hstack_frame_bytes" 2>/dev/null; printf x)
    [ -z "\${hstack_frame_file-}" ] || exec <&7 7<&-
    hstack_frame_script=$(printf '%s' "\${hstack_frame_script%x}" | sed "s/'/'\\"'\\"'/g"; printf x)
    hstack_frame_count=$#; hstack_frame_index=0
    for hstack_frame_argument do
      hstack_frame_index=$((hstack_frame_index + 1))
      [ "$hstack_frame_index" -eq "$hstack_frame_count" ] || set -- "$@" "$hstack_frame_argument"
    done
    shift "$hstack_frame_count"
    hstack_frame_command="\${hstack_frame_last%%"$hstack_frame_marker"*}\${hstack_frame_last#*"$hstack_frame_marker"} '\${hstack_frame_script%x}'"
    hstack_frame_login=$(printf '%s' "$hstack_frame_command" | sed "s/'/'\\"'\\"'/g")
    exec "$0" "$@" "exec bash -lc '$hstack_frame_login'" ;;
esac
`;

async function executable(path, contents, { rawTransport = false } = {}) {
  if (path.endsWith('/ssh') && !rawTransport) {
    contents = contents.replace(/^(#![^\n]*\n)/, `$1${sshScriptFrameDecoder}`);
  }
  if (path.endsWith('/node')) {
    // These are internal policy/admission owners, even when their argv contains
    // a compiler or test payload that the external executable fixture handles.
    contents = contents.replace(/^(#![^\n]*\n)/, `$1case "\${1-}:\${2-}" in\n  *native_execution_projection.mjs:--validate-execution-config|*native_execution_projection.mjs:--prepare-protocol-exports) exec ${JSON.stringify(process.execPath)} "$@" ;;\nesac\ncase "\${1-}" in\n  *controller_coalescing.mjs|*remote_commands.mjs|*workspace_build_admission.mjs|*admission_client.mjs|*admission_broker.mjs|*worker_disk_budget.mjs|*remote_dependency_bootstrap.mjs|*remote_validation_preparation.mjs) exec ${JSON.stringify(process.execPath)} "$@" ;;\nesac\n`);
  }
  await writeFile(path, contents, 'utf8');
  await chmod(path, 0o755);
}

async function installObservedWorkerLoginShell(binDir) {
  // The remote login shell is an OS boundary. Keep prerequisite, compiler-pin
  // and component-capability logic real; supply its existing worker sample
  // only where the remote shell would observe that machine's OS resources.
  await executable(join(binDir, 'bash'), `#!/bin/sh
if [ "\${1-}" = -lc ]; then
  case "\${2-}" in
    *'cpu=$(getconf'*)
      /usr/bin/awk 'NR==1 {for(i=1;i<=16;i++) printf "%s%s",(i==1?"":" "),$i; printf "\\n%s %s %s %s\\n",($17==""?$7:$17),($18==""?0:$18),($19==""?$8:$19),($20==""?0:$20)}' "$FIXTURE_PROBE_SAMPLE"
      exit $? ;;
  esac
fi
exec /bin/bash "$@"
`);
}

function nativeFixtureRuntime(stackDir) {
  return resolveDevTargetMutagenRuntime({ stackBaseDir: stackDir, sourceDir: repoRoot,
    env: { HAPPIER_STACK_STORAGE_DIR: dirname(stackDir) } });
}

test('a local payload keeps the dependency generation it starts on until it exits', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-local-retention-', parentDir: dirname(repoRoot) });
  const owners = fixture.path('apps/stack/scripts/utils/dev_targets');
  await mkdir(owners, { recursive: true });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(fixture.path('pnpm-lock.yaml'), '# local retention fixture\n');
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(fixture.path('apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack' }));
  await writeFile(join(owners, 'remote_dependency_bootstrap.mjs'), '');
  // A generation-managed checkout: its root names the current generation.
  const generation = 'g000000001-0000abcd';
  await mkdir(fixture.path(`.happier/deps/node_modules/${generation}/node_modules`), { recursive: true });
  await mkdir(fixture.path('node_modules'), { recursive: true });
  await symlink(`../.happier/deps/node_modules/${generation}/node_modules`, fixture.path('node_modules/.happier-dependency-generation'));
  const env = { ...executionNeutralEnv, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CI: '1',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') };
  const result = spawnSync('/bin/sh', [launcher, `--repo=${fixture.root}`, '--cwd=.', '--local', '--', 'node', '-e',
    'console.log("PAYLOAD " + process.pid)'], { cwd: repoRoot, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const pid = /PAYLOAD (\d+)/.exec(result.stdout)?.[1];
  assert.ok(pid, result.stdout);
  const records = [];
  const walk = async dir => { for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.name.startsWith(`retain-${pid}-`)) records.push(JSON.parse(await readFile(path, 'utf8')));
  } };
  await walk(fixture.root);
  assert.deepEqual(records, [{ pid: Number(pid), generation }], 'the payload process registered the generation it started on');
});

test('a predecessor checkout refuses controller fallback before a shell probe can install dependencies', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-predecessor-', parentDir: dirname(repoRoot) });
  const owners = fixture.path('apps/stack/scripts/utils/dev_targets');
  await mkdir(owners, { recursive: true });
  await writeFile(fixture.path('package.json'), JSON.stringify({ packageManager: 'yarn@1.22.22' }));
  // The predecessor installer is an external executable. Any invocation here is a controller write.
  await writeFile(join(owners, 'remote_dependency_bootstrap.mjs'),
    'import { mkdirSync } from "node:fs"; mkdirSync("node_modules");');
  const env = { ...executionNeutralEnv, CI: '1', HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_STACK_STORAGE_DIR: fixture.path('empty-stacks') };
  for (const flags of [[], ['--local', '--local-reason=probe']]) {
    const result = spawnSync('/bin/sh', [launcher, `--repo=${fixture.root}`, '--cwd=.', ...flags, '--', 'sh', '-c', 'echo payload'],
      { cwd: repoRoot, env, encoding: 'utf8' });
    await assert.rejects(access(fixture.path('node_modules')), { code: 'ENOENT' });
    assert.equal(result.status, 75, result.stderr);
    assert.match(result.stderr, /HSTACK_WORKER_REQUIRED/);
    assert.doesNotMatch(result.stdout, /payload/);
  }
});

test('controller tooling tests in a cold sibling bootstrap only when the selected source needs dependencies', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-sibling-native-', parentDir: dirname(repoRoot) });
  const owners = fixture.path('apps/stack/scripts/utils/dev_targets');
  await mkdir(owners, { recursive: true });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(fixture.path('apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack' }));
  await mkdir(fixture.path('stacks/repo-controller'), { recursive: true });
  await writeFile(fixture.path('stacks/repo-controller/dev-target-exec-v1.sh'),
    "command_mode='auto'\ninclude_local='0'\ntarget_count='1'\n");
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'uname', content: '#!/bin/sh\necho Linux\n' });
  // The sibling owns this subprocess. Supply the package only on bootstrap.
  await writeFile(join(owners, 'remote_dependency_bootstrap.mjs'), `
    import { mkdirSync, writeFileSync } from 'node:fs';
    const dir = new URL('../../../../../node_modules/fixture-input/', import.meta.url);
    mkdirSync(dir, { recursive: true });
    writeFileSync(new URL('index.js', dir), 'module.exports = 42;');
  `);
  // The actual sibling validation entry point imports TypeScript even for a
  // source test. Model that installed-package requirement at the CLI boundary.
  await writeFile(join(owners, 'remote_validation_preparation.mjs'), 'import "fixture-input";');
  const entry = 'apps/stack/scripts/fixture.test.mjs';
  const env = { ...executionNeutralEnv, PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`, CI: '1', NODE_OPTIONS: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args) => spawnSync('/bin/sh', [launcher, `--repo=${fixture.root}`, '--local',
    '--allow-local-test=isolated tooling fixture', '--local-reason=isolated sibling', '--', 'node', ...args],
    { cwd: repoRoot, env, encoding: 'utf8' });
  await writeFile(fixture.path(entry), 'import test from "node:test"; test("plain sibling ran", () => {});');
  const plain = run('--test', entry);
  assert.equal(plain.status, 0, plain.stderr + plain.stdout);
  assert.match(plain.stdout, /plain sibling ran/);
  await assert.rejects(access(fixture.path('node_modules')), { code: 'ENOENT' });
  await writeFile(fixture.path(entry), `
    import test from 'node:test';
    import { execFileSync } from 'node:child_process';
    test('child loaded its dependency', () => {
      execFileSync(process.execPath, ['--import', 'fixture-input', '--eval', '0']);
    });
  `);
  const child = run('--test', entry);
  assert.equal(child.status, 0, child.stderr + child.stdout);
  assert.match(child.stdout, /child loaded its dependency/);
  await rm(fixture.path('node_modules/fixture-input/index.js'));
  await writeFile(fixture.path(entry), `// @happier-test-preparation source
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import value from 'fixture-input';
    test('prepared sibling ran', () => assert.equal(value, 42));
  `);
  const prepared = run('--test', entry);
  assert.equal(prepared.status, 0, prepared.stderr + prepared.stdout);
  assert.match(prepared.stdout, /prepared sibling ran/);
  await rm(fixture.path('node_modules/fixture-input/index.js'));
  const opaque = run('-e', 'console.log(require("fixture-input"))');
  assert.equal(opaque.status, 0, opaque.stderr);
  assert.equal(payloadOutput(opaque.stdout).trim(), '42');
});

test('local sparse tooling tests borrow the linked primary installation or refuse without bootstrapping', {
  skip: process.platform !== 'linux',
}, async t => {
  const primary = await createTempFixture(t, { prefix: 'hstack-primary-', parentDir: dirname(repoRoot) });
  const sparse = await createTempFixture(t, { prefix: 'hstack-sparse-', parentDir: dirname(repoRoot) });
  const owners = primary.path('apps/stack/scripts/utils/dev_targets');
  const entry = 'scripts/workspaces/borrow.test.mjs';
  await mkdir(owners, { recursive: true });
  await mkdir(dirname(primary.path(entry)), { recursive: true });
  await writeFile(primary.path('package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0',
    devDependencies: { 'fixture-input': '1.0.0' } }));
  await writeFile(primary.path('pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
  await writeFile(primary.path('pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  await writeFile(primary.path('apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack', main: 'index.cjs' }));
  await writeFile(primary.path('apps/stack/index.cjs'), 'module.exports = "primary";');
  // Stand in for the install subprocess so a regression cannot install into the checkout.
  await writeFile(join(owners, 'remote_dependency_bootstrap.mjs'), `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(primary.path('bootstrapped'))}, 'unexpected');
    process.exitCode = 97;
  `);
  await writeFile(join(owners, 'remote_validation_preparation.mjs'), `
    import 'fixture-input';
    import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(primary.path('payloads'))}, 'prepared:');
  `);
  await writeFile(primary.path(entry), `// @happier-test-preparation source
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { appendFileSync, lstatSync } from 'node:fs';
    appendFileSync(${JSON.stringify(primary.path('payloads'))}, 'ran');
    test('borrowed tool with private workspace', async () => {
      assert.equal(lstatSync('node_modules').isSymbolicLink(), false);
      assert.equal((await import('fixture-input')).default, 42);
      assert.equal((await import('@happier-dev/stack')).default, 'sparse');
    });
  `);
  const targetedEntry = 'apps/stack/scripts/borrow.test.mjs';
  await cp(primary.path(entry), primary.path(targetedEntry));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: primary.root, env: { PATH: executionNeutralEnv.PATH, HOME: primary.root }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('add', 'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'apps', 'scripts');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'basis');
  git('worktree', 'add', '--detach', '--no-checkout', sparse.root, 'HEAD');
  git('-C', sparse.root, 'sparse-checkout', 'init', '--cone');
  git('-C', sparse.root, 'sparse-checkout', 'set', 'apps/stack', 'scripts/workspaces');
  git('-C', sparse.root, 'read-tree', '-mu', 'HEAD');
  await writeFile(sparse.path('apps/stack/index.cjs'), 'module.exports = "sparse";');
  await mkdir(primary.path('node_modules/fixture-input'), { recursive: true });
  await writeFile(primary.path('node_modules/fixture-input/package.json'), '{"name":"fixture-input","version":"1.0.0","main":"index.js"}');
  await writeFile(primary.path('node_modules/fixture-input/index.js'), 'module.exports = 42;');
  await mkdir(primary.path('stacks/repo-controller'), { recursive: true });
  await writeFile(primary.path('stacks/repo-controller/dev-target-exec-v1.sh'),
    "command_mode='auto'\ninclude_local='0'\ntarget_count='1'\n");
  const env = { ...executionNeutralEnv, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CI: '1', NODE_OPTIONS: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_HOME_DIR: primary.root, HAPPIER_STACK_STORAGE_DIR: primary.path('stacks') };
  delete env.NODE_TEST_CONTEXT;
  const { installIdentity } = await inspectDependencyRefresh({ installDir: primary.root, env });
  await publishDependencyRefreshMarker({ installDir: primary.root, identity: installIdentity });
  const run = (file = entry) => spawnSync('/bin/sh', [launcher, `--repo=${sparse.root}`, '--cwd=.', '--local',
    '--allow-local-test=isolated tooling fixture', '--local-reason=isolated sparse checkout', '--', 'node', '--test', file],
    { cwd: repoRoot, env, encoding: 'utf8' });
  const checkAfterRun = async expected => {
    await assert.rejects(lstat(primary.path('bootstrapped')), { code: 'ENOENT' });
    assert.equal(await readFile(primary.path('payloads'), 'utf8'), expected);
    for (const dir of ['node_modules', 'apps/stack/node_modules']) {
      await assert.rejects(lstat(sparse.path(dir)), { code: 'ENOENT' });
    }
  };
  const nativeEntry = 'apps/stack/scripts/native.test.mjs';
  await writeFile(sparse.path(nativeEntry), `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { existsSync } from 'node:fs';
    test('native tooling runs without modules', () => assert.equal(existsSync('node_modules'), false));
  `);
  const native = run(nativeEntry);
  assert.equal(native.status, 0, native.stderr + native.stdout);
  assert.match(native.stdout, /native tooling runs without modules/);
  const borrowed = run();
  assert.equal(borrowed.status, 0, borrowed.stderr + borrowed.stdout);
  await checkAfterRun('ran');
  const targeted = run(targetedEntry);
  assert.equal(targeted.status, 0, targeted.stderr + targeted.stdout);
  await checkAfterRun('ranprepared:ran');
  await writeFile(sparse.path('pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters: {}\n");
  const refused = run();
  assert.equal(refused.status, 75, refused.stderr + refused.stdout);
  assert.match(refused.stderr, /runExactTree\.mjs/);
  await checkAfterRun('ranprepared:ran');

  // An existing private installation is never overlaid, even on a mismatch.
  const modules = sparse.path('node_modules');
  await mkdir(join(modules, '@happier-dev'), { recursive: true });
  await symlink(sparse.path('apps/stack'), join(modules, '@happier-dev/stack'), 'dir');
  await cp(primary.path('node_modules/fixture-input'), join(modules, 'fixture-input'), { recursive: true });
  const original = await lstat(modules);
  const stale = run();
  assert.equal(stale.status, 75, stale.stderr + stale.stdout);
  const own = await inspectDependencyRefresh({ installDir: sparse.root, env });
  await publishDependencyRefreshMarker({ installDir: sparse.root, identity: own.installIdentity });
  const installed = run();
  assert.equal(installed.status, 0, installed.stderr + installed.stdout);
  assert.equal((await lstat(modules)).ino, original.ino);
  assert.equal(await readFile(primary.path('payloads'), 'utf8'), 'ranprepared:ranran');
  await assert.rejects(lstat(primary.path('bootstrapped')), { code: 'ENOENT' });
});

async function linkSiblingWorkspaceBuildOwner(fixture) {
  const owner = 'scripts/workspaces/ensureWorkspacePackagesBuilt.mjs';
  await mkdir(dirname(fixture.path(owner)), { recursive: true });
  await symlink(join(repoRoot, owner), fixture.path(owner));
}

test('a sibling basis prepares its own dependencies on first dispatch even for an unclassified command', { skip: process.platform === 'win32' }, async t => {
  // L12-JOURNEY-ACCEPT 2026-11-17: `--repo <sibling> -- pnpm --dir packages/tests exec node
  // scripts/run-vitest-with-heartbeat.mjs …` reached its runner with no node_modules ("vitest not found").
  const fixture = await createTempFixture(t, { prefix: 'hstack-sibling-first-dispatch-', parentDir: dirname(repoRoot) });
  await linkSiblingWorkspaceBuildOwner(fixture);
  const owners = fixture.path('apps/stack/scripts/utils/dev_targets');
  await mkdir(owners, { recursive: true });
  await mkdir(fixture.path('packages/tests/scripts'), { recursive: true });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(fixture.path('pnpm-lock.yaml'), '# sibling fixture\n');
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
  await writeFile(fixture.path('apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack' }));
  await writeFile(fixture.path('packages/tests/package.json'), JSON.stringify({ name: '@happier-dev/tests' }));
  await writeFile(fixture.path('packages/tests/scripts/run-vitest-with-heartbeat.mjs'), '');
  // The sibling checkout's own bootstrap owner (its process boundary) installs its dependencies.
  await writeFile(join(owners, 'remote_dependency_bootstrap.mjs'), `import { mkdirSync, writeFileSync } from 'node:fs';
mkdirSync(new URL('../../../../../node_modules', import.meta.url), { recursive: true });
writeFileSync(new URL('../../../../../node_modules/.installed', import.meta.url), process.argv.slice(2).join(' '));
`);
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'pnpm', content: `#!${process.execPath}
const { existsSync } = require('node:fs');
if (!existsSync(${JSON.stringify(fixture.path('node_modules/.installed'))})) { console.error('Command "vitest" not found'); process.exit(37); }
console.log('Vitest reached'); process.exit(17);
` });
  const env = { ...executionNeutralEnv, PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`, CI: '1',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') };
  const result = spawnSync('/bin/sh', [launcher, `--repo=${fixture.root}`, '--cwd=.', '--local', '--', 'env', 'A=1', 'pnpm',
    '--dir', 'packages/tests', 'exec', 'node', 'scripts/run-vitest-with-heartbeat.mjs', 'suites/x.test.ts'],
  { cwd: repoRoot, env, encoding: 'utf8' });
  assert.equal(result.status, 17, result.stderr);
  assert.match(result.stdout, /Vitest reached/);
});

test('sibling basis bootstrap and preparation use the basis UI tool contract', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-basis-bootstrap-', parentDir: dirname(repoRoot) });
  await linkSiblingWorkspaceBuildOwner(fixture);
  const ui = fixture.path('apps/ui');
  const owners = fixture.path('apps/stack/scripts/utils/dev_targets');
  await mkdir(join(ui, 'tools'), { recursive: true });
  await mkdir(owners, { recursive: true });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(fixture.path('pnpm-lock.yaml'), '# basis fixture\n');
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(fixture.path('apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack' }));
  await writeFile(join(ui, 'package.json'), JSON.stringify({ name: '@happier-dev/app',
    scripts: { 'postinstall:real': 'node tools/postinstall.mjs' },
    happier: { installFreshnessInputs: ['tools/resolveUiPostinstallTasks.mjs'] } }));
  // The historical tool intentionally has no resolveUiPostinstallTaskInputs.
  await writeFile(join(ui, 'tools/resolveUiPostinstallTasks.mjs'),
    'export function resolveUiPostinstallTasks() { return ["historical-task"]; }\n');
  // These source-owned executables model the other checkout's process boundary;
  // their real imports must stay paired with that checkout's older UI contract.
  for (const [name, output] of [['remote_dependency_bootstrap', 'bootstrap'], ['remote_validation_preparation', 'prepared']]) {
    await writeFile(join(owners, `${name}.mjs`), `import { writeFileSync } from 'node:fs';
import { resolveUiPostinstallTasks } from '../../../../ui/tools/resolveUiPostinstallTasks.mjs';
if (process.env.HAPPIER_TEST_BASIS_BOOTSTRAP_FAILURE === '1') process.exit(29);
writeFileSync(new URL('../../../../../${output}', import.meta.url), JSON.stringify(resolveUiPostinstallTasks()));
`);
  }
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'pnpm', content: `#!${process.execPath}
const { readFileSync } = require('node:fs');
for (const name of process.env.HAPPIER_TEST_BASIS_MISSING_PREPARATION === '1' ? ['bootstrap'] : ['bootstrap', 'prepared']) {
  if (readFileSync(${JSON.stringify(fixture.root)} + '/' + name, 'utf8') !== '["historical-task"]') process.exit(37);
}
console.log('Vitest reached'); process.exit(17);
` });
  const env = { ...executionNeutralEnv, PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`, CI: '1',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
    HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks') };
  await withDependencyRefresh({ installDir: fixture.root, componentDir: fixture.path('apps/stack'), env: { ...env,
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' } },
  async () => mkdir(fixture.path('node_modules')));
  // This historical UI-tool contract uses the plain source integration suite;
  // the compiler-containing default suite has a separate worker reservation.
  const args = [launcher, `--repo=${fixture.root}`, '--cwd=.', '--local', '--', 'pnpm', '--dir', 'apps/ui',
    'exec', 'vitest', 'run', '--config', 'vitest.integration.config.ts', 'sources/historical.test.ts'];
  const result = spawnSync('/bin/sh', args, { cwd: repoRoot, env, encoding: 'utf8' });
  assert.equal(result.status, 17, result.stderr);
  assert.match(result.stdout, /Vitest reached/);
  const failure = spawnSync('/bin/sh', args, { cwd: repoRoot,
    env: { ...env, HAPPIER_TEST_BASIS_BOOTSTRAP_FAILURE: '1' }, encoding: 'utf8' });
  assert.equal(failure.status, 29, failure.stderr);
  assert.doesNotMatch(failure.stdout, /Vitest reached/);

  // Older checkouts such as 0.2 have bootstrap but no preparation entrypoint.
  // Observe the Node process boundary while executing real preparation logic.
  await rm(join(owners, 'remote_validation_preparation.mjs'));
  await rm(fixture.path('prepared'));
  const trace = fixture.path('preparation-trace');
  writeFakeBin({ root: fixture.root, name: 'node', content: `#!/bin/sh
printf '%s\\n' "$1" >> ${JSON.stringify(trace)}
exec ${JSON.stringify(process.execPath)} "$@"
` });
  const historical = spawnSync('/bin/sh', args, { cwd: repoRoot,
    env: { ...env, HAPPIER_TEST_BASIS_MISSING_PREPARATION: '1' }, encoding: 'utf8' });
  assert.equal(historical.status, 17, historical.stderr);
  assert.match(historical.stdout, /Vitest reached/);
  const invoked = (await readFile(trace, 'utf8')).trim().split('\n');
  assert.ok(invoked.includes(join(owners, 'remote_dependency_bootstrap.mjs')),
    'available checkout bootstrap must retain precedence');
  assert.ok(invoked.some(path => resolve(path) === join(repoRoot,
    'apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs')),
  'missing checkout preparation must use the executor entrypoint');
});

test('managed pnpm remains visible during native worker preflight and dispatch', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-managed-pnpm-preflight-' });
  const bin = fixture.path('bin');
  const stack = fixture.path('stack');
  const config = join(stack, 'dev-targets.json');
  const workerHome = fixture.path('worker');
  const managedBin = join(workerHome, 'cache', 'pnpm-toolchain', 'bin');
  await mkdir(bin);
  await mkdir(stack);
  await writeFile(config, JSON.stringify({ version: 3,
    targets: [{ name: 'worker', platform: 'posix', ssh: 'worker', repoDir: '/worker/repo', cliHomeDir: workerHome }],
    commandExecution: { mode: 'prefer-target', target: 'worker', fallback: 'local' } }));
  await executable(join(bin, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  await executable(join(bin, 'mutagen'), '#!/bin/sh\n[ "$1" != sync ] || printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  // SSH availability and remote execution are the system boundary. A worker
  // exposes pnpm only in the canonical provisioner's private install prefix.
  await executable(join(bin, 'ssh'), `#!/bin/sh
last_argument=; for argument in "$@"; do last_argument=$argument; done
[ "$last_argument" != : ] || exit 0
case "$*" in
  *-MNf*|*-O\\ check*) exit 0 ;;
  *command\\ -v*) case "$*" in *"'pnpm'"*) case "$*" in *'${managedBin}'*) ;; *) exit 1 ;; esac ;; esac ;;
esac
case "$*" in
  *getconf*) printf '48 0 0.9 100000000 10 0 100000000 100000000 0 0 0 0 0 0 0 linux\\n' ;;
  *) case "$*" in *'${managedBin}'*) printf '12.14.0\\n'; exit 0 ;; *) exit 42 ;; esac ;;
esac
`);
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=worker', '--', 'pnpm', '--version'], {
    cwd: repoRoot, encoding: 'utf8', env: { ...executionNeutralEnv, HOME: fixture.root,
      HAPPIER_EXEC_CONFIG_PATH: config, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
      PATH: `${bin}:/usr/bin:/bin`, TMPDIR: fixture.root },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /12\.14\.0/);
});

test('AUTO shares one prerequisite and load observation per candidate during a concurrent burst', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-probe-burst-' });
  const bin = fixture.path('bin');
  const stack = fixture.path('stack');
  const config = join(stack, 'dev-targets.json');
  const probes = fixture.path('probes');
  const ready = fixture.path('ready');
  await mkdir(bin);
  await mkdir(stack);
  await writeFile(ready, 'ready');
  await writeFile(config, JSON.stringify({ version: 3,
    targets: ['first', 'second'].map(name => ({ name, platform: 'posix', ssh: name,
      repoDir: '/worker/repo', cliHomeDir: '/worker/home' })),
    commandExecution: { mode: 'auto', includeLocal: false, fallback: 'error' } }));
  await executable(join(bin, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  // Cache reuse is within one observation lifetime. Keep that clock boundary
  // fixed even when process startup under shared-host load exceeds the TTL.
  await executable(join(bin, 'date'), '#!/bin/sh\ncase "$*" in +%s) printf "1700000000\\n" ;; *) exec /bin/date "$@" ;; esac\n');
  await executable(join(bin, 'mutagen'), '#!/bin/sh\n[ "$1" != sync ] || printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  // SSH is the external observation boundary. Keep prerequisite evaluation,
  // cache freshness, selection and dispatch in the real launcher.
  await executable(join(bin, 'ssh'), `#!/bin/sh
case "$*" in
  *-O\\ check*) exit 1 ;;
  *getconf*|*command\\ -v*)
    target=; for argument in "$@"; do case "$argument" in first|second) target=$argument ;; esac; done
    printf '%s\\n' "$target" >> '${probes}'
    [ -f '${ready}' ] || exit 1
    case "$*" in *getconf*) printf '48 0 0.9 100000000 10 0 100000000 100000000 0 0 0 0 0 0 0 linux\\n' ;; esac
    exit 0 ;;
  *) printf 'payload-started\\n' ;;
esac
`);
  const invocation = { cwd: repoRoot, env: { ...executionNeutralEnv, HOME: fixture.root,
    XDG_RUNTIME_DIR: fixture.root, HAPPIER_EXEC_CONFIG_PATH: config,
    HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), PATH: `${bin}:/usr/bin:/bin`, TMPDIR: fixture.root } };
  const invoke = args => new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', [launcher, ...args, '--', 'probe-command', 'status'], invocation);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    child.once('error', reject);
    child.once('close', status => resolve({ status, stdout, stderr }));
  });
  // A5's existing burst contract starts from a completed observation. Its
  // cached-placement tests deliberately seed the cache before concurrent work;
  // cold single-flight would require a separate coordination guarantee.
  const initial = await invoke([]);
  assert.equal(initial.status, 0, initial.stderr);
  assert.match(initial.stdout, /payload-started/);
  const results = await Promise.all(Array.from({ length: 8 }, () => invoke([])));
  for (const result of results) {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /payload-started/);
  }
  const observations = (await readFile(probes, 'utf8')).trim().split('\n');
  assert.equal(observations.filter(name => name === 'first').length, 1, 'one candidate observation serves the concurrent AUTO burst');
  assert.equal(observations.filter(name => name === 'second').length, 1, 'each candidate has one prerequisite/load round trip');

  const firstCache = join(stack, 'dev-target-command-load-native', 'first.cache');
  for (const retainedFields of [24, 4]) {
    // Already-parsed launchers write four header fields plus the original
    // twenty telemetry fields; an older positive may retain only the header.
    // Derive each old record from the real producer, then reach its reader
    // through AUTO rather than maintaining a second cache parser in the test.
    const current = (await readFile(firstCache, 'utf8')).trim().split(/\s+/);
    await writeFile(firstCache, `${current.slice(0, retainedFields).join(' ')}\n`);
    const before = (await readFile(probes, 'utf8')).trim().split('\n').length;
    const refreshed = await invoke([]);
    assert.equal(refreshed.status, 0, refreshed.stderr);
    assert.match(refreshed.stdout, /payload-started/);
    assert.equal((await readFile(probes, 'utf8')).trim().split('\n').length, before + 1,
      'a metadata-less positive is refreshed without refusing healthy work');
    const repeated = await invoke([]);
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.equal((await readFile(probes, 'utf8')).trim().split('\n').length, before + 1,
      'the refreshed observation remains reusable');
  }

  await rm(ready);
  const unavailable = await invoke(['--allow-target', '--target=first']);
  assert.notEqual(unavailable.status, 0, unavailable.stderr);
  assert.doesNotMatch(unavailable.stdout, /payload-started/);
  await writeFile(ready, 'ready');
  const repaired = await invoke(['--allow-target', '--target=first']);
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(repaired.stdout, /payload-started/, 'explicit recovery bypasses the burst observation');
});

test('CLI test preflight rejects missing Go before bootstrap and admits the repaired worker', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-cli-go-preflight-' });
  const bin = join(root, 'bin');
  const stack = join(root, 'stack');
  const config = join(stack, 'dev-targets.json');
  const ready = join(root, 'go-ready');
  await mkdir(bin);
  await mkdir(stack);
  await writeFile(config, JSON.stringify({ version: 3,
    targets: [{ name: 'worker', platform: 'posix', ssh: 'worker', repoDir: '/worker/repo', cliHomeDir: '/worker/home' }],
    commandExecution: { mode: 'prefer-target', target: 'worker', fallback: 'local' } }));
  await executable(join(bin, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  await executable(join(bin, 'mutagen'), '#!/bin/sh\n[ "$1" != sync ] || printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  // SSH/tool availability is the system boundary. The real launcher performs
  // policy classification, prerequisite caching, selection and dispatch.
  await executable(join(bin, 'ssh'), `#!/bin/sh
last_argument=; for argument in "$@"; do last_argument=$argument; done
[ "$last_argument" != : ] || exit 0
case "$*" in
  *-MNf*|*-O\\ check*) exit 0 ;;
  *command\\ -v*) case "$*" in *"'go'"*) [ -f '${ready}' ] || exit 1 ;; esac ;;
esac
case "$*" in
  *getconf*) printf '48 0 0.9 100000000 10 0 100000000 100000000 0 0 0 0 0 0 0 linux\\n' ;;
  *) printf 'runner-started\\n'; exit 23 ;;
esac
`);
  const invocation = { cwd: repoRoot, encoding: 'utf8', env: { ...executionNeutralEnv,
    HOME: root, HAPPIER_EXEC_CONFIG_PATH: config, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
    PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root } };
  const args = [launcher, '--allow-target', '--target=worker', '--', 'corepack', 'yarn', '--cwd', 'apps/cli', 'vitest', 'run', 'src/example.test.ts'];
  const missing = spawnSync('/bin/sh', args, invocation);
  assert.notEqual(missing.status, 0, missing.stderr);
  assert.doesNotMatch(missing.stdout, /runner-started/, 'missing Go must prevent bootstrap and payload dispatch');
  assert.match(missing.stderr, /command preflight failed/);
  await writeFile(ready, 'ready');
  const repaired = spawnSync('/bin/sh', args, invocation);
  assert.equal(repaired.status, 23, repaired.stderr);
  assert.match(repaired.stdout, /runner-started/);
});

test('Stack public tests select the Bun-capable AUTO worker before bootstrap', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-stack-bun-preflight-' });
  const bin = join(root, 'bin');
  const stack = join(root, 'stack');
  const config = join(stack, 'dev-targets.json');
  const dispatched = join(root, 'dispatched');
  await mkdir(bin);
  await mkdir(stack);
  await writeFile(config, JSON.stringify({ version: 3,
    targets: ['missing-bun', 'has-bun'].map(name => ({ name, platform: 'posix', ssh: name,
      repoDir: `/${name}/repo`, cliHomeDir: `/${name}/home` })),
    commandExecution: { mode: 'auto', targets: ['missing-bun', 'has-bun'], includeLocal: false, fallback: 'error' } }));
  await executable(join(bin, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  await executable(join(bin, 'mutagen'), '#!/bin/sh\n[ "$1" != sync ] || printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  // Only SSH/tool availability and telemetry are external boundaries. Give the
  // incapable worker the better load so tool preflight, not ranking, decides.
  await executable(join(bin, 'ssh'), `#!/bin/sh
[ "$1" != -G ] || exit 0
for argument in "$@"; do remote=$argument; done
[ "$remote" != : ] || exit 0
case "$*" in *missing-bun*) worker=missing-bun ;; *) worker=has-bun ;; esac
case "$*" in
  *-MNf*|*-O\\ check*) exit 0 ;;
  *command\\ -v*) case "$worker:$*" in missing-bun:*"'bun'"*) exit 1 ;; esac ;;
esac
# A successful joint prerequisite/load observation must include its sample.
case "$*" in
  *getconf*) load=1; [ "$worker" != missing-bun ] || load=0; printf '48 %s 0.9 100000000 10 0 100000000 100000000 0 0 0 0 0 0 0 linux\\n' "$load" ;;
  *command\\ -v*) exit 0 ;;
  *) printf '%s\\n' "$worker" >> '${dispatched}'; printf 'runner-started:%s\\n' "$worker"; exit 23 ;;
esac
`);
  const result = spawnSync('/bin/sh', [launcher, '--', 'pnpm', '--dir', 'apps/stack', 'run', '--silent', 'test'], {
    cwd: repoRoot, encoding: 'utf8', env: { ...executionNeutralEnv, CI: '', HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: config, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root },
  });
  assert.equal(result.status, 23, result.stderr);
  assert.match(result.stdout, /runner-started:has-bun/);
  assert.match(result.stderr, /missing-bun command preflight failed/);
  assert.deepEqual((await readFile(dispatched, 'utf8')).trim().split('\n'), ['has-bun'],
    'the missing-Bun worker must never receive bootstrap or payload dispatch');
});

// The native launcher uses pwd -P. A symlinked TMPDIR must name the same checkout in the projection.
async function physicalLauncherRoot(t, prefix) {
  const fixture = await createTempFixture(t, { prefix });
  return realpath(fixture.root);
}

async function writeNativeProjectionFixture(path, contents) {
  const runtime = nativeFixtureRuntime(dirname(path));
  // Even hand-authored external-process fixtures consume the shared-owner
  // fields. Keep their daemon/barrier namespace inside the isolated fixture.
  const source = /^projection_config_path=/m.test(contents) ? ''
    : `projection_config_path=${JSON.stringify(join(dirname(path), 'dev-targets.json'))}\n`;
  const body = source + contents.replace(/^projection_mutagen_(?:data_dir|ssh_path)=.*\n/gm, '');
  await writeFile(path, `projection_mutagen_data_dir=${JSON.stringify(runtime.dataDir)}\nprojection_mutagen_ssh_path=${JSON.stringify(runtime.opensshDir)}\n${body}`);
}

test('controller explicit local compilation refuses without override and override retains admission', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-local-compile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nativeFixture = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  const { launcher: native } = nativeFixture;
  const checkout = join(root, 'native-owner');
  const bin = join(root, 'bin');
  await mkdir(bin);
  // Keep the real runner/selector/leaf admission. Only its native compiler
  // process and physical worker state are adapted at the OS spawn boundary.
  const compiler = join(root, 'compiler.cjs');
  const preload = join(root, 'compiler-process.mjs');
  const lifecycle = join(root, 'package-lifecycle.mjs');
  const parentState = join(root, 'package-parent.json');
  const compilerArgs = ['--noEmit', '-p', 'apps/ui/tsconfig.json'];
  await writeFile(join(checkout, 'apps/ui/tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true }, files: ['fixture.ts'] }));
  await writeFile(join(checkout, 'apps/ui/fixture.ts'), 'export {};\n');
  const { compilerPath, admissionClass } = resolveTypeScriptCliInvocation({ args: compilerArgs, workspaceDir: checkout, repoRoot: checkout });
  await writeFile(compiler, `process.stdout.write('compiler-started\\n'); process.exit(7);\n`);
  // The real entry and selector derive repository identity from their location.
  // Keep that identity in this fixture while forwarding installed dependencies.
  for (const entry of ['runTypeScriptCli.mjs', 'resolveTypeScriptCliInvocation.mjs', 'runAdmittedTypeScript.mjs']) {
    const sourceModule = new URL(`../../../scripts/workspaces/${entry}`, import.meta.url);
    const source = await readFile(sourceModule, 'utf8');
    const forwarded = source.replace(/(from\s+|import\()(['"])(\.[^'"]+)\2/g, (match, prefix, quote, specifier) => {
      if (entry === 'runTypeScriptCli.mjs' && specifier === './resolveTypeScriptCliInvocation.mjs') return match;
      return `${prefix}${quote}${new URL(specifier, sourceModule).href}${quote}`;
    }).replace("from 'typescript'", `from ${JSON.stringify(import.meta.resolve('typescript'))}`)
      .replace('createRequire(import.meta.url)', `createRequire(${JSON.stringify(sourceModule.href)})`);
    await writeFile(join(checkout, 'scripts/workspaces', entry), forwarded);
  }
  const { packageManager } = JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8'));
  await writeFile(join(checkout, 'package.json'), JSON.stringify({ private: true, packageManager, scripts: {
      pretypecheck: 'node scripts/workspaces/buildTypeScriptPackageDist.mjs -p tsconfig.json',
      typecheck: `node scripts/workspaces/runTypeScriptCli.mjs ${compilerArgs.map(arg => JSON.stringify(arg)).join(' ')}`,
    } }));
  // The package-manager adapter keeps a real finite prerequisite before the
  // real compiler. Parent admission would hide a missing leaf CI requirement.
  await writeFile(lifecycle, `
import { writeFileSync } from 'node:fs';
import { runWorkspaceBuildAdmission } from ${JSON.stringify(new URL('./utils/proc/workspace_build_admission.mjs', import.meta.url).href)};
writeFileSync(${JSON.stringify(parentState)}, JSON.stringify({ admitted: Boolean(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN) }));
const prepared = await runWorkspaceBuildAdmission({ command: process.execPath, args: ['-e', ''],
  locks: [{ path: ${JSON.stringify(join(root, 'prerequisite.lock'))} }], admissionClass: 'package-dist',
  cwd: ${JSON.stringify(checkout)}, env: process.env });
if (prepared.error || prepared.signal || prepared.status !== 0) throw prepared.error ?? new Error('prerequisite failed');
process.argv = [process.execPath, ${JSON.stringify(join(checkout, 'scripts/workspaces/runTypeScriptCli.mjs'))}, ...${JSON.stringify(compilerArgs)}];
await import(${JSON.stringify(pathToFileURL(join(checkout, 'scripts/workspaces/runTypeScriptCli.mjs')).href)});
`);
  await writeFile(preload, `
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { installWorkspaceAdmissionProcessAdapter } from ${JSON.stringify(new URL('./testkit/core/native_admission_fixture.mjs', import.meta.url).href)};
installWorkspaceAdmissionProcessAdapter({ launcher: ${JSON.stringify(native)} });
const cp = createRequire(import.meta.url)('node:child_process');
const remapCompiler = args => args?.map(arg => arg === ${JSON.stringify(compilerPath)} ? ${JSON.stringify(compiler)} : arg);
const spawn = cp.spawn;
const fork = cp.fork;
cp.spawn = (command, args, options) => spawn(command, remapCompiler(args), options);
// The process owner carries owned foreground commands through its IPC fork.
// Adapt the external compiler inside that existing custody boundary too.
cp.fork = (modulePath, args, options) => fork(modulePath, args?.map((arg, index) => {
  if (args[index - 1] !== '--happier-foreground-custody') return arg;
  const invocation = JSON.parse(arg);
  return JSON.stringify({ ...invocation, args: remapCompiler(invocation.args) });
}), options);
syncBuiltinESMExports();
`);
  await executable(join(bin, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await executable(join(bin, 'pnpm'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(lifecycle)}\n`);
  await executable(join(bin, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(bin, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "%s %s\\n" "$MEMORY_KIB" "$MEMORY_KIB" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  const invoke = async (memory, options = [], extraEnv = {}, payload = ['pnpm', 'run', '--silent', 'typecheck']) => {
    await nativeFixture.setMemoryObservation({ availableMemoryKiB: memory, totalMemoryKiB: memory });
    return spawnSync('/bin/sh', [native, '--local', '--local-reason=exercise local compiler admission', ...options, '--', ...payload], {
      cwd: checkout, encoding: 'utf8', timeout: 15000,
      env: { ...executionNeutralEnv, HOME: root, PATH: `${bin}:${process.env.PATH}`, CI: '', MEMORY_KIB: String(memory),
        NODE_OPTIONS: `${executionNeutralEnv.NODE_OPTIONS ?? ''} --import=${preload}`.trim(), ...extraEnv },
    });
  };
  const refused = await invoke(40 * 1024 * 1024);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /AUTO.*--allow-local-compilation/);
  const uiFloorKiB = resolveHeavyweightMemoryFloorKiB(admissionClass, { machine: 'local' });
  const insufficient = await invoke(uiFloorKiB - 1, ['--allow-local-compilation'], { CI: '1' });
  assert.equal(insufficient.status, 75, insufficient.stderr);
  assert.equal(insufficient.stdout, '');
  assert.match(insufficient.stderr, /HSTACK_MEMORY_CAPACITY/);
  const admitted = await invoke(40 * 1024 * 1024, ['--allow-local-compilation'], { CI: '1' });
  assert.equal(admitted.status, 7, admitted.stderr);
  assert.equal(admitted.stdout, 'compiler-started\n');
  assert.deepEqual(JSON.parse(await readFile(parentState, 'utf8')), { admitted: false },
    'only the producer and compiler leaf may admit this mixed package lifecycle');
  const packageFloorKiB = resolveHeavyweightMemoryFloorKiB('package-dist');
  const localFloor = await invoke(packageFloorKiB - 1, ['--allow-local-compilation'], {}, ['apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=package-dist', '--', 'node', '-e', '']);
  assert.equal(localFloor.status, 75, localFloor.stderr);
  assert.match(localFloor.stderr, /HSTACK_MEMORY_CAPACITY/);

  // Public package scripts enter another launcher before the compiler. Keep
  // the real dispatch graph; only the package-manager process is adapted.
  await writeFile(join(checkout, 'package.json'), JSON.stringify({ private: true, packageManager, scripts: {
    typecheck: 'apps/stack/bin/hstack-exec --script=typecheck:local',
    'typecheck:local': `node scripts/workspaces/runTypeScriptCli.mjs ${compilerArgs.map(arg => JSON.stringify(arg)).join(' ')}`,
  } }));
  await executable(join(bin, 'pnpm'), [
    '#!/bin/sh',
    'case "$3" in',
    `  typecheck) shift 3; exec /bin/sh ${JSON.stringify(native)} --script=typecheck:local -- "$@" ;;`,
    `  typecheck:local) exec ${JSON.stringify(process.execPath)} ${JSON.stringify(lifecycle)} ;;`,
    '  *) exit 97 ;;',
    'esac',
    '',
  ].join('\n'));
  for (const payload of [['--script=typecheck'], ['pnpm', 'run', '--silent', 'typecheck']]) {
    const nestedRefused = await invoke(uiFloorKiB - 1, ['--allow-local-compilation'], { CI: '1' }, payload);
    assert.equal(nestedRefused.status, 75, nestedRefused.stderr);
    assert.equal(nestedRefused.stdout, '');
    assert.match(nestedRefused.stderr, /HSTACK_MEMORY_CAPACITY/);
    const nestedAdmitted = await invoke(40 * 1024 * 1024, ['--allow-local-compilation'], {
      CI: '1', HAPPIER_EXEC_CONFIG_PATH: join(root, 'must-not-consult-remote-placement.json'),
    }, payload);
    assert.equal(nestedAdmitted.status, 7, nestedAdmitted.stderr);
    assert.equal(nestedAdmitted.stdout, 'compiler-started\n');
    assert.deepEqual(JSON.parse(await readFile(parentState, 'utf8')), { admitted: false });
  }
});

test('worker disk admission rejects exhaustion and insufficient measured validation scratch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-disk-admission-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { launcher: native } = await installNativeAdmissionFixture({ root });
  const checkout = join(root, 'native-owner');
  const cache = join(root, 'cli/cache');
  await mkdir(join(cache, 'yarn/v6'), { recursive: true });
  await mkdir(join(checkout, 'node_modules'), { recursive: true });
  await writeFile(join(checkout, 'node_modules/data'), 'dependency'.repeat(8192));
  const bin = join(root, 'bin');
  await mkdir(bin);
  // df and memory telemetry are the OS boundaries; filesystem measurement,
  // class admission, process identity and retention execute their real owners.
  const diskObservation = join(root, 'disk-available-kib');
  await executable(join(bin, 'df'), `#!/bin/sh
read available < ${posixQuote(diskObservation)}
printf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 10000000 100000 %s 99%% /\\n" "$available"
`);
  await executable(join(bin, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "28000000 30000000\\n" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  const payload = join(root, 'started');
  for (const [commandClass, freeKiB, admitted] of [['runtime-build', 0, false], ['validation', 0, false], ['native-source-test', 0, false],
    ['validation', 200 * 1024, false], ['native-source-test', 6688, false],
    ['validation', 2 * 1024 * 1024, true], ['native-source-test', 2 * 1024 * 1024, true]]) {
    await writeFile(diskObservation, `${freeKiB}\n`);
    const result = spawnSync('/bin/sh', [native, '--heavyweight-admission', `--class=${commandClass}`, '--machine=worker', '--failure-id=disk-test', '--no-wait', '--', process.execPath, '-e', 'require("node:fs").writeFileSync(process.argv[1], "started")', payload], {
      cwd: checkout, encoding: 'utf8', env: { ...executionNeutralEnv, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root,
        HAPPIER_STACK_PM_CACHE_BASE_DIR: cache, FIXTURE_DISK_AVAILABLE_KIB: String(freeKiB) },
    });
    assert.equal(result.status, admitted ? 0 : 75, result.stderr);
    if (admitted) {
      assert.equal(await readFile(payload, 'utf8'), 'started');
      await rm(payload);
    } else {
      assert.match(result.stderr, /HSTACK_ADMISSION_DISK:disk-test/);
      await assert.rejects(access(payload), { code: 'ENOENT' });
    }
  }
});

test('exhausted disk refuses native admission before waiting for memory', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-before-memory-' });
  const { launcher: native } = await installNativeAdmissionFixture({ root });
  const bin = join(root, 'bin');
  const cache = join(root, 'cache');
  await mkdir(bin);
  await mkdir(cache);
  await executable(join(bin, 'df'), '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 200000 200000 0 100%% /\\n"\n');
  const floor = resolveHeavyweightMemoryFloorKiB('validation');
  await executable(join(bin, 'awk'), `#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "${floor - 1} ${floor * 2}\\n" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n`);
  await executable(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  const result = spawnSync('/bin/sh', [native, '--heavyweight-admission', '--class=validation', '--machine=worker',
    '--failure-id=disk-before-memory', '--no-wait', '--', '/usr/bin/printf', 'payload-started'], {
    cwd: join(root, 'native-owner'), encoding: 'utf8', env: { ...executionNeutralEnv,
      PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: cache },
  });
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /HSTACK_ADMISSION_DISK:disk-before-memory/);
  assert.doesNotMatch(result.stderr, /HSTACK_ADMISSION_CAPACITY|waiting for heavyweight admission/);
  assert.equal(result.stdout, '');
});

test('inherited admission preserves the parent admission when disk changes during its payload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-disk-escalation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { launcher: native } = await installNativeAdmissionFixture({ root });
  const checkout = join(root, 'native-owner');
  const cache = join(root, 'cli/cache');
  const phase = join(root, 'phase');
  const payload = join(root, 'started');
  await mkdir(join(cache, 'yarn/v6'), { recursive: true });
  await mkdir(join(checkout, 'node_modules'), { recursive: true });
  await writeFile(join(checkout, 'node_modules/data'), 'dependency');
  await writeFile(join(cache, 'native-output'), 'build'.repeat(65536));
  const bin = join(root, 'bin');
  await mkdir(bin);
  // Free disk changes between the admitted parent and its nested build.
  await executable(join(bin, 'df'), '#!/bin/sh\nif [ -f "$DISK_PHASE" ]; then free=0; else free=100000; fi\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 200000 100000 %s 50%% /\\n" "$free"\n');
  await executable(join(bin, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "28000000 30000000\\n" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  const parent = `require('node:fs').writeFileSync(process.env.DISK_PHASE, 'build');
    const child = require('node:child_process').spawnSync('/bin/sh', [process.argv[1], '--heavyweight-admission', '--class=validation', '--machine=worker', '--failure-id=disk-escalation', '--no-wait', '--', process.execPath, '-e', 'require("node:fs").writeFileSync(process.argv[1], "started")', process.argv[2]], {encoding:'utf8',env:{...process.env,HAPPIER_STACK_PM_CACHE_BASE_DIR:process.env.FIXTURE_CACHE}});
    console.log(JSON.stringify({status:child.status,stderr:child.stderr}));`;
  const result = spawnSync('/bin/sh', [native, '--heavyweight-admission', '--class=validation', '--machine=worker', '--no-wait', '--', process.execPath, '-e', parent, native, payload], {
    cwd: checkout, encoding: 'utf8', env: { ...executionNeutralEnv, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, DISK_PHASE: phase, FIXTURE_CACHE: cache },
  });
  assert.equal(result.status, 0, result.stderr);
  const child = JSON.parse(result.stdout.trim());
  assert.equal(child.status, 0, child.stderr);
  assert.doesNotMatch(child.stderr, /HSTACK_ADMISSION_DISK/);
  assert.equal(await readFile(payload, 'utf8'), 'started');
});

test('runtime control uses the command pool and forwards ACK only after worker READY without replaying a started exit', { timeout: 15000 }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    ' *getconf*) case "$*" in *starved-host*) cat "$STARVED_SAMPLE" ;; *) printf "8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 0 linux\\n" ;; esac ;;',
    ' *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    ' *" cancel "*) exit 0 ;;',
    ' *remote_execution_custody.sh*)',
    '  printf "starved\\n" >> "$DISPATCHES"',
    '  printf \'HAPPIER_RUNTIME_BUILD_READY={"worker":"starved","runtimeTarget":{"platform":"linux","arch":"x64"}}\\n\'',
    '  IFS= read -r ack || exit 130',
    '  printf "BODY:%s\\n" "$ack"',
    '  exit "${PAYLOAD_EXIT-75}" ;;',
    ' *) exit 0 ;;',
    'esac', '',
  ].join('\n'));
  for (const exitCode of [75, 255, 137]) {
    const child = spawn('/bin/sh', [launcher, '--runtime-build-target=darwin-arm64', '--runtime-build-components=server', '--control-stdin', '--', 'node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=stdin'], { ...fixture.invocation, env: { ...fixture.invocation.env, PAYLOAD_EXIT: String(exitCode) }, stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => child.kill('SIGTERM'));
    let out = '', err = '', ack = false;
    child.stdout.on('data', chunk => {
      out += chunk;
      if (!ack && out.includes('HAPPIER_RUNTIME_BUILD_READY=')) { ack = true; child.stdin.write('{"requestPath":"/tmp/fixture-request"}\n'); }
    });
    child.stderr.on('data', chunk => { err += chunk; });
    const result = await new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    assert.equal(result.code, exitCode, err);
    assert.match(out, /BODY:\{"requestPath":"\/tmp\/fixture-request"\}/);
  }
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved','starved','starved']);
});

test('retiring an orphan on a pinned worker preserves early control input for the new payload', { timeout: 15000 }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000 });
  const loadDir = join(fixture.stackDir, 'dev-target-command-load-native');
  await mkdir(loadDir, { recursive: true });
  await writeFile(join(loadDir, 'starved.active.retired'), '2147483647\nunclassified\nnative-retired-fixture\n-\n-\n');
  const ssh = join(fixture.binDir, 'ssh');
  const defaultSsh = join(fixture.binDir, 'fixture-ssh');
  await executable(defaultSsh, await readFile(ssh, 'utf8'));
  await executable(ssh, `#!/bin/bash
remote=\${!#}
case "$remote" in
  *" cancel "*)
    # Model OpenSSH forwarding caller stdin while the cleanup command runs.
    for arg in "$@"; do if [[ "$arg" == -n ]]; then exec </dev/null; fi; done
    while IFS= read -r -t 1 line; do [[ "$line" != END_FIXTURE ]] || break; done
    exit 0 ;;
  *remote_execution_custody.sh*)
    if IFS= read -r -t 2 body && IFS= read -r -t 2 end && [[ "$end" == END_FIXTURE ]]; then
      printf '%s\\n' "$body"
    else
      printf '%s\\n' 'payload did not receive the framed control input' >&2
      exit 42
    fi ;;
  *) exec ${JSON.stringify(defaultSsh)} "$@" ;;
esac
`);
  const child = spawn('/bin/sh', [launcher, '--control-stdin', '--allow-target', '--target=starved', '--', 'probe-command'], {
    ...fixture.invocation, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGTERM'));
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  const body = 'base64data'.repeat(3277);
  child.stdin.write(`${body}\nEND_FIXTURE\n`);
  const code = await new Promise(resolve => child.once('close', resolve));
  assert.match(err, /reaping remote execution native-retired-fixture/);
  assert.equal(code, 0, err);
  assert.equal(out, `${body}\n`);
});

async function runtimeAdmissionTransportFixture(t, { availableKiB = resolveHeavyweightMemoryFloorKiB('validation') - 1, rawTransport = false } = {}) {
  const fixture = await memoryRoutingFixture(t, { availableKiB, roomyAvailableKiB: availableKiB, roomyLoad: 12 });
  const workers = {};
  for (const name of ['starved', 'roomy']) {
    workers[name] = await installNativeAdmissionFixture({ root: join(fixture.root, name), prepareDependencies: true, totalCpuCores: 8 });
    workers[name].goRoot = join(fixture.root, name, 'go');
    await mkdir(workers[name].goRoot, { recursive: true });
    for (const evidence of ['LICENSE', 'PATENTS']) await writeFile(join(workers[name].goRoot, evidence), 'Go distribution evidence\n');
    workers[name].pressure = await holdNativeAdmissionFixtureMemory(t, workers[name], { totalKiB: 28311552, availableKiB });
    workers[name].sample = join(fixture.root, `${name}-sample`);
    await writeFile(workers[name].sample, `8 ${name === 'starved' ? '0.1' : '12'} ${availableKiB / 28311552} 22000000 20 0 ${availableKiB} 28311552 0 0 0 0 0 0 0 linux\n`);
  }
  for (const target of fixture.config.targets) {
    target.repoDir = resolve(workers[target.name].launcher, '../../../..');
    await mkdir(join(target.repoDir, 'packages/plugins/cliproxyapi/managed-runtime'), { recursive: true });
  }
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const controller = join(fixture.root, 'worker-controller.mjs');
  await writeFile(controller, `
import { createInterface } from 'node:readline';
const worker = process.env.HAPPIER_RUNTIME_BUILD_WORKER_NAME;
console.log('HAPPIER_RUNTIME_BUILD_READY=' + JSON.stringify({worker,controllerPid:process.pid,runtimeTarget:{platform:process.platform,arch:process.arch}}));
process.stdin.on('end', () => { console.error('fixture-controller-input-EOF:' + worker); process.exitCode = 91; });
createInterface({input:process.stdin}).once('line', line => { console.log('BODY:' + worker + ':' + line); process.exit(Number(process.env.PAYLOAD_EXIT || 0)); });
`);
  await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await executable(join(fixture.binDir, 'go'), `#!/bin/sh
[ "$1:$2" = env:GOROOT ] || exit 93
# Real Go selects its module toolchain from cwd, not the repository root.
case "$PWD" in */packages/plugins/cliproxyapi/managed-runtime) ;; *) exit 94 ;; esac
[ -z "\${FIXTURE_GO_READS-}" ] || printf 'observed\\n' >> "$FIXTURE_GO_READS"
printf '%s\\n' "$FIXTURE_GO_ROOT"
`);
  await installObservedWorkerLoginShell(fixture.binDir);
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(fixture.binDir, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) /usr/bin/awk \'{print $7,$8}\' "$RUNTIME_WORKER_SAMPLE" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/bash',
    'printf "ssh:%s\\n" "$*" >> "$FIXTURE_TRACE"',
    'case "$*" in *starved-host*) worker=starved; export RUNTIME_WORKER_SAMPLE="$STARVED_SAMPLE"; native="$STARVED_NATIVE" ;; *) worker=roomy; export RUNTIME_WORKER_SAMPLE="$ROOMY_SAMPLE"; native="$ROOMY_NATIVE" ;; esac',
    'case "$worker" in starved) export FIXTURE_GO_ROOT="$STARVED_GO_ROOT" ;; *) export FIXTURE_GO_ROOT="$ROOMY_GO_ROOT" ;; esac',
    'export FIXTURE_PROBE_SAMPLE="$RUNTIME_WORKER_SAMPLE"',
    'for argument in "$@"; do remote=$argument; done',
    'case "$*" in',
    ' *getconf*) eval "$remote" ;;',
    ' *-O\\ check*|*-MNf*) exit 0 ;;',
    ' *remote_execution_custody.sh*)',
    '  case "$remote" in *" cancel "*) eval "$remote"; exit $? ;; esac',
    // Real SSH does not forward the controller's test-run marker or arrival.
    '  unset NODE_TEST_CONTEXT HAPPIER_COMMIT_GATE_ARRIVED_AT',
    '  printf "%s\\n" "$worker" >> "$DISPATCHES"',
    '  remote=${remote//"$RUNTIME_REAL_LAUNCHER"/"$native"}',
    '  remote=${remote//"apps/stack/scripts/build/remote_runtime_build.mjs"/"$RUNTIME_CONTROLLER"}',
    '  eval "$remote" ;;',
    ' *) eval "$remote" ;;',
    'esac', '',
  ].join('\n'), { rawTransport });
  fixture.invocation.env = { ...fixture.invocation.env, STARVED_SAMPLE: workers.starved.sample, ROOMY_SAMPLE: workers.roomy.sample,
    STARVED_GO_ROOT: workers.starved.goRoot, ROOMY_GO_ROOT: workers.roomy.goRoot,
    STARVED_NATIVE: workers.starved.launcher, ROOMY_NATIVE: workers.roomy.launcher,
    RUNTIME_REAL_LAUNCHER: launcher, RUNTIME_CONTROLLER: controller };
  return { ...fixture, workers };
}

test('remote Linux execution reaches one broker slot and preserves payload failure without replay', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  await waitForRuntime(async () => (await worker.brokerStatus()).activeCount === 0, () => 'fixture pressure slot was not released');
  const checkout = resolve(worker.launcher, '../../../..');
  const observations = join(checkout, 'admitted-observations.jsonl');
  await writeFile(join(checkout, 'focused.test.mjs'), `import { appendFileSync } from 'node:fs';
import { requestAdmissionSample } from ${JSON.stringify(pathToFileURL(worker.admissionClientPath).href)};
appendFileSync(${JSON.stringify(observations)}, JSON.stringify(await requestAdmissionSample(${JSON.stringify(worker.admissionRoot)})) + '\\n');
process.exitCode = 37;`);
  const before = await worker.brokerStatus();
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.notEqual(result.status, 0, result.stderr + result.stdout);
  const rows = (await readFile(observations, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 1, 'an authoritative payload failure is never replayed');
  assert.equal(rows[0].activeCount, 1);
  assert.equal(rows[0].sampleCount, before.sampleCount + 1, 'the remote payload has one admission');
  await waitForRuntime(async () => (await worker.brokerStatus()).activeCount === 0, () => result.stderr);
  assert.equal((await worker.brokerStatus()).sampleCount, before.sampleCount + 2, 'payload exit releases the same slot');
});

test('a routed plain npx Vitest uses the worker workspace binary with its cwd and arguments', {
  skip: process.platform !== 'linux', timeout: 60_000,
}, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t, { rawTransport: true });
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  const checkout = resolve(worker.launcher, '../../../..');
  const config = await readFile(join(repoRoot, 'apps/ui/vitest.config.ts'));
  for (const root of [resolve(controller, '../../../..'), checkout]) {
    await writeFile(join(root, 'apps/ui/vitest.config.ts'), config);
  }
  await executable(join(fixture.binDir, 'npx'), '#!/bin/sh\nprintf "npx executed\\n"\n');
  writeFakeBin({ root: checkout, binDirName: 'node_modules/.bin', name: 'vitest',
    content: '#!/bin/sh\nprintf "%s\\n" "workspace Vitest" "$PWD" "$#" "$@"\n' });
  const selector = "sources/file with 'quotes'.test.tsx";
  const result = spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved', '--cwd=apps/ui',
    '--', 'npx', 'vitest', 'run', selector], fixture.invocation);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(payloadOutput(result.stdout).trim().split('\n'),
    ['workspace Vitest', join(checkout, 'apps/ui'), '2', 'run', selector], result.stderr);
});

test('native worker grants use the original arrival before running the payload', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t, { rawTransport: true });
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  await waitForRuntime(async () => (await worker.brokerStatus()).activeCount === 0, () => 'fixture pressure slot was not released');
  const checkout = resolve(worker.launcher, '../../../..');
  await writeFile(join(checkout, 'focused.test.mjs'), "process.stdout.write('payload ran\\n');\n");
  const provenance = join(worker.admissionRoot, 'dev-target-command-load-native', 'provenance.jsonl');
  const validationGrants = async () => (await readFile(provenance, 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line)).filter(row => row.phase === 'admitted' && row.className === 'validation');
  let priorGrants = (await validationGrants()).length;
  const originalArrival = Date.now() - 3_600_000;
  for (const [options, arrivedAt] of [[['--queue-first'], originalArrival], [[], originalArrival + 1000]]) {
    const inherited = options.length > 0;
    const remoteOptions = inherited ? options : [`--env=HAPPIER_COMMIT_GATE_ARRIVED_AT=${arrivedAt}`];
    const result = spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved', ...remoteOptions,
      '--', 'node', '--test', 'focused.test.mjs'], {
      ...fixture.invocation,
      env: { ...fixture.invocation.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(originalArrival) },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /payload ran/);
    const grants = await validationGrants();
    priorGrants += 1;
    assert.equal(grants.length, priorGrants, 'every routed payload acquires exactly one broker slot');
    assert.equal(grants.at(-1).enqueuedAt, arrivedAt, 'the broker should record the original arrival for this grant');
  }
});

test('native Stack runtime dispatch requests the emitted workspace only once before payload', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t, { rawTransport: true });
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  await waitForRuntime(async () => (await worker.brokerStatus()).activeCount === 0, () => 'fixture pressure slot was not released');
  const checkout = resolve(worker.launcher, '../../../..');
  const trace = join(fixture.root, 'preparation-requests.jsonl');
  const testPath = 'apps/stack/consumer.test.mjs';
  await writeFile(join(checkout, testPath), "console.log('consumer ran');\n");
  // Observe the two worker process boundaries while running their real scripts.
  for (const stage of ['remote_dependency_bootstrap', 'remote_validation_preparation']) {
    const path = join(checkout, 'apps/stack/scripts/utils/dev_targets', stage + '.mjs');
    const original = await readFile(path, 'utf8');
    await writeFile(path, `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(trace)}, JSON.stringify([${JSON.stringify(stage)}, process.argv.slice(2)]) + '\\n');
${original}`);
  }
  const result = spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved',
    '--', 'node', '--test', testPath], fixture.invocation);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /consumer ran/);
  const requests = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(requests.map(([stage, args]) => [
    stage,
    args.find(arg => arg.startsWith('--component-relative-dir=')),
    args.includes('--workspace-preparation-follows'),
  ]), [
    ['remote_dependency_bootstrap', '--component-relative-dir=apps/stack', true],
    ['remote_validation_preparation', '--component-relative-dir=apps/stack', false],
  ]);
});

test('native remote preparation keeps one arrival across two package grants and the payload', {
  skip: process.platform !== 'linux', timeout: 60_000,
}, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t, { rawTransport: true,
    availableKiB: resolveHeavyweightMemoryFloorKiB('package-dist') + 1_048_576 });
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  const checkout = resolve(worker.launcher, '../../../..');
  await writeFile(join(checkout, 'focused.test.mjs'), "console.log('payload ran');\n");
  const bootstrap = join(checkout, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs');
  const original = await readFile(bootstrap, 'utf8');
  // Supply two external preparation commands before the real bootstrap. Each
  // reaches the real worker launcher and broker as its own admission request.
  await writeFile(bootstrap, `import { spawnSync } from 'node:child_process';
for (const name of ['first', 'second']) {
  const result = spawnSync('/bin/sh', [${JSON.stringify(worker.launcher)}, '--heavyweight-admission',
    '--class=package-dist', '--machine=starved', '--', process.execPath, '-e', 'console.log(process.argv[1])', name],
    { stdio: 'inherit' });
  if (result.status !== 0 || result.error) throw result.error ?? new Error('Package preparation failed');
}
${original}`);
  const provenance = join(worker.admissionRoot, 'dev-target-command-load-native', 'provenance.jsonl');
  const env = { ...fixture.invocation.env };
  delete env.HAPPIER_COMMIT_GATE_ARRIVED_AT;
  const supplied = Date.now() - 3_600_000;
  for (const arrivedAt of [undefined, supplied]) {
    const options = arrivedAt ? [`--env=HAPPIER_COMMIT_GATE_ARRIVED_AT=${arrivedAt}`] : [];
    const start = Date.now();
    const result = spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved', ...options,
      '--', 'node', '--test', 'focused.test.mjs'], { ...fixture.invocation, env });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /payload ran/);
    const grants = (await readFile(provenance, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      .filter(row => row.phase === 'admitted' && ['package-dist', 'validation'].includes(row.className)).slice(-3);
    assert.deepEqual(grants.map(row => row.className), ['package-dist', 'package-dist', 'validation']);
    const [first, second, payload] = grants;
    assert.equal(second.enqueuedAt, first.enqueuedAt, 'the second preparation must keep the first arrival');
    assert.equal(payload.enqueuedAt, first.enqueuedAt, 'the payload must keep the same arrival');
    if (arrivedAt) assert.equal(first.enqueuedAt, arrivedAt);
    else assert.ok(first.enqueuedAt >= start && first.enqueuedAt <= first.admittedAt,
      'an unstamped run cannot enter with an arrival before it started or after it was admitted');
  }
});

async function isolatedRoutingController(fixture) {
  const controller = await installNativeAdmissionFixture({ root: join(fixture.root, 'controller'), prepareDependencies: true });
  const controllerRoot = resolve(controller.launcher, '../../../..');
  fixture.invocation.cwd = controllerRoot;
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot: controllerRoot }));
  return controller.launcher;
}

test('outer queue-first prioritizes worker preparation for a self-publishing Stack suite', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t, { rawTransport: true });
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  const workerRepo = resolve(worker.launcher, '../../../..');
  const controllerRepo = resolve(controller, '../../../..');
  const sibling = join(dirname(controllerRepo), 'priority-sibling');
  const replica = join(dirname(workerRepo), 'priority-sibling');
  const entry = 'apps/stack/scripts/test_ci.mjs';
  const selectors = ['scripts/first.test.mjs', 'scripts/second.test.mjs'];
  const clientUrl = pathToFileURL(worker.admissionClientPath).href;
  const { requestAdmissionSample } = await import(clientUrl);
  const queue = () => requestAdmissionSample(worker.admissionRoot, { kind: 'sample', includeQueue: true });
  // Placement sees a compatible worker. The separate physical broker fixture
  // holds package-dist capacity until the preparation shows up in its queue.
  await writeFile(worker.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux 28000000\n');
  await executable(join(fixture.binDir, 'bun'), '#!/bin/sh\nexit 0\n');
  const prepare = join(workerRepo, 'apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs');
  const originalPreparation = await readFile(prepare, 'utf8');
  // Substitute a finite package build at the preparation executable boundary.
  // The actual worker client requests package-dist from its real broker.
  await writeFile(prepare, `import { spawnSync } from 'node:child_process';
const result = spawnSync('/bin/sh', [${JSON.stringify(worker.launcher)}, '--heavyweight-admission',
  '--class=package-dist', '--machine=starved', '--', process.execPath, '-e', 'console.log("fixture preparation admitted")'],
  { stdio: 'inherit' });
if (result.status !== 0 || result.error) throw result.error ?? new Error('Package preparation failed');
${originalPreparation}`);
  const payload = `import assert from 'node:assert/strict';
assert.equal(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, undefined,
  'the self-publisher enters without an outer payload reservation');
console.log(JSON.stringify({ priority: process.env.HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST ?? null,
  arrival: process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT,
  marker: process.env.HAPPIER_TEST_PREPARATION_PAYLOAD ?? null,
  args: process.argv.slice(2) }));\n`;
  for (const checkout of [workerRepo, controllerRepo]) await writeFile(join(checkout, entry), payload);
  await cp(workerRepo, sibling, { recursive: true, filter: path => !path.split(sep).includes('node_modules') });
  await cp(sibling, replica, { recursive: true });
  const prepared = await prepareCommandRepository({ configPath: fixture.configPath, repoRoot: sibling,
    executorRepoRoot: controllerRepo, synchronize: false, env: fixture.invocation.env });
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: dirname(prepared.path), sourceDir: sibling,
    env: fixture.invocation.env });
  await mkdir(dirname(runtime.projectFile), { recursive: true });
  await writeFile(runtime.projectFile, renderMutagenProject({ sourceDir: sibling, targets: prepared.config.targets,
    config: prepared.config, ownerId: 'dev-target-sync-service' }));
  await writeFile(runtime.syncServiceStateFile, JSON.stringify({ version: 1, state: 'ready', targets: {
    starved: { state: 'ready' }, roomy: { state: 'ready' },
  } }));

  const command = ['--', 'node', entry, ...selectors];
  const remote = ['--allow-target', '--target=starved'];
  const carriedArrival = Date.now() - 3_600_000;
  const explicitArrival = carriedArrival + 1000;
  const invocation = { ...fixture.invocation, env: { ...fixture.invocation.env,
    HAPPIER_COMMIT_GATE_ARRIVED_AT: String(carriedArrival) } };
  const explicitEnvironment = ['--env=HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST=1',
    `--env=HAPPIER_COMMIT_GATE_ARRIVED_AT=${explicitArrival}`, '--env=HAPPIER_TEST_PREPARATION_PAYLOAD=kept'];
  const payloadOutput = (priority, arrival, marker = null) =>
    JSON.stringify({ priority, arrival: String(arrival), marker, args: selectors });
  const testOptions = { timeout: 60_000 };
  function invoke(context, options, payloadArgs = command) {
    const child = spawn('/bin/sh', [controller, ...options, ...payloadArgs], {
      ...invocation, signal: context.signal, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const turn = { stdout: '', stderr: '', completion: null, result: null, error: null };
    child.stdout.on('data', chunk => { turn.stdout += chunk; });
    child.stderr.on('data', chunk => { turn.stderr += chunk; });
    child.once('error', error => { turn.error = error; });
    turn.completion = new Promise(resolve => child.once('close', (code, signal) => {
      turn.result = { code, signal };
      resolve(turn.result);
    }));
    context.signal.addEventListener('abort', () => {
      if (!turn.result) context.diagnostic(`Launcher still active with pid ${child.pid}\n${turn.stderr}${turn.stdout}`);
    }, { once: true });
    context.after(async () => {
      if (!turn.result) child.kill('SIGTERM');
      await turn.completion;
    });
    return turn;
  }

  await t.test('a sibling waits with preparation priority and keeps its payload environment isolated', testOptions, async stage => {
    const turn = invoke(stage, [`--repo=${sibling}`, ...remote, '--queue-first', ...explicitEnvironment]);
    let waiting;
    await waitForRuntime(async () => {
      if (turn.result) return true;
      stage.signal.throwIfAborted();
      waiting = (await queue()).queue.waiting;
      return waiting.length > 0;
    }, () => turn.stderr + turn.stdout);
    assert.ifError(turn.error);
    assert.equal(turn.result, null, turn.stderr + turn.stdout);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].queueFirst, true);
    assert.doesNotMatch(turn.stdout, /fixture preparation admitted/);
    stage.diagnostic('The private broker observed one preparation waiter with queue-first');

    await worker.pressure.release();
    stage.diagnostic('The fixture capacity holder retired');
    const terminal = await turn.completion;
    assert.ifError(turn.error);
    assert.deepEqual(terminal, { code: 0, signal: null }, turn.stderr + turn.stdout);
    assert.match(turn.stdout, /fixture preparation admitted/);
    assert.ok(turn.stdout.includes(payloadOutput(null, explicitArrival, 'kept')), turn.stdout);
    const provenance = join(worker.admissionRoot, 'dev-target-command-load-native', 'provenance.jsonl');
    const grants = (await readFile(provenance, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      .filter(row => row.phase === 'admitted' && row.className === 'package-dist');
    assert.equal(grants.length, 1);
    assert.equal(grants[0].enqueuedAt, explicitArrival);
  });
  // The published RED refuses before the waiter, so it leaves the fixture
  // holder for this shared setup to release before the independent controls.
  await worker.pressure.release();

  for (const [name, options, expected] of [
    ['ordinary primary dispatch keeps arrival', [], payloadOutput(null, carriedArrival)],
    ['primary queue-first clears preparation priority before payload', ['--queue-first'], payloadOutput(null, carriedArrival)],
    ['ordinary primary dispatch preserves explicit payload variables', explicitEnvironment, payloadOutput('1', explicitArrival, 'kept')],
  ]) {
    await t.test(name, testOptions, async stage => {
      const turn = invoke(stage, [...remote, ...options]);
      const terminal = await turn.completion;
      assert.ifError(turn.error);
      assert.deepEqual(terminal, { code: 0, signal: null }, turn.stderr + turn.stdout);
      assert.ok(turn.stdout.includes(expected), turn.stdout);
    });
  }

  await t.test('local queue-first refuses', testOptions, async stage => {
    const turn = invoke(stage, ['--local', '--queue-first']);
    const terminal = await turn.completion;
    assert.ifError(turn.error);
    assert.deepEqual(terminal, { code: 64, signal: null }, turn.stderr);
  });
  await t.test('Darwin queue-first refuses before payload dispatch', testOptions, async stage => {
    const readDispatches = () => readFile(fixture.invocation.env.DISPATCHES, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const dispatches = await readDispatches();
    await writeFile(fixture.workers.roomy.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 darwin 28000000\n');
    const turn = invoke(stage, ['--allow-target', '--target=roomy', '--queue-first']);
    const terminal = await turn.completion;
    assert.ifError(turn.error);
    assert.deepEqual(terminal, { code: 1, signal: null }, turn.stderr);
    assert.equal(await readDispatches(), dispatches);
  });
  await t.test('sibling bootstrap alone does not accept queue-first', testOptions, async stage => {
    const turn = invoke(stage, [`--repo=${sibling}`, ...remote, '--queue-first'], ['--', 'true']);
    const terminal = await turn.completion;
    assert.ifError(turn.error);
    assert.deepEqual(terminal, { code: 64, signal: null }, turn.stderr);
  });
});

async function privateValidationFixture(t, { nativeComponent, managedPublication = false, wrappedBrowser = false } = {}) {
  // Withhold the native or browser test grant while the dependency basis is prepared.
  const fixture = await runtimeAdmissionTransportFixture(t, nativeComponent || wrappedBrowser ? { availableKiB: 4 * 1024 * 1024 } : {});
  // This worker runs on the test host. It needs room only for the fixture,
  // without the production mirror's additional free-space reservation.
  for (const target of fixture.config.targets) delete target.hostDiskFloorBytes;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  const controller = await isolatedRoutingController(fixture);
  // This journey executes the real worker custody, which consumes its own
  // stdin frame. The default SSH observer decoder is only for argv observers.
  const ssh = join(fixture.binDir, 'ssh');
  const worker = fixture.workers.starved;
  const loginStorageDir = join(worker.admissionRoot, 'stacks');
  const storageDir = resolveRemoteStackStorageDir(fixture.config.targets.find(target => target.name === 'starved').cliHomeDir);
  const { prepareRevisionInstall, sourceRevisionTreesRoot, revisionInstallDir } = await import('./build/source_revision_install.mjs');
  const treesRoot = sourceRevisionTreesRoot(join(storageDir, 'test-stack'));
  // The predecessor bootstrap resolves its host broker in-process. Use the
  // same isolated worker as the launcher, never the outer test runner's slot.
  await executable(ssh, (await readFile(ssh, 'utf8')).replace(sshScriptFrameDecoder, '')
    .replace('unset NODE_TEST_CONTEXT', `export HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT=${posixQuote(worker.admissionRoot)} HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE=starved
  export HAPPIER_STACK_STORAGE_DIR=${posixQuote(loginStorageDir)}
  unset NODE_TEST_CONTEXT NODE_OPTIONS TMPDIR HAPPIER_REMOTE_EXEC_COMMAND_TEMP`), { rawTransport: true });
  const workerRepo = resolve(worker.launcher, '../../../..');
  const privateRepo = join(dirname(resolve(controller, '../../../..')), 'private-worktree');
  const replica = join(dirname(workerRepo), 'private-worktree');
  const tool = join(workerRepo, 'node_modules', 'shared-tool');
  await mkdir(tool);
  await writeFile(join(tool, 'index.js'), 'module.exports = 42;\n');
  await mkdir(join(workerRepo, 'apps/example'));
  await writeFile(join(workerRepo, 'apps/example/package.json'), JSON.stringify({ name: '@happier-dev/example', main: 'index.cjs' }));
  await writeFile(join(workerRepo, 'apps/example/index.cjs'), 'module.exports = "worker";\n');
  if (nativeComponent) {
    const { setupTarget } = await installCliNativeCustodySourceFixture(workerRepo);
    // Both the native check and a stale rebuild need the temporary dependency view.
    await writeFile(setupTarget, "import 'shared-tool';\n", { flag: 'a' });
    await writeFile(join(workerRepo, 'apps/cli/vitest.config.ts'), `
      import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';
      export default { plugins: [createWorkspacePackageSourcesPlugin()] };
    `);
    await mkdir(join(workerRepo, 'apps/cli/native/processcustody'), { recursive: true });
    await writeFile(join(workerRepo, 'apps/cli/native/processcustody/main.go'), 'prepared-native\n');
    await writeFile(join(workerRepo, 'apps/cli/src/event.composed.test.ts'), '');
    if (nativeComponent === 'packages/tests') {
      const tests = join(workerRepo, nativeComponent);
      await mkdir(join(tests, 'suites/core-e2e/native'), { recursive: true });
      await writeFile(join(tests, 'package.json'), '{"name":"@happier-dev/tests","private":true}');
      await writeFile(join(tests, 'vitest.core.slow.config.ts'), `
        import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';
        export default { plugins: [createWorkspacePackageSourcesPlugin()] };
      `);
      await writeFile(join(tests, 'suites/core-e2e/native/event.composed.slow.e2e.test.ts'), '');
    }
    const server = join(workerRepo, 'apps/server');
    await mkdir(join(server, 'scripts'), { recursive: true });
    await cp(join(repoRoot, 'apps/server/scripts/prismaInstallLayout.mjs'), join(server, 'scripts/prismaInstallLayout.mjs'));
    await writeFile(join(server, 'package.json'), '{"name":"@happier-dev/server","scripts":{"generate:providers":"node generate.cjs"}}');
    await mkdir(join(workerRepo, 'node_modules/@prisma/client'), { recursive: true });
    await writeFile(join(workerRepo, 'node_modules/@prisma/client/package.json'), '{"name":"@prisma/client"}');
  }
  if (wrappedBrowser) {
    const tests = join(workerRepo, 'packages/tests');
    await mkdir(join(tests, 'scripts'), { recursive: true });
    await writeFile(join(tests, 'package.json'), JSON.stringify({
      name: '@happier-dev/tests', private: true,
      scripts: { 'test:ui:e2e': 'node scripts/run-playwright-with-heartbeat.mjs --config=playwright.ui.config.mjs' },
    }));
    // The browser process boundary observes the live grant, lock, and tools
    // without starting a browser or touching the retained application's state.
    const sourceFile = path => pathToFileURL(join(repoRoot, 'apps/stack/scripts/utils/proc', path)).href;
    await writeFile(join(tests, 'scripts/run-playwright-with-heartbeat.mjs'), `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { requestAdmissionSample } from ${JSON.stringify(pathToFileURL(worker.admissionClientPath).href)};
import { inheritedDependencyWriter } from ${JSON.stringify(sourceFile('dependency_consumption.mjs'))};
import { resolveDependencyRefreshLockPath } from ${JSON.stringify(sourceFile('dependency_refresh.mjs'))};
const repo = resolve(import.meta.dirname, '../../..');
const require = createRequire(import.meta.url);
assert.equal((await requestAdmissionSample(${JSON.stringify(worker.admissionRoot)})).activeCount, 1);
assert.ok(inheritedDependencyWriter(resolveDependencyRefreshLockPath(repo), process.env));
assert.equal(require('shared-tool'), 42);
assert.equal(require('@happier-dev/example'), 'private');
${nativeComponent ? `assert.equal(readFileSync(resolve(repo, 'apps/server/generated/default-client/index.js'), 'utf8'), 'prepared-client');` : ''}
assert.deepEqual(process.argv.slice(2), ['--config=playwright.ui.config.mjs', 'selected-browser.spec.ts']);
console.log('wrapped-playwright-with-private-dependencies');
`);
  }
  const { installIdentity } = await inspectDependencyRefresh({ installDir: workerRepo, env: fixture.invocation.env });
  await publishDependencyRefreshMarker({ installDir: workerRepo, identity: installIdentity });
  await cp(workerRepo, privateRepo, { recursive: true, filter: path => !path.split(sep).includes('node_modules') });
  await writeFile(join(privateRepo, 'apps/example/index.cjs'), 'module.exports = "private";\n');
  const reader = `import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { lstatSync, realpathSync, statSync, utimesSync } from 'node:fs';
const require = createRequire(process.cwd() + '/package.json');
${managedPublication
  ? `assert.equal(process.env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR, ${JSON.stringify(revisionInstallDir(treesRoot, installIdentity))});`
  : ''}
assert.equal(require('shared-tool'), 42);
assert.equal(require('@happier-dev/example'), 'private');
assert.equal(lstatSync('node_modules').isSymbolicLink(), false);
assert.equal(statSync(require.resolve('shared-tool')).ino, statSync(${JSON.stringify(join(tool, 'index.js'))}).ino);
assert.equal(realpathSync('node_modules/@happier-dev/example'), ${JSON.stringify(join(replica, 'apps/example'))});
console.log('private-source-with-shared-dependencies');
utimesSync('.happier/command-replica.json', new Date(0), new Date(0));
process.exitCode = Number(process.env.READER_EXIT || 0);
`;
  await writeFile(join(privateRepo, 'reader.test.mjs'), `// @happier-test-preparation source\n${reader}`);
  await writeFile(join(privateRepo, 'runtime.test.mjs'), reader);
  await writeFile(join(privateRepo, 'reader.mjs'), reader);
  await executable(join(fixture.binDir, 'pnpm'), `#!/bin/sh
if [ "$1" = exec ]; then shift; exec "$@"; fi
if [ "$1" = --version ]; then node -p "require('./package.json').packageManager.split('@')[1].split('+')[0]"; exit; fi
case "$*" in
  "--filter @happier-dev/tests run test:ui:e2e selected-browser.spec.ts") cd packages/tests || exit ;;
esac
case "$*" in
  "--filter @happier-dev/tests run test:ui:e2e selected-browser.spec.ts"|"run test:ui:e2e selected-browser.spec.ts")
    exec node scripts/run-playwright-with-heartbeat.mjs --config=playwright.ui.config.mjs selected-browser.spec.ts ;;
esac
if [ "$*" != "--filter @happier-dev/server run --silent generate:providers" ]; then exit 97; fi
mkdir -p apps/server/generated/default-client
cp apps/server/schema apps/server/generated/default-client/index.js
`);
  if (nativeComponent) await writeFile(join(privateRepo, 'apps/server/schema'), 'prepared-client');
  // The native compiler is an external executable boundary. Its fixture
  // observes the tools and workspace links that a routed typecheck receives.
  await executable(join(fixture.binDir, 'tsrs'), `#!${process.execPath}\n${reader}`);
  await cp(privateRepo, replica, { recursive: true });
  await prepareRevisionInstall({ repoDir: workerRepo, baseDir: replica,
    treesRoot,
    workspaceDirs: ['apps/example', 'apps/stack', 'apps/cli'], env: fixture.invocation.env, snapshotOnly: true });
  // Forward the worker entry identity just like the native fixture's other
  // preparation owners. Transport and external executables are fixture boundaries.
  const view = join(repoRoot, 'apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs');
  await writeFile(join(workerRepo, 'apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs'),
    `if (process.argv[1] === ${JSON.stringify(join(workerRepo, 'apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs'))}) process.argv[1] = ${JSON.stringify(view)};
export const { withRemoteValidationDependencies } = await import(${JSON.stringify(pathToFileURL(view).href)});\n`);
  const prepared = await prepareCommandRepository({ configPath: fixture.configPath, repoRoot: privateRepo,
    executorRepoRoot: resolve(controller, '../../../..'), synchronize: false, env: fixture.invocation.env });
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: dirname(prepared.path), sourceDir: privateRepo,
    env: fixture.invocation.env });
  await mkdir(dirname(runtime.projectFile), { recursive: true });
  await writeFile(runtime.projectFile, renderMutagenProject({ sourceDir: privateRepo, targets: prepared.config.targets,
    config: prepared.config, ownerId: 'dev-target-sync-service' }));
  await writeFile(runtime.syncServiceStateFile, JSON.stringify({ version: 1, state: 'ready', targets: {
    starved: { state: 'ready' }, roomy: { state: 'ready' },
  } }));
  const runQueued = async (args, whileQueued) => {
    const child = spawn('/bin/sh', [controller, `--repo=${privateRepo}`, '--allow-target', '--target=starved', ...args],
      { ...fixture.invocation, cwd: privateRepo });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const exited = new Promise(resolve => child.once('close', resolve));
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exited; });
    try {
      await waitForRuntime(async () => {
        assert.equal(child.exitCode, null, output);
        return (await worker.brokerStatus()).waitingCount === 1;
      }, () => output);
      // Waiting for compute must leave the replica available to its next preparation.
      await withDependencyRefreshLock({ installDir: replica, wait: false }, async () => {
        await assert.rejects(lstat(join(replica, 'node_modules')), { code: 'ENOENT' });
        await whileQueued();
      });
    } finally {
      await worker.pressure.release();
    }
    assert.equal(await exited, 0, output);
    await assert.rejects(lstat(join(replica, 'node_modules')), { code: 'ENOENT' });
    return output;
  };
  return { fixture, controller, privateRepo, replica, workerRepo, installIdentity, runQueued };
}

test('a queued private replica borrows its managed target publication', { skip: process.platform !== 'linux' }, async t => {
  const { workerRepo, runQueued } = await privateValidationFixture(t, { managedPublication: true });
  const output = await runQueued(['--', 'node', '--test', 'reader.test.mjs'], () =>
    publishDependencyRefreshMarker({ installDir: workerRepo, identity: 'another-install' }));
  assert.match(output, /private-source-with-shared-dependencies/);
});

for (const relativeCwd of ['.', 'packages/tests']) test(
  `queued private Playwright shell wrapper from ${relativeCwd} releases dependency custody`, {
  skip: process.platform !== 'linux',
}, async t => {
  const atRoot = relativeCwd === '.';
  const { fixture, runQueued } = await privateValidationFixture(t, { wrappedBrowser: true, nativeComponent: atRoot ? undefined : 'packages/tests' });
  const command = atRoot
    ? ['./apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=playwright-ui', '--',
      'bash', '-c', 'pnpm --filter @happier-dev/tests run test:ui:e2e selected-browser.spec.ts']
    : ['bash', '-c', 'pnpm run test:ui:e2e selected-browser.spec.ts'];
  const output = await runQueued([`--cwd=${relativeCwd}`, '--', ...command], async () => {});
  assert.match(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), /--class=playwright-ui/);
  assert.equal(output.match(/wrapped-playwright-with-private-dependencies/g)?.length, 1);
});

for (const component of ['apps/cli', 'packages/tests']) test(
  `queued private ${component} validation releases the replica and prepares native sources under its grant`, {
  skip: process.platform !== 'linux',
}, async t => {
  const { fixture, replica, runQueued } = await privateValidationFixture(t, { nativeComponent: component });
  const source = join(replica, 'apps/cli/native/processcustody/main.go');
  const binary = join(replica, 'apps/cli/tools/unpacked/happier-process-custody');
  const nativeSlot = join(replica, '.project/native-validation-slot');
  for (const [name, content] of Object.entries(rustToolchainFakeBins())) await executable(join(fixture.binDir, name), content);
  await executable(join(fixture.binDir, 'go'), `#!/bin/sh
if [ "$1" = env ]; then
  printf '%s\\n' '{"GOVERSION":"fixture-go","GOFLAGS":"","GOEXPERIMENT":"","GOAMD64":"v1","GOARM":"","GOARM64":""}'
  exit 0
fi
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-o' ]; then shift; output=$1; fi
  shift
done
cat '${source}' > "$output"
printf '%s' "$HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT" > '${nativeSlot}'
`);
  await executable(join(fixture.binDir, 'vitest'), `#!${process.execPath}
const assert = require('node:assert/strict');
const fromWorkspace = require('node:module').createRequire(process.cwd() + '/package.json');
assert.equal(fromWorkspace('shared-tool'), 42);
assert.equal(fromWorkspace('@happier-dev/example'), 'private');
assert.equal(require('node:fs').readFileSync(${JSON.stringify(join(replica, 'apps/server/generated/default-client/index.js'))}, 'utf8'), 'current-client');
assert.equal(require('node:fs').readFileSync(${JSON.stringify(nativeSlot)}, 'utf8'), process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT);
console.log(require('node:fs').readFileSync(${JSON.stringify(binary)}, 'utf8'));
`);
  const selection = component === 'apps/cli'
    ? ['vitest.config.ts', 'src/event.composed.test.ts']
    : ['vitest.core.slow.config.ts', 'suites/core-e2e/native'];
  const output = await runQueued([`--cwd=${component}`, '--', 'pnpm', 'exec', 'vitest', 'run', '--config', ...selection], async () => {
    await assert.rejects(readFile(binary, 'utf8'), { code: 'ENOENT' });
    await assert.rejects(readFile(join(replica, 'apps/server/generated/default-client/index.js'), 'utf8'), { code: 'ENOENT' });
    await writeFile(source, 'current-native\n');
    await writeFile(join(replica, 'apps/server/schema'), 'current-client');
  });
  assert.match(output, /current-native/);
});

for (const legacy of ['dependency view', 'admission client']) test(
  `warm private validation refuses a retained worker ${legacy} before admitted setup or payload`, {
  skip: process.platform !== 'linux',
}, async t => {
  const { fixture, controller, privateRepo, replica, workerRepo } = await privateValidationFixture(t, { nativeComponent: 'apps/cli' });
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  const oldLaunch = join(fixture.root, 'legacy-validation-launch');
  const payload = join(fixture.root, 'unprepared-validation-payload');
  await executable(join(fixture.binDir, 'vitest'), `#!/bin/sh\nprintf ran > ${posixQuote(payload)}\n`);
  // These worker process fixtures preserve the previous accepted entry shapes.
  // A legacy accepted operation writes a marker before it could acquire custody.
  const observeOldLaunch = `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(oldLaunch)}, 'legacy operation accepted');`;
  if (legacy === 'dependency view') {
    await writeFile(join(workerRepo, 'apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs'), `
const rest = process.argv.slice(5);
if (rest[0] === '--before-admission') rest.splice(0, rest.indexOf('--'));
if (rest[0] !== '--' || !rest[1]) throw new Error('Expected worker validation dependency view <replica> <worker> -- <command> [args...]');
${observeOldLaunch}
`);
  } else {
    await cp(worker.admissionClientPath, join(dirname(worker.admissionClientPath), 'fixture-current-admission-client.mjs'));
    await writeFile(worker.admissionClientPath, `
import { writeFileSync } from 'node:fs';
import { runAdmissionClient } from './fixture-current-admission-client.mjs';
export { requestAdmissionSample } from './fixture-current-admission-client.mjs';
const argv = process.argv.slice(2);
if (argv[0]?.startsWith('--run')) {
  const delimiter = argv.indexOf('--');
  const options = argv.slice(0, delimiter);
  if (!options.includes('--run') || delimiter < 0 || !argv[delimiter + 1]) {
    console.error('[preferred-execution] admission client unavailable (Error)');
    process.exitCode = 1;
  } else {
    writeFileSync(${JSON.stringify(oldLaunch)}, 'legacy operation accepted');
  }
} else if (argv.length) await runAdmissionClient(argv);
`);
  }
  const result = spawnSync('/bin/sh', [controller, `--repo=${privateRepo}`, '--allow-target', '--target=starved',
    '--cwd=apps/cli', '--', 'pnpm', 'exec', 'vitest', 'run', '--config', 'vitest.config.ts', 'src/event.composed.test.ts'],
  { ...fixture.invocation, cwd: privateRepo, encoding: 'utf8' });
  assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const legacyDiagnostic = legacy === 'dependency view' ? /Expected worker validation dependency view/ : /admission client unavailable/;
  assert.match(result.stderr, legacyDiagnostic);
  await assert.rejects(lstat(oldLaunch), { code: 'ENOENT' });
  await assert.rejects(lstat(payload), { code: 'ENOENT' });
  await assert.rejects(lstat(join(replica, 'node_modules')), { code: 'ENOENT' });
  await withDependencyRefreshLock({ installDir: replica, wait: false }, async () => {});
  const { activeCount, waitingCount } = await worker.brokerStatus();
  assert.deepEqual({ activeCount, waitingCount }, { activeCount: 0, waitingCount: 0 });
});

test('private worktree payloads reuse worker dependencies and resolve their own workspace sources', {
  skip: process.platform !== 'linux',
}, async t => {
  const { fixture, controller, privateRepo, replica, workerRepo, installIdentity, runQueued } = await privateValidationFixture(t);
  // The moving worker publication must not replace the prepared selection.
  const output = await runQueued(['--', 'node', '--test', 'reader.test.mjs'], () =>
    publishDependencyRefreshMarker({ installDir: workerRepo, identity: 'another-install' }));
  await publishDependencyRefreshMarker({ installDir: workerRepo, identity: installIdentity });
  assert.match(output, /private-source-with-shared-dependencies/);
  for (const command of [['pnpm', 'exec', 'node', 'reader.mjs'], ['node', '--test', 'runtime.test.mjs'],
    ['node', '--test', 'reader.test.mjs'], ['tsrs', '--noEmit', '--allowJs', 'reader.mjs']]) for (const exit of [0, 7]) {
    const result = spawnSync('/bin/sh', [controller, `--repo=${privateRepo}`, '--allow-target', '--target=starved', `--env=READER_EXIT=${exit}`, '--', ...command], {
      ...fixture.invocation, cwd: privateRepo,
    });
    if (exit === 0) assert.equal(result.status, 0, result.stderr + result.stdout);
    else assert.equal(result.status, command[0] === 'node' ? 1 : exit, result.stderr + result.stdout);
    assert.match(result.stdout, /private-source-with-shared-dependencies/);
    assert.ok((await lstat(join(replica, '.happier/command-replica.json'))).mtimeMs > 0, 'successful and failed readers record their last completed use');
    await assert.rejects(lstat(join(replica, 'node_modules')), { code: 'ENOENT' });
  }
  assert.equal(await readFile(join(workerRepo, 'apps/example/index.cjs'), 'utf8'), 'module.exports = "worker";\n');

  // An older Yarn checkout owns its installation. Its process imports must
  // work before the worker has created the first workspace link.
  for (const root of [privateRepo, replica]) {
    await writeFile(join(root, 'package.json'), JSON.stringify({ packageManager: 'yarn@1.22.22', workspaces: ['apps/*'] }));
    await writeFile(join(root, 'yarn.lock'), '');
    await writeFile(join(root, 'packages/cli-common/package.json'), JSON.stringify({
      name: '@happier-dev/cli-common', exports: { './processInstance': './processInstance.mjs' },
    }));
    await writeFile(join(root, 'packages/cli-common/processInstance.mjs'), 'export const instance = "legacy";');
    await writeFile(join(root, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs'), `
      import { writeFileSync } from 'node:fs';
      import { instance } from '@happier-dev/cli-common/processInstance';
      writeFileSync('prepared', instance);
    `);
  }
  const legacy = spawnSync('/bin/sh', [controller, `--repo=${privateRepo}`, '--allow-target', '--target=starved',
    '--', 'node', '-e', 'console.log(require("node:fs").readFileSync("prepared", "utf8"))'],
  { ...fixture.invocation, cwd: privateRepo });
  assert.equal(legacy.status, 0, legacy.stderr + legacy.stdout);
  assert.match(legacy.stdout, /legacy/);
  await assert.rejects(access(join(privateRepo, 'prepared')), { code: 'ENOENT' });
});

test('native remote dispatch carries its completed duration history into broker overruns', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  await waitForRuntime(async () => (await worker.brokerStatus()).activeCount === 0, () => 'fixture pressure slot was not released');
  const observations = join(resolve(worker.launcher, '../../../..'), 'duration-observations.jsonl');
  const payload = `import { appendFileSync } from 'node:fs';
import { requestAdmissionSample } from ${JSON.stringify(pathToFileURL(worker.admissionClientPath).href)};
// The run's duration reaches the broker, not the payload (P03-BROKER-W2): wait out its overrun deadline.
const { nextOverrunAt } = await requestAdmissionSample(${JSON.stringify(worker.admissionRoot)});
if (nextOverrunAt) await new Promise(resolve => setTimeout(resolve, Math.max(0, nextOverrunAt - Date.now()) + 1));
appendFileSync(${JSON.stringify(observations)}, JSON.stringify(await requestAdmissionSample(${JSON.stringify(worker.admissionRoot)})) + '\\n');
`;
  for (const checkout of [fixture.invocation.cwd, resolve(worker.launcher, '../../../..')]) {
    await writeFile(join(checkout, 'duration.test.mjs'), payload);
  }
  const invoke = () => spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved', '--', 'node', '--test', 'duration.test.mjs'], fixture.invocation);
  const withoutHistory = invoke();
  assert.equal(withoutHistory.status, 0, withoutHistory.stderr);
  const initial = JSON.parse((await readFile(observations, 'utf8')).trim());
  assert.equal(initial.activeCount, 1);
  assert.deepEqual(initial.overruns, []);
  assert.equal(initial.durationHistoryUnavailableCount, 1);
  const history = (await readFile(join(fixture.stackDir, 'dev-target-command-load-native/provenance.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line));
  const completed = history.find(record => record.phase === 'completed' && record.exitCode === 0);
  assert.ok(completed?.durationMs > 0, 'the first real launch must produce duration history');
  const withHistory = invoke();
  assert.equal(withHistory.status, 0, withHistory.stderr);
  const rows = (await readFile(observations, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].activeCount, 1);
  assert.equal(rows[1].overruns.length, 1, 'the next real launch must retain recorded history through worker admission');
  assert.equal(rows[1].overruns[0].durationClass, completed.commandClass);
  assert.ok(completed.runMs > 0 && completed.runMs <= completed.durationMs, 'the worker reports admitted run time within dispatch wall time');
  assert.equal(rows[1].overruns[0].p99DurationMs, completed.runMs, 'p99 uses admitted run time, not queue-inclusive wall time');
  assert.equal(rows[1].durationHistoryUnavailableCount, 0);
  assert.doesNotMatch(withoutHistory.stderr + withHistory.stderr, /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/);
  await waitForRuntime(async () => (await worker.brokerStatus()).activeCount === 0, () => 'completed diagnostic payload retained its slot');
});

test('AUTO publication during preparation waits on its selected worker instead of preparing the pool', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const publications = new Map();
  const releases = [];
  const connections = new Set();
  let server, child, exited;
  // Release publications and the dispatched child before fixture roots retire.
  t.after(async () => {
    for (const release of releases) release();
    if (child?.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    await Promise.all(publications.values());
    for (const socket of connections) socket.destroy();
    if (server) await new Promise(done => server.close(done));
  });
  const fixture = await runtimeAdmissionTransportFixture(t);
  const controller = await isolatedRoutingController(fixture);
  fixture.invocation.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS = '0';
  for (const [name, worker] of Object.entries(fixture.workers)) {
    await worker.pressure.release();
    await writeFile(worker.sample, `8 ${name === 'starved' ? '0.1' : '12'} 0.9 22000000 20 0 28311552 28311552 0 0 0 0 0 0 0 linux 28311552\n`);
  }
  const sockets = await createTempFixture(t, { parentDir: '/tmp', prefix: 'hp-' });
  const address = sockets.path('prepared.sock');
  server = createServer(socket => {
    connections.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => connections.delete(socket));
    socket.once('data', data => {
      const name = data.toString();
      if (publications.has(name)) { socket.end(); return; }
      const checkout = resolve(fixture.workers[name].launcher, '../../../..');
      const publication = withDependencyRefresh({ installDir: checkout, force: true,
        componentDir: join(checkout, 'apps/stack'),
        env: { ...fixture.invocation.env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '' },
      }, async ({ env }) => {
        // The real publication owner retains mutation custody while the
        // external, dependency-free installer is held at its completion edge.
        const installed = spawnSync(join(checkout, '.fixture-pnpm/bin/pnpm'), ['install', '--frozen-lockfile'],
          { cwd: checkout, env, encoding: 'utf8' });
        assert.equal(installed.status, 0, installed.stderr);
        await new Promise(release => { releases.push(release); socket.end(); });
      });
      publications.set(name, publication);
    });
  });
  await new Promise(resolveListen => server.listen(address, resolveListen));
  for (const [name, worker] of Object.entries(fixture.workers)) {
    const checkout = resolve(worker.launcher, '../../../..');
    await writeFile(join(checkout, 'focused.test.mjs'),
      `import test from 'node:test'; test('selected payload', () => console.log('publication-payload:${name}'));\n`);
    // Interpose at the bootstrap process boundary before its real readiness
    // check. Dependency readiness belongs there, not to native admission.
    const bootstrap = join(checkout, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs');
    const original = await readFile(bootstrap, 'utf8');
    await writeFile(bootstrap, `import { createConnection } from 'node:net';
await new Promise((done, reject) => {
  const socket = createConnection(${JSON.stringify(address)});
  socket.once('connect', () => socket.write(${JSON.stringify(name)}));
  socket.once('error', reject); socket.once('end', done); socket.resume();
});
${original}
`);
  }
  child = spawn('/bin/sh', [controller, '--', 'node', '--test', 'focused.test.mjs'],
    { ...fixture.invocation, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => { stdout += value; });
  child.stderr.on('data', value => { stderr += value; });
  exited = new Promise((done, reject) => { child.once('error', reject); child.once('close', done); });
  await waitForRuntime(() => stderr.includes('waiting for dependency refresh lock') || releases.length === 2, () => stderr);
  for (const release of releases) release();
  assert.equal(await exited, 0, stderr);
  await Promise.all(publications.values());
  const attempts = (await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n');
  t.diagnostic(JSON.stringify({ attempts, publications: publications.size,
    waits: (stderr.match(/waiting for dependency refresh lock/g) ?? []).length }));
  assert.deepEqual(attempts, ['starved'], 'one selected preparation joins its writer without preparing a peer');
  assert.equal(publications.size, 1);
  assert.match(stderr, /waiting for dependency refresh lock/);
  assert.equal((stdout.match(/publication-payload:starved/g) ?? []).length, 1);
  assert.doesNotMatch(stdout, /publication-payload:roomy/);
});

test('queued local heavyweight work performs zero CPU capacity probes before admission', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  const worker = fixture.workers.starved;
  const cpuProbes = join(fixture.root, 'cpu-probes');
  await executable(join(fixture.binDir, 'getconf'), '#!/bin/sh\nprintf "probe\\n" >> "$CPU_PROBES"\nprintf "8\\n"\n');
  const child = spawn('/bin/sh', [worker.launcher, '--local', '--', 'vitest', 'run', 'fixture.test.ts'], {
    cwd: resolve(worker.launcher, '../../../..'),
    env: { ...fixture.invocation.env, RUNTIME_WORKER_SAMPLE: worker.sample,
      HAPPIER_DEV_TARGET_EXECUTION: '1', CPU_PROBES: cpuProbes },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });
  const done = new Promise(resolve => child.once('close', resolve));
  await waitForRuntime(async () => (await worker.brokerStatus()).waitingCount === 1, () => 'local payload did not join admission');
  const probes = await readFile(cpuProbes, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  assert.equal(probes, '', 'the broker owns fixed CPU capacity; a queued wrapper must not discover or divide it');
  child.kill('SIGTERM');
  await done;
});

test('Linux local and remote worker allowances use admitted CPU demand and preserve explicit tool budgets', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  // Retain one admitted owner while leaving capacity for the payload's own slot.
  const fixture = await runtimeAdmissionTransportFixture(t, { availableKiB: 2 * resolveHeavyweightMemoryFloorKiB('validation') });
  const worker = fixture.workers.starved;
  const held = await worker.brokerStatus();
  assert.deepEqual([held.totalCpuCores, held.reservedCpuCores, held.unreservedCpuCores], [8, 1, 7]);
  const focused = args => ['apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=focused-validation', '--machine=fixture', '--', ...args];
  await executable(join(fixture.binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(fixture.binDir, 'sysctl'), '#!/bin/sh\nprintf "{ 999 999 999 }\\n"\n');
  await executable(join(fixture.binDir, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(fixture.binDir, 'vitest'), '#!/bin/sh\nprintf "workers:%s go:%s\\n" "${HAPPIER_VITEST_GOVERNOR_MAX_WORKERS-unset}" "${GOMAXPROCS-unset}"\nprintf "args:%s\\n" "$*"\n');
  await executable(join(fixture.binDir, 'rg'), '#!/bin/sh\nprintf "args:%s\\n" "$*"\n');
  const local = (args, extra = {}) => spawnSync('/bin/sh', [worker.launcher, '--local', '--', ...args], {
    ...fixture.invocation,
    cwd: resolve(worker.launcher, '../../../..'),
    env: { ...fixture.invocation.env, RUNTIME_WORKER_SAMPLE: worker.sample, HAPPIER_DEV_TARGET_EXECUTION: '1', ...extra },
  });
  const remote = (args, extra = {}) => spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', ...args], {
    ...fixture.invocation, env: { ...fixture.invocation.env, ...extra },
  });
  // One held slot leaves seven declared cores. An explicit worker request
  // reserves that demand once and supplies the default payload governor.
  for (const invoke of [local, remote]) {
    const vitest = invoke(focused(['vitest', 'run', 'fixture.test.ts']), { GOMAXPROCS: '7' });
    assert.equal(vitest.status, 0, vitest.stderr);
    assert.match(vitest.stdout, /workers:7 go:7/);
    const explicit = invoke(focused(['vitest', 'run', 'fixture.test.ts', '--maxWorkers=6']));
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.match(explicit.stdout, /workers:6 go:6/);
    assert.match(explicit.stdout, /args:run fixture.test.ts --maxWorkers=6/);
    const explicitEnv = invoke(focused(['vitest', 'run', 'fixture.test.ts']), { VITEST_MAX_WORKERS: '3' });
    assert.equal(explicitEnv.status, 0, explicitEnv.stderr);
    assert.match(explicitEnv.stdout, /workers:3 go:3/);
    // Source searches run on the authoritative checkout only; a pinned
    // worker refuses them instead of flushing its replica.
    if (invoke === remote) {
      const refused = invoke(['rg', 'needle', 'sources']);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /source searches must execute on the authoritative primary checkout/);
      continue;
    }
    // Cold, warm and explicit search all reach the same real worker adapter.
    for (const args of [['rg', 'needle', 'sources'], ['rg', 'needle', 'sources'], ['rg', '--threads=3', 'needle']]) {
      const search = invoke(args);
      assert.equal(search.status, 0, search.stderr);
      assert.match(search.stdout, args.includes('--threads=3') ? /args:--threads=3 needle/ : /args:--threads=4 needle sources/);
      if (args.includes('--threads=3')) assert.doesNotMatch(search.stdout, /--threads=4/);
    }
  }
});

for (const { cancel, typecheck } of [{ cancel: false }, { cancel: true }, { cancel: false, typecheck: true }]) {
  test(`AUTO busy-pool ${typecheck ? 'public typecheck' : 'sweep'} retains one native waiter and ${cancel ? 'cancellation removes only that waiter' : 'runs the payload once after capacity recovers'}`, { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
    const fixture = await runtimeAdmissionTransportFixture(t);
    delete fixture.invocation.env.NODE_TEST_CONTEXT;
    const belowFloorKiB = resolveHeavyweightMemoryFloorKiB(typecheck ? 'compilation-ui' : 'validation') - 1;
    for (const worker of Object.values(fixture.workers)) {
      await worker.setMemoryObservation({ availableMemoryKiB: belowFloorKiB, totalMemoryKiB: 28311552 });
      await writeFile(worker.sample, `8 0.1 ${belowFloorKiB / 28311552} 22000000 20 0 ${belowFloorKiB} 28311552 0 0 0 0 0 0 0 linux\n`);
    }
    // Equal memory pressure, distinct load: use the existing selection order.
    await writeFile(fixture.workers.roomy.sample, `8 12 ${belowFloorKiB / 28311552} 22000000 20 0 ${belowFloorKiB} 28311552 0 0 0 0 0 0 0 linux\n`);
    for (const target of fixture.config.targets) {
      await writeFile(join(target.repoDir, 'focused.test.mjs'), 'import test from "node:test"; import { appendFileSync } from "node:fs"; test("admitted payload", () => appendFileSync("payload-runs", "once\\n"));\n');
    }
    if (typecheck) {
      // The package-manager process is the boundary. Run the real public
      // compiler runner, selector and nested admission against the worker's
      // real broker; a small invalid project supplies an actual verdict.
      for (const target of fixture.config.targets) {
        const ui = join(target.repoDir, 'apps/ui');
        await mkdir(ui, { recursive: true });
        await writeFile(join(ui, 'tsconfig.busy.json'), JSON.stringify({
          compilerOptions: { noEmit: true, strict: true, types: [] }, files: ['busy.ts'],
        }));
        await writeFile(join(ui, 'busy.ts'), 'const invalid: number = "invalid";\n');
        await writeFile(join(ui, 'typecheck.mjs'), `
import { installWorkspaceAdmissionProcessAdapter } from ${JSON.stringify(new URL('./testkit/core/native_admission_fixture.mjs', import.meta.url).href)};
installWorkspaceAdmissionProcessAdapter({ launcher: ${JSON.stringify(fixture.workers[target.name].launcher)} });
process.argv = [process.execPath, ${JSON.stringify(join(repoRoot, 'scripts/workspaces/runTypeScriptCli.mjs'))}, '--noEmit', '-p', 'tsconfig.busy.json'];
await import(${JSON.stringify(pathToFileURL(join(repoRoot, 'scripts/workspaces/runTypeScriptCli.mjs')).href)});
`);
      }
      await executable(join(fixture.binDir, 'pnpm'), `#!/bin/sh
case "$*" in
  *typecheck:*) exec ${JSON.stringify(process.execPath)} "$PWD/typecheck.mjs" ;;
  *typecheck*) exec /bin/sh ../stack/bin/hstack-exec --script=typecheck:local ;;
  *) printf '12.14.0\\n' ;;
esac
`);
    }
    const command = typecheck ? ['pnpm', 'run', 'typecheck'] : ['node', '--test', 'focused.test.mjs'];
    const child = spawn('/bin/sh', [launcher, ...(typecheck ? ['--cwd=apps/ui'] : []), '--', ...command], fixture.invocation);
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exited; });
    const waitingWorker = fixture.workers.starved;
    await waitForRuntime(async () => (await waitingWorker.brokerStatus()).waitingCount === 1,
      () => `full busy sweep never retained its native queue position:\n${stderr}`);
    const queued = await waitingWorker.brokerStatus();
    // Read only owned fixture descendants: no process arguments or environment.
    const residents = [];
    async function observeQueuedTree(pid) {
      const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
      const name = /^Name:\s+(.*)$/m.exec(status)?.[1];
      if (name === 'node' || name === 'MainThread') residents.push({ pid: Number(pid),
        rssKiB: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) });
      const tasks = await readdir(`/proc/${pid}/task`).catch(() => []);
      const children = new Set();
      for (const task of tasks) {
        const values = await readFile(`/proc/${pid}/task/${task}/children`, 'utf8').catch(() => '');
        for (const value of values.trim().split(/\s+/).filter(Boolean)) children.add(value);
      }
      for (const childPid of children) await observeQueuedTree(childPid);
    }
    await observeQueuedTree(child.pid);
    t.diagnostic('queued-worker-node-residents=' + JSON.stringify(residents));

    const costs = async () => {
      const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
      return {
        dispatches: (await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'),
        selections: (stderr.match(/\[preferred-execution\] selected /g) ?? []).length,
        sync: trace.split('\n').filter(line => line.startsWith('mutagen:')).length,
        bootstrap: trace.split('\n').filter(line => line.startsWith('ssh:') && line.includes('remote_dependency_bootstrap.mjs')).length,
      };
    };
    await waitForRuntime(() => stderr.includes('waiting for admission'), () => stderr);
    const initialCosts = await costs();
    assert.deepEqual(initialCosts.dispatches, ['starved'], 'zero re-placements when the selected host total capacity fits the floor');
    assert.doesNotMatch(stderr, /HSTACK_ADMISSION_BUSY:/, 'temporary memory shortage retains the original admission request');
    assert.equal((stderr.match(/waiting for admission/g) ?? []).length, 1,
      'the retained queue must be visible exactly once before any verdict');
    assert.doesNotMatch(stderr, /admitted on /, 'waiting is not admission');
    assert.equal(payloadOutput(stdout), '');
    // Let a real pressure retry elapse. Waiting must not re-sync or bootstrap.
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.deepEqual(await costs(), initialCosts, 'routing, sync and bootstrap work grew while queued');
    const idle = await waitingWorker.brokerStatus();
    // The broker's existing catch-up clock observes external RAM recovery.
    // Those observations must preserve demand without repeating placement.
    for (const key of ['activeCount', 'waitingCount', 'queuedMemoryKiB', 'queuedCpuCores', 'reservedMemoryKiB', 'reservedCpuCores']) {
      assert.equal(idle[key], queued[key], `idle demand retains ${key} across physical memory observations`);
    }
    if (cancel) {
      const neighbor = spawn('/bin/sh', [waitingWorker.launcher, '--heavyweight-admission', '--class=runtime-build',
        '--machine=worker', '--', '/usr/bin/true'], { ...fixture.invocation, stdio: 'ignore' });
      const neighborExit = new Promise(resolve => neighbor.once('close', resolve));
      t.after(async () => { if (neighbor.exitCode === null && neighbor.signalCode === null) neighbor.kill('SIGTERM'); await neighborExit; });
      await waitForRuntime(async () => (await waitingWorker.brokerStatus()).waitingCount === 2, () => 'unrelated socket waiter did not join');
      child.kill('SIGTERM');
      assert.deepEqual(await exited, { code: 130, signal: null }, stderr);
      await waitForRuntime(async () => (await waitingWorker.brokerStatus()).waitingCount === 1, () => 'cancelled native waiter remained');
      assert.equal(neighbor.exitCode, null, 'cancelling one caller preserves the unrelated socket waiter');
      await assert.rejects(access(join(fixture.config.targets[0].repoDir, 'payload-runs')), { code: 'ENOENT' });
    } else {
      await waitingWorker.pressure.release(() => writeFile(waitingWorker.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n'));
      assert.deepEqual(await exited, { code: typecheck ? 2 : 0, signal: null }, stderr);
      if (typecheck) assert.match(stdout, /TS2322/, 'the queued public typecheck must produce its compiler verdict');
      else assert.equal(await readFile(join(fixture.config.targets[0].repoDir, 'payload-runs'), 'utf8'), 'once\n');
      assert.equal((stderr.match(/waiting for admission/g) ?? []).length, 1, 'queue output must not repeat while waiting');
      assert.equal((stderr.match(/admitted on starved/g) ?? []).length, 1, 'capacity recovery announces admission once');
      assert.equal((await waitingWorker.brokerStatus()).waitingCount, 0);
      assert.deepEqual(await costs(), initialCosts);
    }
  });
}

for (const legacyWithoutFlock of [false, true]) {
test(`another dispatch never reaps a live controller waiting in worker admission${legacyWithoutFlock ? ' with a legacy unlocked reservation' : ''}`, { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  delete fixture.invocation.env.NODE_TEST_CONTEXT;
  const belowFloorKiB = resolveHeavyweightMemoryFloorKiB('validation') - 1;
  for (const worker of Object.values(fixture.workers)) {
    await writeFile(worker.sample, `8 0.1 0.3 22000000 20 0 ${belowFloorKiB} 28311552 0 0 0 0 0 0 0 linux\n`);
  }
  const target = fixture.config.targets[0];
  await writeFile(join(target.repoDir, 'focused.test.mjs'), 'import test from "node:test"; test("surviving queued payload", () => {});\n');
  // OS availability can differ between a retained controller and a new one.
  // Exercise the real no-flock publication path, then a reader with flock;
  // do not replace reservation parsing, identity or cancellation logic.
  let controllerOptions = fixture.invocation;
  if (legacyWithoutFlock) {
    const controllerBin = join(fixture.root, 'legacy-controller-bin');
    await mkdir(controllerBin);
    const commands = new Set([...await readdir(fixture.binDir),
      'awk', 'bash', 'cat', 'chmod', 'cksum', 'cut', 'date', 'df', 'dirname', 'du', 'env',
      'getconf', 'grep', 'head', 'id', 'ls', 'mkdir', 'mkfifo', 'mktemp', 'mv', 'nice',
      'ps', 'pwd', 'readlink', 'rm', 'rmdir', 'sed', 'setsid', 'sh', 'sleep', 'sort',
      'stat', 'tail', 'tee', 'test', 'tr', 'uname', 'wc', 'xargs']);
    for (const command of commands) {
      if (command === 'flock') continue;
      const fixtureCommand = join(fixture.binDir, command);
      const target = await access(fixtureCommand).then(() => fixtureCommand, () => `/usr/bin/${command}`);
      if (await access(target).then(() => true, () => false)) await symlink(target, join(controllerBin, command));
    }
    // A retained legacy dispatch is already beyond controller attachment.
    // Its missing flock exercises reservation compatibility, not cold bootstrap.
    controllerOptions = { ...fixture.invocation, env: { ...fixture.invocation.env,
      PATH: controllerBin, HAPPIER_CONTROLLER_COALESCED: '1' } };
  }
  const child = spawn('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', 'node', '--test', 'focused.test.mjs'], controllerOptions);
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exited; });
  await waitForRuntime(async () => (await fixture.workers.starved.brokerStatus()).waitingCount === 1, () => stderr);
  const cache = join(fixture.stackDir, 'dev-target-command-load-native');
  const recordPath = join(cache, (await readdir(cache)).find(name => name.startsWith('starved.active.')));
  const record = (await readFile(recordPath, 'utf8')).split('\n');
  assert.doesNotThrow(() => process.kill(child.pid, 0));
  assert.doesNotThrow(() => process.kill(Number(record[0]), 0), 'the recorded controller must itself still be alive');
  const lock = spawnSync('flock', ['-n', recordPath, '-c', ':'], fixture.invocation);
  assert.equal(lock.status, legacyWithoutFlock ? 0 : 1,
    'the producer must publish the intended locked or legacy unlocked reservation before the second dispatch');
  const second = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', '/bin/true'], fixture.invocation);
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stderr, new RegExp(`reaping remote execution ${record[2]}`));
  assert.doesNotThrow(() => process.kill(child.pid, 0), 'a second dispatch reaped a live queued controller');
  await access(recordPath);
  await fixture.workers.starved.pressure.release(() => writeFile(fixture.workers.starved.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n'));
  assert.deepEqual(await exited, { code: 0, signal: null }, stderr);
  assert.match(stdout, /surviving queued payload/);
});
}

function startRuntimeController(t, fixture, extra = {}, { target = 'darwin-arm64', components = 'server', nodeOptions = [] } = {}) {
  const child = spawn('/bin/sh', [launcher, `--runtime-build-target=${target}`, `--runtime-build-components=${components}`, '--control-stdin', '--', 'node', ...nodeOptions, 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=stdin'], { ...fixture.invocation, env: { ...fixture.invocation.env, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] });
  const result = { child, stdout: '', stderr: '', completion: new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal }))) };
  child.stdout.on('data', chunk => { result.stdout += chunk; });
  child.stderr.on('data', chunk => { result.stderr += chunk; });
  t.after(async () => { if (child.exitCode === null) child.kill('SIGTERM'); await result.completion; });
  return result;
}

async function waitForRuntime(predicate, message) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message());
}


test('daemon placement prefers a native worker over a less-loaded capable cross builder', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  for (const worker of Object.values(fixture.workers)) await worker.pressure.release(() => writeFile(worker.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n'));
  const ssh = join(fixture.binDir, 'ssh');
  const body = await readFile(ssh, 'utf8');
  // The remote OS/capability probe is the boundary: both workers are eligible,
  // but only roomy matches the requested daemon's native support target.
  await executable(ssh, body.replace(' *getconf*)', [
    ' *componentArtifactTarget.mjs*)',
    '   /usr/bin/awk \'{print; print $7, 0, $8, 0}\' "$RUNTIME_WORKER_SAMPLE"',
    '   case "$worker" in roomy) printf "linux-arm64\\n" ;; *) printf "linux-x64\\n" ;; esac ;;',
    ' *getconf*)',
  ].join('\n')));
  await writeFile(fixture.workers.roomy.sample, '8 12 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n');
  const runtime = startRuntimeController(t, fixture, {}, { target: 'linux-arm64', components: 'daemon' });
  await waitForRuntime(() => runtime.stdout.includes('HAPPIER_RUNTIME_BUILD_READY='), () => runtime.stderr);
  assert.match(runtime.stdout, /"worker":"roomy"/, runtime.stderr);
  runtime.child.stdin.write('{"requestPath":"/tmp/native-daemon-request"}\n');
  assert.equal((await runtime.completion).code, 0, runtime.stderr);
  for (const worker of Object.values(fixture.workers)) worker.pressure = await holdNativeAdmissionFixtureMemory(t, worker, { totalKiB: 28311552, availableKiB: 9437184 });
  await writeFile(fixture.workers.starved.sample, '8 0.1 0.3 22000000 20 0 9437184 28311552 0 0 0 0 0 0 0 linux\n');
  await writeFile(fixture.workers.roomy.sample, '8 12 0.3 22000000 20 0 9437184 28311552 0 0 0 0 0 0 0 linux\n');
  const queued = startRuntimeController(t, fixture, {}, { target: 'linux-arm64', components: 'daemon' });
  await waitForRuntime(async () => (await fixture.workers.roomy.brokerStatus()).waitingCount === 1 || (await fixture.workers.starved.brokerStatus()).waitingCount === 1, () => queued.stderr);
  assert.doesNotMatch(queued.stdout, /HAPPIER_RUNTIME_BUILD_READY=|BODY:/);
  const dispatches = (await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n');
  assert.equal(dispatches.length, 2, 'the queued runtime has one capable worker dispatch');
  const selected = dispatches[1];
  assert.ok(selected === 'roomy' || selected === 'starved');
  const selectedWorker = fixture.workers[selected];
  assert.equal((await selectedWorker.brokerStatus()).waitingCount, 1);
  await selectedWorker.pressure.release(() => writeFile(selectedWorker.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n'));
  await waitForRuntime(() => queued.stdout.includes('HAPPIER_RUNTIME_BUILD_READY='), () => queued.stderr);
  const ready = queued.stdout.split('\n').find(line => line.startsWith('HAPPIER_RUNTIME_BUILD_READY='));
  assert.equal(JSON.parse(ready.slice('HAPPIER_RUNTIME_BUILD_READY='.length)).worker, selected);
  queued.child.stdin.write('{"requestPath":"/tmp/queued-native-daemon-request"}\n');
  assert.equal((await queued.completion).code, 0, queued.stderr);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), dispatches, 'admission must not replay the runtime payload');
});

test('runtime worker eligibility uses the command pool, physical class floor and canonical component capability', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  for (const worker of Object.values(fixture.workers)) await worker.pressure.release();
  fixture.config.targets[0].name = 'mac2-linux';
  fixture.config.targets.push({ ...fixture.config.targets[1], name: 'linux1', ssh: 'metro-host' });
  fixture.config.commandExecution.targets = ['mac2-linux','roomy'];
  fixture.config.runtimePlacement.build = { mode: 'prefer-target', fallback: 'local' };
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  await writeFile(fixture.workers.starved.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n');
  await writeFile(fixture.workers.roomy.sample, '8 0.1 0.9 22000000 20 0 15000000 16000000 0 0 0 0 0 0 0 linux\n');
  const runtime = startRuntimeController(t, fixture);
  await waitForRuntime(() => runtime.stdout.includes('"worker":"mac2-linux"'), () => runtime.stderr);
  runtime.child.stdin.write('{"requestPath":"/tmp/runtime-request"}\n');
  assert.equal((await runtime.completion).code, 0, runtime.stderr);
  assert.match(runtime.stderr, /HSTACK_PLACEMENT_EXCLUDED target=roomy reason=memory-capacity /);
  assert.doesNotMatch(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), /metro-host/);
  const daemon = spawn('/bin/sh', [launcher, '--runtime-build-target=darwin-arm64', '--runtime-build-components=daemon', '--control-stdin', '--', 'node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=stdin'], { ...fixture.invocation, stdio: ['pipe','pipe','pipe'] });
  let error = '';
  daemon.stderr.on('data', chunk => { error += chunk; });
  const code = await new Promise(resolve => daemon.once('close', resolve));
  assert.equal(code, 1, error);
  assert.match(error, /daemon:.*host-native runtime packages require a matching host target/);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved'], 'cached server eligibility bypassed daemon capability filtering');
});

test('AUTO excludes stale or unavailable pinned Bun before compile payloads and admits a repaired worker', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const pin = (await readFile(join(repoRoot, 'apps/stack/scripts/provision/.bun-version'), 'utf8')).trim();
  const probes = join(fixture.root, 'compiler-probes');
  await writeFile(probes, '');
  await executable(join(fixture.binDir, 'npm'), '#!/bin/sh\nexit 0\n');
  await executable(join(fixture.binDir, 'bun'), '#!/bin/sh\nprintf "%s\\n" "$TEST_BUN_VERSION" >> "$TEST_COMPILER_PROBES"\n[ "$TEST_BUN_VERSION" != unavailable ] || exit 127\nprintf "%s\\n" "$TEST_BUN_VERSION"\n');
  await installObservedWorkerLoginShell(fixture.binDir);
  const roomySample = join(fixture.root, 'roomy-pin-sample');
  await writeFile(roomySample, '8 12 0.9 22000000 20 0 25480397 28311552 0 0 0 0 0 0 0 linux\n');
  const ssh = join(fixture.binDir, 'ssh');
  // SSH/tool execution is the OS boundary. Execute the actual preflight
  // program; only each worker's installed compiler executable is simulated.
  await executable(ssh, (await readFile(ssh, 'utf8')).replace('case "$*" in\n', [
    'case "$*" in',
    "  *\"command -v 'bun'\"*|*\"--version 2>/dev/null\"*)",
    `    case "$*" in *starved-host*) export TEST_BUN_VERSION="$TEST_STALE_BUN" FIXTURE_PROBE_SAMPLE="$STARVED_SAMPLE" ;; *) export TEST_BUN_VERSION="$TEST_PINNED_BUN" FIXTURE_PROBE_SAMPLE='${roomySample}' ;; esac`,
    '    for argument in "$@"; do remote=$argument; done',
    '    exec /bin/sh -c "$remote" ;;',
    '',
  ].join('\n')));
  const commands = [['bun', 'build', '--compile', 'entry.ts'],
    [join(fixture.binDir, 'bun'), 'build', '--compile', 'entry.ts'],
    ['node', 'apps/stack/scripts/test_ci.mjs']];
  for (const version of ['1.3.5', 'unavailable', pin]) {
    const invocation = { ...fixture.invocation, env: { ...fixture.invocation.env,
      TEST_STALE_BUN: version, TEST_PINNED_BUN: pin, TEST_COMPILER_PROBES: probes } };
    const before = await readFile(probes, 'utf8');
    const ordinary = spawnSync('/bin/sh', [launcher, '--', 'bun', '--version'], invocation);
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.equal(ordinary.stdout, 'remote:starved\n');
    assert.equal(await readFile(probes, 'utf8'), before, 'ordinary commands require zero compiler preflight reads');
    for (const command of commands) {
      const result = spawnSync('/bin/sh', [launcher, '--', ...command], invocation);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, version === pin ? 'remote:starved\n' : 'remote:roomy\n');
      if (version !== pin) assert.match(result.stderr, /HSTACK_PLACEMENT_EXCLUDED target=starved reason=bun-pin /);
    }
    if (version !== pin) {
      const pinned = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', ...commands[0]], invocation);
      assert.equal(pinned.status, 1, pinned.stderr);
      assert.match(pinned.stderr, /bun-pin/);
      assert.doesNotMatch(pinned.stdout, /remote:/);
    }
  }
  const explicitCompiler = join(fixture.root, 'explicit-compiler', 'bun');
  await mkdir(dirname(explicitCompiler), { recursive: true });
  await executable(explicitCompiler, await readFile(join(fixture.binDir, 'bun'), 'utf8'));
  await rm(join(fixture.binDir, 'bun'));
  const explicit = spawnSync('/bin/sh', [launcher, '--', explicitCompiler, 'build', '--compile', 'entry.ts'], {
    ...fixture.invocation,
    env: { ...fixture.invocation.env, TEST_STALE_BUN: pin, TEST_PINNED_BUN: pin, TEST_COMPILER_PROBES: probes },
  });
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.equal(explicit.stdout, 'remote:starved\n', 'an exact matching compiler does not require another Bun on PATH');
});

test('AUTO Docker demand selects the capable worker rather than the lower-load worker', { skip: process.platform === 'win32' }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  await executable(join(fixture.binDir, 'probe-command'), '#!/bin/sh\nexit 0\n');
  const ssh = join(fixture.binDir, 'ssh');
  // SSH is the capability boundary: the lower-load host has no Docker
  // executable. Preserve the real policy, probe construction and selection.
  await executable(ssh, (await readFile(ssh, 'utf8')).replace('  *getconf*)',
    `  *getconf*)\n    case "$*" in *starved-host*"docker info"*) exit 127 ;; esac`));
  const ordinary = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.equal(ordinary.stdout, 'remote:starved\n');
  const declared = spawnSync('/bin/sh', [launcher, '--', launcher,
    '--heavyweight-admission', '--class=validation', '--required-tools=docker', '--', 'probe-command'], fixture.invocation);
  assert.equal(declared.status, 0, declared.stderr);
  assert.equal(declared.stdout, 'remote:roomy\n');
});

test('AUTO declared Go test prerequisites do not inspect runtime distribution evidence', { skip: process.platform === 'win32' }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  await executable(join(fixture.binDir, 'probe-command'), '#!/bin/sh\nexit 0\n');
  await installObservedWorkerLoginShell(fixture.binDir);
  const goRoots = Object.fromEntries(['starved', 'roomy'].map(name => [name, join(fixture.root, name, 'go')]));
  for (const root of Object.values(goRoots)) {
    await mkdir(root, { recursive: true });
    for (const name of ['LICENSE', 'PATENTS']) await writeFile(join(root, name), 'Go distribution evidence\n');
  }
  const goReads = join(fixture.root, 'go-observations');
  await executable(join(fixture.binDir, 'go'), `#!/bin/sh
printf 'observed\\n' >> "$FIXTURE_GO_READS"
[ "$1:$2" = env:GOROOT ] || exit 93
printf '%s\\n' "$FIXTURE_GO_ROOT"
`);
  const roomySample = join(fixture.root, 'roomy-sample');
  await writeFile(roomySample, '8 12 1 22000000 20 0 28000000 28000000 0 0 0 0 0 0 0 linux 28000000\n');
  const ssh = join(fixture.binDir, 'ssh');
  await executable(ssh, (await readFile(ssh, 'utf8')).replace('case "$*" in\n', [
    'case "$*" in',
    '  *getconf*)',
    '    case "$*" in *starved-host*) export FIXTURE_GO_ROOT="$STARVED_GO_ROOT" FIXTURE_PROBE_SAMPLE="$STARVED_SAMPLE" ;; *) export FIXTURE_GO_ROOT="$ROOMY_GO_ROOT" FIXTURE_PROBE_SAMPLE="$ROOMY_SAMPLE" ;; esac',
    '    for argument in "$@"; do remote=$argument; done',
    '    exec /bin/sh -c "$remote" ;;',
    '',
  ].join('\n')));
  const invocation = { ...fixture.invocation, env: { ...fixture.invocation.env,
    STARVED_GO_ROOT: goRoots.starved, ROOMY_GO_ROOT: goRoots.roomy, ROOMY_SAMPLE: roomySample,
    FIXTURE_GO_READS: goReads } };
  const args = [launcher, '--heavyweight-admission', '--class=validation', '--required-tools=go', '--', 'probe-command'];
  const invoke = (selection = [], command = args) => spawnSync('/bin/sh', [launcher, ...selection, '--', ...command], invocation);
  const ordinary = invoke([], ['probe-command']);
  assert.equal(ordinary.status, 0, ordinary.stderr);
  await assert.rejects(access(goReads), { code: 'ENOENT' }, 'commands without Go demand must perform zero Go evidence reads');
  // Package-level Go prerequisites cover tests which do not build managed
  // runtime notices. The owner ruling after the fleet refusal keeps these
  // ordinary commands on the executable check only, even with no evidence.
  await rm(join(goRoots.starved, 'LICENSE'));
  const declared = invoke();
  assert.equal(declared.status, 0, declared.stderr);
  assert.equal(declared.stdout, 'remote:starved\n');
  await assert.rejects(access(goReads), { code: 'ENOENT' });
});

test('runtime daemon placement requires Go evidence while web builds keep their existing prerequisites', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  for (const worker of Object.values(fixture.workers)) await worker.pressure.release();
  for (const [name, load] of [['starved', '0.1'], ['roomy', '12']]) {
    await writeFile(fixture.workers[name].sample, `8 ${load} 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n`);
  }
  await rm(join(fixture.workers.starved.goRoot, 'LICENSE'));
  const reads = join(fixture.root, 'go-observations');
  for (const [components, worker] of [['web', 'starved'], ['daemon', 'roomy']]) {
    const runtime = startRuntimeController(t, fixture, { FIXTURE_GO_READS: reads }, {
      target: `${process.platform}-${process.arch}`, components,
    });
    await waitForRuntime(() => runtime.stdout.includes('HAPPIER_RUNTIME_BUILD_READY=') || runtime.child.exitCode !== null, () => runtime.stderr);
    assert.equal(runtime.child.exitCode, null, runtime.stderr);
    assert.match(runtime.stdout, new RegExp(`"worker":"${worker}"`));
    if (components === 'web') await assert.rejects(access(reads), { code: 'ENOENT' });
    else {
      assert.match(runtime.stderr, /HSTACK_PLACEMENT_EXCLUDED target=starved reason=go-toolchain /);
      assert.equal((await readFile(reads, 'utf8')).trim().split('\n').length, 2,
        'one module Go observation per candidate, joined with the existing prerequisite probe');
    }
    runtime.child.stdin.write('{"requestPath":"/tmp/runtime-go-request"}\n');
    assert.equal((await runtime.completion).code, 0, runtime.stderr);
    assert.match(runtime.stdout, new RegExp(`BODY:${worker}:`));
  }
  await writeFile(join(fixture.workers.starved.goRoot, 'LICENSE'), 'Go distribution evidence\n');
  const repaired = startRuntimeController(t, fixture, {}, { target: `${process.platform}-${process.arch}`, components: 'daemon' });
  await waitForRuntime(() => repaired.stdout.includes('HAPPIER_RUNTIME_BUILD_READY=') || repaired.child.exitCode !== null, () => repaired.stderr);
  assert.equal(repaired.child.exitCode, null, repaired.stderr);
  assert.match(repaired.stdout, /"worker":"starved"/);
  repaired.child.stdin.write('{"requestPath":"/tmp/runtime-go-repaired"}\n');
  assert.equal((await repaired.completion).code, 0, repaired.stderr);
});

test('native runtime control admits web, mixed web and daemon, and all runtime components', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  for (const worker of Object.values(fixture.workers)) await worker.pressure.release();
  await writeFile(fixture.workers.starved.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n');
  for (const components of ['web', 'web,daemon', 'web,server,daemon']) {
    const runtime = startRuntimeController(t, fixture, {}, { target: `${process.platform}-${process.arch}`, components });
    await waitForRuntime(() => runtime.stdout.includes('HAPPIER_RUNTIME_BUILD_READY=') || runtime.child.exitCode !== null, () => runtime.stderr);
    assert.equal(runtime.child.exitCode, null, `${components} exited before admission: ${runtime.stderr}`);
    assert.match(runtime.stdout, /"worker":"starved"/);
    assert.doesNotMatch(runtime.stdout, /BODY:/);
    runtime.child.stdin.write('{"requestPath":"/tmp/runtime-web-request"}\n');
    assert.equal((await runtime.completion).code, 0, `${components}: ${runtime.stderr}`);
    assert.match(runtime.stdout, /BODY:starved:/);
  }
});

test('native runtime admission preserves Node preload arguments and runs the hook in the admitted controller before READY', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  for (const worker of Object.values(fixture.workers)) await worker.pressure.release();
  const hook = 'console.error("fixture-preload:" + process.pid + ":" + process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT)';
  const module = 'data:text/javascript;base64,' + Buffer.from(hook).toString('base64');
  await writeFile(fixture.workers.starved.sample, '8 0.1 0.9 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux\n');
  for (const nodeOptions of [[`--import=${module}`], ['--import', module]]) {
    const runtime = startRuntimeController(t, fixture, {}, { nodeOptions });
    await waitForRuntime(() => runtime.stdout.includes('HAPPIER_RUNTIME_BUILD_READY=') || runtime.child.exitCode !== null, () => runtime.stderr);
    assert.equal(runtime.child.exitCode, null, runtime.stderr);
    const preload = runtime.stderr.match(/^fixture-preload:(\d+):(\d+)$/m);
    assert.ok(preload, runtime.stderr);
    const readyLine = runtime.stdout.split('\n').find(line => line.startsWith('HAPPIER_RUNTIME_BUILD_READY='));
    const ready = JSON.parse(readyLine.slice('HAPPIER_RUNTIME_BUILD_READY='.length));
    assert.equal(Number(preload[1]), ready.controllerPid, 'preload ran in a different process from the admitted controller');
    runtime.child.stdin.write('{"requestPath":"/tmp/runtime-preload-request"}\n');
    assert.equal((await runtime.completion).code, 0, runtime.stderr);
    assert.match(runtime.stdout, /BODY:starved:/);
  }
});

test('EOF before runtime READY removes only its retained worker demand', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  const runtime = startRuntimeController(t, fixture);
  const worker = fixture.workers.starved;
  await waitForRuntime(async () => (await worker.brokerStatus()).waitingCount === 1, () => runtime.stderr);
  runtime.child.stdin.end();
  assert.equal((await runtime.completion).code, 130, runtime.stderr);
  await waitForRuntime(async () => (await worker.brokerStatus()).waitingCount === 0, () => runtime.stderr);
  assert.equal(payloadOutput(runtime.stdout), '');
});

test('native launcher hands Mac workspace execution to the configured execution-host bridge', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-native-host-bridge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  const stackHome = join(root, 'stack-home');
  await mkdir(binDir, { recursive: true });
  await mkdir(stackHome, { recursive: true });
  await writeFile(join(stackHome, 'execution-host.json'), '{}');
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n');
  await executable(join(binDir, 'node'), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 7\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "unexpected-local\\n"\n');
  const invocation = { cwd: repoRoot, encoding: 'utf8', env: {
    ...executionNeutralEnv, HOME: root, HAPPIER_STACK_HOME_DIR: stackHome,
    HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
    HAPPIER_STACK_EXECUTION_HOST_REENTRY: '', CI: '', HAPPIER_STACK_SANDBOX_DIR: '',
    PATH: `${binDir}:/usr/bin:/bin`,
  } };
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'literal argument'], invocation);
  assert.equal(result.status, 7, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), [
    `${repoRoot}/apps/stack/bin/../scripts/execution_host_bridge.mjs`,
    `--native-launcher=${launcher}`, '--', 'probe-command', 'literal argument',
  ]);
  const local = spawnSync('/bin/sh', [launcher, '--local', '--', 'probe-command'], invocation);
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.stdout, 'unexpected-local\n');
});

test('payloads retain configured connects and end on the canonical SSH keepalive budget', { skip: process.platform === 'win32' }, async t => {
  try { await access('/usr/bin/ssh'); } catch { t.skip('OpenSSH configuration parser is unavailable'); return; }
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000 });
  const sshConfig = join(fixture.root, 'managed-ssh.config');
  const exactTargetObservation = join(fixture.root, 'exact-target-observation');
  await writeFile(sshConfig, 'Host *\n  ConnectTimeout 180\n  ServerAliveInterval 30\n  ServerAliveCountMax 6\n');
  for (const target of fixture.config.targets) target.sshConfigFile = sshConfig;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const transport = join(fixture.binDir, 'fixture-ssh-transport');
  await executable(transport, await readFile(join(fixture.binDir, 'ssh'), 'utf8'));
  // The OS/network boundary consumes the real OpenSSH configuration parser;
  // the existing transport fixture executes no external connection.
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
case "$*" in *-O\\ check*) exec ${JSON.stringify(transport)} "$@" ;; esac
effective=$(/usr/bin/ssh -G "$@" 2>/dev/null) || exit 89
connect=$(printf '%s\\n' "$effective" | /usr/bin/awk '$1 == "connecttimeout" {print $2}')
alive=$(printf '%s\\n' "$effective" | /usr/bin/awk '$1 == "serveraliveinterval" {print $2}')
count=$(printf '%s\\n' "$effective" | /usr/bin/awk '$1 == "serveralivecountmax" {print $2}')
# Payloads and exact observations both end on the 30 s x 6 keepalive budget.
expected_alive=30
if [ -f ${JSON.stringify(exactTargetObservation)} ]; then
  [ "$connect" = 180 ] && [ "$alive" = "$expected_alive" ] && [ "$count" = 6 ] || exit 87
else
case "$*" in
  *getconf*|*"command -v "*)
    [ "$connect" -gt 0 ] && [ "$connect" -lt 180 ] || { printf 'placement did not retain fast connection observation\\n' >&2; exit 88; } ;;
  *)
    [ "$connect" = 180 ] && [ "$alive" = "$expected_alive" ] && [ "$count" = 6 ] || { printf 'configured dispatch budget was overridden\\n' >&2; exit 87; } ;;
esac
fi
exec ${JSON.stringify(transport)} "$@"
`);
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /remote:/);
  await writeFile(exactTargetObservation, '');
  const exact = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', 'probe-command'], fixture.invocation);
  assert.equal(exact.status, 0, exact.stderr);
  assert.match(exact.stdout, /remote:starved/);
});

// Keep the low-load worker below focused admission while its nonheavy score
// remains ahead of the roomy worker, including the owner's memory-pressure cost.
async function memoryRoutingFixture(t, { availableKiB = resolveHeavyweightMemoryFloorKiB('focused-validation') / 2, totalKiB = 28311552, roomyLoad = 12, roomyAvailableKiB = 25480397, roomyTotalKiB = 28311552, fallback = 'error' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'happier-memory-routing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, 'repo-memory');
  const configPath = join(stackDir, 'dev-targets.json');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  const config = {
    version: 3,
    targets: ['starved', 'roomy'].map((name) => ({
      name, platform: 'posix', ssh: `${name}-host`, repoDir: repoRoot,
      cliHomeDir: join(root, name), remotePath: [binDir, '/usr/bin', '/bin'],
    })),
    runtimePlacement: {
      server: { mode: 'local' }, expo: { mode: 'local' }, daemon: { mode: 'local' },
    },
    commandExecution: { mode: 'auto', targets: ['starved', 'roomy'], includeLocal: false, fallback },
  };
  await writeFile(configPath, JSON.stringify(config));
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
  const samplePath = join(root, 'starved-sample');
  await writeFile(samplePath, `8 0.1 ${availableKiB / totalKiB} 22000000 20 0 ${availableKiB} ${totalKiB} 0 0 0 0 0 0 0 linux ${availableKiB}\n`);
  await executable(join(binDir, 'node'), `#!/bin/sh
case "\${1-}" in
  */native_execution_projection.mjs) exec ${JSON.stringify(process.execPath)} "$@" ;;
esac
case "$*" in *service_memory.mjs*) printf "service 0\\n"; exit 0 ;; esac
printf "node:%s\\n" "$*" >> "$FIXTURE_TRACE"
exit 0
`);
  // Yarn is external, but its package scripts remain real: a public script
  // can own a nested launcher dispatch rather than the outer manager process.
  const packageManager = `#!/bin/sh
[ "\${1-}" = yarn ] && shift
[ "\${1-}" != --version ] || { printf '1.22.22\\n'; exit 0; }
manager_cwd=$PWD
while [ "$#" -gt 0 ]; do
  case "$1" in --cwd) manager_cwd=$2; shift 2 ;; -s|--silent) shift ;; *) break ;; esac
done
manager_script=\${1-}; [ "$#" -eq 0 ] || shift
manager_body=$(${JSON.stringify(process.execPath)} -e 'const fs=require("node:fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).scripts?.[process.argv[2]] || "")' "$manager_cwd/package.json" "$manager_script") || exit $?
case "$manager_body" in
  *hstack-exec\\ --script=*) cd "$manager_cwd"; exec /bin/sh -c "$manager_body \\"\\$@\\"" fixture-manager "$@" ;;
  *) exit 97 ;;
esac
`;
  for (const name of ['corepack', 'yarn']) await executable(join(binDir, name), packageManager);
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n');
  await executable(join(binDir, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "mutagen:%s\\n" "$*" >> "$FIXTURE_TRACE"\nif [ "$2" = flush ]; then exit "${FAIL_FIXTURE_FLUSH-0}"; fi\nif [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi\nexit 0\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'printf "ssh:%s\\n" "$*" >> "$FIXTURE_TRACE"',
    'for argument in "$@"; do remote=$argument; done',
    '[ "$remote" != : ] || exit 0',
    'case "$*" in',
    '  *getconf*)',
    '    case "$*" in',
    '      *starved-host*) cat "$STARVED_SAMPLE" ;;',
    `      *) printf "8 ${roomyLoad} ${roomyAvailableKiB / roomyTotalKiB} 22000000 20 0 ${roomyAvailableKiB} ${roomyTotalKiB} 0 0 0 0 0 0 0 linux ${roomyAvailableKiB}\\n" ;;`,
    '    esac ;;',
    '  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    '  *)',
    '    case "$*" in *starved-host*) name=starved ;; *) name=roomy ;; esac',
    '    printf "%s\\n" "$name" >> "$DISPATCHES"',
    '    [ "${PAYLOAD_EXIT-0}" = 137 ] && exit 137',
    '    printf "remote:%s\\n" "$name" ;;',
    'esac',
    '',
  ].join('\n'));
  return {
    root, binDir, configPath, config, stackDir, samplePath,
    invocation: { cwd: repoRoot, encoding: 'utf8', env: {
      ...executionNeutralEnv, HOME: root, TMPDIR: root, XDG_RUNTIME_DIR: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath, HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_STACK_HOME_DIR: join(root, 'home'), HAPPIER_STACK_REPO_DIR: '', HAPPIER_STACK_ENV_FILE: '',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
      // The JS entry point fills missing toolchain paths at the front. Include
      // those directories here so our OS/transport fixtures retain precedence.
      PATH: `${binDir}:${process.execPath.slice(0, process.execPath.lastIndexOf('/'))}:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin`,
      DISPATCHES: join(root, 'dispatches'),
      FIXTURE_TRACE: join(root, 'trace'),
      STARVED_SAMPLE: samplePath,
    } },
  };
}

async function controllerCoalescingFixture(t, { availableKiB = 25480397, totalKiB = 28311552 } = {}) {
  const fixture = await memoryRoutingFixture(t);
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  const connections = [];
  const gate = createServer(socket => { connections.push(socket); socket.write('ready'); });
  await new Promise(resolveListen => gate.listen(join(fixture.root, 'gate.sock'), resolveListen));
  t.after(() => { for (const socket of connections) socket.destroy(); gate.close(); });
  const payload = `const net = require('node:net'); const s = net.connect(${JSON.stringify(join(fixture.root, 'gate.sock'))}); s.once('data', () => { process.stdout.write('payload-started\\n'); process.stdout.write(Buffer.from([0,255])); process.stderr.write('payload-stderr\\n'); }); s.on('end', () => process.exit(7));`;
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
case "$*" in
  *remote_execution_custody.sh*" cancel "*) exit 0 ;;
  *getconf*) printf '8 0 ${availableKiB / totalKiB} 22000000 20 0 ${availableKiB} ${totalKiB} 0 0 0 0 0 0 0 linux ${availableKiB}\\n' ;;
  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;
  *remote_execution_custody.sh*) exec ${JSON.stringify(process.execPath)} -e '${payload.replaceAll("'", "'\\''")}' ;;
  *) exit 0 ;;
esac
`);
  const children = [];
  t.after(() => { for (const child of children) if (child.exitCode === null) child.kill('SIGTERM'); });
  function start({ args = ['probe-command', 'coalescing'], env = {}, options = [], isolatedController = false } = {}) {
    const invocation = [launcher, ...options, '--', ...args];
    const child = spawn(isolatedController ? process.execPath : '/bin/sh', isolatedController ? [
      join(repoRoot, 'apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs'),
      fixture.root, repoRoot, '0', '', invocation.map(posixQuote).join(' '),
    ] : invocation, {
      ...fixture.invocation, env: { ...fixture.invocation.env, ...env },
    });
    children.push(child);
    let stdout = '', stderr = '';
    const stdoutChunks = [];
    t.after(() => {
      if (!stdout.includes('payload-started\n')) t.diagnostic(stderr.split('\n').filter(line => !/\:\/\/|bearer |token|secret|password|api_?key|credential|database_url|-----begin|private_key/i.test(line)).join('\n'));
    });
    let ready, joined, failed;
    const started = new Promise((resolveStarted, rejectStarted) => { ready = resolveStarted; failed = rejectStarted; });
    const attached = new Promise(resolveJoined => { joined = resolveJoined; });
    child.stdout.on('data', chunk => { stdoutChunks.push(chunk); stdout += chunk; if (stdout.includes('payload-started\n')) { ready(); joined(); } });
    child.stderr.on('data', chunk => { stderr += chunk; if (stderr.includes('[preferred-execution] coalesced queued')) joined(); });
    const result = new Promise(resolveExit => child.once('close', code => {
      if (!stdout.includes('payload-started\n')) failed(new Error(`payload did not start: exit=${code}; ${stderr}`));
      resolveExit({ code, stdout: Buffer.concat(stdoutChunks), stderr });
    }));
    return { child, started, attached, result };
  }
  return { connections, start, privateControllerRepo: fixture.root };
}

// review-a-fixes-1104.md A2 supersedes running-result reuse: later callers
// share the not-yet-started follower, whose dispatch admits current inputs.
test('controller coalescing shares one fresh AUTO follower with full output replay and exit status', { timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const { start, connections } = await controllerCoalescingFixture(t);
  const first = start(); await first.started;
  const second = start();
  const third = start();
  await Promise.all([second.attached, third.attached]);
  assert.equal(connections.length, 1, 'later callers wait for a fresh dispatch');
  connections[0].end();
  const leaderResult = await first.result;
  await Promise.all([second.started, third.started]);
  assert.equal(connections.length, 2, 'identical queued callers must share one outbound follower dispatch');
  connections[1].end();
  const results = [leaderResult, ...await Promise.all([second.result, third.result])];
  for (const result of results) {
    assert.equal(result.code, 7);
    assert.deepEqual(result.stdout, Buffer.concat([Buffer.from('payload-started\n'), Buffer.from([0, 255])]));
    assert.match(result.stderr, /payload-stderr/);
  }
  assert.equal(results[1].stderr, results[2].stderr, 'follower callers receive the same stderr replay');
  const next = start(); await next.started;
  assert.equal(connections.length, 3, 'a completed result must never serve a new invocation');
  connections[2].end();
  assert.equal((await next.result).code, 7);
});

// The agent socket is not an identity: target SSH configs pin IdentityFile with
// IdentitiesOnly, so sessions with different agents share (controller_coalescing.test.mjs).
for (const variant of ['argv', 'env', 'cwd']) test(`controller coalescing keeps different ${variant} in distinct dispatches`, { timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const { start, connections } = await controllerCoalescingFixture(t);
  const first = start(); await first.started;
  const second = start(variant === 'argv' ? { args: ['probe-command', 'different'] }
    : variant === 'env' ? { env: { HAPPIER_TYPESCRIPT_COMPILER: 'microsoft' } }
      : { options: ['--cwd=apps/stack'] });
  await second.started;
  assert.equal(connections.length, 2);
  for (const socket of connections) socket.end();
  await Promise.all([first.result, second.result]);
});

test('controller coalescing queues exactly one whole-package typecheck follower for five requesters', { timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const compilationFloorKiB = resolveHeavyweightMemoryFloorKiB('compilation');
  const { start, connections } = await controllerCoalescingFixture(t, { availableKiB: compilationFloorKiB, totalKiB: compilationFloorKiB });
  const request = { args: ['tsc', '--noEmit', '-p', 'apps/stack/tsconfig.json'] };
  const first = start(request); await first.started;
  const followers = Array.from({ length: 5 }, () => start(request));
  await Promise.all(followers.map(follower => follower.attached));
  const activeDispatches = connections.length;
  connections[0].end();
  await first.result;
  assert.equal(activeDispatches, 1, 'five later typechecks must wait behind the current run');
  await Promise.all(followers.map(follower => follower.started));
  assert.equal(connections.length, 2, 'five requesters must share exactly one follower dispatch');
  connections[1].end();
  for (const result of await Promise.all(followers.map(follower => follower.result))) assert.equal(result.code, 7);
});

test('controller coalescing keeps a shared job after first cancellation and ends it after last cancellation', { timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const { start, connections } = await controllerCoalescingFixture(t);
  const leader = start(); await leader.started;
  const first = start();
  const second = start();
  await Promise.all([first.attached, second.attached]);
  assert.equal(connections.length, 1);
  connections[0].end();
  await leader.result;
  await Promise.all([first.started, second.started]);
  assert.equal(connections.length, 2);
  first.child.kill('SIGTERM');
  await first.result;
  assert.equal(connections[1].destroyed, false, 'remaining caller must retain the dispatch');
  const closed = new Promise(resolveClose => connections[1].once('close', resolveClose));
  second.child.kill('SIGTERM');
  await Promise.all([second.result, closed]);
});

test('controller coalescing ends its real dispatch when its private broker is killed', { timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const { start, connections, privateControllerRepo } = await controllerCoalescingFixture(t);
  const first = start({ isolatedController: true }); await first.started;
  const observed = spawnSync(process.execPath, [
    join(repoRoot, 'apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs'), '--status', privateControllerRepo,
  ], { encoding: 'utf8' });
  assert.equal(observed.status, 0);
  const status = JSON.parse(observed.stdout);
  assert.equal(status.dispatchPids.length, 1);
  let jobSettled = false;
  t.after(() => { if (!jobSettled) for (const pid of status.dispatchPids) { try { process.kill(-pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } } });
  const closed = new Promise(resolveClose => connections[0].once('close', resolveClose));
  // This service belongs only to this fixture's private repo; never terminate
  // the shared checkout's controller or any other lane's command.
  process.kill(status.pid, 'SIGKILL');
  assert.equal((await first.result).code, 1);
  await closed;
  jobSettled = true;
});

for (const heavy of [false, true]) test(`AUTO concurrent cached placements spread in proportion to probed cores (${heavy ? 'zero memory headroom' : 'light commands'})`, { skip: process.platform !== 'linux', timeout: 60000 }, async t => {
  const completions = [];
  let release;
  t.after(async () => { if (release) await writeFile(release, ''); await Promise.all(completions); });
  const fixture = await memoryRoutingFixture(t);
  fixture.config.commandExecution.loadProbeTtlMs = 300000;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const available = heavy ? 0 : 14000000;
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
case "$*" in
  *getconf*)
    case "$*" in *starved-host*) cores=2 ;; *) cores=6 ;; esac
    printf '%s 0 0.5 22000000 20 0 ${available} 28000000 0 0 0 0 0 0 0 linux ${available} 0 28000000 0\\n' "$cores" ;;
  *) exit 0 ;;
esac
`);
  // Create the cached observation through its real producer so the burst
  // consumes the same prerequisite/cwd identity that selected the first call.
  const command = heavy ? ['vitest', 'run', 'fixture.test.ts'] : ['probe-command'];
  const initial = spawnSync('/bin/sh', [launcher, '--', ...command], fixture.invocation);
  assert.equal(initial.status, 0, initial.stderr);
  release = join(fixture.root, 'release-placements');
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
case "$*" in
  *remote_execution_custody.sh*placement-[0-9]*)
    printf '\nfixture-placement-parked\n' >&2
    while [ ! -f "$PLACEMENT_RELEASE" ]; do sleep 0.02; done ;;
esac
exit 0
`);
  // Hold one distinct dispatch per advertised core at the fake SSH boundary.
  // Start at most two launchers at a time until they reach that boundary, so
  // the test exercises live reservations without a burst of policy processes.
  const startPlacement = index => new Promise((resolveSelection, rejectSelection) => {
    const child = spawn('/bin/sh', [launcher, '--', ...command, `placement-${index}`], {
      ...fixture.invocation, env: { ...fixture.invocation.env, PLACEMENT_RELEASE: release },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stdout.resume();
    child.stderr.on('data', chunk => {
      stderr += chunk;
      if (!stderr.includes('\nfixture-placement-parked\n')) return;
      const selected = stderr.match(/selected (starved|roomy) /);
      if (selected) resolveSelection(selected[1]);
    });
    completions.push(new Promise(resolveExit => child.once('close', code => {
      rejectSelection(new Error(`transport did not park a placement: exit=${code}\n${stderr}`));
      resolveExit({ code, stderr });
    })));
    child.once('error', rejectSelection);
  });
  const targets = [];
  for (let index = 0; index < 8; index += 2) {
    targets.push(...await Promise.all([startPlacement(index), startPlacement(index + 1)]));
  }
  await writeFile(release, '');
  const results = await Promise.all(completions);
  for (const result of results) assert.equal(result.code, 0, result.stderr);
  const small = targets.filter(name => name === 'starved').length;
  t.diagnostic(JSON.stringify({ placements: targets.length, small, large: targets.length - small }));
  assert.equal(small, 2, `2:6 cores must share eight cached placements proportionally; got ${small}:${targets.length - small}`);
});

test('AUTO missing controller Mutagen leaves shared worker availability and placements untouched', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const invoke = env => spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
    ...fixture.invocation, env,
  });
  const warm = invoke(fixture.invocation.env);
  assert.equal(warm.status, 0, warm.stderr);
  assert.match(warm.stdout, /remote:starved/);
  const cacheDir = join(fixture.stackDir, 'dev-target-command-load-native');
  const paths = (await readdir(cacheDir)).filter(name => name.endsWith('.cache') || name === 'provenance.jsonl');
  const before = await Promise.all(paths.map(name => readFile(join(cacheDir, name), 'utf8')));
  const traceBefore = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  const mutagenPath = join(fixture.binDir, 'mutagen');
  const mutagen = await readFile(mutagenPath, 'utf8');
  await rm(mutagenPath);
  // Restrict only the external executable search path. Cached worker facts,
  // command classification, selection and sync-control logic remain real.
  const missingEnv = { ...fixture.invocation.env, PATH: `${fixture.binDir}:/usr/bin:/bin` };
  assert.notEqual(spawnSync('/bin/sh', ['-c', 'command -v mutagen'], { env: missingEnv }).status, 0,
    'the missing-tool control must not find a system Mutagen installation');
  const missing = invoke(missingEnv);
  assert.equal(missing.status, 127, missing.stderr);
  assert.doesNotMatch(missing.stderr, /selected (starved|roomy) /);
  assert.deepEqual(await Promise.all(paths.map(name => readFile(join(cacheDir, name), 'utf8'))), before,
    'a controller prerequisite failure must not rewrite healthy worker facts or publish a placement');
  assert.equal(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), traceBefore,
    'a missing controller tool must fail before remote observations or synchronization');
  await executable(mutagenPath, mutagen);
  const restored = invoke(fixture.invocation.env);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /remote:starved/);
});

test('AUTO cached placement compares load per core before choosing a smaller worker', async t => {
  const fixture = await memoryRoutingFixture(t, { roomyLoad: 24 });
  await writeFile(fixture.samplePath, '8 16 0.5 22000000 20 0 14000000 28000000 0 0 0 0 0 0 0 linux 14000000\n');
  const sshPath = join(fixture.binDir, 'ssh');
  await writeFile(sshPath, (await readFile(sshPath, 'utf8')).replace('8 24 ', '48 24 '));
  // k=1 derives from one runnable load unit per probed core, not a new cap.
  // 16/8 is above that capacity and must lose to 24/48 despite lower raw load.
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /remote:roomy/);
  }
});

test('AUTO validation reserves measured disk scratch for fresh and reused cached samples', async t => {
  for (const cached of [false, true]) {
    for (const { availableBytes, name, selected } of [
      { availableBytes: 22000000 * 1024, name: 'ample', selected: 'starved' },
      { availableBytes: 6848512, name: 'positive below measured scratch', selected: 'roomy' },
      { availableBytes: 0, name: 'exhausted', selected: 'roomy' },
    ]) {
      await t.test(`${cached ? 'cached' : 'fresh'} ${name}`, async t => {
        const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
        // Replay ample space, the observed small positive free-block count,
        // and exhaustion. Validation now reserves its measured scratch writes.
        // SSH is the system boundary. Run the real disk owner below it with
        // df's filesystem observation, rather than replacing its decision.
        const sshPath = join(fixture.binDir, 'ssh');
        const sshBoundary = join(fixture.binDir, 'ssh-boundary');
        await executable(sshBoundary, await readFile(sshPath, 'utf8'));
        await executable(join(fixture.binDir, 'df'), '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 100000000 1 %s 100%% /\\n" "$DF_FREE_KIB"\n');
        await executable(sshPath, `#!/bin/sh
case "$*" in *worker_disk_budget.mjs*--check*getconf*)
  case "$*" in *starved-host*) free=$(awk '{print $4}' "$STARVED_SAMPLE") ;; *) free=22000000 ;; esac
  DF_FREE_KIB=$free ${posixQuote(process.execPath)} ${posixQuote(join(repoRoot, 'apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs'))} --check --class=validation ${posixQuote(`--repo=${repoRoot}`)} ${posixQuote(`--cache=${fixture.root}`)} >/dev/null || exit $?
esac
exec ${posixQuote(sshBoundary)} "$@"
`);
        const sample = (await readFile(fixture.samplePath, 'utf8')).trim().split(/\s+/);
        sample[3] = String(availableBytes / 1024);
        await writeFile(fixture.samplePath, sample.join(' ') + '\n');
        const invoke = () => spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
        let probesBefore;
        if (cached) {
          const warm = invoke();
          assert.equal(warm.status, 0, warm.stderr);
          assert.equal(warm.stdout, `remote:${selected}\n`);
          probesBefore = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n')
            .filter(line => line.includes('getconf')).length;
        }
        const result = invoke();
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, `remote:${selected}\n`);
        assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'),
          cached ? [selected, selected] : [selected], 'workers below measured validation scratch must be excluded before preparation');
        if (cached) {
          assert.equal((await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n')
            .filter(line => line.includes('getconf')).length, probesBefore,
          'healthy samples remain cached; a rejected worker cannot dispatch');
        }
      });
    }
  }
});

test('AUTO chooses a worker without an active dependency writer before bootstrap and preserves explicit pins', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  // SSH telemetry is the external boundary. Both workers have ample memory;
  // only the low-load worker has an in-flight dependency writer.
  const sample = (await readFile(fixture.samplePath, 'utf8')).trim();
  await writeFile(fixture.samplePath, `${sample} 1\n`);
  const invoke = args => spawnSync('/bin/sh', [launcher, ...args, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  const automatic = invoke([]);
  assert.equal(automatic.status, 0, automatic.stderr);
  assert.equal(automatic.stdout, 'remote:roomy\n');
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy'],
    'AUTO must avoid dispatching dependency preparation to the busy installation');
  const pinned = invoke(['--allow-target', '--target=starved']);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout, 'remote:starved\n');
});

test('flagged AUTO reselects stale dependency workers before payload start', async t => {
  for (const scenario of ['fresh-peer', 'all-stale', 'all-stale-local-fallback', 'pinned', 'pinned-tty']) {
    await t.test(scenario, async t => {
      const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
      if (scenario === 'all-stale-local-fallback') {
        // An additional configured target is outside the command pool. Pool
        // exhaustion must retain the typed refusal, never fall back locally.
        fixture.config.targets.push({ ...fixture.config.targets[1], name: 'unused' });
        fixture.config.commandExecution.fallback = 'local';
        await writeFile(fixture.configPath, JSON.stringify(fixture.config));
        await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
      }
      const staleRepo = join(fixture.root, 'stale-repo');
      await mkdir(join(staleRepo, 'apps/stack'), { recursive: true });
      await writeFile(join(staleRepo, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
      await writeFile(join(staleRepo, 'apps/stack/package.json'), '{}');
      await writeFile(join(staleRepo, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
      await writeFile(join(staleRepo, 'pnpm-lock.yaml'), '# unadmitted fixture\n');
      const ssh = join(fixture.binDir, 'ssh');
      // Only SSH is substituted. The source bootstrap and installed-tree
      // readiness owner produce the refusal, before the transport runs a payload.
      await executable(ssh, (await readFile(ssh, 'utf8')).replace('  *)\n    case "$*" in *starved-host*) name=starved', `  *)
    case "$*" in
      *starved-host*${scenario.startsWith('all-stale') ? '|*roomy-host*' : ''})
        failure_id=$(printf '%s' "$*" | grep -oE -- '--pre-dispatch-failure-id=[A-Za-z0-9._-]+' | cut -d= -f2)
        ${JSON.stringify(process.execPath)} ${JSON.stringify(join(repoRoot, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs'))} --validation-kind=source-test --repo-dir=${JSON.stringify(staleRepo)} "--pre-dispatch-failure-id=$failure_id"
        exit $? ;;
    esac
    case "$*" in *starved-host*) name=starved`));
      const result = spawnSync('/bin/sh', [launcher, ...(scenario.startsWith('pinned') ? ['--allow-target', '--target=starved'] : []),
        ...(scenario === 'pinned-tty' ? ['--tty'] : []),
        '--', 'node', '--test', 'focused.test.mjs'], { ...fixture.invocation,
        env: { ...fixture.invocation.env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1' } });
      const dispatches = await readFile(fixture.invocation.env.DISPATCHES, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      if (scenario === 'fresh-peer') {
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(dispatches.trim().split('\n'), ['roomy'], 'one payload on the fresh worker, none on the stale worker');
        assert.equal((result.stderr.match(/HAPPIER_DEPENDENCIES_NEED_REFRESH/g) ?? []).length, 0);
      } else {
        assert.notEqual(result.status, 0);
        assert.equal(dispatches, '', 'no payload may start on an unadmitted installation');
        assert.match(result.stderr, /HAPPIER_DEPENDENCIES_NEED_REFRESH/);
        assert.match(result.stderr, /owning dependency preparation entry point/);
      }
      const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
      assert.equal(trace.split('\n').filter(line => line.startsWith('ssh:')
        && line.includes('remote_dependency_bootstrap.mjs') && !line.includes('getconf')).length,
      scenario.startsWith('all-stale') || scenario === 'fresh-peer' ? 2 : 1,
      'each eligible worker gets at most one preparation attempt');
      await assert.rejects(access(join(staleRepo, 'node_modules')), { code: 'ENOENT' });
    });
  }
});

test('AUTO load probe reads the real dependency writer', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  // Start the isolated broker before SSH switches to the synthetic runtime dir.
  await native.brokerStatus();
  const workerRepo = join(fixture.root, 'native-owner');
  // The probe must resolve the simulated worker's real installation, not the
  // test runner's checkout. These manifests identify its owned monorepo gate.
  for (const component of ['cli', 'ui', 'server']) {
    await mkdir(join(workerRepo, 'apps', component), { recursive: true });
    await writeFile(join(workerRepo, 'apps', component, 'package.json'), JSON.stringify({ private: true }));
  }
  fixture.config.targets.find(target => target.name === 'starved').repoDir = workerRepo;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const workerGate = resolveDependencyRefreshLockPath(workerRepo, fixture.invocation.env);
  const gateRelativeToFixture = relative(fixture.root, workerGate);
  assert.ok(gateRelativeToFixture && gateRelativeToFixture !== '..' && !gateRelativeToFixture.startsWith(`..${sep}`) && !isAbsolute(gateRelativeToFixture),
    'the simulated worker dependency writer must never acquire the shared checkout gate');
  // Keep one real worker probe, including its dependency owner. SSH is the
  // boundary; neither the lock identity nor the sampler is substituted.
  const ssh = join(fixture.binDir, 'ssh');
  const transport = await readFile(ssh, 'utf8');
  fixture.invocation.env.PROBE_BIN_DIR = fixture.binDir;
  await executable(ssh, transport.replace('      *starved-host*) cat "$STARVED_SAMPLE" ;;',
    '      *starved-host*) for arg in "$@"; do remote=$arg; done; PATH=/usr/bin:/bin; export PATH; remote=$(printf "%s" "$remote" | sed "s|$PROBE_BIN_DIR|/usr/bin|g"); eval "$remote" ;;'));
  const result = await withDependencyRefreshLock({ installDir: workerRepo, env: fixture.invocation.env },
    () => spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:roomy\n');
  assert.match(result.stderr, /starved dependency refresh active/);
  // The writer is gone, but the replica still needs an install. Its low
  // load must not strand the payload behind a cold install on that worker.
  const cold = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(cold.status, 0, cold.stderr);
  assert.equal(cold.stdout, 'remote:roomy\n', cold.stderr);
  assert.match(cold.stderr, /starved dependency refresh required/);
});

test('AUTO keeps dependency-busy workers eligible when the entire pool is busy', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const sample = (await readFile(fixture.samplePath, 'utf8')).trim();
  await writeFile(fixture.samplePath, `${sample} 1\n`);
  const ssh = join(fixture.binDir, 'ssh');
  await executable(ssh, (await readFile(ssh, 'utf8')).replace(/(linux \d+)\\n/g, '$1 1\\n'));
  const allBusy = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(allBusy.status, 0, allBusy.stderr);
  assert.equal(allBusy.stdout, 'remote:starved\n');
  assert.match(allBusy.stderr, /starved dependency refresh active/);
  assert.match(allBusy.stderr, /roomy dependency refresh active/);
});

test('automatic placement excludes mac-host unless it is in the configured command pool', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  fixture.config.targets[0].name = 'mac-host';
  fixture.config.commandExecution.targets = ['roomy'];
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const automatic = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.equal(automatic.status, 0, automatic.stderr);
  assert.match(automatic.stderr, /selected roomy /);
  assert.deepEqual(automatic.stderr.match(/^HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=not-in-command-pool class=unclassified$/gm),
    ['HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=not-in-command-pool class=unclassified']);
  assert.doesNotMatch(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), /starved-host/);
  fixture.config.commandExecution.targets.push('mac-host');
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const configured = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.equal(configured.status, 0, configured.stderr);
  assert.match(configured.stderr, /selected mac-host /);
  assert.doesNotMatch(configured.stderr, /^HSTACK_PLACEMENT_EXCLUDED /m);
});

test('AUTO applies each worker resource-class allowlist before probing', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  fixture.config.targets[0].autoResourceClasses = ['validation'];
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));

  const run = args => {
    const result = spawnSync('/bin/sh', [launcher, ...args], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const payload = resourceClass => ['--', 'apps/stack/bin/hstack-exec',
    '--heavyweight-admission', '--class=' + resourceClass, '--', 'node', '-e', 'process.exit(0)'];

  const compilation = run(payload('compilation'));
  assert.equal(compilation.stdout, 'remote:roomy\n');
  assert.match(compilation.stderr, /target=starved reason=resource-class class=compilation/u);
  assert.doesNotMatch(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), /starved-host/u);

  assert.equal(run(payload('validation')).stdout, 'remote:starved\n');
  assert.equal(run(['--allow-target', '--target=starved', ...payload('compilation')]).stdout, 'remote:starved\n');

  const names = resourceClass => run(['--execution-workers=' + resourceClass]).stdout.split('\0')
    .filter((field, index) => field && index % 5 === 0);
  assert.deepEqual(names('gate-package-typecheck'), ['roomy']);
  assert.deepEqual(names('validation'), ['starved', 'roomy']);
});

test('AUTO routes opaque wrappers to general validation workers while preserving class exclusions', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  fixture.config.targets[0].autoResourceClasses = ['compilation'];
  fixture.config.targets[1].autoResourceClasses = ['validation'];
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));

  for (const args of [
    ['bash', '-c', 'set -euo pipefail\nnode "$1" "$2"', 'recap-requester', 'requester.mjs', 'home'],
    ['sh', '-c', 'exec "$@"', 'wrapper', 'requester'],
    ['node', '-e', 'process.exit(0)'],
    ['pnpm', 'exec', 'probe-command'],
  ]) {
    const result = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n', result.stderr);
    assert.match(result.stderr, /target=starved reason=resource-class class=validation/u);
  }
  const bootstrap = spawnSync('/bin/sh', [launcher, '--', 'pnpm', 'run', 'custom:script'], fixture.invocation);
  assert.notEqual(bootstrap.status, 0);
  assert.match(bootstrap.stderr, /target=roomy reason=resource-class class=dependency-install/u);
  const opaque = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.notEqual(opaque.status, 0);
  assert.match(opaque.stderr, /target=roomy reason=resource-class class=unclassified/u);
});

test('Git-tree worker selection uses AUTO capacity and leaves payload dispatch to the caller', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  fixture.config.targets[0].autoResourceClasses = ['validation'];
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));

  const args = [launcher, '--select-git-worker', '--',
    'apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=compilation', '--', 'node', '-e', 'process.exit(0)'];
  for (const dispatched of [false, true]) {
    const env = dispatched ? { ...fixture.invocation.env, HAPPIER_HSTACK_EXECUTION: '1' } : fixture.invocation.env;
    const result = spawnSync('/bin/sh', args, { ...fixture.invocation, env });
    assert.equal(result.status, 0, `dispatched=${dispatched} ${result.stderr}`);
    assert.equal(result.stdout, 'roomy\n');
    assert.match(result.stderr, /target=starved reason=resource-class class=compilation/u);
  }
  const worker = spawnSync('/bin/sh', args, {
    ...fixture.invocation, env: { ...fixture.invocation.env, HAPPIER_DEV_TARGET_EXECUTION: '1' },
  });
  assert.equal(worker.status, 75);
  assert.equal(worker.stdout, '');
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.doesNotMatch(trace, /dispatch:|starved-host/u);
});

test('Git-tree worker selection ranks a queued worktree behind an idle peer', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const sample = (await readFile(fixture.samplePath, 'utf8')).trimEnd();
  await writeFile(fixture.samplePath, sample + ' 0 28000000 0 8 0 8 0 28311552 0 0 6\n');
  const result = spawnSync('/bin/sh', [launcher, '--select-git-worker', '--',
    'apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=gate-entry-loads', '--', 'node', '-e', 'process.exit(0)'], {
    ...fixture.invocation,
    env: { ...fixture.invocation.env, HSTACK_EXEC_GIT_WORKER_LOCK_SCOPE: '.happier-stack/cache/commit-typecheck-worker/fixture/lane-entryloads/worktree.lock' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'roomy\n');
});

test('the worker connection query applies the dispatch pool and exclusions before SSH', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  fixture.config.targets[1].autoHostMemoryFloorKiB = 30 * 1024 * 1024;
  fixture.config.targets[1].hostDiskFloorBytes = 25_000_000_000;
  fixture.config.targets[1].executorRepoDir = '/worker/deployed-executor';
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const env = { ...fixture.invocation.env, HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: 'starved' };
  const result = spawnSync('/bin/sh', [launcher, '--execution-workers'], { ...fixture.invocation, env });
  assert.equal(result.status, 0, result.stderr);
  const fields = result.stdout.split('\0');
  assert.equal(fields.length, 6);
  assert.equal(fields[0], 'roomy');
  assert.equal(fields[1], 'roomy-host');
  assert.equal(fields[3], fixture.config.targets[1].cliHomeDir);
  assert.equal(fields[4], fixture.config.targets[1].remotePath.join(':'));
  const guarded = spawnSync('/bin/sh', [launcher, '--execution-workers-with-memory-floor=compilation'],
    { ...fixture.invocation, env });
  assert.equal(guarded.status, 0, guarded.stderr);
  assert.deepEqual(guarded.stdout.split('\0'), [...fields.slice(0, 5), '0', '']);
  const gitWorker = spawnSync('/bin/sh', [launcher, '--execution-workers-with-resource-floors=gate-entry-loads'],
    { ...fixture.invocation, env });
  assert.equal(gitWorker.status, 0, gitWorker.stderr);
  assert.deepEqual(gitWorker.stdout.split('\0'), [...fields.slice(0, 5), '0', '25000000000', '']);
  const endpoint = spawnSync('/bin/sh', [launcher, '--execution-worker-endpoints=gate-entry-loads'],
    { ...fixture.invocation, env });
  assert.equal(endpoint.status, 0, endpoint.stderr);
  assert.deepEqual(endpoint.stdout.split('\0'), [...fields.slice(0, 5), '', '25000000000',
    fixture.config.targets[1].executorRepoDir, '']);

  fixture.config.commandExecution = { mode: 'prefer-target', target: 'roomy', fallback: 'local' };
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const preferred = spawnSync('/bin/sh', [launcher, '--execution-worker-endpoints=gate-entry-loads'], fixture.invocation);
  assert.equal(preferred.status, 0, preferred.stderr);
  assert.equal(preferred.stdout, endpoint.stdout);
  assert.equal(await readFile(env.FIXTURE_TRACE, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }), '');
});

test('a focused primary permits only a mirror flush without dispatching the maintenance command', async t => {
  const { config, invocation, stackDir, configPath } = await memoryRoutingFixture(t);
  config.targets[1].focusedPrimary = true;
  await writeFile(configPath, JSON.stringify(config));
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
  const run = (...args) => spawnSync('/bin/sh', [launcher, '--allow-target', '--target', 'roomy', ...args], invocation);
  for (const args of [['--', 'true', 'extra'], ['--env=VAR=value', '--', 'true'], ['--', 'sh', '-c', 'true']]) {
    const refused = run(...args);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /focused primary/u);
  }
  const flushed = run('--', 'true');
  assert.equal(flushed.status, 0, flushed.stderr);
  const trace = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
  assert.deepEqual(trace.match(/^mutagen:sync flush .*$/gmu), [`mutagen:sync flush ${resolveMutagenSessionName('roomy', repoRoot)}`]);
  assert.doesNotMatch(trace, /^ssh:/mu);
  invocation.env.FAIL_FIXTURE_FLUSH = '1';
  const failed = run('--', 'true');
  assert.notEqual(failed.status, 0, failed.stderr);
  assert.doesNotMatch(await readFile(invocation.env.FIXTURE_TRACE, 'utf8'), /^ssh:/mu);
});

test('quick-test slots name their hosts and leave each host its other work', async t => {
  const { focusedSlotWorkers, exactConnections } = await import('../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const { config, invocation, stackDir, configPath } = await memoryRoutingFixture(t);
  config.commandExecution.targets = ['nl2', 'nl3'];
  config.targets.forEach((target, index) => {
    target.sshConfigFile = '/dev/null';
    target.name = config.commandExecution.targets[index];
  });
  config.targets[0].focusedPrimary = true;
  config.targets[1].focusedSlots = 8;
  config.targets[1].autoResourceClasses = ['runtime-build'];
  await writeFile(configPath, JSON.stringify(config));
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
  const hosts = await focusedSlotWorkers(repoRoot, invocation.env, 'focused-validation-ui');
  assert.deepEqual(hosts.map(({ name, connection }) => [name, connection.focusedSlots]), [['nl2', 16], ['nl3', 8]]);
  assert.deepEqual((await focusedSlotWorkers(repoRoot, invocation.env, 'focused-validation')).map(({ name }) => name), ['nl2', 'nl3'],
    'Server and Protocol test files share the slots');
  assert.deepEqual(await focusedSlotWorkers(repoRoot, invocation.env, 'runtime-build'), []);
  const names = async resource => (await exactConnections(repoRoot, invocation.env, resource)).workers.map(({ name }) => name);
  assert.deepEqual(await names('runtime-build'), ['nl3']);
  assert.deepEqual(await names('focused-validation-ui'), []);
});

test('a focused primary admits a class it lists only for the rolling type check', async t => {
  const { exactConnections } = await import('../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const { config, invocation, stackDir, configPath } = await memoryRoutingFixture(t);
  config.commandExecution.targets = ['nl2', 'nl3'];
  config.targets.forEach((target, index) => {
    target.sshConfigFile = '/dev/null';
    target.name = config.commandExecution.targets[index];
  });
  config.targets[0].focusedPrimary = true;
  config.targets[0].autoResourceClasses = ['gate-type-coherence'];
  config.targets[1].autoResourceClasses = ['gate-type-coherence', 'runtime-build'];
  await writeFile(configPath, JSON.stringify(config));
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
  const names = async (resource, env) => (await exactConnections(repoRoot, { ...invocation.env, ...env }, resource)).workers.map(({ name }) => name);
  const rolling = { HSTACK_EXEC_ROLLING_TYPES: '1' };
  assert.deepEqual(await names('gate-type-coherence', rolling), ['nl2', 'nl3']);
  assert.deepEqual(await names('runtime-build', rolling), ['nl3']);
  assert.deepEqual(await names('gate-type-coherence'), ['nl3']);
});

test('a focused primary is visible only to ordinary UI and CLI worktree endpoints', async t => {
  const { exactConnections } = await import('../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const { config, invocation, stackDir, configPath } = await memoryRoutingFixture(t);
  config.commandExecution.targets = ['nl1', 'nl2'];
  config.targets.forEach((target, index) => {
    target.sshConfigFile = '/dev/null';
    target.name = config.commandExecution.targets[index];
  });
  config.targets[1].focusedPrimary = true;
  await writeFile(configPath, JSON.stringify(config));
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
  const query = async (resource, request, pin) => (await exactConnections(repoRoot, invocation.env, resource, pin, request)).workers;
  const { CLI_SOURCE_ONLY_PREPARATION } = await import('../../cli/scripts/vitestPreparation.mjs');
  const green = 'a'.repeat(40);
  const ordinary = { focusedWorktree: true, green, tests: [], literalTests: ['case.test.ts'], component: 'apps/cli',
    cliTestPreparations: { [green]: { scope: CLI_SOURCE_ONLY_PREPARATION } } };
  for (const resource of ['focused-validation-cli', 'focused-validation-ui']) {
    assert.deepEqual((await query(resource)).map(w => w.name), ['nl1']);
    const pool = await query(resource, resource === 'focused-validation-cli' ? ordinary
      : { ...ordinary, component: 'apps/ui', cliTestPreparations: undefined });
    assert.deepEqual(pool.map(w => w.name), ['nl1', 'nl2']);
    assert.match(pool[1].connection.focusedPrimaryRepo, /\/repo\.git$/u);
    assert.equal(pool[0].connection.focusedPrimary, undefined);
  }
  for (const resource of ['focused-validation', 'dependency-install', 'qa-browser', 'runtime-build']) {
    assert.deepEqual((await query(resource, ordinary)).map(w => w.name), ['nl1']);
  }
  const cli = 'focused-validation-cli';
  assert.deepEqual(await query(cli, { ...ordinary, requiredTools: 'docker' }, ['nl2']), []);
  assert.deepEqual(await query(cli, { ...ordinary, queueFirst: true }, ['nl2']), []);
  const seed = { ...ordinary, seedFocusedCheckout: true };
  assert.deepEqual((await query(cli, seed)).map(w => w.name), ['nl1']);
  const [pinnedSeed] = await query(cli, { ...seed, queueFirst: true, seedFocusedCheckoutCount: 8 }, ['nl2']);
  assert.equal(pinnedSeed.name, 'nl2');
  assert.equal(pinnedSeed.connection.focusedPrimaryRepo, undefined);
  for (const preparation of [{ requiredTools: 'go', cliTestPreparations: { [green]: { scope: 'host-native' } } },
    { cliTestPreparations: undefined }]) {
    assert.deepEqual((await query(cli, { ...ordinary, ...preparation })).map(w => w.name), ['nl1']);
  }
  const pinned = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=nl2', '--', 'probe-command'], invocation);
  assert.notEqual(pinned.status, 0);
  assert.match(pinned.stderr, /focused primary/u);
});

test('exact inventory follows the repository Stack when another Stack claims the checkout', async t => {
  const { root, stackDir, config, invocation, binDir } = await memoryRoutingFixture(t);
  const checkout = join(root, 'renamed');
  const localLauncher = join(checkout, 'apps/stack/bin/hstack-exec');
  await mkdir(dirname(localLauncher), { recursive: true });
  await cp(launcher, localLauncher);
  await symlink(import.meta.dirname, join(checkout, 'apps/stack/scripts'), 'dir');
  await mkdir(join(checkout, '.git'));
  await writeFile(join(checkout, '.git/happier-stack-stackless-base'), 'primary\n');
  await writeFile(join(checkout, '.git/happier-stack-stackless-id'), '0123456789abcdef\n');
  // Keep the projection CLI's argv[1] and main module URL aligned through the symlink.
  await writeFile(join(binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} --preserve-symlinks-main "$@"\n`);
  const primary = join(dirname(stackDir), 'repo-primary-0123456789');
  await mkdir(primary);
  const pool = async (directory, target, repoRoot) => {
    const policy = { ...config, targets: [{ ...target, sshConfigFile: '/dev/null' }],
      commandExecution: { ...config.commandExecution, targets: [target.name] } };
    const configPath = join(directory, 'dev-targets.json');
    await writeFile(configPath, JSON.stringify(policy));
    await writeNativeProjectionFixture(join(directory, 'dev-target-exec-v1.sh'),
      renderNativeExecutionProjection(policy, { repoRoot, configPath }));
    return configPath;
  };
  const other = await pool(stackDir, config.targets[0], checkout);
  await pool(primary, config.targets[1], join(root, 'sibling'));
  const inventory = override => {
    const result = spawnSync('/bin/sh', [localLauncher, '--execution-worker-endpoints=focused-validation-ui'],
      { ...invocation, cwd: checkout, env: { ...invocation.env, HAPPIER_EXEC_CONFIG_PATH: override } });
    assert.equal(result.status, 0, result.stderr);
    return [...parseExecutionWorkerConnections(result.stdout, { endpoints: true }).keys()];
  };
  assert.deepEqual(inventory(undefined), ['roomy']);
  assert.deepEqual(inventory(other), ['starved']);
});

test('the exact endpoint inventory preserves zero disk floors and ignores legacy memory thresholds', async t => {
  const fixture = await memoryRoutingFixture(t);
  const [inherits, zero] = fixture.config.targets;
  for (const target of [inherits, zero]) target.sshConfigFile = '/dev/null';
  zero.autoHostMemoryFloorKiB = 0;
  zero.hostDiskFloorBytes = 0;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));

  // A v2 cache can be fresher than its controller files and represents both
  // cases as zero. The exact endpoint query must recover the configured input.
  const projection = renderNativeExecutionProjection(fixture.config, { repoRoot })
    .replace(/^HSTACK_EXEC_PROJECTION_VERSION='[23]'$/m, "HSTACK_EXEC_PROJECTION_VERSION='2'")
    .replace(/^((?:target_\d+_(?:auto_host_memory_floor_kib|host_disk_floor_bytes))=)''$/gm, "$1'0'");
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), projection);
  const legacy = spawnSync('/bin/sh', [launcher, '--execution-workers-with-resource-floors=gate-entry-loads'], fixture.invocation);
  assert.equal(legacy.status, 0, legacy.stderr);
  const legacyRows = parseExecutionWorkerConnections(legacy.stdout, { resourceFloors: true });
  assert.deepEqual([...legacyRows].map(([name, row]) => [name, row.hostMemoryFloorKiB, row.hostDiskFloorBytes]),
    [[inherits.name, undefined, 0], [zero.name, undefined, 0]]);

  const exact = spawnSync('/bin/sh', [launcher, '--execution-worker-endpoints=focused-validation'], fixture.invocation);
  assert.equal(exact.status, 0, exact.stderr);
  const endpoints = parseExecutionWorkerConnections(exact.stdout, { endpoints: true });
  assert.deepEqual([...endpoints].map(([name, row]) => [name, row.hostMemoryFloorKiB, row.hostDiskFloorBytes]),
    [[inherits.name, undefined, undefined], [zero.name, undefined, 0]]);
});

test('AUTO emits one typed exclusion per dropped candidate for fresh and retained probe failures', async t => {
  for (const [failure, expectedReason] of [
    ['dispatch-ssh', 'unreachable'], ['dispatch-sync', 'sync'], ['admission', 'admission'],
    ['fresh-unreachable', 'unreachable'], ['fresh-failed-probe', 'prerequisite'],
    ['memory-capacity', 'memory-capacity'],
  ]) await t.test(failure, async t => {
    const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
    const cacheDir = join(fixture.stackDir, 'dev-target-command-load-native');
    if (failure.startsWith('fresh-')) {
      // SSH is the genuine system boundary. A successful executable preflight
      // does not imply that the later load/admission observation can complete.
      const ssh = join(fixture.binDir, 'ssh');
      const status = failure === 'fresh-unreachable' ? 255 : 1;
      await executable(ssh, (await readFile(ssh, 'utf8')).replace('#!/bin/sh\n',
        `#!/bin/sh\ncase "$*" in *getconf*) case "$*" in *starved-host*) exit ${status} ;; esac ;; esac\n`));
    } else if (failure === 'memory-capacity') {
      // Physical capacity owns eligibility; current headroom only affects ranking.
      await writeFile(fixture.samplePath, '8 0.1 0.9 16000000 20 0 16000000 16777216 0 0 0 0 0 0 0 linux 16000000 0 16777216 0\n');
    } else {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(join(cacheDir, 'starved.cache'), `${Math.floor(Date.now() / 1000)} 0 - 1 ${failure}\n`);
    }
    const result = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs',
      '--noEmit', '-p', 'apps/ui/tsconfig.json'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n');
    assert.deepEqual(result.stderr.match(/^HSTACK_PLACEMENT_EXCLUDED target=starved reason=\S+ class=compilation-ui$/gm),
      [`HSTACK_PLACEMENT_EXCLUDED target=starved reason=${expectedReason} class=compilation-ui`]);
    assert.doesNotMatch(result.stderr, /^HSTACK_PLACEMENT_EXCLUDED target=roomy /m);
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy'],
      'a dropped candidate receives zero bootstrap or payload dispatches');
  });
});


for (const dispatcher of ['native', 'javascript']) {
  test(`AUTO ${dispatcher} places the reported saturated fleet by admission headroom`, async t => {
    const fixture = await memoryRoutingFixture(t);
    // Hold the external clock within one cache lifetime even on a busy host.
    await executable(join(fixture.binDir, 'date'), '#!/bin/sh\ncase "$*" in +%s) printf "1700000000\\n" ;; *) exec /bin/date "$@" ;; esac\n');
    fixture.config.targets[0].name = 'windows2-linux';
    fixture.config.targets[1].name = 'nl1';
    fixture.config.targets.push({ ...fixture.config.targets[0], name: 'linux1', ssh: 'linux1-host' });
    fixture.config.commandExecution.targets = ['windows2-linux', 'nl1', 'linux1'];
    await writeFile(fixture.configPath, JSON.stringify(fixture.config));
    await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
      renderNativeExecutionProjection(fixture.config, { repoRoot }));
    // OS/SSH boundary: reported 12/8/48 cores, 20/24/125 GiB total,
    // 1.3/1/13 GiB available, and 297/91/448 GiB queued. Achievable
    // capacity credits admitted residents; it cannot reclaim unrelated jobs.
    const sample = (cores, load, total, available, achievable, queued) => {
      const kib = gib => Math.round(gib * 1024 * 1024);
      return `${cores} ${load} ${available / total} 22000000 20 0 ${kib(available)} ${kib(total)} 0 0 0 0 0 0 0 linux ${kib(available)} 0 ${kib(achievable)} ${kib(queued)}`;
    };
    await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
printf 'ssh:%s\\n' "$*" >> "$FIXTURE_TRACE"
case "$*" in
  *getconf*) case "$*" in
    *starved-host*) printf '%s\\n' '${sample(12, 2.38, 20, 1.3, 16.9, 297)}' ;;
    *linux1-host*) printf '%s\\n' '${sample(8, 8, 24, 1, 16, 91)}' ;;
    *) printf '%s\\n' '${sample(48, 80, 125, 13, 40, 448)}' ;; esac ;;
  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;
  *) case "$*" in *starved-host*) name=windows2-linux ;; *linux1-host*) name=linux1 ;; *) name=nl1 ;; esac
     printf '%s\\n' "$name" >> "$DISPATCHES"
     printf 'remote:%s\\n' "$name" ;;
esac
`);
    const invoke = args => dispatcher === 'native'
      ? spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation)
      : spawnSync(process.execPath, [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', 'auto', '--', ...args], fixture.invocation);
    for (const args of [
      ['node', '--test', 'focused.test.mjs'],
      ['node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'],
    ]) {
      const before = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8').catch(() => '')).split('\n').filter(l => l.includes('getconf')).length;
      for (const cached of [false, true]) {
        const result = invoke(args);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, 'remote:nl1\n', `cached=${cached}: nl1 has headroom despite higher CPU load and more queued bytes`);
      }
      const after = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n').filter(l => l.includes('getconf')).length;
      assert.equal(after - before, 3, 'one fresh probe per candidate; warm selection adds no observation');
    }
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'),
      ['nl1', 'nl1', 'nl1', 'nl1'], 'saturated or unachievable workers receive zero preparation/payload dispatches');
  });
}

test('AUTO sends small suites to a free peer when the broker head reserves the other host', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 11600000, roomyLoad: 80 });
  // Unix socket paths must stay short even under a remote custody TMPDIR.
  const root = await mkdtemp('/tmp/happier-rank-');
  const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old.lock'),
    // OS boundary: reproduce nl1's physical sample while retaining real queue policy.
    sampleResources: async () => ({ availableMemoryKiB: 11600000, totalMemoryKiB: 33554432 }) });
  await broker.start();
  const head = createConnection(brokerAddress(root));
  t.after(async () => { head.destroy(); await broker.close(); await rm(root, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => { head.once('connect', resolve); head.once('error', reject); });
  head.write(JSON.stringify({ kind: 'acquire', className: 'compilation-ui', floorKiB: 27262976,
    pid: process.pid, repoDir: fixture.root, locks: [], env: {} }) + '\n');
  await waitForRuntime(() => broker.status().waitingCount === 1, () => 'the big head did not enter admission');
  const budget = broker.status();
  await writeFile(fixture.samplePath, `8 0.1 0.35 22000000 20 0 11600000 33554432 0 0 0 0 0 0 0 linux ${budget.unreservedMemoryKiB} 0 33554432 ${budget.queuedMemoryKiB}\n`);
  for (const cached of [false, true]) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n', `cached=${cached}: a fitting peer must precede the reserved head`);
  }
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy', 'roomy'],
    'a small suite must not spend preparation on the head-reserved host');
});

// P03-ADMISSION-PLACEMENT 2026-11-16. Probe fields 17-27: unreserved, dependency
// refresh, achievable, queued, total/reserved/unreserved/queued CPU, broker
// ceiling (its HSTACK_MEMORY_CAPACITY bound), projected start (ms) and the floor
// the broker would reserve for this command's identity.
const placementSample = ({ platform = 'linux', cores = 8, load = 0.1, runQueue = 0, availableKiB = 0, totalKiB = 33554432, unreservedKiB = 0,
  achievableKiB = 'unknown', queuedKiB = 0, ceilingKiB = 'unknown', expectedStartMs = 'unknown', identityFloorKiB = 'unknown', unreservedCpu = cores }) =>
  `${cores} ${load} ${availableKiB / totalKiB} 22000000 20 ${runQueue} ${availableKiB} ${totalKiB} 0 0 0 0 0 0 0 ${platform} ${unreservedKiB} 0 ${achievableKiB} ${queuedKiB} ${cores} 0 ${unreservedCpu} 0 ${ceilingKiB} ${expectedStartMs} ${identityFloorKiB}`;

async function placementFleet(t, samples, { diskFloors = {}, belowDiskFloor = true, includeLocal = false } = {}) {
  const fixture = await memoryRoutingFixture(t);
  await executable(join(fixture.binDir, 'date'), '#!/bin/sh\ncase "$*" in +%s) printf "1700000000\\n" ;; *) exec /bin/date "$@" ;; esac\n');
  const names = Object.keys(samples);
  fixture.config.targets = names.map(name => ({
    ...fixture.config.targets[0],
    name,
    ssh: `${name}-host`,
    hostDiskFloorBytes: diskFloors[name],
  }));
  fixture.config.commandExecution.targets = names;
  fixture.config.commandExecution.includeLocal = includeLocal;
  const lowDisk = join(fixture.root, 'below-disk-floor');
  if (belowDiskFloor) await writeFile(lowDisk, '');
  fixture.invocation.env.LOW_DISK = lowDisk;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
case "$*" in
${Object.entries(diskFloors).map(([name, floor]) => `  *${name}-host*--minimum-free-bytes=${floor}*)\n    if [ -e "$LOW_DISK" ]; then printf "%s\\n" 'HSTACK_WORKER_DISK_REFUSED filesystem=/mnt/c freeBytes=21440266240 floorBytes=${floor} requiredAdditionalBytes=1073741824' >&2; exit 76; fi\n    case "$*" in *getconf*) printf '%s\\n' '${samples[name]}' ;; esac ;;`).join('\n')}
  *getconf*) case "$*" in
${names.map(name => `    *${name}-host*) printf '%s\\n' '${samples[name]}' ;;`).join('\n')}
  esac ;;
  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;
  *) for name in ${names.join(' ')}; do case "$*" in *"$name-host"*) printf '%s\\n' "$name" >> "$DISPATCHES"; printf 'remote:%s\\n' "$name"; exit 0 ;; esac; done ;;
esac
`);
  return fixture;
}

const gibKiB = gib => Math.round(gib * 1024 * 1024);

test('exact tests and rolling packages rank by the admitted identity before transferring any tree', { skip: process.platform !== 'linux' }, async t => {
  const { runExactTreeValidation, workerCommitTypeCoherence, workerTreeRows } = await import('../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const { prepareExactTreeInput } = await import('../../../scripts/testing/lib/exactTreeInput.mjs');
  const idle = placementSample({ availableKiB: gibKiB(8), unreservedKiB: gibKiB(8), ceilingKiB: gibKiB(8) });
  const fixture = await placementFleet(t, {
    linux1: idle,
    nl3: placementSample({ availableKiB: gibKiB(16), unreservedKiB: gibKiB(16), ceilingKiB: gibKiB(32), load: 6 }),
  }, { diskFloors: { linux1: 1, nl3: 1 }, belowDiskFloor: false });
  for (const target of fixture.config.targets) target.sshConfigFile = '/dev/null';
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const controllerEnv = new Map([
    ['HOME', process.env.HOME],
    ['HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED', process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED],
  ]);
  process.env.HOME = fixture.root;
  delete process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED;
  t.after(() => {
    for (const [key, value] of controllerEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const repo = join(fixture.root, 'repo');
  const state = join(fixture.root, 'state');
  await mkdir(join(repo, 'apps/stack/bin'), { recursive: true });
  await mkdir(state);
  await executable(join(repo, 'apps/stack/bin/hstack-exec'), `#!/bin/sh
cd ${posixQuote(repoRoot)} && exec ${posixQuote(launcher)} "$@"
`);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'protocol.ssh.allow', 'never');
  await mkdir(join(repo, 'packages/tests'), { recursive: true });
  await writeFile(join(repo, 'packages/tests/package.json'), '{}');
  git('add', 'packages/tests/package.json');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'basis');
  const tree = git('rev-parse', 'HEAD^{tree}');
  for (const worker of fixture.config.commandExecution.targets) {
    await writeFile(join(state, `worker-${worker}-rolling-exact-tests.tip`), git('rev-parse', 'HEAD'));
    await writeFile(join(state, `worker-${worker}-rolling.tip`), git('rev-parse', 'HEAD'));
  }
  // SSH supplies a learned floor for this suite and stops at repository initialization.
  const ssh = join(fixture.binDir, 'ssh');
  await executable(`${ssh}.fixture`, await readFile(ssh, 'utf8'));
  await executable(ssh, `#!/bin/sh
case "$*" in
  *getconf*)
    printf '%s\\n' "$*" >> "$FIXTURE_TRACE"
    case "$*" in
      *linux1-host*"docker info"*) exit 127 ;;
      *HAPPIER_COMMIT_GATE_ARRIVED_AT=*1700000*HAPPIER_ADMISSION_SAMPLE_QUEUE_FIRST=*--identity-arg=vitest*)
        delay=60000
        case "$*" in
          *linux1-host*1700000000000*HAPPIER_ADMISSION_SAMPLE_QUEUE_FIRST=1*) delay=1000 ;;
          *linux1-host*) delay=900000 ;;
        esac
        printf '%s\\n' "${placementSample({ ceilingKiB: gibKiB(8), achievableKiB: gibKiB(8), expectedStartMs: '$delay', identityFloorKiB: gibKiB(2) })}"; exit 0 ;;
      *nl3-host*--class=gate-type-coherence*--identity-cwd=.*--projects=*apps/cli*apps/ui*packages/protocol*--identity-arg=node*--identity-arg=scripts/workspaces/checkCommitTypeCoherence.mjs*)
        printf '%s\\n' '${placementSample({ availableKiB: gibKiB(64), unreservedKiB: gibKiB(64), ceilingKiB: gibKiB(96), identityFloorKiB: gibKiB(44) })} 0 1'; exit 0 ;;
      *linux1-host*--class=compilation*--identity-cwd=.*--projects=.*--identity-arg=node*--identity-arg=scripts/workspaces/commitPackageTypecheck.mjs*)
        printf '%s\\n' '${placementSample({ ceilingKiB: gibKiB(20), identityFloorKiB: gibKiB(25) })} 0 0 waiting'; exit 0 ;;
      *linux1-host*--class=compilation*)
        printf '%s\\n' '${placementSample({ availableKiB: gibKiB(20), unreservedKiB: gibKiB(20), ceilingKiB: gibKiB(20) })}'; exit 0 ;;
      *linux1-host*--identity-cwd=apps/ui/sources*--projects=.*--identity-arg=vitest*)
        printf '%s\\n' '${placementSample({ ceilingKiB: gibKiB(8), identityFloorKiB: gibKiB(12) })} 0 0 waiting'; exit 0 ;;
    esac ;;
  *receive.denyNonFastForwards*) printf '%s\\n' "$*" >> "$DISPATCHES"; exit 1 ;;
esac
exec "${ssh}.fixture" "$@"
`);
  const warm = spawnSync('/bin/sh', [launcher, '--select-git-worker', '--',
    './apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=focused-validation-ui',
    '--identity-cwd=apps/ui/sources', '--projects=.', '--identity-arg=node', '--identity-arg=--test', '--', 'true'], fixture.invocation);
  assert.equal(warm.stdout, 'linux1\n', warm.stderr);
  await writeFile(fixture.invocation.env.FIXTURE_TRACE, '');
  for (const file of ['private-file.test.ts', 'another-file.test.ts']) {
    const result = await runExactTreeValidation({ repo, toolingTree: tree,
      env: { ...fixture.invocation.env, HAPPIER_COMMIT_TYPECHECK_DIR: state, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'linux1 nl3' },
      request: { green: tree, component: 'apps/ui/sources', resourceClass: 'focused-validation-ui',
        command: ['pnpm', 'exec', 'vitest', 'run', file] } });
    assert.deepEqual(result, { code: 'worker-git-push-failed', worker: 'nl3' });
  }
  assert.doesNotMatch(await readFile(fixture.invocation.env.DISPATCHES, 'utf8'), /linux1-host/);
  const probes = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.doesNotMatch(probes, /private-file|another-file/);
  // Both workers must answer the compact Vitest probe. A hard-capacity
  // result remains reusable across the two file paths of that identity.
  assert.match(probes, /linux1-host.*[\s\S]*--heavyweight-memory-sample[^\n]*--identity-arg=vitest/u);
  assert.match(probes, /nl3-host.*[\s\S]*--heavyweight-memory-sample[^\n]*--identity-arg=vitest/u);

  // Same suite, same warm probe cache. Only the older priority arrival beats nl3.
  for (const [arrival, queueFirst, worker] of [
    ['1700000000000', false, 'nl3'], ['1700000000000', true, 'linux1'], ['1700000001000', true, 'nl3'],
  ]) {
    await writeFile(fixture.invocation.env.DISPATCHES, '');
    const result = await runExactTreeValidation({ repo, toolingTree: tree,
      env: { ...fixture.invocation.env, HAPPIER_COMMIT_TYPECHECK_DIR: state,
        HAPPIER_COMMIT_TYPECHECK_WORKERS: 'linux1 nl3', HAPPIER_COMMIT_GATE_ARRIVED_AT: arrival },
      request: { green: tree, component: 'apps/ui/sources', resourceClass: 'focused-validation-ui',
        queueFirst, command: ['pnpm', 'exec', 'vitest', 'run', 'private-file.test.ts'] } });
    // Both transfers fail before the payload. The last fallback is not the first choice.
    assert.equal(result.code, 'worker-git-push-failed');
    const first = (await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).split('\n', 1)[0];
    assert.match(first, new RegExp(worker + '-host'));
  }

  // The cheaper worker lacks Docker. Even after a failed transfer it cannot be a fallback.
  await writeFile(fixture.invocation.env.DISPATCHES, '');
  const request = prepareExactTreeInput(repo, ['--base', tree, '--component', 'packages/tests', '--queue-first', '--',
    'env', 'MODE=test', 'node', 'scripts/run-extended-db-docker.mjs', '--db', 'postgres']);
  const database = await runExactTreeValidation({ repo, toolingTree: tree, request,
    env: { ...fixture.invocation.env, HAPPIER_COMMIT_TYPECHECK_DIR: state, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'linux1 nl3' } });
  assert.equal(database.code, 'worker-git-push-failed');
  const attempts = await readFile(fixture.invocation.env.DISPATCHES, 'utf8');
  assert.match(attempts, /nl3-host/);
  assert.doesNotMatch(attempts, /linux1-host/);

  // The generic compiler fits linux1 cold, but this package worker's measured peak exceeds its ceiling.
  await writeFile(fixture.invocation.env.DISPATCHES, '');
  const rolling = workerTreeRows({ repo, state, env: fixture.invocation.env, workers: ['linux1', 'nl3'] });
  await rolling(tree, ['packages/leaf'], 'base');
  const transfers = await readFile(fixture.invocation.env.DISPATCHES, 'utf8');
  assert.match(transfers, /nl3-host/);
  assert.doesNotMatch(transfers, /linux1-host/);

  // The compiler must reach transfer while its controller-only checker stays off the placement hot path.
  await writeFile(fixture.invocation.env.DISPATCHES, '');
  const coherence = workerCommitTypeCoherence({ repo, state, env: fixture.invocation.env, workers: ['nl3'] });
  await assert.rejects(() => coherence({ base: tree, tree, toolingTree: tree,
    projects: ['apps/cli', 'apps/ui', 'packages/protocol'], compilerClass: 'gate-type-coherence' }),
    /Full coherence unavailable on nl3 \(worker-git-push-failed\)/u);
  assert.match(await readFile(fixture.invocation.env.DISPATCHES, 'utf8'), /nl3-host/);
});

test('AUTO excludes only workers whose broker reports impossible capacity; low achievable memory queues', { skip: process.platform !== 'linux' }, async t => {
  // Reported 2026-11-16: nl1's achievable memory dipped below a UI compiler
  // floor and placement refused it, although its broker would admit it later.
  const fixture = await placementFleet(t, {
    // The broker reports a hard capacity refusal for the first host.
    'windows2-linux': placementSample({ totalKiB: gibKiB(25.4), availableKiB: gibKiB(8), achievableKiB: gibKiB(8.5), ceilingKiB: gibKiB(9), queuedKiB: gibKiB(10), expectedStartMs: 60_000 }) + ' 0 0 waiting',
    nl1: placementSample({ totalKiB: gibKiB(125), availableKiB: gibKiB(9), achievableKiB: gibKiB(9.5), ceilingKiB: gibKiB(100.2), queuedKiB: gibKiB(300), expectedStartMs: 3_600_000 }) + ' 0 1 waiting',
  });
  const result = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'apps/ui/tsconfig.json'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:nl1\n', 'a host that can hold the floor once its memory recovers waits; it is not refused');
  assert.match(result.stderr, /^HSTACK_PLACEMENT_EXCLUDED target=windows2-linux reason=memory-capacity class=compilation-ui\S*$/m);
});

test('unclassified AUTO placement records the executable family without command text', async t => {
  const fixture = await placementFleet(t, {
    nl1: placementSample({ availableKiB: gibKiB(16), unreservedKiB: gibKiB(16), achievableKiB: gibKiB(16) }),
  });
  const commandText = 'console.log("private-caller-input")';
  const result = spawnSync('/bin/sh', [launcher, '--', 'node', '-e', commandText], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  const log = await readFile(join(fixture.stackDir, 'dev-target-command-load-native/provenance.jsonl'), 'utf8');
  const row = log.trim().split('\n').map(line => JSON.parse(line)).find(entry => entry.phase === 'admitted');
  assert.equal(row.commandClass, 'unclassified');
  assert.equal(row.commandFamily, 'node');
  assert.equal(log.includes('private-caller-input'), false);
});

test('exact database runner placement needs a reachable Docker daemon on fresh and cached samples', { skip: process.platform === 'win32' }, async t => {
  for (const cached of [false, true]) {
    await t.test(cached ? 'daemon becomes unavailable after selection warms the load cache' : 'daemon unavailable before the first probe', async t => {
      const fixture = await placementFleet(t, {
        'fast-worker': placementSample({ load: 0.1, availableKiB: gibKiB(16) }),
        'ready-worker': placementSample({ load: 12, availableKiB: gibKiB(16) }),
      });
      const ssh = join(fixture.binDir, 'ssh');
      const normalSsh = join(fixture.binDir, 'normal-ssh');
      const unavailable = join(fixture.root, 'daemon-unavailable');
      const samples = join(fixture.root, 'load-samples');
      await executable(normalSsh, await readFile(ssh, 'utf8'));
      await executable(ssh, `#!/bin/sh
case "$*" in
  *getconf*) printf 'sample\\n' >> "$DOCKER_LOAD_SAMPLES" ;;
esac
case "$*" in
  *fast-worker-host*"docker info"*) [ ! -e "$DOCKER_DAEMON_UNAVAILABLE" ] || exit 1 ;;
esac
case "$*" in
  *getconf*) ;;
  *"docker info"*) exit 0 ;;
esac
exec ${JSON.stringify(normalSsh)} "$@"
`);
      const select = () => spawnSync('/bin/sh', [launcher, '--select-git-worker', '--',
        'node', 'packages/tests/scripts/run-extended-db-docker.mjs', '--db', 'postgres', '--mode', 'contract'], {
        ...fixture.invocation,
        env: { ...fixture.invocation.env, DOCKER_DAEMON_UNAVAILABLE: unavailable, DOCKER_LOAD_SAMPLES: samples },
      });
      if (cached) {
        const warm = select();
        assert.equal(warm.status, 0, warm.stderr);
        assert.equal(warm.stdout, 'fast-worker\n');
      }
      await writeFile(unavailable, '');
      const result = select();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'ready-worker\n', result.stderr);
      assert.match(result.stderr, /HSTACK_PLACEMENT_EXCLUDED target=fast-worker reason=prerequisite/);
      assert.equal(await readFile(samples, 'utf8'), 'sample\nsample\n', 'cached placement must reuse both load samples');
    });
  }
});

test('AUTO routes away when the remote disk check refuses its configured host floor', { skip: process.platform !== 'linux' }, async t => {
  const room = { availableKiB: gibKiB(16), unreservedKiB: gibKiB(16), achievableKiB: gibKiB(16),
    ceilingKiB: gibKiB(24) };
  const fixture = await placementFleet(t, {
    nl3: placementSample({ ...room, expectedStartMs: 0 }),
    nl1: placementSample({ ...room, expectedStartMs: 20_000 }),
  }, { diskFloors: { nl3: 25_000_000_000 } });
  const result = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:nl1\n');
});

test('placement excludes only the workers whose transport or disk probe failed', { skip: process.platform !== 'linux' }, async t => {
  const available = placementSample({ availableKiB: gibKiB(16) });
  const fixture = await placementFleet(t, {
    'closed-link': available,
    'low-disk': available,
    roomy: available,
  }, { diskFloors: { 'low-disk': 25_000_000_000 } });
  const ssh = join(fixture.binDir, 'ssh');
  const normalSsh = join(fixture.binDir, 'normal-ssh');
  await executable(normalSsh, await readFile(ssh, 'utf8'));
  await executable(ssh, `#!/bin/sh
case "$*" in
  *closed-link-host*getconf*)
    printf '%s\\n' 'Connection closed by 10.1.2.3 port 65535' >&2
    exit 255 ;;
  *low-disk-host*getconf*)
    printf '%s\\n' 'HSTACK_WORKER_DISK_REFUSED filesystem=/mnt/c freeBytes=21440266240 floorBytes=25000000000 requiredAdditionalBytes=1073741824' >&2
    exit 76 ;;
esac
exec ${JSON.stringify(normalSsh)} "$@"
`);
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:roomy\n');
  assert.match(result.stderr, /HSTACK_PLACEMENT_DISK target=low-disk filesystem=\/mnt\/c freeBytes=21440266240 floorBytes=25000000000 requiredAdditionalBytes=1073741824/);
  const exclusions = [...result.stderr.matchAll(/^HSTACK_PLACEMENT_EXCLUDED target=(\S+) reason=(\S+)/gm)]
    .map(([, target, reason]) => [target, reason]).sort();
  assert.deepEqual(exclusions, [['closed-link', 'unreachable'], ['low-disk', 'disk']]);
});

test('an unclassified AUTO cache hit rechecks the disk floor before dispatch', async t => {
  const fixture = await placementFleet(t, {
    nl3: placementSample({ availableKiB: gibKiB(16) }),
  }, { diskFloors: { nl3: 25_000_000_000 }, belowDiskFloor: false });
  const run = () => spawnSync('/bin/sh', [launcher, '--', 'node', '-e', 'console.log("ready")'], fixture.invocation);
  const warm = run();
  assert.equal(warm.status, 0, warm.stderr);
  assert.equal(warm.stdout, 'remote:nl3\n');

  await writeFile(fixture.invocation.env.LOW_DISK, '');
  const refused = run();
  assert.notEqual(refused.status, 0, refused.stderr);
  assert.match(refused.stderr, /^HSTACK_PLACEMENT_EXCLUDED target=nl3 reason=disk class=unclassified$/m);
  assert.match(refused.stderr, /HSTACK_PLACEMENT_DISK target=nl3 filesystem=\/mnt\/c freeBytes=21440266240 floorBytes=25000000000 requiredAdditionalBytes=1073741824/);
  assert.equal(await readFile(fixture.invocation.env.DISPATCHES, 'utf8'), 'nl3\n');

  await unlink(fixture.invocation.env.LOW_DISK);
  const recovered = run();
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(recovered.stdout, 'remote:nl3\n');
  assert.match(recovered.stderr, /selected nl3 .* cached\)/);
});

test('lightweight AUTO announces configured local selection after excluding every worker', async t => {
  const fixture = await placementFleet(t, {
    nl3: placementSample({ availableKiB: gibKiB(16) }),
  }, { diskFloors: { nl3: 25_000_000_000 }, includeLocal: true });
  const result = spawnSync('/bin/sh', [launcher, '--', 'node', '-e', 'console.log("local")'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^HSTACK_LOCAL_FALLBACK class=unclassified exclusions=nl3=disk$/m);
  assert.match(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), /^node:-e console\.log\("local"\)$/m);
  await assert.rejects(access(fixture.invocation.env.DISPATCHES), { code: 'ENOENT' });
});

test('AUTO ranks broker-admitted work by each broker\'s CPU, never by the instant run queue', { skip: process.platform !== 'linux' }, async t => {
  // nl3 2026-12-14: 69-236 runnable threads within 10 s while 46% of 128 cores idled.
  const room = { availableKiB: gibKiB(16), unreservedKiB: gibKiB(16), achievableKiB: gibKiB(16),
    ceilingKiB: gibKiB(24), expectedStartMs: 0 };
  const payload = ['--', 'node', '--test', 'focused.test.mjs'];
  const select = async samples => spawnSync('/bin/sh', [launcher, ...payload], (await placementFleet(t, samples)).invocation);
  const busyQueue = placementSample({ ...room, load: 0.1, runQueue: 12 });
  const peer = placementSample({ ...room, load: 70, cores: 48, runQueue: 5 });

  const queue = await select({ linux1: busyQueue, nl1: peer });
  assert.equal(queue.status, 0, queue.stderr);
  assert.equal(queue.stdout, 'remote:linux1\n', 'a long run queue with broker CPU room is no reason to move');
  assert.doesNotMatch(queue.stderr, /cpu-saturation/);

  const full = await select({ linux1: placementSample({ ...room, load: 0.1, runQueue: 12, unreservedCpu: 0 }), nl1: peer });
  assert.equal(full.status, 0, full.stderr);
  assert.equal(full.stdout, 'remote:nl1\n', 'a broker without CPU room ranks after one that has it');

  const alone = await select({ linux1: placementSample({ ...room, load: 0.1, runQueue: 12, unreservedCpu: 0 }) });
  assert.equal(alone.status, 0, alone.stderr);
  assert.equal(alone.stdout, 'remote:linux1\n', 'the job waits in the only broker instead of being refused');
});

test('Mac CPU saturation refuses pinned and automatic dispatch above 1.5 times its cores', async t => {
  const mac = { platform: 'darwin', cores: 18, totalKiB: gibKiB(128), availableKiB: gibKiB(60) };
  const hot = await placementFleet(t, { 'mac-host': placementSample({ ...mac, load: 27.1 }) });
  const payload = ['--', 'node', '--test', 'focused.test.mjs'];
  const pin = ['--allow-target', '--target=mac-host'];
  for (const placement of [pin, []]) {
    const result = spawnSync('/bin/sh', [launcher, ...placement, ...payload], hot.invocation);
    assert.equal(result.status, 75, result.stderr);
    assert.match(result.stderr, /target=mac-host reason=cpu-saturation.*load=27\.1.*limit=27/u);
    assert.equal(result.stdout, '');
  }
  await assert.rejects(access(hot.invocation.env.DISPATCHES), { code: 'ENOENT' });

  const hotWithPeer = await placementFleet(t, {
    'mac-host': placementSample({ ...mac, load: 27.1 }),
    nl1: placementSample({ availableKiB: gibKiB(16), unreservedKiB: gibKiB(16), achievableKiB: gibKiB(16) }),
  });
  const alternate = spawnSync('/bin/sh', [launcher, ...payload], hotWithPeer.invocation);
  assert.equal(alternate.status, 0, alternate.stderr);
  assert.match(alternate.stderr, /target=mac-host reason=cpu-saturation/u);
  assert.equal(await readFile(hotWithPeer.invocation.env.DISPATCHES, 'utf8'), 'nl1\n');

  const atLimit = await placementFleet(t, { 'mac-host': placementSample({ ...mac, load: 27 }) });
  const allowed = spawnSync('/bin/sh', [launcher, ...pin, ...payload], atLimit.invocation);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.stdout, 'remote:mac-host\n');
});

test('AUTO typecheck affinity requires the active worker to have a ready broker verdict', { skip: process.platform !== 'linux' }, async t => {
  const nl1 = { cores: 48, load: 75, availableKiB: gibKiB(18), unreservedKiB: gibKiB(4), totalKiB: gibKiB(125) };
  const nl3 = placementSample({ cores: 128, load: 35, availableKiB: gibKiB(120), unreservedKiB: gibKiB(120), totalKiB: gibKiB(251) }) + ' 0 1 ready';
  const healthyNl1 = placementSample({ ...nl1, availableKiB: gibKiB(45), unreservedKiB: gibKiB(45) }) + ' 0 1 ready';
  const waitingNl1 = placementSample({ ...nl1, expectedStartMs: 600_000 }) + ' 0 1 waiting';
  const fixture = await placementFleet(t, { nl1: waitingNl1, nl3 });
  for (const target of fixture.config.targets) target.autoHostMemoryFloorKiB = gibKiB(25);
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));

  const ssh = join(fixture.binDir, 'ssh');
  const transport = await readFile(ssh, 'utf8');
  const release = join(fixture.root, 'release-leader');
  const pausingTransport = transport.replace('>> "$DISPATCHES";', `>> "$DISPATCHES";
    if [ "\${HOLD_TYPECHECK-0}" = 1 ]; then
      printf 'remote:%s\\n' "$name"
      while [ ! -f "$RELEASE_TYPECHECK" ]; do sleep 0.02; done
      exit 0
    fi;`);
  await executable(ssh, pausingTransport);
  const args = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/cli/tsconfig.source.json'];
  const leader = spawn('/bin/sh', [launcher, '--allow-target', '--target=nl1', '--', ...args], {
    ...fixture.invocation, env: { ...fixture.invocation.env, HOLD_TYPECHECK: '1', RELEASE_TYPECHECK: release },
  });
  const completed = new Promise(resolve => leader.once('close', resolve));
  let output = '';
  leader.stdout.on('data', data => { output += data; });
  let errors = '';
  leader.stderr.on('data', data => { errors += data; });
  const follow = () => spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
  try {
    await waitForRuntime(() => output.includes('remote:nl1'), () => output + errors);
    const ready = follow();
    assert.equal(ready.status, 0, ready.stderr);
    assert.equal(ready.stdout, 'remote:nl3\n', 'a worker with room takes the follower');

    const cacheDir = join(fixture.stackDir, 'dev-target-command-load-native');
    await executable(ssh, pausingTransport.replace(waitingNl1, healthyNl1));
    await Promise.all(['nl1', 'nl3'].map(name => unlink(join(cacheDir, name + '.cache'))));
    const healthy = follow();
    assert.equal(healthy.status, 0, healthy.stderr);
    assert.equal(healthy.stdout, 'remote:nl1\n', 'when both brokers can admit the job the follower stays with its leader');
  } finally {
    await writeFile(release, '');
    await completed;
  }
});

test('AUTO ranks waiting workers by projected start, not by memory waves', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await placementFleet(t, {
    // Few waves of long jobs versus more waves of short ones.
    nl3: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(200), queuedKiB: gibKiB(8), expectedStartMs: 900_000 }),
    nl1: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(32), expectedStartMs: 60_000 }),
  });
  const controller = await isolatedRoutingController(fixture);
  const result = spawnSync('/bin/sh', [controller, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:nl1\n', 'the shortest projected start wins');
});

test('a warm unnamed web export probe keeps the broker queue projection', { skip: process.platform !== 'linux' }, async t => {
  const capacity = { totalKiB: gibKiB(128), achievableKiB: gibKiB(64), ceilingKiB: gibKiB(100) };
  const fixture = await placementFleet(t, {
    nl3: placementSample({ ...capacity, queuedKiB: gibKiB(8), expectedStartMs: 900_000 }),
    nl1: placementSample({ ...capacity, queuedKiB: gibKiB(32), expectedStartMs: 60_000 }),
  });
  for (const phase of ['cold', 'warm']) {
    const result = spawnSync('/bin/sh', [launcher, '--select-git-worker', '--',
      'node', 'apps/stack/scripts/build/build_source_web_ui.mjs', '{}'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'nl1\n', phase);
  }
});

test('AUTO ranks workers that can start now by current headroom despite different recorded run times', { skip: process.platform !== 'linux' }, async t => {
  const free = { availableKiB: gibKiB(35), unreservedKiB: gibKiB(35), achievableKiB: gibKiB(35),
    ceilingKiB: gibKiB(40), expectedStartMs: 0 };
  const fixture = await placementFleet(t, {
    nl3: placementSample({ ...free, cores: 128, load: 110 }),
    'mac3-linux': placementSample({ ...free, cores: 12, load: 1.7 }),
  });
  const nodeStub = join(fixture.binDir, 'node');
  await writeFile(nodeStub, (await readFile(nodeStub, 'utf8')).replace('  */native_execution_projection.mjs)',
    '  */execution_provenance.mjs|*/native_execution_projection.mjs)'));
  await mkdir(join(fixture.stackDir, 'dev-target-command-load-native'), { recursive: true });
  await writeFile(join(fixture.stackDir, 'dev-target-command-load-native', 'duration-projection.json'),
    JSON.stringify({ schemaVersion: 1, durations: {}, targets: {
      nl3: { 'full-validation': [337_139] },
      'mac3-linux': { 'full-validation': [1_297_547] },
    } }));
  const result = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:mac3-linux\n');
});

// P03-QUEUE-2 2026-11-17: linux1 (8 throttled threads) ran targeted validation
// at p50 178 s vs 51-62 s elsewhere and won placement on a short queue alone.
test('AUTO ranks waiting workers by projected finish: queue start plus that worker\'s own run time', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await placementFleet(t, {
    slow: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(4), expectedStartMs: 60_000 }),
    fast: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(8), expectedStartMs: 120_000 }),
  });
  // The fixture's node stub runs only named real modules; add the duration owner.
  const nodeStub = join(fixture.binDir, 'node');
  await writeFile(nodeStub, (await readFile(nodeStub, 'utf8')).replace('  */native_execution_projection.mjs)',
    '  */execution_provenance.mjs|*/native_execution_projection.mjs)'));
  const own = { 'targeted-validation': [600_000], 'full-validation': [600_000], validation: [600_000] };
  const quick = { 'targeted-validation': [30_000], 'full-validation': [30_000], validation: [30_000] };
  await mkdir(join(fixture.stackDir, 'dev-target-command-load-native'), { recursive: true });
  await writeFile(join(fixture.stackDir, 'dev-target-command-load-native', 'duration-projection.json'),
    JSON.stringify({ schemaVersion: 1, durations: {}, targets: { slow: own, fast: quick } }));
  const controller = await isolatedRoutingController(fixture);
  const result = spawnSync('/bin/sh', [controller, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:fast\n', 'a short queue on a slow worker finishes later');
});

test('AUTO projected finish uses each worker\'s median run time, so one long tail cannot outweigh its queue', { skip: process.platform !== 'linux' }, async t => {
  // 2026-12-14 19:17 UTC: nl3 projected its focused start 32 minutes before nl1, yet
  // its full-validation p99 (79 min, median 2.4 min) sent the run to nl1's longer queue.
  const fixture = await placementFleet(t, {
    tail: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(8), expectedStartMs: 60_000 }),
    steady: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(4), expectedStartMs: 1_200_000 }),
  });
  const nodeStub = join(fixture.binDir, 'node');
  await writeFile(nodeStub, (await readFile(nodeStub, 'utf8')).replace('  */native_execution_projection.mjs)',
    '  */execution_provenance.mjs|*/native_execution_projection.mjs)'));
  const runs = durations => ({ 'targeted-validation': durations, 'full-validation': durations, validation: durations });
  await mkdir(join(fixture.stackDir, 'dev-target-command-load-native'), { recursive: true });
  await writeFile(join(fixture.stackDir, 'dev-target-command-load-native', 'duration-projection.json'),
    JSON.stringify({ schemaVersion: 1, durations: {}, targets: {
      tail: runs([30_000, 30_000, 30_000, 4_800_000]), steady: runs([30_000, 30_000, 30_000, 30_000]) } }));
  const result = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:tail\n', 'the worker that starts 19 minutes sooner at the same typical speed wins');
});

// P03-INFRA-SWEEP 2026-11-17: nl1's shared telemetry read "unknown" queue in
// 33 of 60 one-second samples while its broker held 83 waiters (735 GiB). Light
// probes rewrote it; heavy placement then read a zero backlog and piled onto nl1.
test('AUTO light observation keeps the last measured broker queue for heavy placement', { skip: process.platform !== 'linux' }, async t => {
  const queuedKiB = gibKiB(735);
  const fixture = await placementFleet(t, {
    nl1: placementSample({ achievableKiB: gibKiB(86), ceilingKiB: gibKiB(100), queuedKiB, expectedStartMs: 3_600_000 }),
  });
  const heavy = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(heavy.status, 0, heavy.stderr);
  const telemetryPath = join(fixture.stackDir, 'dev-target-command-load-native/nl1.telemetry');
  // The lightweight remote probe emits placeholders for unmeasured broker fields.
  const ssh = join(fixture.binDir, 'ssh');
  await writeFile(ssh, (await readFile(ssh, 'utf8')).replace(/printf '%s\\n' '8 [^']*'/, `printf '%s\\n' '8 0.1 0.5 22000000 20 0 ${gibKiB(64)} 33554432 0 0 0 0 0 0 0 linux ${gibKiB(64)} 0 unknown unknown unknown unknown unknown unknown unknown unknown unknown'`));
  const light = spawnSync('/bin/sh', [launcher, '--', 'cat', 'source'], fixture.invocation);
  assert.equal(light.status, 0, light.stderr);
  const fields = (await readFile(telemetryPath, 'utf8')).trim().split(/\s+/);
  assert.equal(fields[6], String(gibKiB(64)), 'host facts follow the newest observation');
  assert.equal(fields[19], String(queuedKiB), 'an observation that did not measure the queue keeps the measured one');
  assert.equal(fields[25], '3600000', 'and its projected start');
});

test('AUTO sends test overflow to a Mac only while every Linux worker would queue, and keeps compilers on Linux', { skip: process.platform !== 'linux' }, async t => {
  const busy = placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(32), expectedStartMs: 600_000 });
  const mac = placementSample({ platform: 'darwin', cores: 18, load: 4, totalKiB: gibKiB(128), availableKiB: gibKiB(60), unreservedKiB: gibKiB(60) });
  const fixture = await placementFleet(t, { nl1: busy, 'mac-host': mac });
  const test = () => spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  const overflow = test();
  assert.equal(overflow.status, 0, overflow.stderr);
  assert.equal(overflow.stdout, 'remote:mac-host\n', 'a queued Linux fleet overflows tests to the Mac');
  const compiler = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'apps/ui/tsconfig.json'], fixture.invocation);
  assert.equal(compiler.status, 0, compiler.stderr);
  assert.equal(compiler.stdout, 'remote:nl1\n', 'compilers are not Mac overflow');
  // 2026-11-17 live: a test run whose placement needs a package build is a build.
  const build = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'apps/stack/scripts/utils/dev_targets/config.test.mjs'], fixture.invocation);
  assert.equal(build.status, 0, build.stderr);
  assert.equal(build.stdout, 'remote:nl1\n', 'package builds are not Mac overflow');
  // 2026-11-17 live: with mac-host in the pool, light (unclassified) commands
  // competed by load and 24 went to the Mac. It takes test overflow only.
  const lightFleet = await placementFleet(t, { nl1: placementSample({ load: 7, achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100) }), 'mac-host': mac });
  assert.equal(spawnSync('/bin/sh', [launcher, '--', 'probe-command'], lightFleet.invocation).stdout, 'remote:nl1\n',
    'light commands never go to the Mac');
  const fitting = await placementFleet(t, {
    nl1: placementSample({ achievableKiB: gibKiB(16), ceilingKiB: gibKiB(100), unreservedKiB: gibKiB(8), expectedStartMs: 0 }), 'mac-host': mac });
  const linux = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fitting.invocation);
  assert.equal(linux.stdout, 'remote:nl1\n', 'a Linux worker that can start now precedes the Mac');
  const loaded = await placementFleet(t, { nl1: busy, 'mac-host': placementSample({ platform: 'darwin', cores: 18, load: 244, totalKiB: gibKiB(128), availableKiB: gibKiB(60), unreservedKiB: gibKiB(60) }) });
  assert.equal(spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], loaded.invocation).stdout, 'remote:nl1\n',
    'a Mac whose run queue exceeds its cores takes no overflow');
});

test('Darwin test placement preserves the emergency headroom', { skip: process.platform !== 'linux' }, async t => {
  const linux = placementSample({ totalKiB: gibKiB(128), achievableKiB: gibKiB(64), queuedKiB: gibKiB(32),
    expectedStartMs: 600_000 });
  const mac = { platform: 'darwin', cores: 18, load: 4, totalKiB: gibKiB(128) };
  for (const [memoryGiB, selected] of [[8, 'nl1'], [16, 'mac-host']]) {
    const room = gibKiB(memoryGiB);
    const fixture = await placementFleet(t, { nl1: linux,
      'mac-host': placementSample({ ...mac, availableKiB: room, unreservedKiB: room }) });
    const payload = ['--', 'node', '--test', 'focused.test.mjs'];
    const result = spawnSync('/bin/sh', [launcher, ...payload], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `remote:${selected}\n`);
    const pinned = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', ...payload], fixture.invocation);
    if (selected === 'mac-host') {
      assert.equal(pinned.status, 0, pinned.stderr);
      assert.equal(pinned.stdout, 'remote:mac-host\n');
    } else {
      assert.equal(pinned.status, 75, pinned.stderr);
      assert.equal(pinned.stdout, '');
      assert.match(pinned.stderr, /target=mac-host reason=memory-headroom/u);
    }
  }
});

// P03-SPLIT-AUDIT-A P1-5: a Mac that cannot take a heavy command reported no
// projection, which turned projected-finish placement off for every Linux worker.
test('AUTO keeps projected-finish placement for heavy commands a Mac in the pool cannot take', { skip: process.platform !== 'linux' }, async t => {
  const mac = placementSample({ platform: 'darwin', cores: 18, load: 4, totalKiB: gibKiB(128), availableKiB: gibKiB(60), unreservedKiB: gibKiB(60) });
  const fixture = await placementFleet(t, {
    nl3: placementSample({ achievableKiB: gibKiB(40), ceilingKiB: gibKiB(200), queuedKiB: gibKiB(8), expectedStartMs: 900_000 }),
    nl1: placementSample({ achievableKiB: gibKiB(40), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(32), expectedStartMs: 60_000 }),
    'mac-host': mac,
  });
  const compiler = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'apps/ui/tsconfig.json'], fixture.invocation);
  assert.equal(compiler.status, 0, compiler.stderr);
  assert.equal(compiler.stdout, 'remote:nl1\n', 'the shortest projected start wins with the Mac in the pool');
  assert.match(compiler.stderr, /^HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=overflow-only class=compilation-ui\S*$/m);
});

// P03-SPLIT-AUDIT-A P1-4: placement sized a command by its class floor (compilation-ui-tsrs,
// 10 GiB) while each broker reserves the identity's recorded peak, so a worker that
// would admit the command at once was refused or demoted. The probe names the command's
// identity and each worker's broker answers with the floor it would reserve.
test('AUTO sizes a heavy command by the floor each worker\'s broker would reserve for its identity', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await placementFleet(t, {
    small: placementSample({ totalKiB: gibKiB(25), availableKiB: gibKiB(8), unreservedKiB: gibKiB(8), achievableKiB: gibKiB(8.5),
      ceilingKiB: gibKiB(9), expectedStartMs: 0, identityFloorKiB: gibKiB(4) }),
    big: placementSample({ totalKiB: gibKiB(125), achievableKiB: gibKiB(40), ceilingKiB: gibKiB(100), queuedKiB: gibKiB(64),
      expectedStartMs: 3_600_000, identityFloorKiB: gibKiB(4) }),
  });
  const ssh = join(fixture.binDir, 'ssh');
  const trace = join(fixture.root, 'probes.log');
  await writeFile(`${ssh}.real`, await readFile(ssh, 'utf8'));
  await executable(`${ssh}.real`, await readFile(ssh, 'utf8'));
  await executable(ssh, `#!/bin/sh\ncase "$*" in *getconf*) printf '%s\\n' "$*" >> ${JSON.stringify(trace)} ;; esac\nexec ${JSON.stringify(`${ssh}.real`)} "$@"\n`);
  const args = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'apps/ui/tsconfig.json'];
  const result = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:small\n', 'a worker whose broker would admit this identity now is not refused by the class floor');
  const probes = await readFile(trace, 'utf8');
  assert.match(probes, /--heavyweight-memory-sample/);
  for (const option of ['--class=compilation-ui-tsrs', ...args.map(arg => `--identity-arg=${arg}`)]) {
    assert.ok(probes.includes(option), `the broker sample names the routed identity (${option})`);
  }
});

test('S1b AUTO picks the worker that can grant the named compiler before transferring', { skip: process.platform !== 'linux' }, async t => {
  const identity = { resourceClass: 'compilation', component: '.', entry: 'node compiler.mjs',
    projects: ['.'], floorKiB: gibKiB(17), autoHostMemoryFloorKiB: 0 };
  const hostAnswer = async (availableGiB, load) => {
    const root = await mkdtemp('/tmp/s1b-router-');
    const availableMemoryKiB = gibKiB(availableGiB);
    const totalMemoryKiB = gibKiB(80);
    const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old.lock'),
      readCpuCapacity: () => 128, readCpuPressure: () => 0,
      sampleResources: ({ slots }) => readAdmissionMemorySample({ slots,
        readMemory: () => ({ availableMemoryKiB, totalMemoryKiB, hostAvailableMemoryKiB: availableMemoryKiB,
          hostTotalMemoryKiB: totalMemoryKiB }), readProcesses: () => new Map() }) });
    t.after(async () => { await broker.close(); await rm(root, { recursive: true, force: true }); });
    await broker.start();
    const answer = await requestAdmissionSample(root, { kind: 'sample', identity });
    return placementSample({ cores: 128, load, availableKiB: answer.hostAvailableMemoryKiB,
      totalKiB: totalMemoryKiB, unreservedKiB: answer.unreservedMemoryKiB, ceilingKiB: answer.totalMemoryKiB,
      achievableKiB: answer.achievableMemoryKiB, identityFloorKiB: answer.identityFloorKiB,
      expectedStartMs: answer.expectedStartMs ?? 'unknown' })
      + ` 0 ${Number(answer.identityMemoryCapacityFits)} ${answer.placementFit ?? 'unknown'}`;
  };
  const fixture = await placementFleet(t, { tight: await hostAnswer(16, 0), fitting: await hostAnswer(32, 90) });
  for (const target of fixture.config.targets) target.autoHostMemoryFloorKiB = gibKiB(45);
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const ssh = join(fixture.binDir, 'ssh');
  const trace = join(fixture.root, 's1b-samples.log');
  await executable(`${ssh}.real`, await readFile(ssh, 'utf8'));
  await executable(ssh, `#!/bin/sh\ncase "$*" in *getconf*) printf '%s\\n' "$*" >> ${JSON.stringify(trace)} ;; esac\nexec ${JSON.stringify(`${ssh}.real`)} "$@"\n`);
  for (const script of ['compiler.mjs', 'compiler.mjs', 'second-compiler.mjs']) {
    const result = spawnSync('/bin/sh', [launcher, '--select-git-worker', '--', launcher, '--heavyweight-admission',
      '--class=compilation', '--identity-cwd=.', '--projects=.', '--identity-arg=node',
      `--identity-arg=${script}`, '--', 'true'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'fitting\n', `${script}: pick the worker that reports a ready broker verdict`);
  }
  assert.match(await readFile(trace, 'utf8'), /--identity-arg=second-compiler\.mjs/u);
});


test('exact compiler placement skips a hard-capacity refusal and keeps a temporarily busy worker', {
  skip: process.platform !== 'linux',
}, async t => {
  const floor = gibKiB(17);
  const linux1 = placementSample({ totalKiB: 31_954_856, availableKiB: gibKiB(24), unreservedKiB: gibKiB(24),
    ceilingKiB: gibKiB(24), identityFloorKiB: floor, expectedStartMs: 0 });
  const nl3 = placementSample({ totalKiB: gibKiB(125), availableKiB: gibKiB(16), unreservedKiB: gibKiB(8),
    ceilingKiB: gibKiB(100), identityFloorKiB: floor, expectedStartMs: 600_000 });
  // SSH supplies the broker's identity-scoped hard-capacity answer (field 29).
  const fixture = await placementFleet(t, { linux1: linux1 + ' 0 0', nl3: nl3 + ' 0 1' });
  const args = ['--select-git-worker', '--', './apps/stack/bin/hstack-exec',
    '--heavyweight-admission', '--class=compilation', '--identity-cwd=.', '--projects=.',
    '--identity-arg=node', '--identity-arg=scripts/workspaces/commitPackageTypecheck.mjs',
    '--', 'true'];
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = spawnSync('/bin/sh', [launcher, ...args], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'nl3\n', result.stderr);
    assert.match(result.stderr, /HSTACK_PLACEMENT_EXCLUDED target=linux1 reason=memory-capacity/);
  }
});

test('AUTO probes and books a prepared start with a consistent admission identity', { skip: process.platform !== 'linux' }, async t => {
  const declared = ['--identity-cwd=apps/cli', '--projects=apps/cli', '--identity-arg=happier-prepared-daemon-start'];
  const fallbackEntry = '--identity-arg=./apps/stack/bin/hstack-exec';
  for (const [description, identity, expected, excluded] of [
    ['explicit entry', declared, declared, /--identity-arg=\.\/apps\/stack\/bin\/hstack-exec/u],
    ['projects only', ['--projects=apps/cli'],
      ['--projects=.', fallbackEntry], /(?<!=)--projects=apps\/cli/u],
  ]) await t.test(description, async t => {
    const fixture = await placementFleet(t, {
      nl3: placementSample({ availableKiB: gibKiB(8), unreservedKiB: gibKiB(8),
        achievableKiB: gibKiB(8), ceilingKiB: gibKiB(8), identityFloorKiB: gibKiB(2), expectedStartMs: 0 }),
    });
    const ssh = join(fixture.binDir, 'ssh');
    const trace = join(fixture.root, 'prepared-start-ssh.log');
    await executable(`${ssh}.real`, await readFile(ssh, 'utf8'));
    await executable(ssh, `#!/bin/sh
case "$*" in *getconf*|*remote_execution_custody.sh*) printf '%s\\n' "$*" >> ${JSON.stringify(trace)} ;; esac
exec ${JSON.stringify(`${ssh}.real`)} "$@"
`);
    const result = spawnSync('/bin/sh', [launcher, '--', './apps/stack/bin/hstack-exec',
      '--heavyweight-admission', '--class=validation', ...identity, '--', 'bash', '-c', 'true'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:nl3\n');
    const requests = (await readFile(trace, 'utf8')).split('\n');
    const probe = requests.find(line => line.includes('--heavyweight-memory-sample'));
    const booking = requests.map(line => /--heavyweight-admission (.*?) -- bash -c /u.exec(line)?.[1]).find(Boolean);
    assert.ok(probe, 'AUTO asks the broker to size a named validation identity');
    assert.ok(booking, 'AUTO books validation through the worker admission owner');
    for (const request of [probe, booking]) {
      assert.ok(request.includes('--class=validation'));
      for (const option of expected) assert.ok(request.includes(option), option);
      assert.doesNotMatch(request, excluded);
    }
  });
});

test('routed admission carries the authoritative checkout tree across a Git-free mirror', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await placementFleet(t, {
    nl1: placementSample({ availableKiB: gibKiB(16), unreservedKiB: gibKiB(16), achievableKiB: gibKiB(16) }),
  });
  const tree = 'b'.repeat(40);
  await executable(join(fixture.binDir, 'git'), `#!/bin/sh
case "$*" in *rev-parse*HEAD*) printf '%s\\n' '${tree}' ;; *) exec /usr/bin/git "$@" ;; esac
`);
  const ssh = join(fixture.binDir, 'ssh');
  const trace = join(fixture.root, 'admission-payload.log');
  await executable(`${ssh}.real`, await readFile(ssh, 'utf8'));
  await executable(ssh, `#!/bin/sh
case "$*" in *'--heavyweight-admission '*) printf '%s\\n' "$*" >> ${JSON.stringify(trace)} ;; esac
exec ${JSON.stringify(`${ssh}.real`)} "$@"
`);
  const result = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:nl1\n');
  const payload = await readFile(trace, 'utf8');
  assert.ok(payload.includes('HAPPIER_ADMISSION_SOURCE_TREE=') && payload.includes(tree), 'the worker receives the controller tree');
});

for (const dispatcher of ['native', 'javascript']) {
  test(`AUTO ${dispatcher} ranks preparation-only demand by broker headroom before dispatch`, async t => {
    const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
    const args = ['sh', '-c', 'node scripts/workspaces/runTypeScriptCli.mjs -p apps/ui/tsconfig.source.json && echo done'];
    const policy = await resolvePackageCommandPolicy(args, { repoRoot, cwd: repoRoot, env: fixture.invocation.env });
    const floor = resolveHeavyweightMemoryFloorKiB(policy.placementHeavyClass);
    await writeFile(fixture.samplePath, `8 0.1 0.99 22000000 20 0 28000000 33554432 0 0 0 0 0 0 0 linux ${floor - 1} 0 33554432 0\n`);
    for (const cached of [false, true]) {
      const result = dispatcher === 'native'
        ? spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation)
        : spawnSync(process.execPath, [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', 'auto', '--', ...args], fixture.invocation);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n', `cached=${cached}: preparation must reach a fitting worker`);
    }
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy', 'roomy'],
      'a worker without room receives zero preparation or payload dispatches');
  });
}

test('AUTO uses cached broker CPU headroom without another host observation', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
  await writeFile(fixture.samplePath, '8 0.1 0.99 22000000 20 0 28000000 33554432 0 0 0 0 0 0 0 linux 28000000 0 33554432 0 8 8 0 0\n');
  for (const cached of [false, true]) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n', `cached=${cached}: available CPU precedes a full CPU reservation`);
  }
  const observations = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n')
    .filter(line => line.startsWith('ssh:') && line.includes('getconf'));
  assert.equal(observations.length, 2, 'one existing observation per candidate, then zero fresh observations for cached placement');
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy', 'roomy']);
});

test('AUTO ranks remote queued class demand behind free capacity for fresh and cached samples', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
  const queuedKiB = 85 * resolveHeavyweightMemoryFloorKiB('runtime-build');
  await writeFile(fixture.samplePath, `8 0.1 0.99 22000000 20 0 28000000 33554432 0 0 0 0 0 0 0 linux 28000000 0 33554432 ${queuedKiB}\n`);
  for (const admissionClass of ['runtime-build', 'compilation-server', 'compilation-ui', 'package-dist']) {
    for (const cached of [false, true]) {
      const result = spawnSync('/bin/sh', [launcher, '--', './apps/stack/bin/hstack-exec', '--heavyweight-admission',
        `--class=${admissionClass}`, '--machine=worker', '--', 'probe-command'], fixture.invocation);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n', `${admissionClass}, cached=${cached}: queued envelopes must participate in placement`);
    }
  }
  const preparationDispatches = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n')
    .filter(line => line.startsWith('ssh:') && line.includes('starved-host') && line.includes('remote_execution_custody.sh'));
  assert.equal(preparationDispatches.length, 0, 'no heavyweight preparation or payload may reach the deeply queued worker');
  const light = spawnSync('/bin/sh', [launcher, '--', 'cat', 'source'], fixture.invocation);
  assert.equal(light.status, 0, light.stderr);
  assert.equal(light.stdout, 'remote:starved\n', 'queued heavyweight demand does not consume lightweight capacity');
});

test('AUTO queued demand remains authoritative over warm typecheck affinity', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 40000000, totalKiB: 45000000,
    roomyAvailableKiB: 40000000, roomyTotalKiB: 45000000, roomyLoad: 12 });
  await writeFile(fixture.samplePath, `8 0.1 0.99 22000000 20 0 40000000 45000000 0 0 0 0 0 0 0 linux 40000000 0 45000000 ${85 * resolveHeavyweightMemoryFloorKiB('runtime-build')}\n`);
  const args = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/cli/tsconfig.source.json'];
  const warm = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', ...args], fixture.invocation);
  assert.equal(warm.status, 0, warm.stderr);
  assert.equal(warm.stdout, 'remote:starved\n', 'an explicit pin keeps its selected worker');
  const automatic = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
  assert.equal(automatic.status, 0, automatic.stderr);
  assert.equal(automatic.stdout, 'remote:roomy\n', 'compiler warmth must not hide the live queue');
});

test('AUTO remote probe carries real native waiter demand into its cached sample', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await holdNativeAdmissionFixtureMemory(t, { ...native, env: fixture.invocation.env }, { totalKiB: 28311552, availableKiB: 0 });
  const queued = spawn('/bin/sh', [native.launcher, '--heavyweight-admission', '--class=runtime-build', '--machine=worker',
    '--', '/usr/bin/true'], { ...fixture.invocation, stdio: 'ignore' });
  const queuedExit = new Promise(resolve => queued.once('close', resolve));
  t.after(async () => { if (queued.exitCode === null && queued.signalCode === null) queued.kill('SIGTERM'); await queuedExit; });
  await waitForRuntime(async () => (await native.brokerStatus()).waitingCount === 1, () => 'real socket demand did not reach the broker');
  const ssh = join(fixture.binDir, 'ssh');
  const transport = await readFile(ssh, 'utf8');
  await executable(ssh, transport.replace('      *starved-host*) cat "$STARVED_SAMPLE" ;;',
    `      *starved-host*) for arg in "$@"; do remote=$arg; done; PATH=/usr/bin:/bin; export PATH; remote=$(printf "%s" "$remote" | sed 's|${repoRoot}/apps/stack/bin/hstack-exec|${native.launcher}|g'); eval "$remote" ;;`));
  const light = spawnSync('/bin/sh', [launcher, '--', 'cat', 'source'], fixture.invocation);
  assert.equal(light.status, 0, light.stderr);
  const lightSample = (await readFile(join(fixture.stackDir, 'dev-target-command-load-native/starved.telemetry'), 'utf8')).trim().split(/\s+/);
  assert.equal(lightSample[18], 'unknown', 'a lightweight observation must not shift missing achievable capacity into a numeric field');
  assert.equal(lightSample[19], 'unknown', 'a lightweight observation has not measured the queue');
  const invoke = () => spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  const fresh = invoke();
  assert.equal(fresh.status, 0, fresh.stderr);
  const sample = (await readFile(join(fixture.stackDir, 'dev-target-command-load-native/starved.telemetry'), 'utf8')).trim().split(/\s+/);
  assert.equal(Number(sample[19]), resolveHeavyweightMemoryFloorKiB('runtime-build'), `the real producer must reach the placement consumer: ${sample.join(' ')}`);
  const probesBefore = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n').filter(line => line.includes('getconf')).length;
  const cached = invoke();
  assert.equal(cached.status, 0, cached.stderr);
  assert.equal((await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n').filter(line => line.includes('getconf')).length,
    probesBefore, 'queue telemetry reuses the existing TTL without another load probe');
});

test('AUTO ranks deeply queued demand behind idle capacity before preparation', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
  const queuedKiB = 85 * resolveHeavyweightMemoryFloorKiB('runtime-build');
  await writeFile(fixture.samplePath, `8 0.1 0.99 22000000 20 0 28000000 33554432 0 0 0 0 0 0 0 linux 28000000 0 16777216 ${queuedKiB}\n`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n');
  }
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy', 'roomy']);
});

test('native launcher ranks reserved memory below the class floor behind a fitting worker', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
  // The transport supplies the admission owner's observed unreserved budget;
  // classification, cached scoring and selection execute the real launcher.
  await writeFile(fixture.samplePath, '8 0.1 0.99 22000000 20 0 28000000 28311552 0 0 0 0 0 0 0 linux 9437184\n');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'], fixture.invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n', 'CPU-idle worker without room for the class must rank behind a fitting worker, including from cache');
  }
  const light = spawnSync('/bin/sh', [launcher, '--', 'cat', 'source'], fixture.invocation);
  assert.equal(light.status, 0, light.stderr);
  assert.equal(light.stdout, 'remote:starved\n', 'heavy reservations must not exclude lightweight work');
});

test('automatic placement flushes an eligible no-watch first-cycle worker before dispatch', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const marker = join(fixture.root, 'flushed');
  await executable(join(fixture.binDir, 'mutagen'), [
    '#!/bin/sh',
    'printf "mutagen:%s\\n" "$*" >> "$FIXTURE_TRACE"',
    'case "$2" in',
    '  flush) : > "$FIRST_CYCLE_MARKER" ;;',
    '  list)',
    '    scanned=0; cycles=0',
    '    if [ -e "$FIRST_CYCLE_MARKER" ]; then scanned=1; cycles=1; fi',
    '    printf "%s|Watching|false|true|%s|0/0|0/0|true|%s|0/0|0/0|active|%s|ok|0|0|WatchModeNoWatch|WatchModeNoWatch\\n" "$3" "$scanned" "$scanned" "$cycles" ;;',
    'esac',
  ].join('\n'));
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
    ...fixture.invocation, env: { ...fixture.invocation.env, FIRST_CYCLE_MARKER: marker },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected starved /);
  assert.equal(result.stdout.trim(), 'remote:starved');
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.ok(trace.indexOf('mutagen:sync flush') < trace.lastIndexOf('remote_execution_custody.sh'), trace);
  assert.equal((trace.match(/mutagen:sync flush/g) ?? []).length, 1);
});

for (const { problem, flushes, selectRoomy = false, projectEvidence = false } of [
  { problem: 'unable to relocate staged file: file exists', flushes: 1 },
  { problem: 'unable to swap file: unable to set staged file permissions: unable to set permission bits: chmod /staging/evidence: no such file or directory', flushes: 2, projectEvidence: true },
  { problem: 'unable to swap file: unable to set staged file permissions: unable to set permission bits: chmod /staging/source: no such file or directory', flushes: 3 },
  { problem: 'unable to set staged file permissions: chmod /staging/source: no such file or directory', flushes: 3, selectRoomy: true },
]) test(projectEvidence ? 'automatic placement settles project evidence churn arising during its flush with one rescan'
  : selectRoomy ? 'automatic placement never flushes an unselected transient mirror'
  : flushes === 1 ? 'automatic placement recovers a transient staged-file problem in its requested cycle'
    : 'automatic placement reports a remaining staged-file problem after its requested cycle', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  if (!selectRoomy && flushes > 2) {
    fixture.config.commandExecution.targets = ['starved'];
    await writeFile(fixture.configPath, JSON.stringify(fixture.config));
    await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  }
  if (selectRoomy) {
    const sample = (await readFile(fixture.samplePath, 'utf8')).trim().split(' ');
    sample[1] = '200';
    await writeFile(fixture.samplePath, sample.join(' ') + '\n');
  }
  const marker = join(fixture.root, 'collision-cleared');
  await executable(join(fixture.binDir, 'mutagen'), [
    '#!/bin/sh',
    'printf "mutagen:%s\\n" "$*" >> "$FIXTURE_TRACE"',
    'case "$2" in',
    '  flush) [ "$3" != happier-starved ] || printf "cycle\\n" >> "$COLLISION_MARKER"; printf "\\rForcing synchronization cycle for session fixture\\r" ;;',
    '  list)',
    '    transition=0/0',
    `    if [ "$3" = happier-starved ] && [ "$(wc -l < "$COLLISION_MARKER" 2>/dev/null || printf 0)" -lt ${flushes} ]${projectEvidence ? ' && [ -e "$COLLISION_MARKER" ]' : ''}; then transition=1/0; fi`,
    `    printf "%s|${projectEvidence ? 'Scanning' : 'Watching'}|false|true|1|0/0|0/0|true|1|0/0|%s|active|2|ok|0|0\\n" "$3" "$transition"`,
    `    [ "$transition" = 0/0 ] || printf '%s\\n' ${posixQuote(`${projectEvidence ? '.project/plans/2026-10-23-calm-shell/lanes/ATMOS-DARK-captures/matrix.json' : 'fixture/source.mjs'}|${problem}`)} ;;`,
    'esac',
  ].join('\n'));
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
    ...fixture.invocation, env: { ...fixture.invocation.env, COLLISION_MARKER: marker },
  });
  const unresolved = !selectRoomy && flushes > 2;
  assert.equal(result.status, unresolved ? 1 : 0, result.stderr);
  assert.equal(result.stdout.trim(), unresolved ? '' : selectRoomy ? 'remote:roomy' : 'remote:starved',
    `an unresolved transfer must settle before dispatch while recovery preserves load-based selection: ${result.stderr}`);
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  if (selectRoomy) {
    assert.equal((trace.match(/mutagen:sync flush happier-starved\b/g) ?? []).length, 0,
      'an unselected mirror must not hold placement behind its rescan barrier');
    await assert.rejects(access(marker), { code: 'ENOENT' });
    return;
  }
  assert.match(result.stderr, /needs a fresh scan/);
  assert.match(result.stderr, /Forcing synchronization cycle/, 'flush progress must stay observable on the diagnostic stream');
  if (unresolved) {
    assert.match(result.stderr, /HSTACK_SYNC_PROBLEM:.*fixture\/source\.mjs/);
    assert.doesNotMatch(trace, /remote_execution_custody\.sh/);
  } else {
    assert.ok(trace.indexOf('mutagen:sync flush') < trace.lastIndexOf('remote_execution_custody.sh'), trace);
  }
  assert.equal((trace.match(/mutagen:sync flush/g) ?? []).length, Math.min(flushes, 2),
    'the selected worker crosses its requested cycle and at most one classified rescan');
});

test('remote admission state failure is typed before payload dispatch', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-admission-io-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await installNativeAdmissionFixture({ root });
  await fixture.setMemoryObservation({ availableMemoryKiB: null, totalMemoryKiB: 0 });
  const result = spawnSync('/bin/sh', [fixture.launcher, '--heavyweight-admission', '--failure-id=native-io-test', '--', '/bin/sh', '-c', 'echo unexpected-payload'], {
    cwd: root, encoding: 'utf8', env: executionNeutralEnv,
  });
  assert.equal(result.status, 75, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^HSTACK_ADMISSION_UNAVAILABLE:native-io-test$/m);
});

test('automatic placement reroutes admission I/O failure with unavailable TTL and preserves payload exit 75', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" != : ] || exit 0',
    'case "$*" in',
    '  *getconf*) case "$*" in *starved-host*) cat "$STARVED_SAMPLE" ;; *) printf "8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 0 linux\\n" ;; esac ;;',
    '  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    '  *starved-host*)',
    '    case "$*" in *remote_execution_custody.sh*) ;; *) exit 0 ;; esac',
    '    printf "starved\\n" >> "$DISPATCHES"',
    '    for argument in "$@"; do remote=$argument; done',
    '    id=$(printf "%s\\n" "$remote" | sed -n "s/.*--failure-id=\\(native-[A-Za-z0-9_-]*\\).*/\\1/p")',
    '    printf "HSTACK_ADMISSION_UNAVAILABLE:%s\\n" "$id" >&2',
    '    exit 75 ;;',
    '  *) printf "roomy\\n" >> "$DISPATCHES"; printf "payload-result\\n"; exit "${PAYLOAD_EXIT-0}" ;;',
    'esac',
    '',
  ].join('\n'));
  const first = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /payload-result/);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved', 'roomy']);
  const second = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], {
    ...fixture.invocation, env: { ...fixture.invocation.env, PAYLOAD_EXIT: '75' },
  });
  assert.equal(second.status, 75, second.stderr);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved', 'roomy', 'roomy']);
});

test('AUTO disk readiness excludes exhausted workers before sync or queue and recovers after space returns', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const full = join(fixture.root, 'full');
  await writeFile(full, '');
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/sh',
    'printf "ssh:%s\\n" "$*" >> "$FIXTURE_TRACE"',
    'case "$*" in',
    ' *getconf*)',
    '  case "$*" in *starved-host*)',
    '   case "$*" in *worker_disk_budget.mjs*--check*) [ ! -e "$FULL_DISK" ] || exit 76 ;; esac',
    '   cat "$STARVED_SAMPLE" ;;',
    '   *) printf "8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 0 linux\\n" ;; esac ;;',
    ' *remote_execution_custody.sh*)',
    '  case "$*" in *starved-host*) name=starved ;; *) name=roomy ;; esac',
    '  printf "%s\\n" "$name" >> "$DISPATCHES"; printf "payload:%s\\n" "$name" ;;',
    ' *) exit 0 ;;',
    'esac', '',
  ].join('\n'));
  const invocation = { ...fixture.invocation, env: { ...fixture.invocation.env, FULL_DISK: full } };
  const run = () => spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], invocation);
  const rejected = run();
  assert.equal(rejected.status, 0, rejected.stderr);
  assert.equal(rejected.stdout.trim(), 'payload:roomy');
  assert.match(rejected.stderr, /target=starved reason=disk/);
  assert.deepEqual((await readFile(invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy'],
    'zero sync/preparation/admission dispatches to the exhausted worker');
  await unlink(full);
  const recovered = run();
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(recovered.stdout.trim(), 'payload:starved', 'disk refusal must not poison the recovered worker');
});

test('automatic disk rejection reroutes only this class and cannot replay a started payload', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12, fallback: 'local' });
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    ' *getconf*) case "$*" in *starved-host*) cat "$STARVED_SAMPLE" ;; *) printf "8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 0 linux\\n" ;; esac ;;',
    ' *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    ' *remote_execution_custody.sh*)',
    '  case "$*" in *starved-host*) name=starved ;; *) name=roomy ;; esac',
    '  printf "%s\\n" "$name" >> "$DISPATCHES"',
    '  case "$*" in *starved-host*--heavyweight-admission*)',
    '    for argument in "$@"; do remote=$argument; done',
    '    id=$(printf "%s\\n" "$remote" | sed -n "s/.*--failure-id=\\(native-[A-Za-z0-9_-]*\\).*/\\1/p")',
    '    printf "HSTACK_ADMISSION_DISK:%s\\n" "$id" >&2; exit 75 ;;',
    '  esac',
    '  printf "payload:%s\\n" "$name"; exit "${PAYLOAD_EXIT-0}" ;;',
    ' *) exit 0 ;;',
    'esac', '',
  ].join('\n'));
  const heavy = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(heavy.status, 0, heavy.stderr);
  assert.match(heavy.stderr, /disk budget rejected/);
  assert.match(heavy.stdout, /payload:roomy/);
  const search = spawnSync('/bin/sh', [launcher, '--', 'cat', 'source'], fixture.invocation);
  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stdout, /payload:starved/, 'build disk rejection must not exclude a source search');
  const failedPayload = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], {
    ...fixture.invocation, env: { ...fixture.invocation.env, PAYLOAD_EXIT: '75' },
  });
  assert.equal(failedPayload.status, 75, failedPayload.stderr);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved', 'roomy', 'starved', 'starved', 'roomy']);
});

test('automatic capacity rejection reroutes without poisoning another invocation or replaying a started payload', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    ' *getconf*) case "$*" in *starved-host*) cat "$STARVED_SAMPLE" ;; *) printf "8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 0 linux\\n" ;; esac ;;',
    ' *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    ' *remote_execution_custody.sh*)',
    '  case "$*" in *starved-host*) name=starved ;; *) name=roomy ;; esac',
    '  printf "%s\\n" "$name" >> "$DISPATCHES"',
    '  if [ "$name" = starved ] || [ "${ALL_CAPACITY-0}" = 1 ]; then',
    '    for argument in "$@"; do remote=$argument; done',
    '    id=$(printf "%s\\n" "$remote" | sed -n "s/.*--failure-id=\\(native-[A-Za-z0-9_-]*\\).*/\\1/p")',
    '    printf "HSTACK_ADMISSION_CAPACITY:%s\\n" "$id" >&2; exit 75',
    '  fi',
    '  printf "payload:%s\\n" "$name"; exit "${PAYLOAD_EXIT-0}" ;;',
    ' *) exit 0 ;;',
    'esac', '',
  ].join('\n'));
  for (const payloadExit of [0, 75]) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], {
      ...fixture.invocation, env: { ...fixture.invocation.env, PAYLOAD_EXIT: String(payloadExit) },
    });
    assert.equal(result.status, payloadExit, result.stderr);
    assert.match(result.stderr, /physical memory capacity.*re-evaluating automatic placement/);
    assert.equal(result.stdout, 'payload:roomy\n');
  }
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved', 'roomy', 'starved', 'roomy']);
  const pinned = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(pinned.status, 75, pinned.stderr);
  assert.equal(pinned.stdout, '');
  assert.doesNotMatch(pinned.stderr, /re-evaluating automatic placement/);
  const allRefused = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'focused.test.mjs'], {
    ...fixture.invocation, env: { ...fixture.invocation.env, ALL_CAPACITY: '1' },
  });
  assert.equal(allRefused.status, 1, allRefused.stderr);
  assert.match(allRefused.stderr, /no configured worker has enough physical RAM for this command class/);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'),
    ['starved', 'roomy', 'starved', 'roomy', 'starved', 'starved', 'roomy'], 'each incapable worker is tried once, without capacity re-polls');
});

test('QA host observations bypass sync and heavyweight owners while browser placement keeps native memory ranking', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t);
  await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  // The SSH boundary executes the real worker command. Mutagen is deliberately
  // unavailable, and both workers retain real, live native admission owners.
  await executable(join(fixture.binDir, 'mutagen'), '#!/bin/sh\nprintf "mutagen:%s\\n" "$*" >> "$FIXTURE_TRACE"\nexit 1\n');
  const before = {};
  for (const [name, worker] of Object.entries(fixture.workers)) {
    before[name] = await worker.brokerStatus();
  }
  // Classification is the first gate: a broken classification must fail here
  // rather than leave the test queued behind its deliberately held owners.
  for (const command of [
    ...Object.values(HOST_OBSERVATION_PROGRAMS).map(program => ['node', '-e', program]),
    [launcher, '--heavyweight-memory-sample'],
  ]) {
    const policy = await resolvePackageCommandPolicy(command, { repoRoot, cwd: repoRoot });
    assert.equal(policy.commandClass, 'host-observation');
    assert.equal(policy.heavyClass, '');
    assert.equal(policy.bootstrap, '0');
    assert.equal(policy.workspaceSync, '0');
  }
  for (const command of [
    ['node', '-e', HOST_OBSERVATION_PROGRAMS.identity + ';console.log("extra")'],
    [launcher, '--heavyweight-memory-sample', 'extra'],
    [launcher, '--heavyweight-admission', '--class=compilation', '--', launcher, '--heavyweight-memory-sample'],
  ]) {
    const policy = await resolvePackageCommandPolicy(command, { repoRoot, cwd: repoRoot });
    assert.equal(policy.workspaceSync, '1', 'only exact read-only programs can skip source synchronization');
  }
  const controller = await installNativeAdmissionFixture({ root: join(fixture.root, 'controller-admission') });
  await controller.setMemoryObservation({ availableMemoryKiB: 28311552, totalMemoryKiB: 28311552 });
  const control = await controller.brokerStatus();
  const admittedProbe = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runAdmissionCommand } from ${JSON.stringify(pathToFileURL(controller.admissionClientPath).href)};
    process.exitCode = await runAdmissionCommand({
      root: ${JSON.stringify(controller.admissionRoot)}, className: 'native-source-test',
      floorKiB: 1048576, machine: 'fixture',
      repoDir: ${JSON.stringify(repoRoot)}, cacheBaseDir: ${JSON.stringify(fixture.root)},
      command: '/bin/sh', args: ${JSON.stringify([launcher, '--local', '--local-reason=observe a managed QA host',
        '--', '/bin/sh', '-c', '[ -n "$HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT$HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN" ] || exit 93; exec "$@"', 'probe',
        launcher, '--allow-target', '--target=starved', '--', 'node', '-e', HOST_OBSERVATION_PROGRAMS.identity])}, env: process.env,
    });
  `], fixture.invocation);
  assert.equal(admittedProbe.status, 0, admittedProbe.stderr);
  assert.equal(JSON.parse(admittedProbe.stdout.trim().slice('HSTACK_QA_HOST='.length)).remote, true);
  await waitForRuntime(async () => (await controller.brokerStatus()).activeCount === 0, () => 'controller admission did not settle');
  assert.equal((await controller.brokerStatus()).sampleCount, control.sampleCount + 2,
    'only the enclosing controller run acquires and releases admission');

  const producer = join(fixture.root, 'stacks', 'producer');
  await mkdir(producer, { recursive: true });
  await writeFile(join(producer, 'dev-targets.json'), JSON.stringify(fixture.config));
  const observations = [];
  const result = await resolveControlledQaBrowserTarget({ stackName: 'qa', sourceDir: repoRoot,
    env: { ...fixture.invocation.env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'producer',
      HAPPIER_STACK_QA_BROWSER_TARGETS: 'starved,roomy' } }, {
    runCaptureResult: async (command, args, options) => {
      const observed = spawnSync(command, args, { ...fixture.invocation, ...options, encoding: 'utf8' });
      assert.equal(observed.status, 0, observed.stderr);
      const host = JSON.parse(observed.stdout.trim().slice('HSTACK_QA_HOST='.length));
      const targetArg = args.find(arg => arg.startsWith('--target='));
      assert.ok(targetArg, 'each browser host observation names its target');
      observations.push({ target: targetArg.slice('--target='.length), ...host });
      return { ok: observed.status === 0, out: observed.stdout, err: observed.stderr, exitCode: observed.status };
    }, logger: { warn() {} },
  });
  assert.equal(observations.length, 2);
  assert.ok(observations.every(host => host.remote && Number.isSafeInteger(host.unreservedMemoryKiB)));
  const best = observations.reduce((left, right) => right.unreservedMemoryKiB > left.unreservedMemoryKiB ? right : left);
  assert.equal(result.target.name, best.target);
  for (const args of [[], ['--allow-target', '--target=starved']]) {
    const sampled = spawnSync('/bin/sh', [launcher, ...args, '--', fixture.workers.starved.launcher, '--heavyweight-memory-sample'], fixture.invocation);
    assert.equal(sampled.status, 0, sampled.stderr);
    assert.ok(Number.isSafeInteger(JSON.parse(sampled.stdout).unreservedMemoryKiB));
  }
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.deepEqual(trace.match(/mutagen:|--heavyweight-admission|remote_dependency_bootstrap|remote_validation_preparation|remote_execution_custody/g) ?? [], [],
    'host observations perform zero sync, admission, dependency preparation, or command custody operations');
  for (const [name, worker] of Object.entries(fixture.workers)) {
    assert.deepEqual(await worker.brokerStatus(), before[name], 'QA observations do not resample or mutate admitted broker work');
  }
});

test('native capacity sample exposes the achievable memory computed by admission', async t => {
  const fixture = await memoryRoutingFixture(t);
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(fixture.binDir, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "5242880 28311552\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  const result = spawnSync('/bin/sh', [native.launcher, '--heavyweight-memory-sample'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  const sample = JSON.parse(result.stdout);
  assert.equal(sample.achievableMemoryKiB, sample.availableMemoryKiB);
  assert.equal(sample.achievableMemoryKiB, 5242880, 'unmanaged resident memory cannot be credited as reclaimable');
});

test('native nonblocking admission certifies capacity refusal without certifying state failure', async (t) => {
  const fixture = await memoryRoutingFixture(t);
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  const belowFloorKiB = resolveHeavyweightMemoryFloorKiB('validation') - 1;
  await executable(join(fixture.binDir, 'awk'), `#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "${belowFloorKiB} ${belowFloorKiB}\\n" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n`);
  const result = spawnSync('/bin/sh', [native.launcher, '--heavyweight-admission', '--no-wait', '--class=validation', '--failure-id=busy-test', '--', '/usr/bin/printf', 'unexpected'], fixture.invocation);
  assert.equal(result.status, 75, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^HSTACK_ADMISSION_CAPACITY:busy-test$/m);
  const sample = await native.brokerStatus();
  assert.equal(sample.totalMemoryKiB, belowFloorKiB);
  assert.equal(sample.availableMemoryKiB, belowFloorKiB);
  assert.doesNotMatch(result.stderr, /HSTACK_ADMISSION_UNAVAILABLE/);
});

async function installBusyAdmissionTransport(fixture) {
  // SSH is the process boundary. The native busy certification is exercised
  // separately above; no selector or admission domain logic is substituted.
  await executable(join(fixture.binDir, 'ssh'), [
    '#!/bin/sh',
    'printf "ssh:%s\\n" "$*" >> "$FIXTURE_TRACE"',
    'case "$*" in',
    ' *getconf*) case "$*" in *starved-host*) cat "$STARVED_SAMPLE" ;; *) printf "8 12 0.9 22000000 20 0 28000000 30000000 0 0 0 0 0 0 0 linux\\n" ;; esac ;;',
    ' *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    ' *)',
    '  case "$*" in *remote_execution_custody.sh*) ;; *) exit 0 ;; esac',
    '  case "$*" in *starved-host*) name=starved ;; *) name=roomy ;; esac',
    '  printf "%s\\n" "$name" >> "$DISPATCHES"',
    '  attempts=$(wc -l < "$DISPATCHES")',
    '  case "$*" in',
    '   *--no-wait*)',
    '    if [ "$name" = starved ] || [ "$attempts" -le "${BUSY_ATTEMPTS-0}" ]; then',
    '     for argument in "$@"; do remote=$argument; done',
    '     id=$(printf "%s\\n" "$remote" | sed -n "s/.*--failure-id=\\([A-Za-z0-9_-]*\\).*/\\1/p")',
    '     printf "[preferred-execution] heavyweight admission refused (HSTACK_MEMORY_BUSY)\\n" >&2',
    '     printf "HSTACK_ADMISSION_BUSY:%s\\n" "$id" >&2',
    '     exit 75',
    '    fi ;;',
    '   *) printf "[preferred-execution] waiting for heavyweight admission on pinned fixture\\n" >&2 ;;',
    '  esac',
    '  if [ -n "${FIFO_CENSUS-}" ]; then',
    '    for entry in "${HAPPIER_EXEC_CONFIG_PATH%/*}/dev-target-command-load-native/"*; do',
    '      if [ -p "$entry" ]; then printf "%s\\n" "$entry"; fi',
    '    done > "$FIFO_CENSUS"',
    '  fi',
    '  if [ -n "${CUSTODY_EOF_MARKER-}" ]; then',
    '    : > "$CUSTODY_READ_MARKER"',
    '    cat >/dev/null || exit 97',
    '    : > "$CUSTODY_EOF_MARKER"',
    '    exit 0',
    '  fi',
    '  printf "payload:%s\\n" "$name"; exit "${PAYLOAD_EXIT-0}" ;;',
    'esac', '',
  ].join('\n'));
}

test('a nested queue-first option refuses before any worker dispatch', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--',
    'apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=focused-validation',
    '--queue-first', '--', 'bash', '-c', 'true'], fixture.invocation);
  assert.equal(result.status, 64, result.stderr);
  assert.match(result.stderr, /--queue-first must be on the outer hstack-exec/);
});

test('automatic admission waits on the selected worker and preserves payload status', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const controller = await isolatedRoutingController(fixture);
  await installBusyAdmissionTransport(fixture);
  for (const payloadExit of [0, 75]) {
    const result = spawnSync('/bin/sh', [controller, '--', 'node', '--test', 'focused.test.mjs'], {
      ...fixture.invocation, env: { ...fixture.invocation.env, PAYLOAD_EXIT: String(payloadExit) }, timeout: 15_000,
    });
    assert.equal(result.status, payloadExit, result.stderr);
    assert.equal(result.stdout, 'payload:starved\n');
    assert.doesNotMatch(result.stderr, /HSTACK_ADMISSION_BUSY:/);
  }
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved', 'starved']);
  const pinned = spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved', '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout, 'payload:starved\n');
  assert.match(pinned.stderr, /waiting for heavyweight admission on pinned/);
  const commands = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n').filter(line => line.includes('remote_execution_custody.sh') && line.includes('--heavyweight-admission'));
  assert.doesNotMatch(commands[0], /--no-wait/);
  assert.doesNotMatch(commands.at(-1), /--no-wait/);
});

test('keeps live custody and admission stderr FIFOs out of execution provenance', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const controller = await isolatedRoutingController(fixture);
  await installBusyAdmissionTransport(fixture);
  const census = join(fixture.root, 'fifo-census.txt');
  const result = spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved', '--', 'node', '--test', 'focused.test.mjs'], {
    ...fixture.invocation, env: { ...fixture.invocation.env, FIFO_CENSUS: census }, timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'payload:starved\n');
  assert.equal(await readFile(census, 'utf8'), '');
});

test('private custody delivers EOF and reaps FIFOs after controller SIGKILL', async (t) => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const controller = await isolatedRoutingController(fixture);
  await installBusyAdmissionTransport(fixture);
  const ready = join(fixture.root, 'custody-script-read');
  const eof = join(fixture.root, 'custody-eof');
  const argv = [controller, '--allow-target', '--target=starved', '--', 'node', '--test', 'focused.test.mjs'];
  const child = spawn('/bin/sh', argv, {
    ...fixture.invocation,
    env: { ...fixture.invocation.env, CUSTODY_READ_MARKER: ready, CUSTODY_EOF_MARKER: eof },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const exited = new Promise(resolve => child.once('exit', (_code, signal) => resolve(signal)));
  const exists = file => access(file).then(() => true, () => false);
  await waitForRuntime(async () => await exists(ready) || child.exitCode !== null, () => stderr);
  assert.equal(child.exitCode, null, stderr);
  const directories = (await readdir(fixture.stackDir)).filter(name => name.startsWith('controller-custody.tmp.'));
  assert.equal(directories.length, 1);
  const directory = join(fixture.stackDir, directories[0]);
  assert.deepEqual((await readdir(directory)).sort(), ['admission-error.pipe', 'lifetime.pipe']);
  assert.equal((await lstat(directory)).mode & 0o777, 0o700);
  assert.equal(await exists(eof), false);
  child.kill('SIGKILL');
  assert.equal(await exited, 'SIGKILL');
  await waitForRuntime(() => exists(eof), () => 'SSH transport never saw custody EOF');
  const next = spawnSync('/bin/sh', argv, { ...fixture.invocation, timeout: 15_000 });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(await exists(directory), false);
});

test('AUTO queue selection excludes a worker whose final sync flush fails', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 12 });
  const controller = await isolatedRoutingController(fixture);
  const sessions = ['starved', 'roomy'].map(name => resolveMutagenSessionName(name, fixture.invocation.cwd));
  await installBusyAdmissionTransport(fixture);
  await executable(join(fixture.binDir, 'mutagen'), [
    '#!/bin/sh',
    'if [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; exit 0; fi',
    'if [ "$2" = flush ]; then',
    '  printf "flush:%s\\n" "$3" >> "$FIXTURE_TRACE"',
    `  [ "$3" != "${sessions[0]}" ] || exit 73`,
    'fi',
    'exit 0', '',
  ].join('\n'));
  const result = spawnSync('/bin/sh', [controller, '--', 'node', '--test', 'focused.test.mjs'], {
    ...fixture.invocation,
    env: fixture.invocation.env,
  });
  assert.equal(result.status, 0, 'a formerly busy worker stayed eligible after its sync failure');
  assert.equal(result.stdout, 'payload:roomy\n');
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy']);
  assert.match(result.stderr, /selected target sync flush failed: starved/);
  assert.deepEqual(result.stderr.match(/^HSTACK_PLACEMENT_EXCLUDED target=starved reason=\S+ class=validation$/gm),
    ['HSTACK_PLACEMENT_EXCLUDED target=starved reason=sync class=validation']);
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.deepEqual(trace.match(/^flush:.*$/gm), sessions.map(name => `flush:${name}`));
  assert.doesNotMatch(result.stderr, /running locally/);
});

test('routed validation regenerates stale Protocol exports on the worker and leaves the controller alone', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await runtimeAdmissionTransportFixture(t, { rawTransport: true });
  const controller = await isolatedRoutingController(fixture);
  const worker = fixture.workers.starved;
  await worker.pressure.release();
  const checkout = resolve(worker.launcher, '../../../..');
  const controllerRoot = join(fixture.invocation.cwd, 'packages/protocol');
  const workerRoot = join(checkout, 'packages/protocol');
  const generator = new URL('../../../packages/protocol/scripts/generate-exports.mjs', import.meta.url);
  const stale = JSON.stringify({ name: '@happier-dev/protocol', exports: {} });
  // Mutagen is the transport boundary. Both ends initially see the same stale authored input.
  for (const root of [controllerRoot, workerRoot]) {
    await mkdir(join(root, 'scripts'), { recursive: true });
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'scripts/generate-exports.mjs'),
      `export { prepareProtocolExports } from ${JSON.stringify(generator.href)};`);
    await writeFile(join(root, 'package.json'), stale);
    await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ include: ['src/**/*.ts'] }));
    await writeFile(join(root, 'export-aliases.json'), '{}');
    await writeFile(join(root, 'src/added.ts'), 'export const value = 1;');
  }
  await writeFile(join(checkout, 'focused.test.mjs'), "process.stdout.write('payload ran\\n');\n");
  const invoke = () => spawnSync('/bin/sh', [controller, '--allow-target', '--target=starved',
    '--', 'node', '--test', 'focused.test.mjs'], fixture.invocation);
  const ready = invoke();
  assert.equal(await readFile(join(controllerRoot, 'package.json'), 'utf8'), stale, 'dispatch must not publish controller exports');
  assert.equal(ready.status, 0, ready.stderr + ready.stdout);
  assert.match(ready.stdout, /payload ran/);
  assert.notEqual(await readFile(join(workerRoot, 'package.json'), 'utf8'), stale);
  assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved']);
});

test('hosted CI public compiler scripts execute locally on a small host and preserve nested dispatch and failure', async (t) => {
  const { root, invocation } = await memoryRoutingFixture(t, { availableKiB: 14680064, totalKiB: 16373452 });
  // Mocked physical memory belongs to this isolated worker, not the live host
  // whose unrelated reservations must not affect the simulated CI capacity.
  const { launcher } = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  invocation.cwd = join(root, 'native-owner');
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) /usr/bin/awk \'{print $7, $8}\' "$STARVED_SAMPLE" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(binDir, 'pnpm'), [
    '#!/bin/sh',
    'printf "script:%s:routed=%s:ci=%s:argument=%s\\n" "$3" "${HAPPIER_HSTACK_EXECUTION-unset}" "${CI-unset}" "${4-}"',
    'case "$3" in',
    '  typecheck:compiler:local) exec /bin/sh "$TEST_LAUNCHER" --script=typecheck:local -- "literal argument" ;;',
    '  typecheck:local) exit 23 ;;',
    '  *) exit 97 ;;',
    'esac',
    '',
  ].join('\n'));
  for (const configured of [true, false]) {
    const env = {
      ...invocation.env, CI: 'true', GITHUB_ACTIONS: 'true', TEST_LAUNCHER: launcher,
      npm_node_execpath: '', npm_execpath: '',
      ...(configured ? {} : {
        HAPPIER_EXEC_CONFIG_PATH: '',
        HAPPIER_STACK_STORAGE_DIR: join(invocation.env.HOME, 'unconfigured-stacks'),
      }),
    };
    const result = spawnSync('/bin/sh', [launcher, '--script=typecheck:compiler:local'], { ...invocation, env });
    assert.equal(result.status, 23, JSON.stringify({ error: result.error?.message, signal: result.signal, stderr: result.stderr, stdout: result.stdout }));
    const expectedOutput = [
      'script:typecheck:compiler:local:routed=1:ci=true:argument=',
      'script:typecheck:local:routed=1:ci=true:argument=literal argument',
    ];
    assert.deepEqual(result.stdout.trim().split('\n'), expectedOutput);
    assert.doesNotMatch(result.stderr, /heavyweight admission|memory capacity/);
    await assert.rejects(readFile(invocation.env.FIXTURE_TRACE), { code: 'ENOENT' });
    await assert.rejects(readFile(invocation.env.DISPATCHES), { code: 'ENOENT' });

    const development = spawnSync('/bin/sh', [launcher, '--local', '--allow-local-compilation', '--script=typecheck:compiler:local'], {
      ...invocation, env: { ...env, CI: '', GITHUB_ACTIONS: '' },
    });
    assert.equal(development.status, 75, development.stderr);
    assert.equal(development.stdout, '');
    assert.match(development.stderr, /HSTACK_MEMORY_CAPACITY/);

    // GitHub's Ubuntu 22.04 image has a user systemd instance but its
    // systemd-run does not support --expand-environment.
    const hostedBin = join(root, 'hosted-bin');
    await mkdir(hostedBin, { recursive: true });
    await executable(join(hostedBin, 'systemctl'),
      '#!/bin/sh\ncase "$*" in *LoadState*) printf "loaded\\n" ;; esac\n');
    await executable(join(hostedBin, 'systemd-run'),
      '#!/bin/sh\nprintf "systemd-run: unrecognized option --expand-environment=no\\n" >&2\nexit 1\n');
    await executable(join(hostedBin, 'sed'),
      '#!/bin/sh\ncase "$*" in *"/proc/self/cgroup") printf "0::/user.slice/runner.scope\\n" ;; *) exec /usr/bin/sed "$@" ;; esac\n');
    await writeFile(join(invocation.cwd, 'hosted-focused.test.mjs'),
      'import test from "node:test"; import { writeFileSync } from "node:fs"; test("hosted focused payload", () => writeFileSync("hosted-focused-marker", "executed"));\n');
    const hostedEnv = { ...env, PATH: `${hostedBin}:${env.PATH}`, HAPPIER_EXEC_CONFIG_PATH: '',
      HAPPIER_STACK_STORAGE_DIR: join(root, 'hosted-stacks') };
    delete hostedEnv.NODE_TEST_CONTEXT;
    const focused = spawnSync('/bin/sh', [launcher, '--', 'node', '--test', 'hosted-focused.test.mjs'], {
      ...invocation, env: hostedEnv,
    });
    assert.equal(focused.status, 0, focused.stderr);
    assert.equal(await readFile(join(invocation.cwd, 'hosted-focused-marker'), 'utf8'), 'executed');

    const explicitlyAdmitted = spawnSync('/bin/sh', [launcher, '--heavyweight-admission', '--class=validation', '--machine=fixture', '--', '/bin/sh', launcher, '--script=typecheck:compiler:local'], {
      ...invocation, env,
    });
    assert.equal(explicitlyAdmitted.status, 23, explicitlyAdmitted.stderr);
    assert.deepEqual(explicitlyAdmitted.stdout.trim().split('\n'), expectedOutput);
    assert.doesNotMatch(explicitlyAdmitted.stderr, /HSTACK_MEMORY_CAPACITY/);

    const placedWorker = spawnSync('/bin/sh', [launcher, '--script=typecheck:compiler:local'], {
      ...invocation, env: { ...env, HAPPIER_DEV_TARGET_EXECUTION: '1' },
    });
    assert.equal(placedWorker.status, 75, placedWorker.stderr);
    assert.equal(placedWorker.stdout, '');
    assert.match(placedWorker.stderr, /HSTACK_MEMORY_CAPACITY/);
  }
});

test('public script shorthand delegates through its package manager and preserves arguments and failure', async t => {
  const fixture = await memoryRoutingFixture(t);
  const { launcher } = await installNativeAdmissionFixture({ root: fixture.root, prepareDependencies: true });
  const checkout = resolve(launcher, '../../../..');
  const manifestPath = join(checkout, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, scripts: {
    typecheck: 'apps/stack/bin/hstack-exec --script=typecheck:local',
  } }));
  const binDir = fixture.invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 23\n');
  const result = spawnSync('/bin/sh', [launcher, '--script=typecheck', '--', 'literal argument'], {
    ...fixture.invocation, cwd: checkout,
  });
  assert.equal(result.status, 23, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), ['run', '--silent', 'typecheck', 'literal argument']);
  await assert.rejects(readFile(fixture.invocation.env.DISPATCHES), { code: 'ENOENT' });
});

test('finite typecheck dispatch is granted by public script owners on remote and explicit local paths', async (t) => {
  const fixture = await memoryRoutingFixture(t, { roomyAvailableKiB: 41943040, roomyTotalKiB: 50331648 });
  const { invocation } = fixture;
  // Permission checks consume a ready fixture tree, never the mutable primary
  // install. Real readiness and permission policy remain in place.
  const { launcher } = await installNativeAdmissionFixture({ root: fixture.root, prepareDependencies: true });
  const checkout = resolve(launcher, '../../../..');
  invocation.cwd = checkout;
  for (const target of fixture.config.targets) target.repoDir = checkout;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot: checkout }));
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'pnpm'), '#!/bin/sh\nprintf "dispatch=%s\\n" "${HAPPIER_TYPECHECK_DISPATCHED-}"\n');
  for (const script of ['typecheck:local', 'typecheck:compiler:local', 'check:public-sdk:finite:local']) {
    const local = spawnSync('/bin/sh', [launcher, '--local', `--script=${script}`], invocation);
    assert.equal(local.status, 0, local.stderr);
    assert.equal(local.stdout, 'dispatch=1\n');
    await writeFile(invocation.env.FIXTURE_TRACE, '');
    const remote = spawnSync('/bin/sh', [launcher, `--script=${script}`], invocation);
    assert.equal(remote.status, 0, remote.stderr);
    assert.match(await readFile(invocation.env.FIXTURE_TRACE, 'utf8'), /export HAPPIER_TYPECHECK_DISPATCHED=1;/);
  }
  const direct = spawnSync('/bin/sh', [launcher, '--local', '--script=typecheck:source:finite'], invocation);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(direct.stdout, 'dispatch=\n', 'host selection alone must not grant finite task permission');
});

test('native dispatch consumes the shared source-test, generator, compiler and admission decisions', async (t) => {
  const compilationFloorKiB = resolveHeavyweightMemoryFloorKiB('compilation');
  const { invocation } = await memoryRoutingFixture(t, {
    totalKiB: compilationFloorKiB, roomyTotalKiB: compilationFloorKiB, roomyAvailableKiB: compilationFloorKiB,
  });
  for (const { args, kind, component } of [
    { args: ['node', '--conditions=happier-source', '--import', 'tsx', '--test', 'apps/stack/scripts/utils/dev_targets/qa_browser.test.mjs'], kind: 'source-test', component: 'apps/stack' },
    { args: ['node', '--conditions=happier-source', '--import', 'tsx', '--test', 'apps/stack/scripts/utils/dev/daemon_watch_resilience.test.mjs'], kind: 'source-test', component: 'apps/stack' },
    { args: ['yarn', 'workspace', '@happier-dev/server', 'build'], kind: 'runtime', component: 'apps/server' },
    { args: ['yarn', 'workspace', '@happier-dev/app', 'test:unit:local'], kind: 'source-test', component: 'apps/ui' },
    { args: ['node', '--conditions=happier-source', '--import', 'tsx', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=stdin'], kind: 'source-test', component: 'apps/stack' },
    { args: ['node', '--test', 'packages/plugin-sdk/scripts/generateActionTypeMap.test.mjs'], kind: 'source-test', component: 'packages/plugin-sdk' },
    { args: ['node', '--test', 'apps/ui/scripts/generateBundledPluginUiArtifacts.test.mjs'], kind: 'runtime', component: 'apps/ui' },
    { args: ['node', '--test', 'apps/stack/scripts/config.test.mjs'], kind: 'runtime', component: 'apps/stack' },
    { args: ['node', '--experimental-strip-types', 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', '--mode', 'check'], kind: 'runtime', component: 'apps/cli' },
    { args: ['node', '--conditions=happier-source', '--experimental-strip-types', 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', '--mode', 'check', '--scope', 'projections'], kind: 'source-test', component: 'apps/cli' },
    { args: ['tsc', '-p', 'apps/cli/tsconfig.json'], kind: 'typecheck', component: 'apps/cli' },
    { args: ['yarn', '-s', 'lint'], kind: 'runtime', component: '' },
  ]) {
    await writeFile(invocation.env.FIXTURE_TRACE, '');
    const result = spawnSync('/bin/sh', [launcher, '--', ...args], invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n', args.join(' '));
    const trace = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
    assert.match(trace, /remote_dependency_bootstrap\.mjs/);
    assert.match(trace, /--execution-placement=remote/, 'only worker mirrors receive dependency mutation authority');
    assert.equal(trace.match(/--validation-kind=([a-z-]+)/u)?.[1], kind, args.at(-1));
    assert.ok(trace.includes('--component-relative-dir=' + component), trace);
    assert.equal(trace.includes('--component-relative-dir=' + repoRoot), false, 'preparation transports repository-relative components');
    if (component) assert.match(trace, /remote_validation_preparation\.mjs/);
  }
  await writeFile(invocation.env.FIXTURE_TRACE, '');
  const control = spawnSync('/bin/sh', [launcher, '--', 'node', '-e', 'console.log("control")'], invocation);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(control.stdout, 'remote:starved\n');
  assert.doesNotMatch(await readFile(invocation.env.FIXTURE_TRACE, 'utf8'), /remote_dependency_bootstrap\.mjs|remote_validation_preparation\.mjs/);
});

test('native focused Vitest preparation receives only the direct package config on local and remote runs', async t => {
  const fixture = await memoryRoutingFixture(t);
  const native = await installNativeAdmissionFixture({ root: fixture.root, prepareDependencies: true });
  const checkout = resolve(native.launcher, '../../../..');
  const cli = join(checkout, 'apps/cli');
  const config = 'vitest.source.integration.config.ts';
  await writeFile(join(cli, config), `
    import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';
    export default { plugins: [createWorkspacePackageSourcesPlugin()] };
  `);
  await writeFile(join(cli, 'fixture.test.ts'), '');
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot: checkout }));
  // Record the local preparation process arguments while executing its real CLI.
  writeFakeBin({ root: fixture.root, name: 'node', content: `#!/bin/sh
case "$1" in */remote_validation_preparation.mjs) printf '%s\\n' "$*" >> "$FIXTURE_TRACE" ;; esac
exec ${JSON.stringify(process.execPath)} "$@"
` });
  await executable(join(fixture.binDir, 'vitest'), '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  const invoke = async (remote, args) => {
    const placement = remote ? ['--allow-target', '--target=roomy'] : ['--local'];
    await writeFile(fixture.invocation.env.FIXTURE_TRACE, '');
    const result = spawnSync('/bin/sh', [native.launcher, ...placement, '--', ...args], {
      ...fixture.invocation, cwd: cli, env: { ...fixture.invocation.env, CI: remote ? '' : '1' },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    if (remote) assert.equal(result.stdout, 'remote:roomy\n', result.stderr);
    else assert.deepEqual(result.stdout.trim().split('\n'), args.slice(1));
    return await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  };
  const args = ['vitest', 'run', '--config', './' + config, 'fixture.test.ts'];
  for (const remote of [false, true]) {
    const trace = await invoke(remote, args);
    assert.match(trace, /remote_validation_preparation\.mjs[^\n]*--focused-test/);
    assert.match(trace, /--focused-test[^;\n]*--vitest-config=vitest\.source\.integration\.config\.ts/);
    assert.doesNotMatch(trace, /--heavyweight-admission[^;\n]*--vitest-config=/);
  }
  const redirected = await invoke(true, [...args, '--root=elsewhere']);
  assert.doesNotMatch(redirected, /--vitest-config=/);
});

test('native local fallback prepares dependencies through the local policy owner', async t => {
  const fixture = await memoryRoutingFixture(t, { fallback: 'local' });
  const native = await installNativeAdmissionFixture({ root: fixture.root, prepareDependencies: true });
  const checkout = resolve(native.launcher, '../../../..');
  await installCliNativeCustodySourceFixture(checkout);
  const cliDir = join(checkout, 'apps/cli');
  await writeFile(join(cliDir, 'vitest.config.ts'), "import { workspacePackageSourcesPlugin } from './scripts/vitestWorkspacePackageResolution';\nexport default { plugins: [workspacePackageSourcesPlugin] };\n");
  const nativeSource = join(cliDir, 'native/processcustody/main.go');
  const nativeExecutable = join(cliDir, 'tools/unpacked/happier-process-custody');
  await mkdir(dirname(nativeSource), { recursive: true });
  await mkdir(dirname(nativeExecutable), { recursive: true });
  fixture.invocation.cwd = cliDir;
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot: checkout }));
  // Transport failure is external. The real launcher still classifies the
  // payload and owns fallback/preparation before invoking the command.
  await executable(join(fixture.binDir, 'ssh'), '#!/bin/sh\nexit 255\n');
  // This keeper now executes the real native preparation worker. Its kernel
  // must agree with Node's platform; the generic routing fixture uses Darwin
  // only to avoid executing unrelated Linux resource owners.
  await executable(join(fixture.binDir, 'uname'), `#!/bin/sh\nprintf '${process.platform === 'linux' ? 'Linux' : 'Darwin'}\\n'\n`);
  await executable(join(fixture.binDir, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "73400320 73400320\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  writeFakeBin({ root: fixture.root, name: 'node', content: `#!/bin/sh\nprintf 'node:%s\\n' "$*" >> "$FIXTURE_TRACE"\nexec ${JSON.stringify(process.execPath)} "$@"\n` });
  await executable(join(fixture.binDir, 'go'), `#!/bin/sh
if [ "\${1-}" = env ] && [ "\${2-}" = -json ]; then
  printf '%s\\n' '{"GOVERSION":"fixture-go","GOFLAGS":"","GOEXPERIMENT":"","GOAMD64":"v1","GOARM":"","GOARM64":""}'
  exit 0
fi
${process.platform === 'linux' ? '[ -n "$HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT" ] || exit 91' : ''}
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-o' ]; then shift; output=$1; fi
  shift
done
cat '${nativeSource}' > "$output"
`);
  await executable(join(fixture.binDir, 'vitest'), `#!/bin/sh
cat '${nativeExecutable}'
`);
  const emptyStorage = join(fixture.root, 'empty-stacks');
  await mkdir(emptyStorage, { recursive: true });
  for (const [route, options, env] of [
    ['fallback', [], {}],
    ['explicit-local', ['--local'], {}],
    ['no-config', [], { HAPPIER_EXEC_CONFIG_PATH: '', HAPPIER_STACK_STORAGE_DIR: emptyStorage }],
  ]) {
    await writeFile(nativeSource, `current-native:${route}\n`);
    await writeFile(nativeExecutable, 'stale native output');
    // The fake Vitest boundary consumes only the preparation result. Request
    // validation explicitly so this fixture still exercises local fallback;
    // ordinary compiler-consuming CLI suites must remain on workers.
    const result = spawnSync('/bin/sh', [native.launcher, ...options, '--', native.launcher,
      '--heavyweight-admission', '--class=validation', '--', 'vitest', 'run', '--config', 'vitest.config.ts', 'fixture.test.ts'], {
      ...fixture.invocation, env: { ...fixture.invocation.env, ...env },
    });
    assert.equal(result.status, 0, `${route}: ${result.stderr}`);
    assert.equal(result.stdout, `current-native:${route}\n`, `${route}: ${result.stderr}`);
    assert.match(result.stderr, /waiting for local validation preparation/,
      'local preparation must expose its pending phase before payload admission');
  }
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.match(trace, /remote_dependency_bootstrap\.mjs[^\n]*--execution-placement=local/,
    'fallback must select read-only primary readiness instead of worker installation');
});

for (const discovery of ['token', 'repository']) {
  test(`implicit execution config ${discovery}: an explicit neighbor cannot override default discovery`, async t => {
    const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000 });
    const controller = await installNativeAdmissionControllerFixture(t, fixture.root, { env: fixture.invocation.env });
    const launcher = controller.launcher;
    fixture.invocation.env = controller.env;
    const stackDir = discovery === 'token' ? join(dirname(fixture.stackDir), `repo-${repoToken}-identity`) : fixture.stackDir;
    await mkdir(stackDir, { recursive: true });
    const configPath = join(stackDir, 'dev-targets.json');
    const config = { ...fixture.config, targets: fixture.config.targets.filter(target => target.name === 'roomy'),
      commandExecution: { mode: 'auto', targets: ['roomy'], includeLocal: false, fallback: 'error' } };
    await writeFile(configPath, JSON.stringify(config));
    const neighborPath = join(stackDir, 'neighbor.json');
    const neighbor = { version: 3, targets: [], commandExecution: { mode: 'auto', includeLocal: true, fallback: 'local' } };
    await writeFile(neighborPath, JSON.stringify(neighbor));
    await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(neighbor,
      { repoRoot, configPath: neighborPath }));
    await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
    await executable(join(fixture.binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
    const invoke = path => spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
      ...fixture.invocation, env: { ...fixture.invocation.env, HAPPIER_EXEC_CONFIG_PATH: path,
        HAPPIER_STACK_STORAGE_DIR: discovery === 'repository'
          ? relative(repoRoot, dirname(stackDir)) : dirname(stackDir) },
    });
    const intentional = invoke(neighborPath);
    assert.equal(intentional.status, 0, intentional.stderr);
    assert.equal(intentional.stdout, 'wrong-local\n');
    await utimes(configPath, new Date(0), new Date(0));
    const discovered = invoke('');
    assert.equal(discovered.status, 0, discovered.stderr);
    assert.equal(discovered.stdout, 'remote:roomy\n', 'discovery must not borrow the neighboring explicit policy');
  });
}

for (const dispatcher of ['native', 'javascript']) {
  const dispatch = (invocation, args) => dispatcher === 'native'
    ? spawnSync('/bin/sh', [launcher, '--', ...args], invocation)
    : spawnSync(process.execPath, [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', 'auto', '--', ...args], invocation);

  test(`physical phase capacity ${dispatcher}: unachievable floors receive zero preparation while admitted pressure stays eligible`, async t => {
    const args = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/ui/tsconfig.source.json'];
    const { admissionClass } = resolveTypeScriptCliInvocation({ args: args.slice(2),
      workspaceDir: repoRoot, repoRoot, admissionClass: 'compilation-ui' });
    const required = resolveHeavyweightMemoryFloorKiB(admissionClass);
    const pressured = required - 1;
    const total = 2 * required;
    const fixture = await memoryRoutingFixture(t, { availableKiB: pressured, totalKiB: total,
      roomyLoad: 80, roomyAvailableKiB: pressured, roomyTotalKiB: total });
    const controller = await installNativeAdmissionControllerFixture(t, fixture.root, { env: fixture.invocation.env });
    fixture.invocation.env = controller.env;
    // The 11-07 unachievable-head brief changes placement eligibility, not the
    // broker's busy/physical-capacity distinction. Consume its achievable fact.
    await writeFile(fixture.samplePath, `8 0.1 0.5 22000000 20 0 ${pressured} ${total} 0 0 0 0 0 0 0 linux ${pressured} 0 ${pressured} 0\n`);
    const invoke = (target = 'auto') => dispatcher === 'native'
      ? spawnSync('/bin/sh', [controller.launcher, ...(target === 'auto' ? [] : ['--allow-target', `--target=${target}`]), '--', ...args], fixture.invocation)
      : spawnSync(process.execPath, [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', target, '--', ...args], fixture.invocation);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = invoke();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n', result.stderr);
    }
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy', 'roomy']);

    const pinned = invoke('starved');
    // PLACEMENT-HEADROOM-1111 also refuses an unachievable explicit pin:
    // the request cannot fit even after this broker's admitted work drains.
    assert.equal(pinned.status, 75, pinned.stderr);
    assert.equal(pinned.stdout, '');
    assert.match(pinned.stderr, /HSTACK_ADMISSION_CAPACITY:placement/);
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'),
      ['roomy', 'roomy'], 'an unachievable pin receives zero preparation or payload dispatches');

    // Admitted resident pages count toward achievable memory. A capable busy
    // worker remains eligible even when its current spare memory is too small.
    const allTargets = fixture.config.targets;
    fixture.config.targets = allTargets.filter(target => target.name === 'starved');
    fixture.config.commandExecution.targets = ['starved'];
    await writeFile(fixture.configPath, JSON.stringify(fixture.config));
    await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
    await writeFile(fixture.samplePath, `8 0.1 0.5 22000000 20 0 ${pressured} ${total} 0 0 0 0 0 0 0 linux ${pressured} 0 ${total} 0\n`);
    await rm(join(fixture.stackDir, 'dev-target-command-load-native/starved.cache'), { force: true });
    await writeFile(fixture.invocation.env.DISPATCHES, '');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = invoke();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:starved\n', result.stderr);
    }
    const capablePin = invoke('starved');
    assert.equal(capablePin.status, 0, capablePin.stderr);
    assert.equal(capablePin.stdout, 'remote:starved\n', 'a pin with achievable capacity remains eligible under admitted pressure');
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['starved', 'starved', 'starved']);

    // A physically impossible floor, unlike temporary pressure, must cause
    // zero preparation/payload dispatches to that worker.
    fixture.config.targets = allTargets;
    fixture.config.commandExecution.targets = allTargets.map(target => target.name);
    await writeFile(fixture.configPath, JSON.stringify(fixture.config));
    await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
    await writeFile(fixture.samplePath, `8 0.1 1 22000000 20 0 ${pressured} ${pressured} 0 0 0 0 0 0 0 linux ${pressured} 0 ${pressured} 0\n`);
    await rm(join(fixture.stackDir, 'dev-target-command-load-native/starved.cache'), { force: true });
    await writeFile(fixture.invocation.env.DISPATCHES, '');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = invoke();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n');
    }
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy', 'roomy'],
      'both fresh and cached placement must waste zero preparations on an incapable worker');

    fixture.config.targets = fixture.config.targets.filter(target => target.name === 'starved');
    fixture.config.commandExecution.targets = ['starved'];
    await writeFile(fixture.configPath, JSON.stringify(fixture.config));
    await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
    await writeFile(fixture.invocation.env.DISPATCHES, '');
    const refused = invoke();
    assert.equal(refused.status, 75, refused.stderr);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /HSTACK_ADMISSION_CAPACITY:/);
    assert.equal(await readFile(fixture.invocation.env.DISPATCHES, 'utf8'), '', 'no preparation when every target is incapable');
  });

  test(`physical phase capacity ${dispatcher}: sequential preparation cannot hide a physically impossible compiler leaf`, async t => {
    const fixture = await memoryRoutingFixture(t, { roomyLoad: 80 });
    const belowLeaf = resolveHeavyweightMemoryFloorKiB('compilation-cli') - 1;
    // Earlier publication fits, but the final compiler leaf cannot fit in the
    // worker's physical RAM. Temporary achievable headroom is not a refusal.
    await writeFile(fixture.samplePath, `8 0.1 1 22000000 20 0 ${belowLeaf} ${belowLeaf} 0 0 0 0 0 0 0 linux ${belowLeaf} 0 ${belowLeaf} 0\n`);
    const result = dispatch(fixture.invocation, ['sh', '-c', 'corepack yarn --cwd packages/cli-common -s build && node scripts/workspaces/runTypeScriptCli.mjs -p apps/cli/tsconfig.source.json']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n');
    assert.deepEqual((await readFile(fixture.invocation.env.DISPATCHES, 'utf8')).trim().split('\n'), ['roomy']);
  });

  test(`nested package capacity ${dispatcher}: login shell chains rank queued demand behind idle capacity`, async t => {
    const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
    const queuedKiB = 85 * resolveHeavyweightMemoryFloorKiB('runtime-build');
    await writeFile(fixture.samplePath, `8 0.1 0.99 22000000 20 0 28000000 33554432 0 0 0 0 0 0 0 linux 28000000 0 16777216 ${queuedKiB}\n`);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = dispatch(fixture.invocation, ['/bin/sh', '-lc', 'corepack yarn --cwd packages/cli-common -s build && node --test example.test.mjs']);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n', 'fresh and cached placement must see nested package demand');
    }
    const payloads = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n')
      .filter(line => line.startsWith('ssh:') && line.includes('remote_execution_custody.sh'))
      .map(line => line.includes('starved-host') ? 'starved' : 'roomy');
    assert.deepEqual(payloads, ['roomy', 'roomy'],
      'the queue-heavy worker receives zero preparation or payload dispatches');
  });

  test(`runtime preparation capacity ${dispatcher}: placement includes producers while the test keeps validation admission`, async t => {
    const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, roomyLoad: 80 });
    fixture.invocation.env.HAPPIER_WORKSPACE_BUILD_MODE = 'strict';
    const belowPreparation = resolveHeavyweightMemoryFloorKiB('runtime-build') - 1;
    await writeFile(fixture.samplePath, `8 0.1 1 22000000 20 0 ${belowPreparation} ${belowPreparation} 0 0 0 0 0 0 0 linux ${belowPreparation} 0 ${belowPreparation} 0\n`);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = dispatch(fixture.invocation, ['node', '--test', 'apps/stack/scripts/preferred_execution_launcher.test.mjs']);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n', 'placement sees the actual strict runtime preparation before dispatch');
    }
    const payloads = (await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8')).split('\n')
      .filter(line => line.startsWith('ssh:') && line.includes('remote_execution_custody.sh'));
    assert.equal(payloads.length, 2, 'fresh and cached placement dispatch exactly one payload each');
    assert.ok(payloads.every(line => line.includes('roomy-host') && line.includes('--class=validation')),
      'preparation demand must never become the test payload reservation');
    const strictBuild = dispatch(fixture.invocation, ['corepack', 'yarn', '--cwd', 'packages/cli-common', '-s', 'build']);
    assert.equal(strictBuild.status, 0, strictBuild.stderr);
    assert.equal(strictBuild.stdout, 'remote:roomy\n', 'a small publisher still needs its strict transitive preparation envelope');
    fixture.invocation.env.HAPPIER_WORKSPACE_BUILD_MODE = 'source-dev';
    const sourceBuild = dispatch(fixture.invocation, ['corepack', 'yarn', '--cwd', 'packages/cli-common', '-s', 'build']);
    assert.equal(sourceBuild.status, 0, sourceBuild.stderr);
    assert.equal(sourceBuild.stdout, 'remote:starved\n', 'emit-only preparation does not inherit an earlier strict envelope');
  });

  test(`queue policy ${dispatcher}: all memory-busy targets remain remotely eligible`, async (t) => {
    const { invocation } = await memoryRoutingFixture(t, { availableKiB: 0, roomyAvailableKiB: 5242880, fallback: 'local' });
    const result = dispatch(invocation, ['vitest', 'run', 'fixture.test.ts']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n');
    assert.match(await readFile(invocation.env.FIXTURE_TRACE, 'utf8'), /--heavyweight-admission/);
    assert.doesNotMatch(result.stderr, /running locally|insufficient validation memory/);
  });

  test(`compilation capacity ${dispatcher}: typechecks and builds exclude small workers but focused tests remain eligible`, async (t) => {
    const { invocation } = await memoryRoutingFixture(t, { availableKiB: 14680064, totalKiB: 15728640, roomyLoad: 80, roomyAvailableKiB: 41943040, roomyTotalKiB: 50331648 });
    const focused = dispatch(invocation, ['vitest', 'run', 'fixture.test.ts']);
    assert.equal(focused.status, 0, focused.stderr);
    assert.equal(focused.stdout, 'remote:starved\n');
    for (const args of [
      ['corepack', 'yarn', '--cwd', 'apps/ui', '-s', 'typecheck'],
      ['corepack', 'yarn', '--cwd', 'apps/cli', '-s', 'build'],
      ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/ui/tsconfig.source.json'],
    ]) {
      await writeFile(invocation.env.FIXTURE_TRACE, '');
      const result = dispatch(invocation, args);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n', args.join(' '));
      const trace = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
      const policy = await resolvePackageCommandPolicy(args, { repoRoot, cwd: repoRoot, env: invocation.env });
      // Publishers own their reservation; compiler consumers receive the
      // shared policy's envelope after workspace preparation.
      if (policy.selfPublisher === '1') assert.doesNotMatch(trace, /--heavyweight-admission/);
      else assert.match(trace, new RegExp(`--heavyweight-admission.*--class=${policy.heavyClass}`));
    }
    const focusedAgain = dispatch(invocation, ['vitest', 'run', 'fixture.test.ts']);
    assert.equal(focusedAgain.status, 0, focusedAgain.stderr);
    assert.equal(focusedAgain.stdout, 'remote:starved\n');
  });

  test(`compilation capacity ${dispatcher}: an undersized fleet fails visibly without local fallback`, async (t) => {
    const { invocation } = await memoryRoutingFixture(t, { availableKiB: 14680064, totalKiB: 15728640, roomyAvailableKiB: 14680064, roomyTotalKiB: 15728640, fallback: 'local' });
    const result = dispatch(invocation, ['corepack', 'yarn', '--cwd', 'apps/ui', '-s', 'typecheck']);
    assert.equal(result.status, 75, result.stderr);
    assert.match(result.stderr, new RegExp(`memory capacity.*compilation.*${resolveHeavyweightMemoryFloorKiB('compilation-ui')}`));
    assert.doesNotMatch(result.stderr, /running locally/);
    await assert.rejects(readFile(invocation.env.DISPATCHES), { code: 'ENOENT' });
  });

  test(`workload admission ${dispatcher}: strict prerequisites determine placement while publishers retain their payload envelope`, async (t) => {
    const { invocation } = await memoryRoutingFixture(t, { availableKiB: 15728640, totalKiB: 16777216, roomyLoad: 80, roomyAvailableKiB: 41943040, roomyTotalKiB: 50331648 });
    invocation.env.HAPPIER_WORKSPACE_BUILD_MODE = 'strict';
    for (const args of [
      ['corepack', 'yarn', '--cwd', 'packages/cli-common', '-s', 'build'],
      ['node', 'packages/cli-common/scripts/build.mjs'],
      ['corepack', 'yarn', '--cwd', 'packages/protocol', '-s', 'build:finite'],
      ['node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'],
      ['corepack', 'yarn', '--cwd', 'apps/ui', '-s', 'typecheck'],
      ['corepack', 'yarn', '--cwd', 'packages/unmeasured', '-s', 'build'],
    ]) {
      await writeFile(invocation.env.FIXTURE_TRACE, '');
      const result = dispatch(invocation, args);
      assert.equal(result.status, 0, result.stderr);
      const packagePublisher = args.join(' ').includes('packages/cli-common');
      const policy = await resolvePackageCommandPolicy(args, { repoRoot, cwd: repoRoot, env: invocation.env });
      // Placement includes the strict prerequisite graph; preparation leaves
      // and the publisher still retain their own admission (docs/testing.md).
      assert.equal(result.stdout, 'remote:roomy\n', args.join(' '));
      if (packagePublisher) {
        assert.equal(policy.heavyClass, 'package-dist');
        assert.equal(policy.placementHeavyClass, 'runtime-build');
      }
      const trace = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
      if (policy.selfPublisher === '1') assert.doesNotMatch(trace, /--heavyweight-admission/, 'publishers own capacity after workspace preparation');
      else assert.match(trace, new RegExp(`--heavyweight-admission.*--class=${policy.heavyClass}`));
    }
  });

  test(`compilation capacity ${dispatcher}: capable workers remain eligible while memory is busy`, async (t) => {
    const { invocation } = await memoryRoutingFixture(t, { availableKiB: 0, roomyAvailableKiB: 5242880, roomyTotalKiB: 50331648, fallback: 'local' });
    const result = dispatch(invocation, ['corepack', 'yarn', '--cwd', 'apps/ui', '-s', 'typecheck']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n');
    assert.doesNotMatch(result.stderr, /running locally/);
  });

  for (const allFail of [false, true]) {
    test(`queue policy ${dispatcher}: sync failure ${allFail ? 'on every reachable target cannot fall back locally' : 'retries the next reachable target'}`, async (t) => {
      const { invocation } = await memoryRoutingFixture(t, { fallback: 'local' });
      const binDir = invocation.env.PATH.split(':')[0];
      await executable(join(binDir, 'mutagen'), [
        '#!/bin/sh',
        'if [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; exit 0; fi',
        allFail ? 'exit 73' : '[ "$3" != happier-starved ] || exit 73',
        'exit 0', '',
      ].join('\n'));
      await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "unexpected-local\\n"\n');
      const result = dispatch(invocation, ['probe-command']);
      if (allFail) {
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '');
        await assert.rejects(readFile(invocation.env.DISPATCHES), { code: 'ENOENT' });
        assert.match(result.stderr, /synchronization|sync.*flush/);
      } else {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, 'remote:roomy\n');
        assert.equal(await readFile(invocation.env.DISPATCHES, 'utf8'), 'roomy\n');
      }
      assert.doesNotMatch(result.stderr, /running locally/);
    });
  }

  for (const status of [76, 255]) {
    test(`queue policy ${dispatcher}: ${status === 255 ? 'unreachable fleet permits configured local fallback' : 'reachable prerequisite failure cannot fall back locally'}`, async (t) => {
      const { binDir, invocation, root } = await memoryRoutingFixture(t, { fallback: 'local' });
      await executable(join(binDir, 'ssh'), `#!/bin/sh\nexit ${status}\n`);
      await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "local-fallback\\n"\n');
      const result = dispatch(invocation, ['probe-command']);
      assert.equal(result.status, status === 255 ? 0 : 1, result.stderr);
      assert.equal(result.stdout, status === 255 ? 'local-fallback\n' : '');
      if (status === 255) assert.match(result.stderr, /no remote execution target is reachable.*running locally/);
      else assert.doesNotMatch(result.stderr, /running locally/);
      assert.deepEqual((await readdir(root)).filter(name => name.startsWith('hstack-exec.')), []);
    });
  }

  test(`memory-aware ${dispatcher} dispatcher avoids a low-CPU target below validation headroom`, async (t) => {
    const { invocation } = await memoryRoutingFixture(t);
    const result = dispatcher === 'native'
      ? spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], invocation)
      : spawnSync(process.execPath, [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', 'auto', '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
    assert.equal(result.status, 0, `${result.stderr}\n${await readFile(invocation.env.FIXTURE_TRACE, 'utf8').catch(() => '')}`);
    assert.equal(result.stdout, 'remote:roomy\n');
  });
}

test('native AUTO cleans up placement probes when it selects a local command', async (t) => {
  const { binDir, config, configPath, invocation, root, stackDir } = await memoryRoutingFixture(t);
  config.commandExecution.includeLocal = true;
  await writeFile(configPath, JSON.stringify(config));
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
  await executable(join(binDir, 'ssh'), '#!/bin/sh\nexit 255\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "local-selected\\n"\nexit 23\n');

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], invocation);

  assert.equal(result.status, 23, result.stderr);
  assert.equal(result.stdout, 'local-selected\n');
  assert.match(result.stderr, /HSTACK_LOCAL_FALLBACK .*exclusions=/);
  assert.deepEqual((await readdir(root)).filter(name => name.startsWith('hstack-exec.')), []);
});

test('routed heavy commands and QA browser placement ignore stale configured host memory thresholds', async t => {
  const gibKiB = 1024 * 1024;
  const fixture = await memoryRoutingFixture(t, {
    availableKiB: 23 * gibKiB, totalKiB: 128 * gibKiB,
    roomyAvailableKiB: 30 * gibKiB, roomyTotalKiB: 128 * gibKiB,
  });
  delete fixture.invocation.env.CI;
  for (const target of fixture.config.targets) target.autoHostMemoryFloorKiB = 25 * gibKiB;
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'),
    renderNativeExecutionProjection(fixture.config, { repoRoot }));

  for (const args of [
    ['vitest', 'run'],
    ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/cli/tsconfig.source.json'],
  ]) {
    const routed = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
    assert.equal(routed.status, 0, routed.stderr);
    assert.equal(routed.stdout, 'remote:starved\n', args.join(' '));
  }

  const pinned = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=starved', '--',
    'vitest', 'run'], fixture.invocation);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout, 'remote:starved\n');
  const wire = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.doesNotMatch(wire, /HAPPIER_ADMISSION_(?:AUTO_HOST_MEMORY_FLOOR|PINNED_HOST_MEMORY_FLOOR|SAMPLE_HOST_RESERVE)_KIB/u);

  const focused = spawnSync('/bin/sh', [launcher, '--', 'node', '--test',
    'apps/stack/scripts/preferred_execution_launcher.test.mjs'], fixture.invocation);
  assert.equal(focused.status, 0, focused.stderr);
  assert.equal(focused.stdout, 'remote:starved\n', focused.stderr);

  const producer = join(fixture.root, 'stacks', 'producer');
  await mkdir(producer, { recursive: true });
  await writeFile(join(producer, 'dev-targets.json'), JSON.stringify(fixture.config));
  const selected = await resolveControlledQaBrowserTarget({
    stackName: 'qa', sourceDir: repoRoot,
    env: { ...fixture.invocation.env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'producer',
      HAPPIER_STACK_QA_BROWSER_TARGETS: 'starved,roomy' },
  }, { runCaptureResult: async (_command, args) => {
    const starved = args.includes('--allow-target', '--target=starved');
    const host = { platform: 'linux', arch: 'x64', remote: true,
      hostAvailableMemoryKiB: (starved ? 23 : 30) * gibKiB,
      unreservedMemoryKiB: (starved ? 13 : 8) * gibKiB };
    return { ok: true, out: 'HSTACK_QA_HOST=' + JSON.stringify(host) };
  }, logger: { warn() {} } });
  assert.equal(selected.target.name, 'starved');
});

test('memory-aware cache ranks heavyweight work using a trivial command reachable result', async (t) => {
  const { invocation, stackDir } = await memoryRoutingFixture(t);
  const trivial = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], invocation);
  assert.equal(trivial.status, 0, trivial.stderr);
  assert.equal(trivial.stdout, 'remote:starved\n');
  const heavy = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
  assert.equal(heavy.status, 0, heavy.stderr);
  assert.equal(heavy.stdout, 'remote:roomy\n');
  assert.match(await readFile(join(stackDir, 'dev-target-command-load-native', 'starved.cache'), 'utf8'), /^\d+ 1 /);
});

test('completed typechecks do not override current worker resources', async t => {
  const fixture = await memoryRoutingFixture(t, {
    availableKiB: 40000000, totalKiB: 45000000,
    roomyAvailableKiB: 40000000, roomyTotalKiB: 45000000, roomyLoad: 12,
  });
  const args = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/cli/tsconfig.source.json'];
  const warm = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', ...args], fixture.invocation);
  assert.equal(warm.status, 0, warm.stderr);
  const repeat = spawnSync('/bin/sh', [launcher, '--', ...args, '--pretty', 'false'], fixture.invocation);
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(repeat.stdout, 'remote:starved\n', 'completed worker history must not override current resource ranking');
  const other = spawnSync('/bin/sh', [launcher, '--', ...args.slice(0, -1), 'apps/ui/tsconfig.source.json'], fixture.invocation);
  assert.equal(other.status, 0, other.stderr);
  assert.equal(other.stdout, 'remote:starved\n', 'another project must use normal selection');
});

test('completed compilation checks retain normal resource selection without coalescing builds', async t => {
  const fixture = await memoryRoutingFixture(t, {
    availableKiB: 40000000, totalKiB: 45000000,
    roomyAvailableKiB: 40000000, roomyTotalKiB: 45000000, roomyLoad: 12,
  });
  const args = ['yarn', '--cwd', 'apps/cli', '-s', 'build'];
  const warm = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', ...args], fixture.invocation);
  assert.equal(warm.status, 0, warm.stderr);
  const repeat = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(repeat.stdout, 'remote:starved\n');
  assert.doesNotMatch(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), /typecheck_dispatch\.mjs/);
});

test('in-flight typecheck demand stays on its leader worker and every follower flushes', { timeout: 20000 }, async t => {
  const fixture = await memoryRoutingFixture(t, {
    availableKiB: 40000000, totalKiB: 45000000,
    roomyAvailableKiB: 40000000, roomyTotalKiB: 45000000, roomyLoad: 12,
  });
  const metadataReads = join(fixture.root, 'dispatch-metadata-readers');
  fixture.invocation.env.DISPATCH_METADATA_READS = metadataReads;
  // sed is the OS process boundary. Keep selection, publication, lifetime
  // locks and affinity real while counting reservation-reader subprocesses.
  await executable(join(fixture.binDir, 'sed'), `#!/bin/sh
for input in "$@"; do
  case "$input" in *.active.*) printf 'metadata-reader\\n' >> "$DISPATCH_METADATA_READS" ;; esac
done
exec /usr/bin/sed "$@"
`);
  const ssh = join(fixture.binDir, 'ssh');
  const original = await readFile(ssh, 'utf8');
  await executable(ssh, original.replace('printf "remote:%s\\n" "$name"', `printf "remote:%s\\n" "$name"
    if [ "\${HOLD_TYPECHECK-0}" = 1 ]; then
      while [ ! -f "$RELEASE_TYPECHECK" ]; do sleep 0.02; done
    fi`));
  const args = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/cli/tsconfig.source.json'];
  const release = join(fixture.root, 'release');
  const leader = spawn('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', ...args], {
    ...fixture.invocation, env: { ...fixture.invocation.env, HOLD_TYPECHECK: '1', RELEASE_TYPECHECK: release },
  });
  t.after(() => { if (leader.exitCode === null) leader.kill('SIGTERM'); });
  const completed = new Promise(resolve => leader.once('close', resolve));
  let output = '';
  leader.stdout.on('data', data => { output += data; });
  leader.stderr.resume();
  await waitForRuntime(() => output.includes('remote:roomy'), () => output);
  // A shared cache can be read from another PID namespace. Keep the real
  // controller's flock held, but make its recorded PID/start identity resolve
  // to a different incarnation in this caller, as that boundary does live.
  const cacheDir = join(fixture.stackDir, 'dev-target-command-load-native');
  const reservation = (await readdir(cacheDir)).find(name => name.startsWith('roomy.active.'));
  assert.ok(reservation, 'the running leader must own a dispatch reservation');
  const reservationPath = join(cacheDir, reservation);
  const record = (await readFile(reservationPath, 'utf8')).split('\n');
  record[0] = String(process.pid);
  record[3] = '0';
  await writeFile(reservationPath, record.join('\n'));
  try {
    const probe = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', 'probe-command'], fixture.invocation);
    assert.equal(probe.status, 0, probe.stderr);
    assert.doesNotMatch(await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8'), new RegExp(`reaping remote execution ${record[2]}`), 'an unrelated command must not cancel the live leader');
    assert.match(probe.stderr, /selected roomy .*active=1/, 'a held kernel lock must count even when its controller PID is not current here');
    const follower = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
    assert.equal(follower.status, 0, follower.stderr);
    assert.equal(follower.stdout, 'remote:roomy\n', 'follower must reach the existing flight instead of a colder worker');
  } finally {
    await writeFile(release, '');
    assert.equal(await completed, 0);
  }
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.equal((trace.match(/mutagen:sync flush/g) ?? []).length, 3, 'each caller needs its own causal barrier');
  const readers = await readFile(metadataReads, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  assert.equal(readers, '', 'dispatch reservation metadata must not launch reader subprocesses');
});

test('dead-controller dispatches do not affect placement and settle after remote absence is confirmed', async t => {
  // Keep CPU scores outside the owner's existing randomized peer band.
  const fixture = await memoryRoutingFixture(t, { availableKiB: 25 * 1024 * 1024, roomyLoad: 1.6 });
  const retired = spawnSync('/usr/bin/true');
  assert.equal(retired.status, 0);
  const executionId = 'native-retired-controller-1-0';
  const cache = join(fixture.stackDir, 'dev-target-command-load-native');
  await mkdir(cache, { recursive: true });
  const retained = join(cache, 'starved.active.retired-controller');
  await writeFile(retained, `${retired.pid}\ntargeted-validation\n${executionId}\n0\n\n`);
  const remoteRecord = join(fixture.root, 'starved', 'remote-exec', `${executionId}.pid`);
  await mkdir(dirname(remoteRecord), { recursive: true });
  await writeFile(remoteRecord, `${retired.pid}\n\n0\n`);
  const sshPath = join(fixture.binDir, 'ssh');
  const transport = await readFile(sshPath, 'utf8');
  // Substitute only SSH. Positive remote absence and both record removals run
  // through the real custody owner, not a successful canned cancellation.
  await executable(sshPath, `#!/bin/sh
for argument in "$@"; do remote=$argument; done
case "$remote" in *remote_execution_custody.sh*' cancel '*) exec /bin/bash -c "$remote" ;; esac
${transport.replace(/^#![^\n]*\n/, '')}`);
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:starved\n', 'retired controllers must not add load to the otherwise preferred host');
  assert.match(result.stderr, /selected starved .*active=0/);
  assert.equal(await access(retained).then(() => true, () => false), false);
  assert.equal(await access(remoteRecord).then(() => true, () => false), false);
});

test('controller Stop revokes a native dispatch still in the SSH transport', {
  skip: process.platform !== 'linux',
}, async t => {
  const bus = process.env.DBUS_SESSION_BUS_ADDRESS;
  const systemctl = '/usr/bin/systemctl';
  if (!bus) return t.skip('the worker has no user service bus');
  const critical = spawnSync(systemctl, ['--user', 'show', 'happier-critical.slice',
    '--property=LoadState', '--property=MemoryLow'], { encoding: 'utf8' });
  if (critical.status !== 0 || !critical.stdout.includes('LoadState=loaded') ||
    !critical.stdout.includes('MemoryLow=4294967296')) return t.skip('the worker has no controller critical slice');

  const fixture = await memoryRoutingFixture(t);
  const unit = `early-cancel-${fixture.root.split('/').at(-1)}.service`;
  const control = join(repoRoot, 'apps/stack/bin/hstack-dev-target-control');
  const transport = join(fixture.binDir, 'ssh');
  const remoteCommand = join(fixture.root, 'remote-command');
  const remoteFrame = join(fixture.root, 'remote-frame');
  const payloadMarker = join(fixture.root, 'payload-started');
  const reservationDir = join(fixture.stackDir, 'dev-target-command-load-native');
  await unlink(join(fixture.binDir, 'systemctl'));
  await executable(join(fixture.binDir, 'probe-command'), `#!/bin/sh\n: > ${posixQuote(payloadMarker)}\n`);
  const original = await readFile(transport, 'utf8');
  // Stage command delivery at the SSH process boundary. The cancel channel
  // runs the actual worker custody command and returns its real exit status.
  await executable(transport, `#!/bin/bash
for argument in "$@"; do remote=$argument; done
case "$remote" in
  *remote_execution_custody.sh*' cancel '*) exec /bin/bash -c "$remote" ;;
  *HAPPIER_REMOTE_EXEC_SCRIPT_STDIN=1*)
    printf '%s' "$remote" > ${posixQuote(remoteCommand)}
    IFS= read -r size || exit 255
    { printf '%s\\n' "$size"; head -c "$size"; } > ${posixQuote(remoteFrame)}
    printf 'dispatch-staged\\n'
    exec /bin/cat >/dev/null ;;
esac
${original.replace(/^#![^\n]*\n/u, '')}`, { rawTransport: true });
  // A transient service starts with the user manager's environment. Supply
  // the source resolver to the launcher's own Node children as well as this test.
  const sourceLoader = pathToFileURL(join(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'));
  const cleanInvocation = { ...fixture.invocation.env, DBUS_SESSION_BUS_ADDRESS: bus,
    NODE_OPTIONS: `--conditions=happier-source --import=${sourceLoader.href}` };
  const names = ['HOME', 'TMPDIR', 'PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'NODE_OPTIONS',
    'HAPPIER_EXEC_CONFIG_PATH', 'HAPPIER_STACK_STORAGE_DIR', 'HAPPIER_STACK_HOME_DIR', 'HAPPIER_STACK_REPO_DIR',
    'HAPPIER_STACK_ENV_FILE', 'HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD', 'DISPATCHES', 'FIXTURE_TRACE', 'STARVED_SAMPLE'];
  const service = spawn('/usr/bin/systemd-run', [
    '--user', '--pipe', '--wait', '--collect', '--quiet', '--expand-environment=no',
    `--unit=${unit}`, `--working-directory=${repoRoot}`, '--property=KillMode=control-group', '--',
    '/usr/bin/env', ...names.map(name => `${name}=${cleanInvocation[name]}`),
    control, '--', launcher, '--allow-target', '--target=roomy', '--', 'probe-command',
  ], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus }, stdio: ['ignore', 'pipe', 'pipe'] });
  const { once } = await import('node:events');
  const { createInterface } = await import('node:readline');
  const outcome = once(service, 'close');
  let stderr = '';
  service.stderr.on('data', data => { stderr += data; });
  const output = createInterface({ input: service.stdout });
  t.after(async () => {
    if (service.exitCode === null && service.signalCode === null) {
      await once(spawn(systemctl, ['--user', 'stop', unit], { stdio: 'ignore' }), 'close');
    }
    await outcome;
  });
  assert.equal(await Promise.race([once(output, 'line').then(([line]) => line),
    outcome.then(result => assert.fail(`service ended before staging dispatch: ${result} ${stderr}`))]), 'dispatch-staged');
  assert.equal((await readdir(reservationDir)).filter(name => name.startsWith('roomy.active.')).length, 1);
  assert.deepEqual(await once(spawn(systemctl, ['--user', 'stop', unit], { stdio: 'ignore' }), 'close'), [0, null]);
  await outcome;
  assert.equal((await readdir(reservationDir)).filter(name => name.startsWith('roomy.active.')).length, 0,
    'Stop settled the dispatch reservation after remote cancellation');
  const late = spawnSync('/bin/bash', ['-c', await readFile(remoteCommand, 'utf8')], {
    ...fixture.invocation, input: await readFile(remoteFrame),
  });
  await assert.rejects(access(payloadMarker), { code: 'ENOENT' },
    'an SSH delivery already in flight cannot start a payload after Stop returned');
  assert.equal(late.status, 130, late.stderr);
});

test('dispatch reservation scans fork only for lifetime locks at the observed queue scale', {
  skip: process.platform !== 'linux',
}, async t => {
  const traceTool = spawnSync('strace', ['--version'], { encoding: 'utf8' });
  assert.equal(traceTool.status, 0, 'Linux fork contract requires strace');
  const fixture = await createTempFixture(t, { prefix: 'hstack-dispatch-metadata-' });
  const source = await readFile(launcher, 'utf8');
  // Load the production shell owners without executing a fleet dispatch.
  // No test-only production export or replacement of internal logic is needed.
  const metadataStart = source.indexOf('\nread_dispatch_reservation() {');
  const scanStart = metadataStart < 0 ? source.indexOf('\ndispatch_reservation_is_active() {') : metadataStart;
  const scanEnd = source.indexOf('\ncandidates=', scanStart);
  const classStart = source.indexOf('\nis_heavyweight_dispatch_class() {');
  const classEnd = source.indexOf('\n}', classStart) + 2;
  assert.ok(scanStart >= 0 && scanEnd > scanStart && classStart >= 0 && classEnd > classStart);
  const scan = fixture.path('scan.sh');
  await writeFile(scan, `${source.slice(classStart, classEnd)}\n${source.slice(scanStart, scanEnd)}
cache_dir=$1
command_class=targeted-validation
count_active_dispatches worker
`);
  // Actual controller census on 2026-10-28: nl3 had 382 dispatch records.
  const reservations = 382;
  const held = fixture.path('held.sh');
  await writeFile(held, `set -eu
for ((i=0; i<${reservations}; i++)); do
  record="$1/worker.active.$i"
  if ((i % 2)); then class=targeted-validation; else class=compilation; fi
  printf '%s\\n' "$$" "$class" "native-$i" 0 affinity > "$record"
  exec {held_fd}>>"$record"
  flock -n "$held_fd"
done
printf '%s\\n' "$EPOCHREALTIME" > "$1/started"
exec strace -f -qq -e trace=clone,clone3,fork,vfork -o "$1/forks.trace" /bin/sh "$1/scan.sh" "$1"
`);
  const result = spawnSync('/bin/bash', [held, fixture.root], { encoding: 'utf8' });
  const ended = Date.now() / 1000;
  assert.equal(result.status, 0, result.stderr);
  const elapsedSeconds = ended - Number(await readFile(fixture.path('started'), 'utf8'));
  assert.equal(result.stdout.trim(), `${reservations} ${reservations / 2} ${reservations / 2}`);
  const trace = await readFile(join(fixture.root, 'forks.trace'), 'utf8');
  const forks = trace.split('\n').filter(line => /(?:\b(?:clone3?|fork|vfork)\(|<\.\.\. (?:clone3?|fork|vfork) resumed>).*=[ ]+[1-9][0-9]*$/.test(line)).length;
  t.diagnostic(JSON.stringify({ reservations, forks, metadataForks: forks - reservations,
    elapsedSeconds, forksPerSecond: forks / elapsedSeconds,
    metadataForksPerSecond: (forks - reservations) / elapsedSeconds }));
  assert.equal(forks, reservations, 'one lock probe per live record; metadata reads must add zero forks');
});

test('memory-aware exit 137 carries target memory evidence without replaying an authoritative command', async (t) => {
  const { invocation } = await memoryRoutingFixture(t, { availableKiB: 5242880 });
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
    ...invocation, env: { ...invocation.env, PAYLOAD_EXIT: '137' },
  });
  assert.equal(result.status, 137, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /137.*SIGKILL.*possible.*(?:OOM|out.of.memory)/i);
  assert.match(result.stderr, /starved.*5242880.*28311552/);
  assert.equal(await readFile(invocation.env.DISPATCHES, 'utf8'), 'starved\n');
});

test('memory-aware placement weighs memory pressure above the absolute admission floor', async (t) => {
  // Equal CPU load isolates memory pressure. Scale the samples from the
  // policy-owned envelope so their scores stay outside the 0.1 peer band.
  const envelope = resolveHeavyweightMemoryFloorKiB('validation');
  const { invocation } = await memoryRoutingFixture(t, {
    availableKiB: 4 * envelope, roomyAvailableKiB: 12 * envelope,
    totalKiB: 16 * envelope, roomyTotalKiB: 16 * envelope, roomyLoad: 0.1,
  });
  const result = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:roomy\n');
});

test('heavyweight placement ranks absolute unreserved headroom ahead of free-memory percentage', async t => {
  const { invocation } = await memoryRoutingFixture(t, {
    availableKiB: 24 * 1024 * 1024, totalKiB: 32 * 1024 * 1024,
    roomyAvailableKiB: 64 * 1024 * 1024, roomyTotalKiB: 256 * 1024 * 1024, roomyLoad: 0.1,
  });
  // Both workers fit the class and have the same CPU load. The larger worker
  // has more room for this command despite a lower percentage of free RAM.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'apps/ui/tsconfig.json'], invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:roomy\n', 'fresh and cached samples must rank the actual class headroom');
  }
});

test('memory-aware Darwin probe measures absolute headroom through the native dispatch path', async (t) => {
  const { invocation, stackDir } = await memoryRoutingFixture(t);
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'sysctl'), '#!/bin/sh\ncase "$*" in *hw.memsize*) printf "28991029248\\n" ;; *) printf "{ 0.1 0.1 0.1 }\\n" ;; esac\n');
  // memorystatus counts compressible anonymous memory as free: on 2026-11-17 it
  // still reported ~50% while a 96 GiB process had exhausted mac-host. Both
  // hosts report 90% there; only vm_stat's reclaimable pages tell them apart.
  await executable(join(binDir, 'memory_pressure'), '#!/bin/sh\nprintf "System-wide memory free percentage: 90%%\\n"\n');
  await executable(join(binDir, 'vm_stat'), [
    '#!/bin/sh',
    'if [ "$FIXTURE_REMOTE_TARGET" = starved ]; then free=100000; cached=100000; else free=1500000; cached=200000; fi',
    'printf "Mach Virtual Memory Statistics: (page size of 16384 bytes)\\n"',
    'printf "Pages free:                               %s.\\n" "$free"',
    'printf "Pages purgeable:                              0.\\n"',
    'printf "File-backed pages:                        %s.\\n" "$cached"',
    'printf "Anonymous pages:                          1500000.\\n"', '',
  ].join('\n'));
  // Mock the remote login-shell boundary while executing its real probe body.
  await executable(join(binDir, 'bash'), '#!/bin/sh\n[ "$1" = -lc ] && shift\nexec /bin/sh -c "$1"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    'case "$*" in',
    '  *getconf*)',
    '    case "$*" in *starved-host*) FIXTURE_REMOTE_TARGET=starved ;; *) FIXTURE_REMOTE_TARGET=roomy ;; esac',
    '    export FIXTURE_REMOTE_TARGET',
    '    exec /bin/sh -c "$last_argument" ;;',
    '  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
    '  *) printf "remote:roomy\\n" ;;',
    'esac', '',
  ].join('\n'));
  const result = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected roomy/);
  const telemetry = (await readFile(join(stackDir, 'dev-target-command-load-native', 'starved.telemetry'), 'utf8')).trim().split(' ');
  assert.equal(telemetry[15], 'darwin');
  assert.equal(Number(telemetry[7]), 28311552);
  // (free + file-backed + purgeable) pages x 16 KiB.
  assert.equal(Number(telemetry[6]), 3200000);
});

test('memory-aware placement admits validation at the measured floor', async (t) => {
  const { invocation } = await memoryRoutingFixture(t, { availableKiB: resolveHeavyweightMemoryFloorKiB('validation'), roomyLoad: 80 });
  const result = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:starved\n');
});

test('memory-aware memory-limited samples retain the positive TTL and recover after expiry', async (t) => {
  const { invocation, stackDir, samplePath } = await memoryRoutingFixture(t);
  const run = () => spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'remote:roomy\n');
  const traceBefore = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
  await writeFile(samplePath, '8 0.1 0.99 22000000 20 0 28028436 28311552 0 0 0 0 0 0 0 linux\n');
  const cached = run();
  assert.equal(cached.status, 0, cached.stderr);
  assert.equal(cached.stdout, 'remote:roomy\n');
  const countProbes = (trace) => trace.split('\n').filter((line) => line.includes('cpu=$(getconf')).length;
  assert.equal(countProbes(await readFile(invocation.env.FIXTURE_TRACE, 'utf8')), countProbes(traceBefore));
  const cachePath = join(stackDir, 'dev-target-command-load-native', 'starved.cache');
  const cache = await readFile(cachePath, 'utf8');
  await writeFile(cachePath, cache.replace(/^\d+/, String(Math.floor(Date.now() / 1000) - 16)));
  const recovered = run();
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(recovered.stdout, 'remote:starved\n');
});

test('memory-aware cache preserves optional fields in a short probe sample', async (t) => {
  const { invocation, samplePath } = await memoryRoutingFixture(t);
  await writeFile(samplePath, '8 0.1 0.9\n');
  for (let run = 0; run < 2; run += 1) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:starved\n');
  }
});

for (const { admissionClass, belowFloorKiB, floorKiB, nested = false } of [
  { admissionClass: 'validation', belowFloorKiB: resolveHeavyweightMemoryFloorKiB('validation') - 1, floorKiB: resolveHeavyweightMemoryFloorKiB('validation') },
  { admissionClass: 'runtime-build', belowFloorKiB: 15728640, floorKiB: 18874368 },
  { admissionClass: 'compilation', belowFloorKiB: resolveHeavyweightMemoryFloorKiB('compilation') - 1, floorKiB: resolveHeavyweightMemoryFloorKiB('compilation') },
  { admissionClass: 'compilation', belowFloorKiB: resolveHeavyweightMemoryFloorKiB('compilation') - 1, floorKiB: resolveHeavyweightMemoryFloorKiB('compilation'), nested: true },
]) {
test(`memory-aware ${admissionClass} target admission${nested ? ' beneath composed admission' : ''} waits below its measured floor`, { timeout: 30_000 }, async (t) => {
  const totalKiB = 50331648;
  const { invocation, samplePath } = await memoryRoutingFixture(t, { availableKiB: belowFloorKiB, totalKiB });
  const native = await installNativeAdmissionFixture({ root: invocation.env.HOME });
  const { launcher } = native;
  const pressure = await holdNativeAdmissionFixtureMemory(t, native, { totalKiB, availableKiB: belowFloorKiB });
  const binDir = invocation.env.PATH.split(':')[0];
  // This case runs actual admission; its workspace worker and observer must
  // execute real internal logic rather than the routing fixture's tool stub.
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    'case "$*" in',
    '  */proc/meminfo*) /usr/bin/awk \'{print $7, $8}\' "$STARVED_SAMPLE" ;;',
    '  */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;;',
    '  *) exec /usr/bin/awk "$@" ;;',
    'esac', '',
  ].join('\n'));
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "admitted\\n"\n');
  const directArgs = [launcher, '--heavyweight-admission', `--class=${admissionClass}`, '--machine=fixture', '--', 'probe-command'];
  const args = nested ? [launcher, '--heavyweight-admission', `--class=${admissionClass}`, '--machine=fixture', '--', '/bin/sh', ...directArgs] : directArgs;
  const child = spawn('/bin/sh', args, { ...invocation, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM'); });
  let stderr = '';
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolveExit, reject) => { child.once('error', reject); child.once('exit', resolveExit); });
  await waitForRuntime(async () => (await native.brokerStatus()).waitingCount === 1, () => stderr);
  assert.equal(stdout, '');
  assert.equal((await native.brokerStatus()).queuedMemoryKiB, floorKiB);
  await pressure.release(() => writeFile(samplePath, `8 0.1 0.5 22000000 20 0 ${floorKiB} ${totalKiB} 0 0 0 0 0 0 0 linux\n`), { availableKiB: floorKiB });
  const code = await exited;
  assert.equal(code, 0, stderr);
  assert.equal(stdout, 'admitted\n');
});
}

test('compilation capacity rejects an undersized fresh admission while an admitted parent retains its envelope', { timeout: 30_000 }, async (t) => {
  const { invocation } = await memoryRoutingFixture(t, { availableKiB: 14680064, totalKiB: 15728640 });
  const native = await installNativeAdmissionFixture({ root: invocation.env.HOME, prepareDependencies: true });
  await native.setMemoryObservation({ availableMemoryKiB: 14680064, totalMemoryKiB: 15728640 });
  const { launcher } = native;
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) /usr/bin/awk \'{print $7, $8}\' "$STARVED_SAMPLE" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "compiler-payload\\n"\n');
  const directArgs = [launcher, '--heavyweight-admission', '--class=compilation', '--machine=fixture', '--', 'probe-command'];
  for (const ci of ['', 'true']) {
    const result = spawnSync('/bin/sh', directArgs, { ...invocation, env: { ...invocation.env, CI: ci }, timeout: 10_000 });
    assert.equal(result.status, 75, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /HSTACK_MEMORY_CAPACITY/);
    const inherited = spawnSync('/bin/sh', [launcher, '--heavyweight-admission', '--class=validation', '--machine=fixture', '--', '/bin/sh', ...directArgs], {
      ...invocation, env: { ...invocation.env, CI: ci }, timeout: 10_000,
    });
    assert.equal(inherited.status, 0, inherited.stderr);
    assert.equal(inherited.stdout, 'compiler-payload\n');
    assert.doesNotMatch(inherited.stderr, /HSTACK_MEMORY_CAPACITY/);
  }
});

for (const { commandArgs, admissionClass, belowFloorKiB, floorKiB } of [
  { commandArgs: ['corepack', 'yarn', '--cwd', 'packages/cli-common', '-s', 'build'], admissionClass: 'package-dist', belowFloorKiB: 4194304, floorKiB: resolveHeavyweightMemoryFloorKiB('package-dist') },
  { commandArgs: ['corepack', 'yarn', '--cwd', 'apps/ui', '-s', 'typecheck'], admissionClass: 'compilation', belowFloorKiB: resolveHeavyweightMemoryFloorKiB('compilation', { machine: 'local' }) - 1, floorKiB: resolveHeavyweightMemoryFloorKiB('compilation', { machine: 'local' }) },
  { commandArgs: ['node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'], admissionClass: 'runtime-build', belowFloorKiB: 15728640, floorKiB: 18874368 },
]) {
test(`workload admission explicit local ${admissionClass} waits for memory, keeps light commands runnable and recovers at its floor`, { timeout: 30_000 }, async (t) => {
  const { invocation, samplePath } = await memoryRoutingFixture(t, { availableKiB: belowFloorKiB, totalKiB: 50331648 });
  const native = await installNativeAdmissionFixture({ root: invocation.env.HOME, prepareDependencies: true });
  const { launcher } = native;
  const pressure = await holdNativeAdmissionFixtureMemory(t, native, { totalKiB: 50331648, availableKiB: belowFloorKiB });
  invocation.cwd = resolve(launcher, '../../../..');
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) /usr/bin/awk \'{print $7, $8}\' "$STARVED_SAMPLE" ;; */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(binDir, 'corepack'), '#!/bin/sh\nprintf "package-built\\n"\n');
  await executable(join(binDir, 'node'), '#!/bin/sh\ncase "$1" in *service_memory.mjs*) printf "service 0\\n" ;; *) printf "package-built\\n" ;; esac\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "light-ran\\n"\n');
  const child = spawn('/bin/sh', [launcher, '--local', '--allow-local-compilation', '--', ...commandArgs], { ...invocation, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM'); });
  let stderr = '', stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise((resolveExit, reject) => { child.once('error', reject); child.once('exit', resolveExit); });
  await waitForRuntime(async () => (await native.brokerStatus()).waitingCount === 1, () => stderr);
  assert.equal(stdout, '');
  assert.equal((await native.brokerStatus()).queuedMemoryKiB, floorKiB);
  const light = spawnSync('/bin/sh', [launcher, '--local', '--', 'probe-command'], invocation);
  assert.equal(light.status, 0, light.stderr);
  assert.equal(light.stdout, 'light-ran\n');
  await pressure.release(() => writeFile(samplePath, `8 0.1 0.5 22000000 20 0 ${floorKiB} 50331648 0 0 0 0 0 0 0 linux\n`), { availableKiB: floorKiB });
  const code = await exited;
  assert.equal(code, 0, stderr);
  assert.equal(stdout, 'package-built\n');
});
}

test('queue policy cwd: outside-repository routing refuses with paths and a recovery action', async (t) => {
  const { invocation } = await memoryRoutingFixture(t);
  const outside = invocation.env.HOME;
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], { ...invocation, cwd: outside });
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stderr.includes(outside), result.stderr);
  assert.ok(result.stderr.includes(repoRoot), result.stderr);
  assert.match(result.stderr, /cd|--cwd/);
  await assert.rejects(readFile(invocation.env.DISPATCHES), { code: 'ENOENT' });
});

test('queue policy cwd: source-dev publication and already-placed children may use fixture directories', async (t) => {
  const { invocation } = await memoryRoutingFixture(t);
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\npwd -P\n');
  for (const options of [
    // syncSharedDepsForSourceDev uses this explicit machine-authority path.
    { args: ['--local', '--', 'probe-command'], env: { HAPPIER_HSTACK_DISPATCH_CONTROL: '1' } },
    { args: ['--', 'probe-command'], env: { HAPPIER_DEV_TARGET_EXECUTION: '1' } },
  ]) {
    const result = spawnSync('/bin/sh', [launcher, ...options.args], {
      ...invocation, cwd: invocation.env.HOME, env: { ...invocation.env, ...options.env },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), invocation.env.HOME);
  }
  await assert.rejects(readFile(invocation.env.DISPATCHES), { code: 'ENOENT' });
});

for (const failure of ['allocation', 'lock']) {
test(`queue policy native: controller state failure (${failure}) cannot redirect a reachable remote command locally or retain construction`, async (t) => {
  const { invocation, stackDir } = await memoryRoutingFixture(t, { fallback: 'local' });
  const binDir = invocation.env.PATH.split(':')[0];
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "unexpected-local\\n"\n');
  if (failure === 'allocation') {
    await executable(join(binDir, 'mktemp'), '#!/bin/sh\ncase "$*" in */.dispatch-reservation.tmp.*) exit 1 ;; *) exec /usr/bin/mktemp "$@" ;; esac\n');
  } else {
    // Preserve real tempfile creation and fail only its OS lock operation.
    await executable(join(binDir, 'flock'), '#!/bin/sh\nif [ "$#:$1:$2" = 2:-n:8 ]; then exit 73; fi\nexec /usr/bin/flock "$@"\n');
  }
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], invocation);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /running locally/);
  await assert.rejects(readFile(invocation.env.DISPATCHES), { code: 'ENOENT' });
  assert.deepEqual((await readdir(join(stackDir, 'dev-target-command-load-native')))
    .filter(name => name.startsWith('.dispatch-reservation.tmp.')), [], 'a failed reservation must retire its private construction file');
});
}

for (const phase of ['preflight', 'load']) for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
test(`native launcher early ${phase} cancellation ${signal} retires owned probes without dispatch`, { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  const fixture = await memoryRoutingFixture(t, { fallback: 'local' });
  const started = join(fixture.root, 'probe-started');
  const probePids = join(fixture.root, 'probe-pids');
  const gate = join(fixture.root, 'probe-gate');
  assert.equal(spawnSync('mkfifo', [gate]).status, 0);
  const sshPath = join(fixture.binDir, 'ssh');
  const sshSource = await readFile(sshPath, 'utf8');
  const holdProbe = `printf '%s\\n' "$$" >> "$PROBE_PIDS"; : > "$PROBE_STARTED"; IFS= read -r ignored < "$PROBE_GATE"`;
  await executable(sshPath, sshSource.replace('case "$*" in',
    () => `case "$*" in\n  ${phase === 'preflight' ? '*"&& command -v "*' : '*getconf*'}) ${holdProbe} ;;\nesac\ncase "$*" in`));
  const child = spawn('/bin/sh', [launcher, '--', 'probe-command'], {
    ...fixture.invocation,
    env: { ...fixture.invocation.env, PROBE_PIDS: probePids, PROBE_STARTED: started, PROBE_GATE: gate },
    detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let settled = false;
  let stderr = '';
  child.stdout.resume();
  child.stderr.on('data', chunk => { stderr += chunk; });
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { settled = true; resolve({ code, signal }); });
  });
  let probes = [];
  try {
    await waitForRuntime(() => {
      assert.equal(settled, false, `launcher ended before ${phase}: ${stderr}`);
      return access(started).then(() => true, () => false);
    }, () => `probe did not reach ${phase}: ${stderr}`);
    await waitForRuntime(async () => {
      const pids = await readFile(probePids, 'utf8').then(value => value.trim().split('\n').map(Number));
      if (pids.length === 0) return false;
      probes = pids.map(pid => ({ pid, processInstanceFingerprint: readProcessInstanceFingerprintSync(pid) }));
      return probes.every(probe => probe.processInstanceFingerprint);
    }, () => `the external ${phase} probe has no process identity: ${stderr}`);
    child.kill(signal);
    await waitForRuntime(() => settled, () => `cancellation did not settle during ${phase}: ${stderr}`);
    const result = await completion;
    assert.equal(result.signal, null, stderr);
    assert.equal(result.code, signal === 'SIGHUP' ? 129 : 130, stderr);
    const pids = (await readFile(probePids, 'utf8')).trim().split('\n').map(Number);
    assert.ok(pids.length > 0, 'the cancellation must reach a real external probe');
    assert.deepEqual(pids.filter(isPidAlive), [], 'cancelled probe descendants must not outlive the launcher');
    await assert.rejects(readFile(fixture.invocation.env.DISPATCHES), { code: 'ENOENT' });
    const reservations = await readdir(join(fixture.stackDir, 'dev-target-command-load-native'));
    assert.deepEqual(reservations.filter(name => name.includes('.active.') || name.startsWith('.dispatch-reservation.tmp.')), []);
    assert.deepEqual((await readdir(fixture.root)).filter(name => name.startsWith('hstack-exec.')), []);
  } finally {
    // RED must not leak the newly-created OS-boundary fixture processes.
    for (const probe of probes) await terminateProcessPid(probe.pid, {
      signal: 'SIGKILL', processInstanceFingerprint: probe.processInstanceFingerprint,
    });
    if (!settled) await killProcessTree(child, 'SIGKILL');
    await completion;
  }
});
}

test('queue policy native: unavailable SSH master uses the reachable direct command connection', async (t) => {
  const { invocation } = await memoryRoutingFixture(t, { fallback: 'local' });
  const binDir = invocation.env.PATH.split(':')[0];
  const sshPath = join(binDir, 'ssh');
  const sshSource = await readFile(sshPath, 'utf8');
  await executable(sshPath, sshSource.replace('case "$*" in', 'last=; for arg in "$@"; do last=$arg; done\n[ "$last" = : ] && exit 0\ncase "$*" in\n  *-MNf*) exit 255 ;;'));
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "unexpected-local\\n"\n');
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], invocation);
  assert.equal(result.status, 0, result.stderr);
  const dispatched = await readFile(invocation.env.DISPATCHES, 'utf8');
  assert.match(dispatched, /^(?:starved|roomy)\n$/);
  assert.equal(result.stdout, `remote:${dispatched}`);
  assert.doesNotMatch(await readFile(invocation.env.FIXTURE_TRACE, 'utf8'), /-MNf|ControlMaster=yes/);
});

for (const dispatcher of ['native', 'javascript', 'pinned']) {
  test(`queue policy ${dispatcher}: routed work recovers from real target admission pressure`, { timeout: 30_000 }, async (t) => {
    const belowFloorKiB = resolveHeavyweightMemoryFloorKiB('validation') - 1;
    const { invocation, samplePath } = await memoryRoutingFixture(t, { availableKiB: belowFloorKiB, roomyAvailableKiB: belowFloorKiB, fallback: 'local' });
    const native = await installNativeAdmissionFixture({ root: invocation.env.HOME, prepareDependencies: true });
    const { launcher: fixtureLauncher } = native;
    const pressure = await holdNativeAdmissionFixtureMemory(t, native, { totalKiB: 28311552, availableKiB: belowFloorKiB });
    const checkout = resolve(fixtureLauncher, '../../../..');
    const config = JSON.parse(await readFile(invocation.env.HAPPIER_EXEC_CONFIG_PATH, 'utf8'));
    // This queue owns one physical worker; distinct-worker pool recovery has its own case.
    config.targets = config.targets.filter(target => target.name === 'starved');
    config.commandExecution.targets = config.targets.map(target => target.name);
    for (const target of config.targets) target.repoDir = checkout;
    await writeFile(invocation.env.HAPPIER_EXEC_CONFIG_PATH, JSON.stringify(config));
    await writeNativeProjectionFixture(join(invocation.env.HAPPIER_STACK_STORAGE_DIR, 'repo-memory', 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot: checkout }));
    invocation.cwd = checkout;
    if (dispatcher === 'javascript') {
      // The public JS adapter delegates through foreground process custody.
      // Keep that real path while directing its launcher to the owned worker.
      const preload = join(invocation.env.HOME, 'javascript-queue-process.mjs');
      await writeFile(preload, `import { installWorkspaceAdmissionProcessAdapter } from ${JSON.stringify(new URL('./testkit/core/native_admission_fixture.mjs', import.meta.url).href)};
installWorkspaceAdmissionProcessAdapter({ launcher: ${JSON.stringify(fixtureLauncher)} });
`);
      invocation.env.NODE_OPTIONS = `${invocation.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim();
    }
    const binDir = invocation.env.PATH.split(':')[0];
    await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
    await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
    // SSH and procfs are genuine system boundaries. Run the real dispatched
    // shell, heavyweight admission, queue and reentrant descendant path.
    await executable(join(binDir, 'awk'), [
      '#!/bin/sh',
      'case "$*" in',
      '  */proc/meminfo*) /usr/bin/awk \'{print $7, $8}\' "$STARVED_SAMPLE" ;;',
      '  */proc/loadavg*|*/proc/pressure/*) printf "0\\n" ;;',
      '  *) exec /usr/bin/awk "$@" ;;',
      'esac', '',
    ].join('\n'));
    await executable(join(binDir, 'ssh'), [
      '#!/bin/sh',
      'printf "ssh:%s\\n" "$*" >> "$FIXTURE_TRACE"',
      'last=; for arg in "$@"; do last=$arg; done',
      '[ "$last" = : ] && exit 0',
      'case "$*" in',
      '  *getconf*) cat "$STARVED_SAMPLE" ;;',
      '  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;',
      '  *) exec /bin/sh -c "$last" ;;',
      'esac', '',
    ].join('\n'));
    await executable(join(binDir, 'vitest'), '#!/bin/sh\nprintf "queued-remote-result\\n"\n');
    const args = dispatcher !== 'javascript'
      ? [fixtureLauncher, ...(dispatcher === 'pinned' ? ['--allow-target', '--target=starved'] : []), '--', 'vitest', 'run', 'fixture.test.ts']
      : [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', 'auto', `--cwd=${checkout}`, '--', 'vitest', 'run', 'fixture.test.ts'];
    const child = spawn(dispatcher !== 'javascript' ? '/bin/sh' : process.execPath, args, { ...invocation, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM'); });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exited = new Promise((resolveExit, reject) => { child.once('error', reject); child.once('exit', resolveExit); });
    await waitForRuntime(async () => (await native.brokerStatus()).waitingCount === 1, () => stderr);
    assert.equal(payloadOutput(stdout), '');
    await pressure.release(() => writeFile(samplePath, '8 0.1 0.9 22000000 20 0 25480397 28311552 0 0 0 0 0 0 0 linux\n'));
    const code = await exited;
    assert.equal(code, 0, stderr);
    assert.equal((await native.brokerStatus()).waitingCount, 0);
    assert.equal(payloadOutput(stdout), 'queued-remote-result\n');
    assert.doesNotMatch(stderr, /running locally/);
    assert.match(await readFile(invocation.env.FIXTURE_TRACE, 'utf8'), /remote_dependency_bootstrap\.mjs/);
  });
}

test('native launcher bypasses Node when no repository target configuration can exist', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-local-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const tokenToolMarker = join(root, 'token-tool-called');
  await mkdir(binDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  for (const command of ['dirname', 'basename', 'tr', 'sed']) {
    await executable(
      join(binDir, command),
      `#!/bin/sh\nprintf '%s\\n' ${command} >> "${tokenToolMarker}"\nexec /usr/bin/${command} "$@"\n`,
    );
  }
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "direct:%s\\n" "$1"\n');

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'direct:ok\n');
  await assert.rejects(readFile(tokenToolMarker), { code: 'ENOENT' });
});

test('automatic local execution does not pin descendant commands to the local host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-local-env-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  await mkdir(binDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await executable(
    join(binDir, 'probe-command'),
    '#!/bin/sh\nprintf "%s\\n" "${HAPPIER_PREFERRED_EXECUTION-unset}"\n',
  );

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'unset\n');
});

test('AUTO resolves a browser Session launch with explicit cwd once', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 24_000_000, roomyAvailableKiB: 24_000_000 });
  const policyReads = join(fixture.root, 'browser-package-policy.log');
  const node = join(fixture.binDir, 'node');
  await executable(`${node}.fixture`, await readFile(node, 'utf8'));
  await writeFile(node, `#!/bin/sh
case " $* " in *" --package-policy "*) printf '%s\\n' "$*" >> ${JSON.stringify(policyReads)} ;; esac
exec ${JSON.stringify(`${node}.fixture`)} "$@"
`, { mode: 0o755 });
  const spec = 'suites/ui-e2e/auth.oauth.provisioningChoice.optional.plain.github.spec.ts';
  const result = spawnSync('/bin/sh', [launcher, '--cwd=packages/tests', '--', 'node',
    'scripts/run-playwright-with-heartbeat.mjs', '--config=playwright.ui.config.mjs', spec], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  const trace = await readFile(fixture.invocation.env.FIXTURE_TRACE, 'utf8');
  assert.match(trace, /--preparation-scope=host-native/);
  assert.match(trace, /--required-tools=go/);
  const reads = (await readFile(policyReads, 'utf8')).trim().split('\n');
  assert.equal(reads.filter(request => request.includes(spec)).length, 1);
});

test('command policy output stays shell data when its process also writes to stdout', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-policy-channel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  await mkdir(binDir, { recursive: true });
  // Node is the external process boundary. Model a policy process whose
  // dependencies print to stdout (a Prisma client regenerated after a
  // dependency refresh printed "Generated Prisma Client (v7…)" on nl1).
  const noise = `✔ Generated Prisma Client (v7.10.1) to './gen dir' in "12ms"`;
  await writeFile(join(binDir, 'node'), [
    '#!/bin/sh',
    `case " $* " in *" --package-policy "*|*" --binary-cwd "*) printf '%s\\n' ${JSON.stringify(noise).replaceAll('$', '\\$')} ;; esac`,
    `exec ${JSON.stringify(process.execPath)} "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  await executable(join(binDir, 'npx'), '#!/bin/sh\nprintf "payload:%s\\n" "$*"\n');
  const result = spawnSync('/bin/sh', [launcher, '--local', '--', 'npx', 'vitest', 'run', 'src/policy (channel) "x".test.ts'], {
    cwd: join(repoRoot, 'apps/cli'),
    env: { ...executionNeutralEnv, HOME: root, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      HAPPIER_DEV_TARGET_EXECUTION: '1', PATH: `${binDir}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  assert.doesNotMatch(result.stderr, /eval|Syntax error|invalid package command policy/u);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'payload:vitest run src/policy (channel) "x".test.ts\n');
  assert.ok(result.stderr.includes(noise), 'the policy process output stays observable on stderr');
});


test('explicit local execution is selected per invocation without consulting target configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-explicit-local-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  await mkdir(binDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'probe-command'),
    '#!/bin/sh\nprintf "local:%s:routed=%s\\n" "$1" "${HAPPIER_HSTACK_EXECUTION-unset}"\n',
  );

  const result = spawnSync('/bin/sh', [launcher, '--local', '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'local:ok:routed=1\n');
  assert.match(
    result.stderr,
    /explicit --local bypasses automatic load distribution/u,
  );

  const protectedResult = spawnSync('/bin/sh', [launcher, '--local', '--', 'probe-command', 'internal'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_HSTACK_DISPATCH_CONTROL: '1',
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(protectedResult.status, 0, protectedResult.stderr);
  assert.equal(protectedResult.stdout, 'local:internal:routed=1\n');
  assert.doesNotMatch(
    protectedResult.stderr,
    /explicit --local bypasses automatic load distribution/u,
  );
});

test('explicit local execution uses admitted heavy CPU demand and retains light adaptive sharing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-explicit-local-budget-'));
  const native = await installNativeAdmissionFixture({ root, prepareDependencies: true, totalCpuCores: 8 });
  const { launcher } = native;
  const repoRoot = join(root, 'native-owner');
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'flock'), '#!/bin/sh\nexit 0\n');
  await executable(join(binDir, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    'case "$*" in',
    '  */proc/loadavg*) printf "24\\n" ;;',
    '  */proc/pressure/cpu*) printf "0\\n" ;;',
    '  */proc/pressure/memory*) printf "0\\n" ;;',
    '  */proc/meminfo*) printf "48000000 72000000\\n" ;;',
    '  *) exec /usr/bin/awk "$@" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'vitest'), [
    '#!/bin/sh',
    'printf "workers:%s:%s:%s:%s:%s\\n" "${HAPPIER_VITEST_GOVERNOR_MAX_WORKERS-}" "${VITEST_MAX_THREADS-}" "${VITEST_MIN_THREADS-}" "${VITEST_MAX_FORKS-}" "${VITEST_MIN_FORKS-}"',
    'printf "args:%s\\n" "$*"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'rg'), '#!/bin/sh\nprintf "rg:%s\\n" "$*"\n');
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);

  // Heavy payloads use their declared one-core grant. Light search retains
  // its existing adaptive share among these three live owners.
  for (let index = 0; index < 3; index++) {
    await holdNativeAdmissionFixtureMemory(t, native, {
      totalKiB: 72000000,
      availableKiB: 72000000 - resolveHeavyweightMemoryFloorKiB('validation'),
    });
  }
  const held = await native.brokerStatus();
  assert.deepEqual([held.totalCpuCores, held.reservedCpuCores, held.unreservedCpuCores], [8, 3, 5]);
  const result = spawnSync('/bin/sh', [launcher, '--local', '--', 'apps/stack/bin/hstack-exec', '--heavyweight-admission', '--class=focused-validation', '--machine=fixture', '--', 'vitest', 'run', 'fixture.test.ts'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /explicit --local bypasses automatic load distribution/u);
  assert.match(result.stdout, /workers:1::::/);
  assert.match(result.stdout, /^args:run fixture\.test\.ts$/m);

  const search = spawnSync('/bin/sh', [launcher, '--local', '--', 'rg', 'needle', 'sources'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stderr, /explicit --local bypasses automatic load distribution/u);
  assert.equal(search.stdout, 'rg:--threads=2 needle sources\n');
});

test('automatic dispatch protects control work while keeping a selected local payload in the jobs slice', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-dispatch-control-'));
  const controller = await installNativeAdmissionControllerFixture(t, root, { env: executionNeutralEnv });
  const launcher = controller.launcher;
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const scopeLog = join(root, 'systemd-run.log');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='1'",
    "fallback_mode='local'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='0'",
    "target_count='1'",
    "target_1_name='remote'",
    "target_1_ssh='remote-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'if [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi',
    'exit 0',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), '#!/bin/sh\nexit 255\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "4\\n"\n');
  await executable(join(binDir, 'sysctl'), '#!/bin/sh\nprintf "{ 0.1 0.1 0.1 }\\n"\n');
  await executable(join(binDir, 'memory_pressure'), '#!/bin/sh\nprintf "System-wide memory free percentage: 80%%\\n"\n');
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "payload:%s\\n" "$1"\n');
  await executable(join(binDir, 'systemctl'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *show-environment*) exit 0 ;;',
    '  *happier-critical.slice*) printf "LoadState=loaded\\nMemoryLow=4294967296\\n" ;;',
    '  *happier-jobs.slice*) printf "loaded\\n" ;;',
    '  *) exit 1 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'systemd-run'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$SCOPE_LOG"',
    'literal_arguments=0',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in --expand-environment=no) literal_arguments=1 ;; --slice=*) export TEST_CURRENT_CGROUP=/user.slice/${1#--slice=}/fixture.scope ;; esac',
    '  [ "$1" = -- ] && { shift; break; }',
    '  shift',
    'done',
    systemdOperandExpansionProbe,
    'exec "$@"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'sed'), '#!/bin/sh\ncase "$*" in *"/proc/self/cgroup") printf "%s\\n" "${TEST_CURRENT_CGROUP-/user.slice/unscoped}" ;; *) exec /usr/bin/sed "$@" ;; esac\n');

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...controller.env,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      DBUS_SESSION_BUS_ADDRESS: 'test-user-bus',
      PATH: `${binDir}:/usr/bin:/bin`,
      SCOPE_LOG: scopeLog,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'payload:ok\n');
  const scopes = await readFile(scopeLog, 'utf8');
  assert.match(scopes, /--slice=happier-critical\.slice .*hstack-exec.*probe-command ok/);
  // Routed tests may already inherit a lower background scheduling priority.
  assert.match(scopes, /--slice=happier-jobs\.slice --nice=1[0-9] -- probe-command ok/);

  const literal = spawnSync('/bin/sh', [launcher, '--', 'probe-command', '${GOMAXPROCS+x}'], {
    cwd: repoRoot,
    env: { ...controller.env, HOME: root, HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'), DBUS_SESSION_BUS_ADDRESS: 'test-user-bus',
      PATH: `${binDir}:/usr/bin:/bin`, SCOPE_LOG: scopeLog, TMPDIR: root,
      TEST_LITERAL_SCOPE_PROBE: '1', TEST_SCOPE_EXPANSIONS: join(root, 'scope-expansions') },
    encoding: 'utf8',
  });
  assert.equal(literal.status, 0, literal.stderr);
  assert.equal(literal.stdout, 'payload:${GOMAXPROCS+x}\n');
  assert.match(await readFile(join(root, 'scope-expansions'), 'utf8'), /^0+$/, 'control and jobs scopes must interpret zero operands');
});

test('Yarn workspace validation receives the remote workload governor', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-workspace-validation-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    "dependency_direct_commands='node npm npx pnpm tsc vitest yarn'",
    "dependency_corepack_subcommands='npm pnpm yarn'",
    "validation_direct_commands='tsc vitest'",
    "validation_script_families='build check lint test typecheck vitest'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='0'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "14 360 0.8 22000000 20 420 48000000 72000000 0 0 90 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *) remote_command=; for ssh_argument in "$@"; do remote_command=$ssh_argument; done; printf "remote:%s\\n" "$remote_command" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'yarn', 'workspace', '@happier-dev/app', 'test:local', 'fixture.test.ts'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /hstack-exec.*--local --/s,
    'the admitted Yarn command must run under its worker grant without redispatch');
  assert.doesNotMatch(result.stdout, /export VITEST_MAX_THREADS=|export VITEST_MAX_FORKS=/);
  assert.match(result.stdout, /hstack-exec.*--heavyweight-admission/s);
  for (const argument of ['yarn', 'workspace', '@happier-dev/app', 'test:local', 'fixture.test.ts']) {
    assert.match(result.stdout, new RegExp(argument.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.doesNotMatch(result.stdout, /--maxWorkers=1=1/);
});

test('native launcher keeps Git commands on the authoritative checkout without probing a replica', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-git-authority-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
  const remoteMarker = join(root, 'remote-called');
  await mkdir(binDir, { recursive: true });
  await mkdir(stackDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(projectionPath, [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "dependency_direct_commands='node npm npx pnpm tsc vitest yarn'",
    "dependency_corepack_subcommands='npm pnpm yarn'",
    "validation_direct_commands='tsc vitest'",
    "validation_script_families='build check lint test typecheck vitest'",
    "primary_only_direct_commands='git'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'git'), '#!/bin/sh\nprintf "local-git:%s\\n" "$*"\n');
  // This fixture observes Git placement; dedicated admission tests exercise
  // the systemd boundary without borrowing a live user scope.
  await executable(join(binDir, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(binDir, 'mutagen'), `#!/bin/sh\nprintf remote > "${remoteMarker}"\nprintf 'happier-linux|Scanning|7||false|0\\n'\n`);
  await executable(join(binDir, 'ssh'), `#!/bin/sh\nprintf remote > "${remoteMarker}"\ncase "$*" in *getconf*) printf '8 1 0.5 9999999 10\\n' ;; esac\n`);

  const result = spawnSync('/bin/sh', [launcher, '--', 'git', 'status'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'local-git:status\n');
  await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });
});

test('native launcher keeps bundled-plugin publication on the authoritative checkout', async (t) => {
  const root = await physicalLauncherRoot(t, 'happier-preferred-launcher-plugin-writer-authority-');
  const checkout = join(root, 'native-owner');
  const pluginUi = join(checkout, 'packages/plugin-ui');
  // Keep the real script graph while the independent fixture owns its tools
  // and dependency-free prerequisites rather than preparing the runner's tree.
  const { name, scripts } = JSON.parse(await readFile(join(repoRoot, 'packages/plugin-ui/package.json'), 'utf8'));
  await mkdir(pluginUi, { recursive: true });
  await writeFile(join(pluginUi, 'package.json'), JSON.stringify({ name, private: true, scripts }));
  const { launcher: authorityLauncher } = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
  const remoteMarker = join(root, 'remote-called');
  await mkdir(binDir, { recursive: true });
  await mkdir(stackDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(projectionPath, [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${checkout}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "dependency_direct_commands='node npm npx pnpm tsc vitest yarn'",
    "dependency_corepack_subcommands='npm pnpm yarn'",
    "validation_direct_commands='tsc vitest'",
    "validation_script_families='build check lint test typecheck vitest'",
    "primary_only_direct_commands='git'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), `#!/bin/sh\ncase "$1" in */native_execution_projection.mjs) exit 97 ;; */remote_commands.mjs) exec '${process.execPath}' "$@" ;; esac\nprintf "local-writer:%s\\n" "$*"\n`);
  await executable(join(binDir, 'pnpm'), '#!/bin/sh\nprintf "local-script:%s\\n" "$*"\n');
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n');
  await executable(join(binDir, 'awk'), '#!/bin/sh\ncase "$*" in\n  */proc/meminfo*) printf "73400320 73400320\\n" ;;\n  */proc/pressure/memory*) printf "0\\n" ;;\n  *) exec /usr/bin/awk "$@" ;;\nesac\n');
  await executable(join(binDir, 'mutagen'), `#!/bin/sh\nprintf remote > "${remoteMarker}"\nprintf 'happier-linux|Scanning|7||false|0\\n'\n`);
  await executable(join(binDir, 'ssh'), `#!/bin/sh\nprintf remote > "${remoteMarker}"\ncase "$*" in *getconf*) printf '8 1 0.5 9999999 10\\n' ;; esac\n`);
  const generatorArguments = [
    'node',
    '--experimental-strip-types',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts',
    '--mode',
    'write',
  ];
  const invocation = {
    cwd: checkout,
    env: {
      ...buildNativeAdmissionFixtureEnv(executionNeutralEnv),
      HOME: root,
      HAPPIER_STACK_HOME_DIR: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  };

  const result = spawnSync('/bin/sh', [authorityLauncher, '--', ...generatorArguments], invocation);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-writer:--experimental-strip-types .* --mode write/u);
  await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });

  const canonicalDefaultWriter = spawnSync('/bin/sh', [
    authorityLauncher,
    '--',
    'node',
    '--experimental-strip-types',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts',
  ], invocation);
  assert.equal(canonicalDefaultWriter.status, 0, canonicalDefaultWriter.stderr);
  assert.match(
    canonicalDefaultWriter.stdout,
    /local-writer:--experimental-strip-types apps\/cli\/scripts\/build-owned\/generateBundledPluginEntries\.ts/u,
  );
  await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });

  for (const args of [
    ['node', '--max-old-space-size=6144', 'scripts/api-governance/cli.mjs', '--profile', 'plugin-ui', '--write'],
    ['node', 'apps/website/scripts/i18n-extract.mjs'],
    ['pnpm', '--dir', 'packages/plugin-ui', 'run', 'api-governance'],
  ]) {
    const writer = spawnSync('/bin/sh', [authorityLauncher, '--', ...args], invocation);
    assert.equal(writer.status, 0, writer.stderr);
    assert.match(writer.stdout, /local-(?:writer|script):/u);
    await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });
  }

  const explicitRemote = spawnSync('/bin/sh', [authorityLauncher, '--allow-target', '--target=linux', '--', ...generatorArguments], invocation);
  assert.equal(explicitRemote.status, 1);
  assert.match(explicitRemote.stderr, /bundled-plugin projection writer must execute on the authoritative primary checkout/u);
  await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });
});

test('native launcher uses Node once to publish a stale validated projection, then executes natively', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-target-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-test`);
  await mkdir(binDir, { recursive: true });
  await mkdir(stackDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n', 'utf8');
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);

  const result = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/true'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(
    await readFile(join(stackDir, 'dev-target-exec-v1.sh'), 'utf8'),
    /^command_mode='local'$/m,
  );
});

test('native launcher discovers the matching repository projection when its directory name is not the stack token', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-renamed-workspace-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, 'repo-stack-unrelated-token');
  const configPath = join(stackDir, 'dev-targets.json');
  await mkdir(binDir, { recursive: true });
  await mkdir(stackDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='local'",
    "fallback_mode='error'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  // An older implicit projection may omit source provenance and remain warm.
  const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
  await writeFile(projectionPath, (await readFile(projectionPath, 'utf8')).replace(/^projection_config_path=.*\n/m, ''));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "happier-linux|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in',
    '  *getconf*) case "$*" in *ControlPath=none*) printf "8 1 0.5 22000000 10\\n" ;; *) exit 255 ;; esac ;;',
    '  *command\\ -v*) case "$*" in *ControlPath=none*) exit 0 ;; *) exit 255 ;; esac ;;',
    '  *) printf "remote:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const invocation = {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  };
  const localResult = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/printf', 'preserved-command\n'], invocation);
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', 'probe-command'], invocation);

  assert.equal(localResult.status, 0, localResult.stderr);
  assert.equal(localResult.stdout, 'preserved-command\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /remote:/);
});

test('native launcher refreshes an explicit stale projection instead of silently falling back locally', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-explicit-stale-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
  await mkdir(binDir, { recursive: true });
  await mkdir(stackDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(projectionPath, [
    "HSTACK_EXEC_PROJECTION_VERSION='1'",
    `projection_repo_root='${repoRoot}'`,
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);

  const result = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/true'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(await readFile(projectionPath, 'utf8'), /^HSTACK_EXEC_PROJECTION_VERSION='3'$/m);
});

for (const dispatcher of ['native', 'javascript']) {
  test(`explicit execution config ${dispatcher}: selection is authoritative and invalid overrides never discover defaults`, async t => {
    const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000, fallback: 'local' });
    const controller = await installNativeAdmissionControllerFixture(t, fixture.root, { env: fixture.invocation.env });
    const launcher = controller.launcher;
    fixture.invocation.env = controller.env;
    const directory = join(fixture.root, 'explicit policy');
    await mkdir(directory);
    const path = join(directory, 'dev-targets.json');
    const config = { ...fixture.config, targets: fixture.config.targets.filter(target => target.name === 'roomy'),
      commandExecution: { mode: 'auto', targets: ['roomy'], includeLocal: false, fallback: 'error' } };
    await writeFile(path, JSON.stringify(config));
    await writeNativeProjectionFixture(join(directory, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(config, { repoRoot }));
    // Keep real configuration/manifest owners; only PM/SSH/OS boundaries are fixtures.
    await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
    await executable(join(fixture.binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
    const invoke = (configPath, args = ['probe-command'], environment = {}) => {
      const invocation = { ...fixture.invocation, env: { ...fixture.invocation.env, ...environment, HAPPIER_EXEC_CONFIG_PATH: configPath } };
      return dispatcher === 'native'
        ? spawnSync('/bin/sh', [launcher, '--', ...args], invocation)
        : spawnSync(process.execPath, [join(import.meta.dirname, 'dev_targets.mjs'), 'exec', 'auto', '--', ...args], invocation);
    };
    await t.test('absolute override selects its remote-only pool instead of the discovered pool', async () => {
      const result = invoke(path);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n');
    });
    await t.test('absolute policy does not depend on default discovery having a home directory', async () => {
      const result = invoke(`${directory}/./dev-targets.json`, ['probe-command'], { HOME: '', HAPPIER_STACK_STORAGE_DIR: '' });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote:roomy\n');
    });
    await t.test('two valid colocated overrides retain their own target and local fallback policy', async () => {
      const neighborPath = join(directory, 'neighbor.json');
      const neighbor = { version: 3, targets: [],
        commandExecution: { mode: 'auto', includeLocal: true, fallback: 'local' } };
      await writeFile(neighborPath, JSON.stringify(neighbor));
      await writeNativeProjectionFixture(join(directory, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(neighbor,
        { repoRoot, configPath: neighborPath }));
      const intendedLocal = invoke(neighborPath);
      assert.equal(intendedLocal.status, 0, intendedLocal.stderr);
      assert.equal(intendedLocal.stdout, 'wrong-local\n', 'the neighbor intentionally permits controller fallback');
      await utimes(path, new Date(0), new Date(0));
      const selected = invoke(path);
      assert.equal(selected.status, 0, selected.stderr);
      assert.equal(selected.stdout, 'remote:roomy\n', 'the named remote-only file must not borrow the neighbor projection');
    });
    await t.test('a valid explicit local fallback remains an intentional policy', async () => {
      const fallbackDir = join(fixture.root, 'intentional fallback');
      await mkdir(fallbackDir);
      const fallbackPath = join(fallbackDir, 'dev-targets.json');
      const localConfig = { version: 3, targets: [], commandExecution: { mode: 'auto', fallback: 'local' } };
      await writeFile(fallbackPath, JSON.stringify(localConfig));
      await writeNativeProjectionFixture(join(fallbackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(localConfig, { repoRoot }));
      const result = invoke(fallbackPath);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'wrong-local\n');
    });
    const invalidJson = join(directory, 'invalid.json');
    const invalidSchema = join(directory, 'invalid-schema.json');
    await writeFile(invalidJson, '{ invalid JSON');
    await writeFile(invalidSchema, JSON.stringify({ version: 3, targets: 'invalid' }));
    // Explicit input cannot borrow a newer valid projection from this directory.
    for (const invalid of [invalidJson, invalidSchema]) await utimes(invalid, new Date(0), new Date(0));
    for (const [name, configPath, args] of [
      ['relative path before a package-manager cwd change', relative(repoRoot, path), ['corepack', 'yarn', '--cwd', 'apps/ui', '-s', 'typecheck']],
      ['missing file', join(directory, 'missing.json')],
      ['directory instead of a file', directory],
      ['invalid JSON', invalidJson],
      ['invalid schema', invalidSchema],
    ]) await t.test(name, async () => {
      await rm(fixture.invocation.env.DISPATCHES, { force: true });
      const result = invoke(configPath, args);
      assert.notEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.equal(result.stdout, '', 'no local or remote payload may start');
      await assert.rejects(readFile(fixture.invocation.env.DISPATCHES), { code: 'ENOENT' });
    });
    if (dispatcher === 'native') await t.test('an unloadable explicit projection cannot become local fallback', async () => {
      await writeFile(join(directory, 'dev-target-exec-v1.sh'), 'return 7\n');
      const result = invoke(path);
      assert.notEqual(result.status, 0, result.stderr);
      assert.equal(result.stdout, '');
    });
  });
}

test('native launcher preserves the canonical repository cwd boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-cwd-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  await mkdir(binDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await executable(join(binDir, 'node'), '#!/bin/sh\nprintf "node:%s\\n" "$*"\n');

  const result = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/true'], {
    cwd: root,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /working directory must stay inside the repository/i);
  assert.equal(result.stdout, '');
});

test('native launcher requires an explicit repo from a different Git checkout', { skip: process.platform === 'win32' }, async t => {
  const root = await physicalLauncherRoot(t, 'hstack-caller-checkout-');
  const { launcher: primaryLauncher } = await installNativeAdmissionFixture({ root });
  const primary = join(root, 'native-owner');
  const sibling = join(root, 'basis');
  const outside = join(root, 'outside');
  const primaryAlias = join(root, 'primary-alias');
  const siblingAlias = join(root, 'basis-alias');
  const env = { ...executionNeutralEnv, CI: '1', HOME: root, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks') };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: primary, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'basis');
  git('worktree', 'add', '--detach', sibling, 'HEAD');
  await Promise.all([
    mkdir(join(sibling, 'nested')),
    mkdir(outside),
    symlink(primary, primaryAlias),
    symlink(sibling, siblingAlias),
  ]);
  for (const dir of [primary, join(primary, 'apps', 'stack'), join(sibling, 'nested')]) {
    await writeFile(join(dir, 'checkout-marker'), `${dir}\n`);
  }
  const run = (cwd, ...args) => spawnSync('/bin/sh', [primaryLauncher, ...args, '--', 'cat', 'checkout-marker'], {
    cwd, env, encoding: 'utf8',
  });

  for (const [cwd, args] of [[join(siblingAlias, 'nested'), ['--cwd=apps/stack']], [sibling, []]]) {
    const result = run(cwd, ...args);
    assert.notEqual(result.status, 0, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /--repo/);
    assert.ok(result.stderr.includes(sibling), result.stderr);
  }

  for (const [cwd, args, expected] of [
    [primary, [], primary],
    [join(primaryAlias, 'apps', 'stack'), [], join(primary, 'apps', 'stack')],
    [outside, ['--cwd=apps/stack'], join(primary, 'apps', 'stack')],
    [join(sibling, 'nested'), [`--repo=${siblingAlias}`], join(sibling, 'nested')],
    [sibling, ['--repo', primary, '--cwd=.'], primary],
  ]) {
    const result = run(cwd, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});

test('a linked worktree launcher hands its own --repo dispatch to the primary checkout executor', { skip: process.platform === 'win32' }, async t => {
  const root = await physicalLauncherRoot(t, 'hstack-worktree-launcher-');
  const primary = join(root, 'primary');
  const worktree = join(root, 'basis');
  await mkdir(join(primary, '.git', 'worktrees', 'basis'), { recursive: true });
  await mkdir(join(primary, 'apps', 'stack', 'bin'), { recursive: true });
  await mkdir(join(worktree, 'apps', 'stack', 'bin'), { recursive: true });
  await mkdir(join(worktree, 'apps', 'ui'), { recursive: true });
  // Git's linked-worktree pointer is the only identity the launcher reads.
  await writeFile(join(worktree, '.git'), `gitdir: ${join(primary, '.git', 'worktrees', 'basis')}\n`);
  await writeFile(join(worktree, 'apps', 'stack', 'bin', 'hstack-exec'), await readFile(launcher, 'utf8'));
  await executable(join(primary, 'apps', 'stack', 'bin', 'hstack-exec'),
    '#!/bin/sh\nprintf "primary cwd=%s args=%s\\n" "$(pwd -P)" "$*"\n');
  const result = spawnSync('/bin/sh', [join(worktree, 'apps', 'stack', 'bin', 'hstack-exec'), `--repo=${worktree}`,
    '--', 'pnpm', '--dir', 'apps/ui', 'exec', 'vitest', 'run', 'a.test.ts'], {
    cwd: join(worktree, 'apps', 'ui'), env: executionNeutralEnv, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout,
    `primary cwd=${join(worktree, 'apps', 'ui')} args=--repo=${worktree} -- pnpm --dir apps/ui exec vitest run a.test.ts\n`);
});

test('remote heavyweight admission starts from the configured repository when SSH login cwd is external', async (t) => {
  const root = await physicalLauncherRoot(t, 'happier-preferred-launcher-remote-cwd-');
  const { launcher } = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  const repoRoot = join(root, 'native-owner');
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const machineHome = join(root, 'machine-home');
  const configPath = join(stackDir, 'dev-targets.json');
  const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(projectionPath, [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='darwin'",
    "target_1_ssh='darwin-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${machineHome}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  // Never report a successful projection refresh without writing one. The launcher would re-exec forever.
  await executable(join(binDir, 'node'), '#!/bin/sh\ncase "$1" in *native_execution_projection.mjs) exit 97 ;; esac\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nif [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi\nexit 0\n');
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n');
  await executable(join(binDir, 'tsc'), '#!/bin/sh\nprintf "remote-tsc\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "4 0.1 0.9 22000000 20 0 48000000 72000000 0 0 0 0 0 0 0 darwin\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *)',
    '    remote_command=',
    '    for ssh_argument in "$@"; do remote_command=$ssh_argument; done',
    '    cd -- "$REMOTE_LOGIN_CWD"',
    '    /bin/sh -c "$remote_command"',
    '    ;;',
    'esac',
    '',
  ].join('\n'), { rawTransport: true });

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=darwin', '--', 'tsc', '--version'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      REMOTE_LOGIN_CWD: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(payloadOutput(result.stdout), 'remote-tsc\n');
});

test('native payloads stay independent of a configured master across sequential and concurrent commands', async (t) => {
  if (process.platform === 'win32') {
    t.skip('native launcher requires a POSIX controller');
    return;
  }
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-shared-ssh-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const masterStarts = join(root, 'master-starts');
  const releaseHeldCommand = join(root, 'release-held-command');
  const explicitMasterStarts = join(root, 'explicit-master-starts');
  const releaseReservation = join(root, 'release-reservation');
  const configuredControlPath = join(root, 'runtime', 'configured-master');
  const provenancePath = join(stackDir, 'dev-target-command-load-native', 'provenance.jsonl');
  const historicalProvenance = JSON.stringify({ phase: 'completed', executionId: 'historical', target: 'x'.repeat(1024 * 1024) });
  const runtimeDir = join(root, 'runtime');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  // A warm master belongs to other sessions. Native payloads must not join it.
  await writeFile(configuredControlPath, '');
  await mkdir(`${configuredControlPath}.fixture-master`);
  await writeFile(masterStarts, 'start\n');
  const sshConfig = join(root, 'ssh.config');
  await writeFile(sshConfig, `Host linux-host\n  ControlMaster auto\n  ControlPath ${configuredControlPath}\n`);
  await mkdir(join(stackDir, 'dev-target-command-load-native'));
  await writeFile(provenancePath, `${historicalProvenance}\n`);
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='300'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    `target_1_ssh_config='${sshConfig}'`,
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${join(root, 'machine-home')}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  if (process.platform === 'linux') {
    // Pause only the genuine OS lock boundary after its file is opened. A
    // concurrent selector must not reap a reservation still being published.
    await executable(join(binDir, 'flock'), `#!/bin/sh
if [ "$#:$1" = 1:7 ]; then printf 'fixture-placement-wait\\n' >&2; fi
if [ "$#:$1:$2" = 2:-n:8 ]; then
  printf 'fixture-reservation-open:%s\\n' "$(readlink /proc/$$/fd/8)" >&2
  if [ "\${GATE_RESERVATION-}" = 1 ]; then
    while [ ! -e "$RELEASE_RESERVATION" ]; do sleep 0.02; done
  fi
fi
exec /usr/bin/flock "$@"
`);
  }
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    '  list) printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3" ;;',
    '  flush) exit 0 ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'probe-command'), [
    '#!/bin/sh',
    'if [ "$1" = hold ]; then',
    '  printf "held-started\\n"',
    '  while [ ! -e "$RELEASE_HELD_COMMAND" ]; do sleep 0.02; done',
    'fi',
    'printf "remote:%s\\n" "$1"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'control_path=',
    'previous=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -S ]; then control_path=$argument; fi',
    '  previous=$argument',
    'done',
    'case " $* " in',
    '  *" -G "*) printf "controlpath %s\\n" "$CONFIGURED_CONTROL_PATH" ;;',
    '  *getconf*) printf "8 0.5 0.8 22000000 20 0 18000000 25000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) [ -S "$control_path" ] || [ -f "$control_path" ] ;;',
    '  *-MNf*)',
    '    printf "unexpected-create\\n" >> "$EXPLICIT_MASTER_STARTS"; exit 91 ;;',
    '  *)',
    // The SSH process boundary models configured ControlMaster auto: one
    // socket wins and competing first connections still execute their command.
    '    case " $* " in *" ControlMaster=no "*) ;; *)',
    '      if mkdir "$CONFIGURED_CONTROL_PATH.fixture-master" 2>/dev/null; then',
    '        : > "$CONFIGURED_CONTROL_PATH"; printf "start\\n" >> "$MASTER_STARTS"',
    '      fi ;;',
    '    esac',
    '    remote_command=',
    '    for ssh_argument in "$@"; do remote_command=$ssh_argument; done',
    '    case "$remote_command" in *HAPPIER_REMOTE_EXEC_LIFELINE=1*)',
    '      case " $* " in *" ControlPath=none "*) ;; *) printf "payload joined shared master\\n" >&2; exit 255 ;; esac ;;',
    '    esac',
    '    /bin/sh -c "$remote_command"',
    '    ;;',
    'esac',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    HAPPIER_EXEC_CONFIG_PATH: configPath,
    HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
    XDG_RUNTIME_DIR: runtimeDir,
    MASTER_STARTS: masterStarts,
    EXPLICIT_MASTER_STARTS: explicitMasterStarts,
    RELEASE_HELD_COMMAND: releaseHeldCommand,
    RELEASE_RESERVATION: releaseReservation,
    CONFIGURED_CONTROL_PATH: configuredControlPath,
  };

  const startupCompletions = [];
  try {
    // Independent payload connections retain admission publication ordering.
    const startFollower = (index, gateReservation = false) => {
      const child = spawn('/bin/sh', [launcher, '--', 'probe-command', `startup-${index}`], {
        cwd: repoRoot, env: { ...env, GATE_RESERVATION: gateReservation ? '1' : '' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      t.after(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM'); });
      let out = '', err = '';
      let opened;
      const reservationOpened = new Promise(resolve => { opened = resolve; });
      let waiting;
      const placementWaiting = new Promise(resolve => { waiting = resolve; });
      child.stdout.on('data', value => { out += value; });
      child.stderr.on('data', value => {
        err += value;
        const marker = err.match(/^fixture-reservation-open:(.+)\n/m);
        if (marker) opened(marker[1]);
        if (err.includes('fixture-placement-wait\n')) waiting();
      });
      const completion = new Promise(resolve => child.once('close', code => resolve({ code, out, err })));
      startupCompletions.push(completion);
      return { child, completion, reservationOpened, placementWaiting };
    };
    const followers = [];
    if (process.platform === 'linux') {
      const gated = startFollower(0, true);
      followers.push(gated);
      const openedPath = await Promise.race([gated.reservationOpened, gated.completion.then(result => assert.fail(JSON.stringify(result)))]);
      await access(openedPath);
      const scanning = startFollower(1);
      followers.push(scanning);
      await Promise.race([scanning.placementWaiting, scanning.completion.then(result => assert.fail(JSON.stringify(result)))]);
      // Placement now serializes publication. Observe the contender before
      // releasing the publisher, rather than waiting for an impossible scan.
      await access(openedPath);
      await writeFile(releaseReservation, '');
    }
    while (followers.length < 5) followers.push(startFollower(followers.length));
    for (const { completion } of followers) {
      const result = await completion;
      assert.equal(result.code, 0, result.err);
      assert.match(result.out, /^remote:startup-/);
    }
  } finally {
    await writeFile(releaseReservation, '', 'utf8');
    await Promise.all(startupCompletions);
  }
  await assert.rejects(readFile(explicitMasterStarts), { code: 'ENOENT' });
  assert.ok((await readFile(provenancePath, 'utf8')).split('\n')[0] === historicalProvenance, 'existing provenance remains in the active log');

  for (const value of ['one', 'two']) {
    const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', value], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `remote:${value}\n`);
  }

  assert.equal((await readFile(masterStarts, 'utf8')).trim().split('\n').length, 1);
  assert.equal(await readFile(configuredControlPath, 'utf8'), '', 'native payloads leave the configured master untouched');

  const held = spawn('/bin/sh', [launcher, '--', 'probe-command', 'hold'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const heldOutput = { stdout: '', stderr: '' };
  const heldStarted = new Promise((resolve) => {
    held.stdout.on('data', (chunk) => {
      heldOutput.stdout += chunk;
      if (heldOutput.stdout.startsWith('held-started\n')) resolve();
    });
  });
  const heldCompleted = new Promise((resolve, reject) => {
    held.once('error', reject);
    held.once('close', resolve);
  });
  held.stderr.on('data', (chunk) => { heldOutput.stderr += chunk; });
  let heldExit;
  try {
    await Promise.race([
      heldStarted,
      heldCompleted.then((code) => assert.fail(`held payload exited before readiness (exit=${code})`)),
    ]);
    const concurrent = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'concurrent'], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    assert.equal(concurrent.status, 0, concurrent.stderr);
    assert.equal(concurrent.stdout, 'remote:concurrent\n');
    assert.equal((await readFile(masterStarts, 'utf8')).trim().split('\n').length, 1);
  } finally {
    await writeFile(releaseHeldCommand, '', 'utf8');
    heldExit = await heldCompleted;
  }
  assert.equal(heldExit, 0, heldOutput.stderr);
  assert.equal(heldOutput.stdout, 'held-started\nremote:hold\n');
});

test('native payload requires no SSH control directory when XDG_RUNTIME_DIR is read-only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-readonly-runtime-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const runtimeDir = join(root, 'runtime');
  const masterPath = join(root, 'master-path');
  t.after(async () => {
    await chmod(runtimeDir, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='300'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${join(root, 'machine-home')}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'if [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi',
    'exit 0',
    '',
  ].join('\n'));
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "remote:%s\\n" "$1"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'control_path=',
    'previous=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -S ]; then control_path=$argument; fi',
    '  previous=$argument',
    'done',
    'case "$*" in',
    '  *getconf*) printf "8 0.5 0.8 22000000 20 0 18000000 25000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) [ -f "$control_path" ] ;;',
    '  *-MNf*) mkdir -p "${control_path%/*}"; : > "$control_path"; printf "%s\\n" "$control_path" > "$MASTER_PATH" ;;',
    '  *) remote_command=; for ssh_argument in "$@"; do remote_command=$ssh_argument; done; /bin/sh -c "$remote_command" ;;',
    'esac',
    '',
  ].join('\n'));
  await chmod(runtimeDir, 0o555);

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
      XDG_RUNTIME_DIR: runtimeDir,
      MASTER_PATH: masterPath,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote:ok\n');
  await assert.rejects(access(join(root, `happier-ssh-${process.getuid()}`)), { code: 'ENOENT' });
  await assert.rejects(readFile(masterPath), { code: 'ENOENT' });
});

for (const tty of [false, true]) test(`native ${tty ? '--tty ' : ''}payload delivers a remote script whose shell quoting exceeds the per-argument exec limit`, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-large-script-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const sshArgumentSizes = join(root, 'ssh-argument-sizes');
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='300'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${join(root, 'machine-home')}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'if [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi',
    'exit 0',
    '',
  ].join('\n'));
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "remote:%s:%s\\n" "$#" "$(printf "%s" "$*" | wc -c | tr -d " ")"\n');
  // SSH is the OS boundary. The kernel, not this fake, enforces the per-argument
  // exec limit (Linux MAX_ARG_STRLEN, 128 KiB) when the launcher executes it.
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 0.5 0.8 22000000 20 0 18000000 25000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) exit 1 ;;',
    '  *-MNf*) exit 1 ;;',
    '  *) remote_command=; for ssh_argument in "$@"; do remote_command=$ssh_argument; done',
    '     printf "%s\\n" "${#remote_command}" >> "$SSH_ARGUMENT_SIZES"',
    '     /bin/sh -c "$remote_command" ;;',
    'esac',
    '',
  ].join('\n'), { rawTransport: true });

  // Each quoting level rewrites every single quote as five bytes, so a script
  // well below the limit exceeds it once nested inside one SSH argument.
  const words = Array.from({ length: 400 }, (_, index) => `file-'${index}'-${"'".repeat(40)}.test.ts`);
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', ...(tty ? ['--tty'] : []), '--', 'probe-command', ...words], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
      SSH_ARGUMENT_SIZES: sshArgumentSizes,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `remote:${words.length}:${words.join(' ').length}\n`);
  const dispatchedSizes = (await readFile(sshArgumentSizes, 'utf8')).trim().split('\n').map(Number);
  assert.ok(Math.max(...dispatchedSizes) < 4096, `SSH command arguments stay small: ${dispatchedSizes.join(', ')}`);
});

test('native launcher admits another remote heavyweight command while the worker has healthy pressure', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-pretransport-admission-'));
  const { launcher: workerLauncher } = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  const workerRepoRoot = resolve(workerLauncher, '../../../..');
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const configPath = join(stackDir, 'dev-targets.json');
  const masterStarted = join(root, 'master-started');
  const runtimeDir = join(root, 'runtime');
  const owners = [
    spawn('/bin/sleep', ['300'], { stdio: 'ignore' }),
    spawn('/bin/sleep', ['300'], { stdio: 'ignore' }),
  ];
  t.after(async () => {
    for (const owner of owners) {
      if (owner.exitCode == null) owner.kill('SIGTERM');
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='300'",
    "unavailable_ttl_seconds='120'",
    "dependency_direct_commands='node npm npx pnpm tsc vitest yarn'",
    "validation_direct_commands='tsc vitest'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${workerRepoRoot}'`,
    `target_1_cli_home='${join(root, 'machine-home')}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  const now = Math.floor(Date.now() / 1_000);
  await writeFile(join(cacheDir, 'linux.cache'), `${now} 1 0.062500 8\n`, 'utf8');
  await writeFile(
    join(cacheDir, 'linux.telemetry'),
    '8 0.5 0.8 22000000 20 0 18000000 26000000 0 0 0 0 0 0 0 linux\n',
    'utf8',
  );
  for (const owner of owners) {
    await writeFile(join(cacheDir, `linux.active.${owner.pid}`), `${owner.pid}\nvalidation\nexisting\n`, 'utf8');
  }
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 0\n');
  await executable(join(binDir, 'flock'), [
    '#!/bin/sh',
    '# Reservation fixtures model locks held by another dispatcher.',
    '[ "${1-}" = -n ] && [ "${3-}" = -c ] && exit 1',
    'exec /usr/bin/flock "$@"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    '  list) printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3" ;;',
    '  flush) exit 0 ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'vitest'), [
    '#!/bin/sh',
    'if [ "${REMOTE_MARKER-}" = 1 ]; then printf "remote\\n"; else printf "local\\n"; fi',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'control_path=',
    'previous=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -S ]; then control_path=$argument; fi',
    '  previous=$argument',
    'done',
    'case "$*" in',
    '  *getconf*) printf "8 0.5 0.8 22000000 20 0 18000000 26000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) [ -f "$control_path" ] ;;',
    '  *-MNf*) mkdir -p "${control_path%/*}"; : > "$control_path"; : > "$MASTER_STARTED" ;;',
    '  *) : > "$MASTER_STARTED"; remote_command=; for ssh_argument in "$@"; do remote_command=$ssh_argument; done; REMOTE_MARKER=1 /bin/sh -c "$remote_command" ;;',
    'esac',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    HAPPIER_EXEC_CONFIG_PATH: configPath,
    HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
    XDG_RUNTIME_DIR: runtimeDir,
    MASTER_STARTED: masterStarted,
  };
  const child = spawn('/bin/sh', [launcher, '--', 'vitest', '--version'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  try {
    const exitCode = child.exitCode ?? await new Promise((resolveExit) => child.once('exit', resolveExit));
    assert.equal(exitCode, 0, output.stderr);
    assert.equal(payloadOutput(output.stdout), 'remote\n');
    await readFile(masterStarted);
  } finally {
    if (child.exitCode == null) child.kill('SIGTERM');
  }
});

test('native launcher ignores an inherited local preference and dispatches to the least-loaded host without Node', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-native-target-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(join(stackDir, 'dev-target-command-load-native', 'mac2.cache.lock'), { recursive: true });
  await utimes(
    join(stackDir, 'dev-target-command-load-native', 'mac2.cache.lock'),
    new Date(0),
    new Date(0),
  );
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Scanning|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) case "$*" in *mac2-host*) printf "8 1 0.5\\n" ;; *) printf "8 4 0.5\\n" ;; esac ;;',
    '  *) printf "remote:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_PREFERRED_EXECUTION: 'local',
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac2/);
  assert.doesNotMatch(result.stderr, /cannot open .*provenance\.jsonl/);
  assert.match(result.stdout, /remote:.*mac2-host.*probe-command.*ok/);
});

test('native launcher seals the previous day audit log before its first row of a new UTC day', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-provenance-seal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  const yesterday = JSON.stringify({ schemaVersion: 1, phase: 'admitted', executionId: 'yesterday', timestamp: Date.now() - 86_400_000 });
  await writeFile(join(cacheDir, 'provenance.jsonl'), `${yesterday}\n`);
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Scanning|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5\\n" ;;',
    '  *) printf "remote:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /\[execution-provenance\] sealed provenance\.\d{13}\.\d+\.jsonl/);
  const sealed = (await readdir(cacheDir)).filter(name => /^provenance\.\d{13}\.\d+\.jsonl$/.test(name));
  assert.equal(sealed.length, 1);
  assert.equal(await readFile(join(cacheDir, sealed[0]), 'utf8'), `${yesterday}\n`);
  const active = (await readFile(join(cacheDir, 'provenance.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(active[0].phase, 'admitted');
  assert.ok(active.every(row => row.executionId !== 'yesterday'));
});

test('native launcher automatic placement remains compatible with GNU awk local scoring', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-gawk-score-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const controller = await installNativeAdmissionControllerFixture(t, root, { env: executionNeutralEnv });
  const launcher = controller.launcher;
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const reservedLoadMarker = join(root, 'reserved-load-variable');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='1'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'sysctl'), '#!/bin/sh\nprintf "{ 100.0 100.0 100.0 }\\n"\n');
  await executable(join(binDir, 'memory_pressure'), '#!/bin/sh\nprintf "System-wide memory free percentage: 50%%\\n"\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    `for argument in "$@"; do case "$argument" in load=*) printf called > ${JSON.stringify(reservedLoadMarker)} ;; esac; done`,
    'exec /usr/bin/awk "$@"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 10 1 16000000 24000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *) printf "remote:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command'], {
    cwd: repoRoot,
    env: {
      ...controller.env,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      DBUS_SESSION_BUS_ADDRESS: '',
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /remote:/);
  assert.doesNotMatch(result.stdout, /wrong-local/);
  await assert.rejects(readFile(reservedLoadMarker), { code: 'ENOENT' });
});

test('AUTO keeps heavyweight compilation and validation on workers even when the controller is idle', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-local-placement-floor-' });
  const { launcher: native } = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  const checkout = join(root, 'native-owner');
  const bin = join(root, 'bin'), stack = join(root, 'stack');
  await mkdir(bin); await mkdir(stack);
  const config = join(stack, 'dev-targets.json');
  await writeFile(config, '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stack, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection({
    version: 3, targets: [{ name: 'worker', platform: 'posix', ssh: 'worker-host', repoDir: '/worker/repo', cliHomeDir: '/worker/home' }],
    commandExecution: { mode: 'auto', targets: ['worker'], includeLocal: true, fallback: 'error' },
  }, { repoRoot: checkout, stackBaseDir: stack }));
  // Replace only OS telemetry and SSH. A CPU-idle controller has more memory
  // than the worker, so load scoring alone incorrectly chooses the controller.
  await executable(join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
  await executable(join(bin, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(bin, 'sysctl'), '#!/bin/sh\nprintf "{ 0.0 0.0 0.0 }\\n"\n');
  await executable(join(bin, 'memory_pressure'), '#!/bin/sh\nprintf "System-wide memory free percentage: 83%%\\n"\n');
  await executable(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(bin, 'awk'), '#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "41943040 50331648\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n');
  await executable(join(bin, 'mutagen'), '#!/bin/sh\n[ "$2" != list ] || printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(bin, 'probe-command'), '#!/bin/sh\nprintf "local\\n"\n');
  await executable(join(bin, 'ssh'), '#!/bin/sh\ncase "$*" in *getconf*) printf "8 16 0.9 22000000 10 0 25165824 28311552 0 0 0 0 0 0 0 linux 25165824\\n" ;; *command\\ -v*) exit 0 ;; *) printf "remote\\n" ;; esac\n');
  const invocation = {
    cwd: checkout, encoding: 'utf8', timeout: 15000,
    env: { ...executionNeutralEnv, CI: '', HOME: root, HAPPIER_EXEC_CONFIG_PATH: config,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'), PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root,
      HAPPIER_HSTACK_DISPATCH_CONTROL: '1',
      NODE_OPTIONS: `${executionNeutralEnv.NODE_OPTIONS ?? ''} --conditions=happier-source --import=${join(repoRoot, 'node_modules/tsx/dist/loader.mjs')}`.trim() },
  };
  for (const admissionClass of ['compilation-ui', 'validation']) {
    await t.test(admissionClass, () => {
      const result = spawnSync('/bin/sh', [native, '--', './apps/stack/bin/hstack-exec', '--heavyweight-admission', `--class=${admissionClass}`, '--machine=worker', '--', 'probe-command'], invocation);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'remote\n', 'AUTO must preserve the controller for interactive work even when it wins load scoring');
    });
  }
  const light = spawnSync('/bin/sh', [native, '--', 'probe-command'], invocation);
  assert.equal(light.status, 0, light.stderr);
  assert.equal(light.stdout, 'local\n', 'includeLocal still applies to lightweight commands');
});

test('native launcher ranks live local admission waiters against idle remote capacity', { skip: process.platform !== 'linux' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-placement-queue-' });
  const authority = await installNativeAdmissionFixture({ root });
  const native = authority.launcher;
  const checkout = join(root, 'native-owner');
  const bin = join(root, 'bin');
  const stack = join(root, 'stack');
  const config = join(stack, 'dev-targets.json');
  await mkdir(bin);
  await mkdir(stack);
  await writeFile(config, '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stack, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection({
    version: 3,
    targets: [{ name: 'worker', platform: 'posix', ssh: 'worker-host', repoDir: '/worker/repo', cliHomeDir: '/worker/home' }],
    commandExecution: { mode: 'auto', targets: ['worker'], includeLocal: true, fallback: 'error' },
  }, { repoRoot: checkout, stackBaseDir: stack }));
  await executable(join(bin, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(bin, 'getconf'), '#!/bin/sh\nprintf "1\\n"\n');
  await executable(join(bin, 'sysctl'), '#!/bin/sh\nprintf "{ 0.0 0.0 0.0 }\\n"\n');
  await executable(join(bin, 'memory_pressure'), '#!/bin/sh\nprintf "System-wide memory free percentage: 90%%\\n"\n');
  await executable(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(bin, 'mutagen'), '#!/bin/sh\n[ "$2" != list ] || printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(bin, 'probe-command'), '#!/bin/sh\nprintf "local\\n"\n');
  await executable(join(bin, 'ssh'), '#!/bin/sh\ncase "$*" in *getconf*) printf "1 0.25 0.9 22000000 10 0 16000000 24000000 0 0 0 0 0 0 0 linux\\n" ;; *command\\ -v*) exit 0 ;; *) printf "remote\\n" ;; esac\n');
  const invocation = { cwd: checkout, encoding: 'utf8', env: { ...executionNeutralEnv, HOME: root,
    HAPPIER_EXEC_CONFIG_PATH: config, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
    PATH: bin + ':/usr/bin:/bin', TMPDIR: root } };
  const invoke = () => spawnSync('/bin/sh', [native, '--', 'probe-command'], invocation);
  const empty = invoke();
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, 'local\n');
  await holdNativeAdmissionFixtureMemory(t, { ...authority, env: invocation.env }, { totalKiB: 24000000, availableKiB: 1 });
  const demand = spawn('/bin/sh', [native, '--heavyweight-admission', '--class=validation', '--machine=worker', '--', '/usr/bin/true'],
    { ...invocation, stdio: 'ignore' });
  const demandExit = new Promise(resolve => demand.once('close', resolve));
  t.after(async () => { if (demand.exitCode === null && demand.signalCode === null) demand.kill('SIGTERM'); await demandExit; });
  await waitForRuntime(async () => (await authority.brokerStatus()).waitingCount === 1, () => 'local socket demand did not queue');
  const queued = invoke();
  assert.equal(queued.status, 0, queued.stderr);
  assert.equal(queued.stdout, 'remote\n', 'a real socket waiter increases local effective load');
  demand.kill('SIGTERM');
  await demandExit;
  await waitForRuntime(async () => (await authority.brokerStatus()).waitingCount === 0, () => 'closed local demand did not release');
  const released = invoke();
  assert.equal(released.status, 0, released.stderr);
  assert.equal(released.stdout, 'local\n', 'closed demand no longer penalizes local placement');
});

test('native launcher leaves a pressured local Linux host with no admitted owners its full worker allowance', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-local-governor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { launcher } = await installNativeAdmissionFixture({ root, prepareDependencies: true });
  const repoRoot = join(root, 'native-owner');
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='1'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  // Admission's real OS observer needs Node; reject only the retired JS
  // dispatch path rather than disabling observation and waiting forever.
  await executable(join(binDir, 'node'), `#!/bin/sh\ncase "$1" in */service_memory.mjs|*/worker_disk_budget.mjs) exec ${JSON.stringify(process.execPath)} "$@" ;; *) exit 97 ;; esac\n`);
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "14\\n"\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    'case "$*" in',
    '  */proc/meminfo*) printf "16000000 24000000\\n" ;;',
    '  *) exec /usr/bin/awk "$@" ;;',
    'esac', '',
  ].join('\n'));
  await executable(join(binDir, 'sysctl'), '#!/bin/sh\nprintf "{ 100.0 100.0 100.0 }\\n"\n');
  await executable(join(binDir, 'memory_pressure'), '#!/bin/sh\nprintf "System-wide memory free percentage: 50%%\\n"\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 120 0.5 22000000 10 120 16000000 24000000 0 0 90 90 0 0 0 linux\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *) printf "wrong-remote\\n" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'vitest'), [
    '#!/bin/sh',
    'printf "workers:%s:%s:%s:%s:%s\\n" "${HAPPIER_VITEST_GOVERNOR_MAX_WORKERS-}" "${VITEST_MAX_THREADS-}" "${VITEST_MIN_THREADS-}" "${VITEST_MAX_FORKS-}" "${VITEST_MIN_FORKS-}"',
    'printf "args:%s\\n" "$*"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'corepack'), [
    '#!/bin/sh',
    'printf "workers:%s:%s:%s:%s:%s\\n" "${HAPPIER_VITEST_GOVERNOR_MAX_WORKERS-}" "${VITEST_MAX_THREADS-}" "${VITEST_MIN_THREADS-}" "${VITEST_MAX_FORKS-}" "${VITEST_MIN_FORKS-}"',
    'printf "args:%s\\n" "$*"',
    '',
  ].join('\n'));

  // A routing controller refuses --local test runs (P03-LOCAL-GUARD); this
  // allowance belongs to a local Linux host without an execution config.
  const localHostStorageDir = join(root, 'local-host-stacks');
  const result = spawnSync('/bin/sh', [launcher, '--local', '--', 'vitest', 'run', 'fixture.test.ts'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      DBUS_SESSION_BUS_ADDRESS: '',
      HAPPIER_STACK_STORAGE_DIR: localHostStorageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  // SYSTEMIC-CHALLENGE §4 step 6: PSI/load does not consume an admitted share.
  assert.match(result.stdout, /workers:::::/);
  assert.match(result.stdout, /^args:run fixture\.test\.ts$/m);
  assert.doesNotMatch(result.stdout, /wrong-remote/);

  const explicit = spawnSync('/bin/sh', [launcher, '--local', '--', 'vitest', 'run', '--maxWorkers=6'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: localHostStorageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.match(explicit.stdout, /workers:::::/);
  assert.match(explicit.stdout, /args:run --maxWorkers=6/);

  const packageScript = spawnSync(
    '/bin/sh',
    [launcher, '--local', '--', 'corepack', 'yarn', '-s', 'test:migration:bundled-plugin-projections'],
    {
      cwd: repoRoot,
      env: {
        ...executionNeutralEnv,
        HOME: root,
        HAPPIER_STACK_STORAGE_DIR: localHostStorageDir,
        PATH: `${binDir}:/usr/bin:/bin`,
        TMPDIR: root,
      },
      encoding: 'utf8',
    },
  );
  assert.equal(packageScript.status, 0, packageScript.stderr);
  assert.match(packageScript.stdout, /workers:::::/);
  assert.match(packageScript.stdout, /^args:yarn -s test:migration:bundled-plugin-projections$/m);
});

test('AUTO resolves repository-relative cwd on the selected target and retains it across admission retries', async t => {
  const compilationFloorKiB = resolveHeavyweightMemoryFloorKiB('compilation');
  const fixture = await memoryRoutingFixture(t, {
    availableKiB: 28000000, totalKiB: compilationFloorKiB, roomyTotalKiB: compilationFloorKiB, roomyLoad: 12,
  });
  const { invocation } = fixture;
  for (const cwdOption of [['--cwd=apps/cli'], ['--cwd', 'apps/cli']]) {
    const result = spawnSync('/bin/sh', [launcher, ...cwdOption, '--', 'probe-command'], invocation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'remote:starved\n');
    assert.ok((await readFile(invocation.env.FIXTURE_TRACE, 'utf8')).includes(`cd -- '${repoRoot}/apps/cli'`));
  }
  for (const [files, expectedClass] of [
    [["sources/components/settings/teams/credentials/TeamCredentialExternalApiScreen.test.tsx"], 'focused-validation-ui'],
    [['sources/utils/path/pathUtils.spec.ts'], 'focused-validation-ui'],
    [['sources/utils/path/pathUtils.spec.ts', 'sources/text/declarationEmission.test.ts'], 'compilation'],
  ]) {
    await writeFile(invocation.env.FIXTURE_TRACE, '');
    const selected = spawnSync('/bin/sh', [launcher, '--cwd=apps/ui', '--', 'pnpm', 'exec', 'vitest', 'run', ...files], invocation);
    assert.equal(selected.status, 0, selected.stderr);
    const selectedTrace = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
    assert.ok(selectedTrace.includes(`--class=${expectedClass}`), selectedTrace);
    assert.ok(selectedTrace.replaceAll("'\"'\"'", "'").includes(`cd -- '${repoRoot}/apps/ui'`), selectedTrace);
  }
  await installBusyAdmissionTransport(fixture);
  const retried = spawnSync('/bin/sh', [launcher, '--cwd=apps/cli', '--', 'vitest', 'run', 'fixture.test.ts'], invocation);
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(retried.stdout, 'payload:starved\n');
  assert.doesNotMatch(retried.stderr, /HSTACK_ADMISSION_BUSY:/);
  const trace = await readFile(invocation.env.FIXTURE_TRACE, 'utf8');
  assert.ok(trace.includes(`cd -- '${repoRoot}/apps/cli'`), trace);
  const invalid = spawnSync('/bin/sh', [launcher, '--cwd=apps/../../outside', '--', 'probe-command'], invocation);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /working directory must stay inside/);
  // AUTO's configured local fallback resolves the same repository-relative cwd.
  await executable(join(fixture.binDir, 'probe-command'), '#!/bin/sh\npwd -P\n');
  await executable(join(fixture.binDir, 'ssh'), '#!/bin/sh\nexit 255\n');
  fixture.config.commandExecution.fallback = 'local';
  await writeFile(fixture.configPath, JSON.stringify(fixture.config));
  await writeNativeProjectionFixture(join(fixture.stackDir, 'dev-target-exec-v1.sh'), renderNativeExecutionProjection(fixture.config, { repoRoot }));
  const fallback = spawnSync('/bin/sh', [launcher, '--cwd=apps/cli', '--', 'probe-command'], invocation);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(fallback.stdout.trim(), join(repoRoot, 'apps/cli'));
});

test('native launcher exact target preserves remote-only cwd, environment, and TTY on only the named healthy target', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-exact-target-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const native = await installNativeAdmissionFixture({ root });
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const remoteRepo = resolve(native.launcher, '../../../..');
  const remoteHome = join(root, 'remote-home');
  const sshLog = join(root, 'ssh.log');
  const environmentValue = "a 'quoted' $value $(exit 99)\n\n";
  await mkdir(binDir, { recursive: true });
  await mkdir(join(remoteRepo, 'apps/cli/dist'), { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='1'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac-host'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${remoteRepo}'`,
    `target_1_cli_home='${remoteHome}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    "target_2_name='linux'",
    "target_2_ssh='linux-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/linux-repo'",
    "target_2_cli_home='/remote/linux-home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "value<%s>empty<%s>arg<%s>\\n" "$PROBE_VALUE" "$PROBE_EMPTY" "$1"\nprintf "remote-error\\n" >&2\nexit 23\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\n[ "$3" = "happier-mac--host" ] || exit 0\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'printf "called\\n" >> "$PROBE_SSH_LOG"',
    'case "$*" in',
    '  *getconf*) case "$*" in *mac-host*) printf "8 6 0.5 22000000 10\\n" ;; *) printf "8 0.1 0.9 22000000 10\\n" ;; esac ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *probe-command*) printf "remote:mac:%s\\n" "$*"; for argument in "$@"; do remote_command=$argument; done; exec /bin/bash -c "$remote_command" ;;',
    '  *mac-host*) printf "remote:mac:%s\\n" "$*" ;;',
    '  *linux-host*) printf "wrong-target:linux\\n" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--tty', '--cwd=apps/cli/dist', `--env=PROBE_VALUE=${environmentValue}`, '--env=PROBE_EMPTY=', '--', 'probe-command', "ok'\n"], {
    cwd: join(repoRoot, 'apps', 'stack'),
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
      PROBE_SSH_LOG: sshLog,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 23, result.stderr);
  assert.match(result.stderr, /selected mac-host/);
  assert.match(result.stderr, /remote-error/);
  assert.match(result.stdout, /remote:mac:/);
  assert.match(result.stdout, /-tt .*ControlMaster=no.*ControlPath=none/);
  assert.ok(result.stdout.includes(`${remoteRepo}/apps/cli/dist`));
  assert.match(result.stdout, /export PROBE_VALUE=/);
  assert.ok(result.stdout.includes(`value<${environmentValue}>empty<>arg<ok'\n>`), result.stdout);
  assert.doesNotMatch(result.stdout, new RegExp(repoRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(result.stdout, /wrong-target:linux/);
  const transportBeforeInvalidOptions = await readFile(sshLog, 'utf8');
  for (const option of ['--env=BAD-KEY=value', '--cwd=apps/../../outside']) {
    const rejected = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', option, '--', 'probe-command'], {
      cwd: repoRoot,
      env: {
        ...executionNeutralEnv,
        HOME: root,
        HAPPIER_STACK_STORAGE_DIR: storageDir,
        PATH: `${binDir}:/usr/bin:/bin`,
        TMPDIR: root,
        PROBE_SSH_LOG: sshLog,
      },
      encoding: 'utf8',
    });
    assert.equal(rejected.status, 1, rejected.stderr);
  }
  assert.equal(await readFile(sshLog, 'utf8'), transportBeforeInvalidOptions);
});

test('native launcher exact target fails closed when its command connection is rejected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-exact-connection-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='1'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac-host'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/mac-repo'",
    "target_1_cli_home='/remote/mac-home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='linux'",
    "target_2_ssh='linux-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/linux-repo'",
    "target_2_cli_home='/remote/linux-home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'debug_log=; previous=; last_argument=',
    'for argument in "$@"; do [ "$previous" != -E ] || debug_log=$argument; previous=$argument; last_argument=$argument; done',
    'case "$*" in',
    '  *getconf*) case "$*" in *mac-host*) printf "8 0.1 0.9 22000000 10\\n" ;; *) printf "8 0.2 0.8 22000000 10\\n" ;; esac ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *mac-host*) [ -z "$debug_log" ] || printf "ssh: connect to host mac-host port 22: Connection refused\\n" > "$debug_log"; exit 255 ;;',
    '  *linux-host*) printf "wrong-target:linux\\n" ;;',
    'esac',
    '',
  ].join('\n'));

  const invocation = {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  };

  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  await writeFile(cacheDir, 'occupied\n');
  const cacheFailure = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command'], invocation);
  assert.equal(cacheFailure.status, 1, cacheFailure.stderr);
  assert.doesNotMatch(cacheFailure.stdout, /wrong-target:linux|wrong-local/);
  await rm(cacheDir);

  const temporaryFailure = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command'], {
    ...invocation,
    env: { ...invocation.env, TMPDIR: join(root, 'missing') },
  });
  assert.equal(temporaryFailure.status, 1, temporaryFailure.stderr);
  assert.doesNotMatch(temporaryFailure.stdout, /wrong-target:linux|wrong-local/);

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command'], invocation);

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /mac-host.*command connection/i);
  assert.doesNotMatch(result.stdout, /wrong-target:linux|wrong-local/);
});

test('native load probe samples heavyweight memory through the configured executor checkout', async t => {
  const fixture = await memoryRoutingFixture(t, { availableKiB: 28000000 });
  await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  const executorRepo = resolve(native.launcher, '../../../..');
  const commandRepo = join(fixture.root, 'command checkout 0.2');
  const commandBin = join(commandRepo, 'apps/stack/bin');
  await mkdir(commandBin, { recursive: true });
  // The command checkout is a predecessor shim, not the host's execution owner.
  // With no sibling named 0.3 it cannot supply the native memory subcommand.
  await executable(join(commandBin, 'hstack-exec'), '#!/bin/sh\nexit 97\n');
  const projection = join(fixture.stackDir, 'dev-target-exec-v1.sh');
  await writeNativeProjectionFixture(projection, (await readFile(projection, 'utf8'))
    .replace(/^target_2_repo_dir=.*$/m, `target_2_repo_dir='${commandRepo}'`)
    + `target_2_executor_repo_dir='${executorRepo}'\n`);
  // SSH is the genuine remote boundary. Execute the real generated load probe,
  // while payload dispatch remains a disposable external command.
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
last_argument=; for argument in "$@"; do last_argument=$argument; done
case "$*" in
  *getconf*) /bin/sh -c "$last_argument" ;;
  *command\\ -v*|*-O\\ check*|*-MNf*) exit 0 ;;
  *) printf 'remote-payload\\n' ;;
esac
`);
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(fixture.binDir, 'awk'), `#!/bin/sh
case "$*" in
  */proc/meminfo*) case "$*" in *a/t*) printf '0.9 48000000 72000000 0 0\\n' ;; *) printf '48000000 72000000\\n' ;; esac ;;
  */proc/loadavg*|*/proc/pressure/*) printf '0\\n' ;;
  */proc/vmstat*) printf '0 0\\n' ;;
  *) exec /usr/bin/awk "$@" ;;
esac
`);
  const loginEnv = join(fixture.root, 'remote-login-env');
  await writeFile(loginEnv, `export PATH='${fixture.binDir}':$PATH\n`);
  fixture.invocation.env.BASH_ENV = loginEnv;
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', 'vitest', 'run', 'fixture.test.ts'], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'remote-payload\n');
  const load = (await readFile(join(fixture.stackDir, 'dev-target-command-load-native/roomy.telemetry'), 'utf8')).trim().split(/\s+/);
  assert.equal(load[16], '48000000', 'the native owner must supply unreserved memory to load admission');
});

test('native launcher preserves a successful remote command when the login shell exit hook fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-remote-exit-hook-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const native = await installNativeAdmissionFixture({ root });
  const workerRepo = resolve(native.launcher, '../../../..');
  const exitHook = join(root, 'bash-exit-hook');
  await writeFile(exitHook, 'trap false EXIT\n');
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const remoteRepo = resolve(native.launcher, '../../../..');
  const remoteHome = join(root, 'remote-home');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(join(stackDir, 'dev-target-command-load-native'), { recursive: true });
  await mkdir(remoteRepo, { recursive: true });
  await mkdir(remoteHome, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${remoteRepo}'`,
    `target_1_executor_repo_dir='${workerRepo}'`,
    `target_1_cli_home='${remoteHome}'`,
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 10\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *"&& [ -x "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *)',
    '    remote_command=; for ssh_argument in "$@"; do remote_command=$ssh_argument; done',
    '    BASH_ENV="$EXIT_HOOK" /bin/sh -c "$remote_command"',
    '    ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', '/usr/bin/true'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      EXIT_HOOK: exitHook,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  const javascriptCommand = buildRemoteExecCommand({ platform: 'posix', repoDir: remoteRepo, cliHomeDir: remoteHome }, {
    executionId: 'hook-fixture-javascript', commandArgs: ['/usr/bin/true'],
  });
  const javascript = spawnSync('/bin/bash', ['-c', `trap 'exit 41' EXIT; ${javascriptCommand}`], {
    encoding: 'utf8', env: executionNeutralEnv,
  });
  assert.equal(javascript.status, 0, javascript.stderr);
  assert.equal(result.status, 0, result.stderr);
});

test('native launcher exact target bypasses local automatic placement from a freshly generated projection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-exact-local-policy-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, JSON.stringify({
    version: 3,
    targets: [{
      name: 'mac-host',
      platform: 'posix',
      ssh: 'mac-host',
      repoDir: '/remote/mac-repo',
      cliHomeDir: '/remote/mac-home',
      remotePath: ['/usr/bin', '/bin'],
    }],
    runtimePlacement: {
      server: { mode: 'local' },
      expo: { mode: 'local' },
      daemon: { mode: 'local' },
    },
    commandExecution: { mode: 'local' },
  }), 'utf8');
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 10\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *) printf "remote:mac:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac-host/);
  assert.match(result.stdout, /remote:mac:/);
  assert.doesNotMatch(result.stdout, /wrong-local/);
});

test('native launcher refreshes a projection produced by older generator bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-generator-stale-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, JSON.stringify({
    version: 3,
    targets: [{
      name: 'mac-host',
      platform: 'posix',
      ssh: 'mac-host',
      repoDir: '/remote/mac-repo',
      cliHomeDir: '/remote/mac-home',
      remotePath: ['/usr/bin', '/bin'],
    }],
    runtimePlacement: {
      server: { mode: 'local' },
      expo: { mode: 'local' },
      daemon: { mode: 'local' },
    },
    commandExecution: { mode: 'local' },
  }), 'utf8');
  await writeNativeProjectionFixture(projectionPath, [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='local'",
    "fallback_mode='local'",
    "target_count='0'",
    '',
  ].join('\n'));
  const oldTimestamp = new Date(0);
  await utimes(configPath, oldTimestamp, oldTimestamp);
  await utimes(projectionPath, oldTimestamp, oldTimestamp);
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 10\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *) printf "remote:mac:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /remote:mac:/);
  assert.doesNotMatch(result.stdout, /wrong-local/);
});

test('native launcher exact target re-probes a previously unavailable command immediately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-exact-recovery-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const configPath = join(stackDir, 'dev-targets.json');
  const healthyMarker = join(root, 'healthy');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(configPath, JSON.stringify({
    version: 3,
    targets: [{
      name: 'mac-host',
      platform: 'posix',
      ssh: 'mac-host',
      repoDir: '/remote/mac-repo',
      cliHomeDir: '/remote/mac-home',
      remotePath: ['/usr/bin', '/bin'],
    }],
    runtimePlacement: {
      server: { mode: 'local' },
      expo: { mode: 'local' },
      daemon: { mode: 'local' },
    },
    commandExecution: { mode: 'local' },
  }), 'utf8');
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    `if [ ! -f ${JSON.stringify(healthyMarker)} ]; then exit 1; fi`,
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 10\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *) printf "remote:mac:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));
  const invocation = {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  };

  const unavailable = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command'], invocation);
  assert.notEqual(unavailable.status, 0);
  await writeFile(healthyMarker, 'ready\n', 'utf8');

  const recovered = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command'], invocation);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /remote:mac:/);
  assert.doesNotMatch(recovered.stdout, /wrong-local/);
});

test('native launcher exact target fails closed when no target configuration exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-exact-unconfigured-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  await mkdir(binDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac-host', '--', 'probe-command'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no target configuration/i);
  assert.doesNotMatch(result.stdout, /wrong-local/);
});

test('native launcher excludes a target whose disk owner refuses repository writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-full-disk-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    // Disk readiness is decided by worker_disk_budget before telemetry sampling.
    '  *getconf*) case "$*" in *mac2-host*) exit 76 ;; *) printf "8 4 0.5 22000000 98\\n" ;; esac ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *mac2-host*) printf "wrong-target:mac2\\n" ;;',
    '  *mac-host*) printf "remote:mac:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /mac2 command preflight failed \(disk\)/);
  assert.match(result.stderr, /selected mac /);
  assert.match(result.stdout, /remote:mac:/);
  assert.doesNotMatch(result.stdout, /wrong-target:mac2/);
});

test('native launcher keeps remote execution available when sandboxing makes stack command state read-only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-readonly-state-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const runtimeDir = join(root, 'runtime');
  t.after(async () => {
    await chmod(stackDir, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${join(root, 'machine-home')}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  await executable(
    join(binDir, 'probe-command'),
    '#!/bin/sh\nprintf "execution:%s\\n" "${HAPPIER_DEV_TARGET_EXECUTION-local}"\n',
  );
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'control_path=',
    'previous=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -S ]; then control_path=$argument; fi',
    '  previous=$argument',
    'done',
    'case "$*" in',
    '  *getconf*) printf "8 0.5 0.8 22000000 20 0 18000000 25000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) [ -S "$control_path" ] || [ -f "$control_path" ] ;;',
    '  *-MNf*) mkdir -p "${control_path%/*}"; : > "$control_path" ;;',
    '  *)',
    '    remote_command=',
    '    for ssh_argument in "$@"; do remote_command=$ssh_argument; done',
    '    /bin/sh -c "$remote_command"',
    '    ;;',
    'esac',
    '',
  ].join('\n'));
  await chmod(stackDir, 0o555);

  const runSandboxedSession = (sessionId) => spawnSync('/bin/sh', [launcher, '--', 'probe-command', sessionId], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      CODEX_SESSION_ID: sessionId,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
      XDG_RUNTIME_DIR: runtimeDir,
    },
    encoding: 'utf8',
  });

  const result = runSandboxedSession('first-session');

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.match(result.stdout, /execution:1/);
  assert.doesNotMatch(result.stdout, /execution:local/);

  const secondResult = runSandboxedSession('second-session');
  assert.equal(secondResult.status, 0, secondResult.stderr);
  assert.match(secondResult.stderr, /selected mac /);

  const fallbackCacheRoot = join(root, `happier-preferred-execution-${process.getuid()}`);
  assert.equal(
    (await readdir(fallbackCacheRoot)).length,
    1,
    'sandboxed sessions for one Stack must share load samples and active dispatch reservations',
  );
});

test('native launcher admits APFS targets that round capacity to 100 percent with useful free space', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-apfs-free-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 0.5 0.8 7340032 100\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *mac-host*) printf "remote:mac:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.match(result.stdout, /remote:mac:/);
});

test('native launcher re-probes a cached unavailable target as soon as its sync becomes ready', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-sync-recovered-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeFile(join(cacheDir, 'mac.cache'), `${Math.floor(Date.now() / 1_000)} 0 - 1\n`);
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|8|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 0.5 0.8 7340032 50\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *mac-host*) printf "remote:mac:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.match(result.stdout, /remote:mac:/);
});

test('native launcher retries another target when the selected host is unreachable before dispatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-predispatch-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'debug_log=; previous=',
    'for argument in "$@"; do [ "$previous" != -E ] || debug_log=$argument; previous=$argument; done',
    'case "$*" in',
    '  *getconf*) case "$*" in *mac2-host*) printf "8 4 0.5\\n" ;; *) printf "8 1 0.5\\n" ;; esac ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *mac2-host*) printf "remote:mac2:%s\\n" "$*" ;;',
    '  *mac-host*) [ -z "$debug_log" ] || printf "ssh: connect to host mac-host port 22: Connection refused\\n" > "$debug_log"; exit 255 ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.match(result.stderr, /selected mac2 /);
  assert.match(result.stdout, /remote:mac2:.*probe-command.*ok/);
});


async function liveSshControlFixture(t) {
  const fixture = await createTempFixture(t, { prefix: 'ssh-control-' });
  const configPath = fixture.path('config');
  await writeFile(configPath, '');
  for (const target of ['mac-host', 'mac2-host']) {
    const server = createServer();
    await new Promise(resolveListen => server.listen(fixture.path(`${target}.sock`), resolveListen));
    t.after(() => new Promise(resolveClose => server.close(resolveClose)));
  }
  return { controlPath: fixture.root, configPath };
}

test('native launcher uses independent connections for pinned and automatic payloads despite a refused configured master', async t => {
  const control = await liveSshControlFixture(t);
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-authoritative-mux-refused-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    `target_1_ssh_config='${control.configPath}'`,
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    `target_2_ssh_config='${control.configPath}'`,
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'debug_log=',
    'previous=',
    'last_argument=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -E ]; then debug_log=$argument; fi',
    '  previous=$argument',
    '  last_argument=$argument',
    'done',
    'case "$*" in',
    '  "-G "*) printf "controlpath %s/%s.sock\\n" "$SSH_CONTROL_PATH" "$last_argument"; exit 0 ;;',
    '  *getconf*) case "$*" in *mac2-host*) printf "8 4 0.5\\n" ;; *) printf "8 1 0.5\\n" ;; esac ;;',
    '  *command\\ -v*|*-O\\ check*|*-MNf*) exit 0 ;;',
    '  *mac-host*)',
    '    [ "$last_argument" = : ] && exit 0',
    '    case "$*" in *ControlPath=none*) printf "remote:mac:dedicated:%s\\n" "$*"; exit 0 ;; esac',
    '    [ -z "$debug_log" ] || printf "mux_client_request_session: session request failed: Session open refused by peer\\n" > "$debug_log"',
    '    printf "mux_client_request_session: session request failed: Session open refused by peer\\n" >&2',
    '    exit 255',
    '    ;;',
    '  *mac2-host*)',
    '    [ "$last_argument" = : ] && exit 0',
    '    [ -z "$debug_log" ] || printf "debug2: mux_client_request_session: master session id: 7\\n" > "$debug_log"',
    '    printf "remote:mac2:%s\\n" "$*"',
    '    ;;',
    'esac',
    '',
  ].join('\n'));

  const invocation = {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      SSH_CONTROL_PATH: control.controlPath,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  };

  const exact = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac', '--', 'probe-command', 'exact'], invocation);
  assert.equal(exact.status, 0, exact.stderr);
  assert.doesNotMatch(exact.stderr, /retrying.*SSH connection/i);
  assert.match(exact.stdout, /remote:mac:dedicated:.*ControlPath=none.*probe-command.*exact/);
  assert.doesNotMatch(exact.stdout, /remote:mac2|wrong-local/);

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], invocation);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.doesNotMatch(result.stderr, /retrying.*SSH connection/i);
  assert.match(result.stdout, /remote:mac:dedicated:.*ControlPath=none.*probe-command.*ok/);
  assert.doesNotMatch(result.stderr, /selected mac2 /);
  assert.doesNotMatch(result.stdout, /wrong-local/);
});

test('native launcher replaces only certified pre-payload dispatch refusals', async t => {
  for (const scenario of ['kex', 'connect', 'proxy-pin', 'proxy-all', 'pin', 'all', 'sync', 'after-start', 'fallback', 'sync-all']) {
    await t.test(scenario, async t => {
      const fixture = await createTempFixture(t, { prefix: 'hstack-dispatch-refusal-' });
      const root = fixture.root;
      const control = await liveSshControlFixture(t);
      const bin = fixture.path('bin');
      const storage = fixture.path('stacks');
      const stack = join(storage, 'repo-dispatch');
      const proxyRefusal = scenario.includes('proxy');
      let resetPort = '';
      let realSsh = '';
      if (proxyRefusal) {
        realSsh = spawnSync('/bin/sh', ['-c', 'command -v ssh'], { encoding: 'utf8' }).stdout.trim();
        assert.ok(realSsh, 'the proxy-hop regression requires real OpenSSH');
        // Real TCP/SSH boundary: the proxy hop resets before accepting a session.
        // ERROR hides the parent diagnostic while the proxy writes to stderr.
        const resetServer = createServer(socket => socket.resetAndDestroy());
        await new Promise(resolve => resetServer.listen(0, '127.0.0.1', resolve));
        t.after(() => new Promise(resolve => resetServer.close(resolve)));
        resetPort = String(resetServer.address().port);
      }
      await mkdir(bin, { recursive: true });
      await mkdir(join(stack, 'mutagen/data'), { recursive: true });
      await writeFile(join(stack, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
      await writeNativeProjectionFixture(join(stack, 'dev-target-exec-v1.sh'), [
        "HSTACK_EXEC_PROJECTION_VERSION='2'", `projection_repo_root='${repoRoot}'`,
        "command_mode='auto'", "include_local='0'", `fallback_mode='${scenario === 'fallback' || scenario === 'sync-all' ? 'local' : 'error'}'`,
        "load_ttl_seconds='15'", "unavailable_ttl_seconds='120'", "target_count='2'",
        ...['mac', 'mac2'].flatMap((name, index) => [
          `target_${index + 1}_name='${name}'`, `target_${index + 1}_ssh='${name}-host'`,
          `target_${index + 1}_ssh_config='${control.configPath}'`, `target_${index + 1}_repo_dir='/remote/repo'`,
          `target_${index + 1}_cli_home='/remote/home'`, `target_${index + 1}_remote_path='/usr/bin:/bin'`,
        ]), '',
      ].join('\n'));
      await executable(join(bin, 'node'), '#!/bin/sh\nexit 97\n');
      await executable(join(bin, 'probe-command'), '#!/bin/sh\nprintf "local-payload\\n"\n');
      await executable(join(bin, 'mutagen'), `#!/bin/sh
if [ "$SCENARIO" = sync ] && [ "$2" = flush ]; then
  case "$3" in *-mac) printf 'read-only filesystem during flush\\n' >&2; exit 1 ;; esac
fi
if [ "$SCENARIO" = sync-all ] && [ "$2" = flush ]; then exit 1; fi
if [ "$2" = flush ]; then printf '%s\\n' "$3" >> "$FLUSHES"; fi
printf '%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n' "$3"
`);
      await executable(join(bin, 'ssh'), `#!/bin/sh
debug_log=; previous=; target=; last_argument=; log_level=
for argument in "$@"; do
  [ "$previous" != -E ] || debug_log=$argument
  case "$argument" in mac-host|mac2-host) target=$argument ;; esac
  case "$argument" in LogLevel=*) log_level=\${argument#LogLevel=} ;; esac
  previous=$argument; last_argument=$argument
done
case "$*" in
  "-G "*) printf 'controlpath %s/%s.sock\\n' "$SSH_CONTROL_PATH" "$target"; exit 0 ;;
  *getconf*) case "$target" in mac-host) printf '8 1 0.5\\n' ;; *) printf '8 4 0.5\\n' ;; esac; exit 0 ;;
  *command\\ -v*|*-O\\ check*|*-MNf*) exit 0 ;;
esac
[ "$last_argument" != : ] || exit 0
case "$last_argument" in *' cancel '*) exit 0 ;; esac
printf '%s\\n' "$target" >> "$ATTEMPTS"
if [ "$target" = mac2-host ] && [ "$SCENARIO" != all ] && [ "$SCENARIO" != proxy-all ] && [ "$SCENARIO" != fallback ]; then
  printf '%s\\n' "$target" >> "$PAYLOADS"; printf 'payload:mac2\\n'; exit 0
fi
case "$SCENARIO" in
  *proxy*)
    grep -Fx "happier-\${target%-host}" "$FLUSHES" >/dev/null || exit 83
    case "$*" in
      *ControlPath=none*)
        exec "$REAL_SSH" -F /dev/null -E "$debug_log" -o "LogLevel=$log_level" \
          -o IdentityFile=none -o IdentitiesOnly=yes -o ControlMaster=no -o ControlPath=none -o BatchMode=yes \
          -o "ProxyCommand=$REAL_SSH -F /dev/null -o IdentityFile=none -o IdentitiesOnly=yes -p $RESET_PORT 127.0.0.1 -W 127.0.0.1:22" 127.0.0.1 : ;;
      *) printf 'mux_client_request_session: session request failed: Session open refused by peer\\n' > "$debug_log" ;;
    esac ;;
  after-start)
    printf '%s\\n' "$target" >> "$PAYLOADS"
    printf 'payload:mac\\n'
    printf 'kex_exchange_identification: read: Connection reset by peer\\n' >&2
    printf 'client_loop: read: Connection reset by peer\\n' > "$debug_log" ;;
  connect) printf 'ssh: connect to host mac-host port 22: Connection refused\\n' > "$debug_log" ;;
  *) printf 'kex_exchange_identification: read: Connection reset by peer\\n' > "$debug_log" ;;
esac
exit 255
`);
      const env = { ...executionNeutralEnv, HOME: root, XDG_RUNTIME_DIR: root,
        HAPPIER_STACK_STORAGE_DIR: storage, HAPPIER_EXEC_CONFIG_PATH: join(stack, 'dev-targets.json'),
        PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root,
        SSH_CONTROL_PATH: control.controlPath,
        SCENARIO: scenario, ATTEMPTS: fixture.path('attempts'), PAYLOADS: fixture.path('payloads'),
        FLUSHES: fixture.path('flushes'), REAL_SSH: realSsh, RESET_PORT: resetPort };
      const invoke = () => new Promise((resolve, reject) => {
        const child = spawn('/bin/sh', [launcher,
          ...(scenario === 'pin' || scenario === 'proxy-pin' ? ['--allow-target', '--target=mac'] : []), '--', 'probe-command'],
        { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = ''; let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', status => resolve({ status, stdout, stderr }));
      });
      const result = await invoke();
      const lines = async name => (await readFile(fixture.path(name), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return ''; throw error;
      })).trim().split('\n').filter(Boolean);
      if (scenario === 'after-start') {
        assert.equal(result.status, 255, result.stderr);
        assert.deepEqual(await lines('payloads'), ['mac-host']);
        assert.deepEqual(await lines('attempts'), ['mac-host']);
      } else if (scenario === 'fallback') {
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /local-payload/);
        assert.deepEqual(await lines('payloads'), []);
        const again = await invoke();
        assert.equal(again.status, 0, again.stderr);
        assert.match(again.stdout, /local-payload/);
        assert.deepEqual(await lines('attempts'), ['mac-host', 'mac2-host']);
      } else if (scenario === 'sync-all') {
        for (const failed of [result, await invoke()]) {
          assert.notEqual(failed.status, 0);
          assert.match(failed.stderr, /HSTACK_EXEC_DISPATCH_REFUSED/);
          assert.match(failed.stderr, /mac=sync/);
          assert.match(failed.stderr, /mac2=sync/);
          assert.doesNotMatch(failed.stdout, /local-payload/);
        }
        assert.deepEqual(await lines('attempts'), []);
      } else if (scenario === 'pin' || scenario === 'all' || scenario === 'proxy-pin' || scenario === 'proxy-all') {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /HSTACK_EXEC_DISPATCH_REFUSED/);
        assert.match(result.stderr, /mac=ssh/);
        if (scenario === 'all' || scenario === 'proxy-all') assert.match(result.stderr, /mac2=ssh/);
        assert.deepEqual(await lines('payloads'), []);
        const expectedAttempts = scenario === 'pin' || scenario === 'proxy-pin' ? ['mac-host'] : ['mac-host', 'mac2-host'];
        assert.deepEqual(await lines('attempts'), expectedAttempts);
        if (scenario === 'all' || scenario === 'proxy-all') {
          const again = await invoke();
          assert.notEqual(again.status, 0);
          assert.match(again.stderr, /HSTACK_EXEC_DISPATCH_REFUSED/);
          assert.match(again.stderr, /mac=ssh/);
          assert.match(again.stderr, /mac2=ssh/);
          assert.deepEqual(await lines('attempts'), expectedAttempts);
        }
      } else {
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(await lines('payloads'), ['mac2-host'], 'payload executes exactly once');
        assert.deepEqual(await lines('attempts'), scenario === 'sync' ? ['mac2-host'] : ['mac-host', 'mac2-host']);
        const negative = await readFile(join(stack, 'dev-target-command-load-native/mac.cache'), 'utf8');
        assert.match(negative, /^\d+ 0 - 1 dispatch-(ssh|sync)\n$/);
        const again = await invoke();
        assert.equal(again.status, 0, again.stderr);
        assert.deepEqual(await lines('payloads'), ['mac2-host', 'mac2-host']);
        assert.equal((await lines('attempts')).filter(name => name === 'mac-host').length,
          scenario === 'sync' ? 0 : 1,
          'unavailable TTL prevents another dispatch to the refusing target');
      }
    });
  }
});

test('native launcher never replays an authoritative remote command that starts and exits 255', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-authoritative-255-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "wrong-local\\n"\n');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'debug_log=',
    'previous=',
    'last_argument=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -E ]; then debug_log=$argument; fi',
    '  previous=$argument',
    '  last_argument=$argument',
    'done',
    'case "$*" in',
    '  *getconf*) case "$*" in *mac2-host*) printf "8 4 0.5\\n" ;; *) printf "8 1 0.5\\n" ;; esac ;;',
    '  *command\\ -v*|*-O\\ check*|*-MNf*) exit 0 ;;',
    '  *mac-host*)',
    '    [ "$last_argument" = : ] && exit 0',
    '    [ -z "$debug_log" ] || printf "client_loop: send disconnect: Broken pipe\\n" > "$debug_log"',
    '    printf "authoritative-command-started\\n"',
    '    exit 255',
    '    ;;',
    '  *mac2-host*) printf "wrong-target:mac2\\n"; exit 0 ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 255, result.stderr);
  assert.match(result.stdout, /authoritative-command-started/);
  assert.match(result.stderr, /client_loop: send disconnect: Broken pipe/);
  assert.doesNotMatch(result.stdout, /wrong-target:mac2|wrong-local/);
  assert.doesNotMatch(result.stderr, /selected mac2 /);
});

test('native launcher accounts for an in-flight dispatch from another sandboxed session', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-in-flight-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const holdMarker = join(root, 'first-started');
  const releaseMarker = join(root, 'release-first');
  const collisionMarker = join(root, 'second-selected-busy-target');
  t.after(async () => {
    await chmod(stackDir, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in',
    '  *getconf*) case "$*" in *mac2-host*) printf "2 0.25 0.5\\n" ;; *) printf "8 2.4 0.5\\n" ;; esac ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *mac2-host*)',
    '    if [ -e "$HOLD_MARKER" ]; then : > "$COLLISION_MARKER"; printf "remote:mac2-second\\n"; exit 0; fi',
    '    : > "$HOLD_MARKER"',
    '    while [ ! -e "$RELEASE_MARKER" ]; do sleep 0.02; done',
    '    printf "remote:mac2-first\\n"',
    '    ;;',
    '  *mac-host*) printf "remote:mac-second\\n" ;;',
    'esac',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
    HOLD_MARKER: holdMarker,
    RELEASE_MARKER: releaseMarker,
    COLLISION_MARKER: collisionMarker,
  };
  await chmod(stackDir, 0o555);

  const first = spawn('/bin/sh', [launcher, '--', 'probe-command', 'first'], {
    cwd: repoRoot,
    env: { ...env, CODEX_SESSION_ID: 'first-sandboxed-session' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const firstExited = new Promise((resolveExit) => first.once('exit', resolveExit));
  const firstOutput = { stdout: '', stderr: '' };
  first.stdout.on('data', (chunk) => { firstOutput.stdout += chunk; });
  first.stderr.on('data', (chunk) => { firstOutput.stderr += chunk; });
  let second;
  let dispatchError;
  try {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      try {
        await readFile(holdMarker);
        break;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
    }
    await readFile(holdMarker);
    second = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'second'], {
      cwd: repoRoot,
      env: { ...env, CODEX_SESSION_ID: 'second-sandboxed-session' },
      encoding: 'utf8',
    });
  } catch (error) {
    dispatchError = error;
  } finally {
    await writeFile(releaseMarker, '', 'utf8');
  }
  const firstStatus = await firstExited;

  if (dispatchError) throw dispatchError;

  assert.equal(firstStatus, 0, firstOutput.stderr);
  assert.match(firstOutput.stderr, /selected mac2/);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stderr, /selected mac /);
  assert.match(second.stdout, /remote:mac-second/);
  await assert.rejects(readFile(collisionMarker), { code: 'ENOENT' });
});

test('anonymous controller probe and dispatch locks cannot hold reachable work', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-dispatch-backoff-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const dispatchLock = join(cacheDir, 'dispatch.lock');
  const sleepAttempts = join(root, 'dispatch-sleep-attempts');
  t.after(async () => await rm(root, { recursive: true, force: true }));

  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(dispatchLock, { recursive: true });
  await mkdir(join(cacheDir, 'remote.cache.lock'));
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='remote'",
    "target_1_ssh='remote-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n');
  await executable(join(binDir, 'sleep'), [
    '#!/bin/sh',
    'printf "%s\\n" "$1" >> "$DISPATCH_SLEEP_ATTEMPTS"',
    'exec /bin/sleep "${DISPATCH_SLEEP_ACTUAL_SECONDS-$1}"',
    '',
  ].join('\n'));
  await executable(join(binDir, 'stat'), [
    '#!/bin/sh',
    'case "$1" in',
    '  -c) printf "1\\n" ;;',
    '  -f) printf "/\\n" ;;',
    '  *) exec /usr/bin/stat "$@" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *remote-host*) printf "remote:dispatch\\n" ;;',
    'esac',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    DBUS_SESSION_BUS_ADDRESS: '',
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    DISPATCH_SLEEP_ATTEMPTS: sleepAttempts,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
  };
  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'status'], {
    cwd: repoRoot, env, encoding: 'utf8', timeout: 1_000,
  });
  assert.equal(result.status, 0, `${result.error?.message ?? ''}\n${result.stderr}`);
  assert.match(result.stdout, /remote:dispatch/);
  assert.deepEqual(await readdir(dispatchLock), [], 'obsolete state is neither admission authority nor reclaimed by age');
});

test('native launcher cache writes and reservations survive reused sandbox process ids', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-pid-namespace-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const staleReservation = join(cacheDir, 'remote.active.reused-namespace-pid');
  const wrapper = join(root, 'launch-with-reused-pid');
  t.after(async () => await rm(root, { recursive: true, force: true }));

  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  const cachedAt = Math.floor(Date.now() / 1_000);
  await writeFile(join(cacheDir, 'remote.cache'), `${cachedAt} 1 0.125000 8\n`);
  await writeFile(join(cacheDir, `remote.command.${probeCommandCacheKey}.cache`), `${cachedAt} 1 ready \n`);
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='remote'",
    "target_1_ssh='remote-host'",
    "target_1_ssh_config=''",
    "target_1_sync_name='named-remote-sync'",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'if [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi',
    'exit 0',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5\\n" ;;',
    '  *-MNf*|*-O\\ check*|*-O\\ exit*) exit 0 ;;',
    '  *) printf "remote:reused-pid\\n" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(wrapper, [
    '#!/bin/sh',
    // An unlocked record for the current PID without an incarnation is
    // ambiguous. Supply a positively stale birth witness for this reuse case.
    `printf '%s\\nvalidation\\nstale-execution\\n0\\n' "$$" > '${staleReservation}'`,
    `mkdir '${cacheDir}/remote.active.'"$$"'.'"$$"'.tmp'`,
    `exec /bin/sh '${launcher}' -- probe-command status`,
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [wrapper], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      DBUS_SESSION_BUS_ADDRESS: '',
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /remote:reused-pid/);
  assert.doesNotMatch(result.stderr, /reservation failed|cannot create|cannot stat/i);
  const hasFlock = spawnSync('/bin/sh', ['-c', 'command -v flock'], {
    env: { PATH: `${binDir}:/usr/bin:/bin` },
    stdio: 'ignore',
  }).status === 0;
  if (hasFlock) {
    await assert.rejects(readFile(staleReservation), { code: 'ENOENT' });
  } else {
    t.diagnostic('flock unavailable; PID-namespace stale-reservation reclamation is Linux-only');
  }
});

for (const platform of ['linux', 'darwin']) {
test(`native launcher keeps ${platform} control commands preferred and adapts worker tools at their share owner`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-resource-governor-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    "dependency_direct_commands='node npm npx pnpm tsc vitest yarn'",
    "dependency_corepack_subcommands='npm pnpm yarn'",
    "validation_direct_commands='tsc vitest'",
    "validation_script_families='build check lint test typecheck vitest'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'flock'), [
    '#!/bin/sh',
    '# Reservation fixtures model locks held by another dispatcher.',
    '[ "${1-}" = -n ] && [ "${3-}" = -c ] && exit 1',
    'exec /usr/bin/flock "$@"',
    '',
  ].join('\n'));
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) if [ "$GOVERNOR_PLATFORM" = darwin ]; then printf "14 1 0.8 22000000 20 0 57600000 72000000 0 0 0 0 0 0 0 darwin\\n"; else case "${GOVERNOR_PRESSURE-}" in quiet) printf "14 1 0.8 22000000 20 2 48000000 72000000 0 0 0 0 0 0 0 linux 48000000\\n" ;; *) printf "14 360 0.8 22000000 20 420 48000000 72000000 0 0 90 0 0 0 0 linux 48000000\\n" ;; esac; fi ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *) remote_command=; for ssh_argument in "$@"; do remote_command=$ssh_argument; done; eval "set -- $remote_command"; /bin/bash -n -c "$3" || exit $?; printf "remote:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
    GOVERNOR_PLATFORM: platform,
  };

  // SYSTEMIC-CHALLENGE §4 step 6 retains Darwin's dispatch-reservation share.
  // Linux resolves actual native owners on the worker, independently of these
  // controller dispatch records and of PSI/run-queue placement observations.
  const reservations = [];
  const processToken = spawnSync('/bin/sh', ['-c', '. "$1"; heavyweight_process_token "$2"', 'identity',
    join(import.meta.dirname, 'utils/proc/native_process_identity.sh'), String(process.pid)], {
    encoding: 'utf8', env: executionNeutralEnv,
  }).stdout.trim();
  assert.notEqual(processToken, '-');
  if (platform === 'darwin' || platform === 'linux') {
    const cacheDir = join(stackDir, 'dev-target-command-load-native');
    await mkdir(cacheDir, { recursive: true });
    const reservationCount = platform === 'darwin' ? 13 : 7;
    for (let index = 0; index < reservationCount; index += 1) {
      const path = join(cacheDir, `linux.active.fixture-${index}`);
      await writeFile(path, `${process.pid}\nvalidation\nfixture-${index}\n${processToken}\n\n`);
      reservations.push(path);
    }
  }

  const control = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'status'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const vitest = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const typecheck = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const sourceExport = spawnSync('/bin/sh', [launcher, '--', 'node', 'apps/stack/scripts/build/build_source_web_ui.mjs'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const scriptedVitest = spawnSync('/bin/sh', [launcher, '--script=test:local'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const scriptedNonVitestTest = spawnSync('/bin/sh', [launcher, '--script=test:migration:bundled-plugin-projections'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const directNonVitestTest = spawnSync('/bin/sh', [launcher, '--', 'yarn', '-s', 'test:migration:bundled-plugin-projections'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const scriptedTypecheck = spawnSync('/bin/sh', [launcher, '--script=typecheck:local'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const explicitVitestWorkers = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', '--maxWorkers=6'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  const explicitVitestEnvironment = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run'], {
    cwd: repoRoot,
    env: { ...env, VITEST_MAX_WORKERS: '7' },
    encoding: 'utf8',
  });
  const explicitPackageWorkers = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run'], {
    cwd: repoRoot,
    env: { ...env, HAPPIER_VITEST_MAX_WORKERS: '2', VITEST_UI_MAX_FORKS: '3' },
    encoding: 'utf8',
  });
  const explicitRemoteVitestEnvironment = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--env=VITEST_MAX_FORKS=3', '--', 'vitest', 'run'], {
    cwd: repoRoot,
    env: { ...env, VITEST_MAX_FORKS: '7' },
    encoding: 'utf8',
  });
  const explicitTypeScriptEnvironment = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit'], {
    cwd: repoRoot,
    env: { ...env, GOMAXPROCS: '7', HAPPIER_TYPESCRIPT_COMPILER: 'microsoft' },
    encoding: 'utf8',
  });
  if (platform === 'darwin') {
    for (const path of reservations) await rm(path);
  }
  const quietVitest = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], {
    cwd: repoRoot,
    env: { ...env, GOVERNOR_PRESSURE: 'quiet' },
    encoding: 'utf8',
  });
  if (platform === 'linux') {
    for (const path of reservations) await rm(path);
  }

  for (const [name, result] of Object.entries({
    control,
    vitest,
    typecheck,
    sourceExport,
    scriptedVitest,
    scriptedNonVitestTest,
    directNonVitestTest,
    scriptedTypecheck,
    quietVitest,
    explicitVitestWorkers,
    explicitVitestEnvironment,
    explicitPackageWorkers,
    explicitRemoteVitestEnvironment,
    explicitTypeScriptEnvironment,
  })) {
    assert.equal(result.status, 0, `${name}: ${result.stderr}\n${result.stdout}`);
  }
  assert.doesNotMatch(control.stdout, /nice -n 10|--maxWorkers|--threads|--singleThreaded/);
  if (platform === 'darwin') {
    assert.match(vitest.stdout, /HAPPIER_VITEST_GOVERNOR_MAX_WORKERS=1.*nice -n 10.*vitest/s);
    assert.match(typecheck.stdout, /GOMAXPROCS=1.*nice -n 10.*runTypeScriptCli\.mjs/s);
    assert.match(sourceExport.stdout, /GOMAXPROCS=1.*nice -n 10.*build_source_web_ui\.mjs/s);
    assert.match(scriptedVitest.stdout, /HAPPIER_VITEST_GOVERNOR_MAX_WORKERS=1.*nice -n 10.*pnpm.*run.*--silent.*test:local/s);
    assert.match(scriptedNonVitestTest.stdout, /HAPPIER_VITEST_GOVERNOR_MAX_WORKERS=1.*nice -n 10.*pnpm.*run.*--silent.*test:migration:bundled-plugin-projections/s);
    assert.match(scriptedTypecheck.stdout, /GOMAXPROCS=1.*nice -n 10.*pnpm.*run.*--silent.*typecheck:local/s);
  } else {
    for (const result of [vitest, typecheck, scriptedVitest, scriptedNonVitestTest, scriptedTypecheck]) {
      assert.match(result.stdout, /hstack-exec.*--local --/s, 'Linux adapts tools through the actual worker owner');
      assert.doesNotMatch(result.stdout, /HAPPIER_VITEST_GOVERNOR_MAX_WORKERS=1|GOMAXPROCS=1|--threads=1/);
    }
    assert.doesNotMatch(sourceExport.stdout, /GOMAXPROCS=1/);
  }
  assert.doesNotMatch(vitest.stdout, /export VITEST_MAX_THREADS=|export VITEST_MAX_FORKS=|--maxWorkers/);
  assert.doesNotMatch(vitest.stdout, /fi;;/);
  assert.doesNotMatch(typecheck.stdout, /--singleThreaded/);
  assert.doesNotMatch(scriptedVitest.stdout, /--maxWorkers/);
  assert.doesNotMatch(scriptedNonVitestTest.stdout, /--maxWorkers/);
  if (platform === 'darwin') {
    assert.match(directNonVitestTest.stdout, /nice -n 10.*yarn.*-s.*test:migration:bundled-plugin-projections/s);
    assert.match(quietVitest.stdout, /nice -n 10.*vitest/s);
  } else {
    for (const result of [directNonVitestTest, quietVitest]) {
      assert.match(result.stdout, /hstack-exec.*--heavyweight-admission/s,
        'Linux admission owns payload priority without a second relative nice adjustment');
      assert.doesNotMatch(result.stdout, /nice -n 10/);
    }
  }
  assert.doesNotMatch(directNonVitestTest.stdout, /--maxWorkers/);
  assert.doesNotMatch(quietVitest.stdout, /HAPPIER_VITEST_GOVERNOR_MAX_WORKERS=|VITEST_MAX_THREADS=|--maxWorkers/);
  assert.match(explicitVitestWorkers.stdout, /vitest.*--maxWorkers=6/s);
  assert.doesNotMatch(explicitVitestWorkers.stdout, /VITEST_MAX_THREADS=1|VITEST_MAX_FORKS=1/);
  assert.match(explicitVitestEnvironment.stdout, /VITEST_MAX_WORKERS=.*7/s);
  assert.doesNotMatch(explicitVitestEnvironment.stdout, /VITEST_MAX_THREADS=1|VITEST_MAX_FORKS=1/);
  assert.match(explicitPackageWorkers.stdout, /export HAPPIER_VITEST_MAX_WORKERS=.*2/s);
  assert.match(explicitPackageWorkers.stdout, /export VITEST_UI_MAX_FORKS=.*3/s);
  assert.doesNotMatch(explicitPackageWorkers.stdout, /export VITEST_MAX_THREADS=|export VITEST_MAX_FORKS=|--maxWorkers/);
  assert.match(explicitRemoteVitestEnvironment.stdout, /VITEST_MAX_FORKS=.*7.*VITEST_MAX_FORKS=.*3/s);
  assert.doesNotMatch(explicitRemoteVitestEnvironment.stdout, /--maxWorkers=1|VITEST_MAX_FORKS=1/);
  assert.match(explicitTypeScriptEnvironment.stdout, /GOMAXPROCS=.*7/s);
  assert.doesNotMatch(explicitTypeScriptEnvironment.stdout, /GOMAXPROCS=1/);
  assert.match(explicitTypeScriptEnvironment.stdout, /export HAPPIER_TYPESCRIPT_COMPILER=.*microsoft/s);
  if (platform === 'darwin') {
    for (const result of [vitest, scriptedVitest, typecheck]) {
      // This shared module's directory name is not a Linux procfs operand.
      const remoteCommand = result.stdout.replaceAll('/apps/stack/scripts/utils/proc/workspace_build_admission.mjs', '/workspace_build_admission.mjs');
      assert.doesNotMatch(remoteCommand, /--heavyweight-admission|systemd-run|\/proc\//);
    }
    for (const result of [vitest, scriptedVitest]) {
      // The cross-platform workspace owner lives in utils/proc; its path
      // does not imply Linux admission. Darwin retains standalone leases.
      assert.match(result.stdout, /workspace_build_admission\.mjs['"]? --standalone/);
    }
  }
});
}

test('native launcher excludes a low-load target that cannot launch the requested command', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-command-capability-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    // Tool and telemetry checks share one SSH request at the OS boundary.
    '  *getconf*) case "$*" in *mac2-host*) exit 73 ;; esac; printf "8 4 1 10000000 1 0 28000000 28000000 0 0 0 0 0 0 0 linux\\n28000000 0 28000000 0\\n-\\n" ;;',
    '  *) printf "remote:%s\\n" "$*" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.match(result.stdout, /remote:.*mac-host.*probe-command.*ok/);
  assert.doesNotMatch(result.stdout, /mac2-host/);
  assert.match(result.stdout, /export HAPPIER_WORKER_MIRROR_DIR=\S*\/remote\/repo\S* export HAPPIER_STACK_RETAINED_QA_CUTS=/, 'a worker sampled short of space can sweep its mirror');
});

test('native launcher bootstraps dependency-consuming commands and leaves source-only commands bootstrap-free', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-dependency-admission-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    "dependency_direct_commands='node npm npx pnpm tsc vitest yarn'",
    "dependency_corepack_subcommands='npm pnpm yarn'",
    "source_test_components='apps/cli'",
    "source_test_configs='vitest.config.ts'",
    "source_test_scripts='vitest vitest:local'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='mac2'",
    "target_1_ssh='mac2-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'if [ "${REFUSE_DEPENDENCY_DISK:-0}" = 1 ]; then case "$last_argument" in *--cold-dependencies*remote_dependency_bootstrap.mjs*) exit 76 ;; esac; fi',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 20 2 48000000 72000000 1000 8000000 0.1 0.2 0.3 4 5 linux\\n" ;;',
    '  *command\\ -v*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *remote_dependency_bootstrap.mjs*remote_validation_preparation.mjs*run-vitest-with-heartbeat.mjs*) printf "vitest-after-preparation:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*remote_validation_preparation.mjs*corepack*yarn*--cwd*apps/ui*vitest*) printf "cwd-vitest-after-preparation:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*remote_validation_preparation.mjs*typecheck:local*) printf "typed-after-preparation:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*remote_validation_preparation.mjs*generateBundledPluginEntries.ts*--mode*check*) printf "plugin-generator-check-after-preparation:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*remote_validation_preparation.mjs*test:migration:bundled-plugin-projections*) printf "plugin-projection-script-after-preparation:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*remote_validation_preparation.mjs*test:migration:governance*) printf "migration-governance-after-preparation:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*typecheck:local*) printf "typed-after-bootstrap:%s\\n" "$*" ;;',
    '  *typecheck:local*) printf "typed-without-bootstrap\\n"; exit 42 ;;',
    '  *remote_dependency_bootstrap.mjs*custom:script*) printf "custom-after-bootstrap:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*test:integration:local*) printf "integration-after-bootstrap:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*vitest*) printf "vitest-after-bootstrap:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*tsc*) printf "tsc-after-bootstrap:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*runTypeScriptCli.mjs*) printf "typescript-after-bootstrap:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*--test*) printf "stack-test-after-bootstrap:%s\\n" "$*" ;;',
    '  *remote_dependency_bootstrap.mjs*) printf "unexpected-bootstrap\\n"; exit 43 ;;',
    '  *source-only*) printf "source-only:%s\\n" "$*" ;;',
    '  *) printf "unexpected:%s\\n" "$*"; exit 44 ;;',
    'esac',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
  };

  const sourceOnlyCommands = [
    ['node', '-e', 'console.log("source-only")'],
    ['nodejs', 'source-only.mjs'],
    ['cat', 'source-only.txt'],
  ];
  for (const commandArgs of sourceOnlyCommands) {
    const result = spawnSync('/bin/sh', [launcher, '--', ...commandArgs], { cwd: repoRoot, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${commandArgs.join(' ')}\n${result.stderr}\n${result.stdout}`);
    assert.match(result.stdout, /source-only:/);
    assert.doesNotMatch(result.stdout, /remote_dependency_bootstrap\.mjs/);
  }
  const dependencyCommands = [
    ['yarn', '-s', 'custom:script'],
    ['vitest', 'run', 'owner.test.ts'],
    ['tsc', '--noEmit'],
    ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit'],
    ['node', 'node_modules/vitest/vitest.mjs', 'run', 'owner.test.ts'],
    ['nodejs', 'node_modules/vitest/vitest.mjs', 'run', 'owner.test.ts'],
    ['node', '--test', 'source-only.test.mjs'],
    ['node', '--test', 'apps/stack/scripts/utils/auth/auth.test.mjs'],
    ['nodejs', '--test', 'apps/stack/scripts/utils/auth/auth.test.mjs'],
  ];
  for (const commandArgs of dependencyCommands) {
    const result = spawnSync('/bin/sh', [launcher, '--', ...commandArgs], { cwd: repoRoot, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${commandArgs.join(' ')}\n${result.stderr}\n${result.stdout}`);
    assert.match(result.stdout, /after-bootstrap:/);
    assert.match(result.stdout, /remote_dependency_bootstrap\.mjs/);
  }

  const sourceTest = spawnSync('/bin/sh', [launcher, '--', 'corepack', 'yarn', '--cwd', 'apps/cli', '-s', 'vitest:local', 'run', 'arbitrary.test.ts'], {
    cwd: repoRoot, env, encoding: 'utf8',
  });
  assert.equal(sourceTest.status, 0, `${sourceTest.stderr}\n${sourceTest.stdout}`);
  assert.match(sourceTest.stdout, /--validation-kind=source-test/);

  const integrationTest = spawnSync('/bin/sh', [launcher, '--script=test:integration:local'], {
    cwd: join(repoRoot, 'apps/cli'), env, encoding: 'utf8',
  });
  assert.equal(integrationTest.status, 0, `${integrationTest.stderr}\n${integrationTest.stdout}`);
  assert.match(integrationTest.stdout, /remote_validation_preparation\.mjs/);
  assert.match(integrationTest.stdout, /--validation-kind=runtime/);

  const typed = spawnSync('/bin/sh', [launcher, '--script=typecheck:local'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(typed.status, 0, `${typed.stderr}\n${typed.stdout}`);
  assert.match(typed.stdout, /typed-after-bootstrap/);
  assert.match(typed.stdout, /remote_dependency_bootstrap\.mjs/);
  assert.match(typed.stdout, /node .*remote_dependency_bootstrap\.mjs/);
  assert.doesNotMatch(typed.stdout, /corepack .*yarn .*node .*remote_dependency_bootstrap\.mjs/);
  assert.match(typed.stdout, /HAPPIER_STACK_PM_CACHE_BASE_DIR.*remote\/home\/cache/);

  const componentTyped = spawnSync('/bin/sh', [launcher, '--script=typecheck:local'], {
    cwd: join(repoRoot, 'apps', 'cli'),
    env,
    encoding: 'utf8',
  });
  assert.equal(componentTyped.status, 0, componentTyped.stderr);
  assert.match(componentTyped.stdout, /typed-after-preparation/);
  assert.match(componentTyped.stdout, /remote_validation_preparation\.mjs/);
  assert.match(componentTyped.stdout, /--validation-kind=typecheck/);

  for (const runtime of ['node', 'nodejs']) {
    const relativeCompiler = spawnSync('/bin/sh', [launcher, '--', runtime, '../../scripts/workspaces/runTypeScriptCli.mjs', '--noEmit'], {
      cwd: join(repoRoot, 'apps', 'cli'), env, encoding: 'utf8',
    });
    assert.equal(relativeCompiler.status, 0, `${relativeCompiler.stderr}\n${relativeCompiler.stdout}`);
    assert.match(relativeCompiler.stdout, /typescript-after-bootstrap:/);
    assert.match(relativeCompiler.stdout, /remote_validation_preparation\.mjs/);
    assert.match(relativeCompiler.stdout, /--validation-kind=typecheck/);
  }

  const composedVitest = spawnSync('/bin/sh', [
    launcher,
    '--',
    'yarn',
    '--cwd',
    'packages/tests',
    'node',
    'scripts/run-vitest-with-heartbeat.mjs',
    '--config',
    'vitest.core.slow.config.ts',
    'suites/example.slow.e2e.test.ts',
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(composedVitest.status, 0, composedVitest.stderr);
  assert.match(composedVitest.stdout, /vitest-after-preparation/);
  assert.match(composedVitest.stdout, /remote_validation_preparation\.mjs/);
  assert.match(composedVitest.stdout, /--component-relative-dir=packages\/tests/);
  assert.doesNotMatch(composedVitest.stdout, /--maxWorkers/);

  const cwdVitest = spawnSync('/bin/sh', [
    launcher,
    '--',
    'corepack',
    'yarn',
    '--cwd',
    'apps/ui',
    'vitest:local',
    'run',
    'sources/example.test.ts',
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(cwdVitest.status, 0, cwdVitest.stderr);
  assert.match(cwdVitest.stdout, /cwd-vitest-after-preparation/);
  assert.match(cwdVitest.stdout, /--component-relative-dir=apps\/ui/);

  const directPluginCheck = spawnSync('/bin/sh', [
    launcher,
    '--',
    'node',
    '--experimental-strip-types',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts',
    '--mode',
    'check',
    '--scope',
    'projections',
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(directPluginCheck.status, 0, directPluginCheck.stderr);
  assert.match(directPluginCheck.stdout, /plugin-generator-check-after-preparation/);
  assert.match(directPluginCheck.stdout, /--component-relative-dir=apps\/cli/);

  const pluginProjectionScript = spawnSync('/bin/sh', [
    launcher,
    '--script=test:migration:bundled-plugin-projections',
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(pluginProjectionScript.status, 0, pluginProjectionScript.stderr);
  assert.match(pluginProjectionScript.stdout, /plugin-projection-script-after-preparation/);
  assert.match(pluginProjectionScript.stdout, /--component-relative-dir=apps\/cli/);

  const migrationGovernance = spawnSync('/bin/sh', [
    launcher,
    '--script=test:migration:governance',
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(migrationGovernance.status, 0, migrationGovernance.stderr);
  assert.match(migrationGovernance.stdout, /migration-governance-after-preparation/);
  assert.match(migrationGovernance.stdout, /--component-relative-dir=apps\/cli/);


  for (const flag of ['HAPPIER_STACK_SKIP_REFRESH_DEPS', 'HAPPIER_STACK_DISABLE_REFRESH_DEPS']) {
    for (const explicit of [false, true]) {
      const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=mac2',
        ...(explicit ? [`--env=${flag}=1`] : []), '--', 'vitest', 'run', 'owner.test.ts'], {
        cwd: repoRoot, env: { ...env, [flag]: explicit ? '0' : '1' }, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      const beforeBootstrap = result.stdout.split('remote_dependency_bootstrap.mjs')[0].replaceAll("'\"'\"'", "'");
      const assignments = [...beforeBootstrap.matchAll(new RegExp(`export ${flag}='([^']*)'`, 'g'))];
      assert.equal(assignments.at(-1)?.[1], '1', 'no-refresh policy must reach bootstrap, including explicit overrides');
    }
  }

  const provenanceLines = (await readFile(
    join(stackDir, 'dev-target-command-load-native', 'provenance.jsonl'),
    'utf8',
  )).trim().split('\n').map((line) => JSON.parse(line));
  const admittedClasses = provenanceLines
    .filter((entry) => entry.phase === 'admitted')
    .map((entry) => entry.commandClass);
  assert.deepEqual(admittedClasses, [
    ...sourceOnlyCommands.map(() => 'unclassified'),
    ...dependencyCommands.map((args) => args.includes('custom:script') ? 'unclassified'
      : args.some(arg => arg.startsWith('apps/stack/')) ? 'targeted-validation' : 'full-validation'),
    'targeted-validation',
    'targeted-validation',
    'full-validation',
    'targeted-validation',
    'targeted-validation',
    'targeted-validation',
    'targeted-validation',
    'targeted-validation',
    'targeted-validation',
    'targeted-validation',
    'targeted-validation',
    ...Array(4).fill('full-validation'),
  ]);
  assert.equal(provenanceLines.filter((entry) => entry.phase === 'completed').length, admittedClasses.length);
  assert.equal(provenanceLines.every((entry) => entry.schemaVersion === 1), true);
  assert.equal(provenanceLines.every((entry) => !('commandArgs' in entry)), true);
  assert.equal(provenanceLines.every((entry) => (
    entry.phase !== 'admitted' || entry.activeClassReservations === 0
  )), true);
  assert.deepEqual(
    {
      runQueue: provenanceLines[0].runQueue,
      memAvailableKiB: provenanceLines[0].memAvailableKiB,
      swapUsedKiB: provenanceLines[0].swapUsedKiB,
      memoryPsiAvg10: provenanceLines[0].memoryPsiAvg10,
      swapInPages: provenanceLines[0].swapInPages,
      platform: provenanceLines[0].platform,
    },
    {
      runQueue: 2,
      memAvailableKiB: 48_000_000,
      swapUsedKiB: 1_000,
      memoryPsiAvg10: 0.2,
      swapInPages: 4,
      platform: 'linux',
    },
  );
  const diskRefusal = spawnSync('/bin/sh', [launcher, '--', 'yarn', '-s', 'custom:script'], {
    cwd: repoRoot, env: { ...env, REFUSE_DEPENDENCY_DISK: '1' }, encoding: 'utf8',
  });
  assert.equal(diskRefusal.status, 76, diskRefusal.stderr);
  assert.doesNotMatch(diskRefusal.stdout, /custom-after-bootstrap/);
});

test('queue policy native launcher delegates dependency refresh waiting to the remote lock owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-busy-dependencies-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const dependencyBusyMarker = join(root, 'dependency-busy');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeFile(dependencyBusyMarker, '1\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    "dependency_direct_commands='node'",
    "dependency_corepack_subcommands=''",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='mac'",
    "target_1_ssh='mac-host'",
    "target_1_ssh_config=''",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nprintf "local-node:%s\\n" "$*"\n');
  await executable(join(binDir, 'tsc'), '#!/bin/sh\nprintf "local-tsc:%s\\n" "$*"\n');
  await executable(
    join(binDir, 'mutagen'),
    '#!/bin/sh\nprintf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"\n',
  );
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in',
    '  *getconf*) printf "8 1 0.5 22000000 20 0 36000000 72000000 0 0 0 0 0 0 0 linux\\n" ;;',
    `  *dependency-install.lock*) [ -f "${dependencyBusyMarker}" ] && exit 75; exit 0 ;;`,
    '  *command\\ -v*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *remote_dependency_bootstrap.mjs*) printf "remote-node:%s\\n" "$*" ;;',
    '  *) printf "unexpected-remote:%s\\n" "$*"; exit 44 ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'tsc', '--version'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      DBUS_SESSION_BUS_ADDRESS: '',
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected mac /);
  assert.doesNotMatch(result.stderr, /running locally/i);
  assert.match(result.stdout, /remote-node:/);
  assert.doesNotMatch(result.stdout, /unexpected-remote/);

});

for (const [entry, signal, cancelUnavailable] of [['native', 'SIGTERM'], ['native', 'SIGHUP'], ['native', 'SIGKILL'], ['JavaScript entry', 'SIGHUP'], ['JavaScript entry', 'SIGKILL'], ['native', 'SIGTERM', true]]) {
test(`${entry} launcher ${signal} cancellation terminates a remote descendant that ignores SIGTERM${cancelUnavailable ? ' and retains custody after failed remote cancellation' : ''}`, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-remote-cancel-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stacks', 'repo-test');
  const machineHome = join(root, 'machine-home');
  const configPath = join(stackDir, 'dev-targets.json');
  const startedMarker = join(root, 'remote-started');
  const childPidPath = join(root, 'remote-child.pid');
  const runtimeDir = join(root, 'runtime');
  const cancelFailure = join(root, 'cancel-unavailable');
  let remoteChildPid = null;
  t.after(async () => {
    if (remoteChildPid) {
      try { process.kill(remoteChildPid, 'SIGKILL'); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  if (cancelUnavailable) await writeFile(cancelFailure, 'unavailable\n');
  await writeFile(configPath, JSON.stringify({ version: 1, targets: [{
    name: 'linux', platform: 'posix', ssh: 'linux-host', repoDir: repoRoot,
    cliHomeDir: machineHome, remotePath: [binDir, '/usr/bin', '/bin'],
  }] }), 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${machineHome}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    '  list) printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3" ;;',
    '  flush) exit 0 ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'remote-ignore-term'), [
    '#!/bin/sh',
    "trap '' TERM",
    'printf "%s\\n" "$$" > "$REMOTE_CHILD_PID_PATH"',
    ': > "$REMOTE_STARTED_MARKER"',
    'printf "remote-fixture-ready\\n"',
    'while :; do sleep 1; done',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'control_path=',
    'previous=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -S ]; then control_path=$argument; fi',
    '  previous=$argument',
    'done',
    'case "$*" in',
    '  *" cancel "*) [ ! -f "$REMOTE_CANCEL_FAILURE" ] || exit 1; for argument in "$@"; do remote_command=$argument; done; exec /bin/sh -c "$remote_command" ;;',
    '  *getconf*) printf "8 0.1 0.8 22000000 20 0 18000000 25000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) [ -f "$control_path" ] ;;',
    '  *-MNf*) mkdir -p "${control_path%/*}"; : > "$control_path" ;;',
    '  *)',
    '    remote_command=',
    '    for ssh_argument in "$@"; do remote_command=$ssh_argument; done',
    '    /bin/sh -c "$remote_command"',
    '    ;;',
    'esac',
    '',
  ].join('\n'));

  const child = entry === 'native'
    ? spawn('/bin/sh', [launcher, '--', 'remote-ignore-term'], spawnOptions())
    : spawn(process.execPath, [join(repoRoot, 'apps/stack/scripts/dev_targets.mjs'), 'exec', 'auto', '--', 'remote-ignore-term'], spawnOptions());
  function spawnOptions() { return {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      HAPPIER_STACK_HOME_DIR: join(root, 'home'),
      HAPPIER_STACK_REPO_DIR: '',
      HAPPIER_STACK_ENV_FILE: '',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
      PATH: `${binDir}:${process.execPath.slice(0, process.execPath.lastIndexOf('/'))}:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin`,
      REMOTE_CHILD_PID_PATH: childPidPath,
      REMOTE_STARTED_MARKER: startedMarker,
      REMOTE_CANCEL_FAILURE: cancelFailure,
      TMPDIR: root,
      XDG_RUNTIME_DIR: runtimeDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }; }
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolveReady, reject) => {
    let stdout = '';
    const cleanup = () => {
      child.stdout.off('data', observe);
      child.off('error', failed);
      child.off('exit', ended);
    };
    const observe = chunk => {
      stdout += String(chunk);
      if (stdout.includes('remote-fixture-ready\n')) { cleanup(); resolveReady(); }
    };
    const failed = error => { cleanup(); reject(error); };
    const ended = (code, signal) => {
      cleanup();
      reject(new Error(`remote fixture exited before readiness (code=${code}, signal=${signal}): ${stderr}`));
    };
    child.stdout.on('data', observe);
    child.once('error', failed);
    child.once('exit', ended);
  });
  try {
    await ready;
    await readFile(startedMarker).catch((error) => assert.fail(`remote fixture did not start: ${stderr}\n${error}`));
    remoteChildPid = Number((await readFile(childPidPath, 'utf8')).trim());
    assert.ok(Number.isInteger(remoteChildPid) && remoteChildPid > 0);

    child.kill(signal);
    const { code: exitCode } = await exited;
    assert.equal(exitCode, signal === 'SIGKILL' ? null : signal === 'SIGHUP' ? 129 : 130, stderr);
    for (let attempt = 0; attempt < 250; attempt += 1) {
      try {
        process.kill(remoteChildPid, 0);
        const state = spawnSync('ps', ['-o', 'stat=', '-p', String(remoteChildPid)], { encoding: 'utf8' });
        if (state.status === 0 && state.stdout.trim().startsWith('Z')) {
          remoteChildPid = null;
          break;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      } catch (error) {
        if (error?.code === 'ESRCH') {
          remoteChildPid = null;
          break;
        }
        throw error;
      }
    }
    assert.equal(remoteChildPid, null, 'remote descendant survived launcher cancellation');
    if (entry === 'native' && signal === 'SIGKILL') {
      // SIGKILL runs no trap. The next dispatch reclaims what the killed
      // controller created, once its recorded owner is provably retired.
      const cache = join(stackDir, 'dev-target-command-load-native');
      const leaked = async () => (await readdir(cache))
        .filter(name => /^(?:remote-custody|authoritative-ssh|admission-error)\.tmp\./.test(name));
      assert.ok((await leaked()).length > 0, 'the killed controller left its temporaries');
      const next = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/true'], { ...spawnOptions(), encoding: 'utf8' });
      assert.equal(next.status, 0, next.stderr);
      assert.deepEqual(await leaked(), [], 'a later dispatch reclaims a killed controller\'s temporaries');
    }
    if (cancelUnavailable) {
      // User contract: retain custody until cancellation succeeds or the
      // remote is proven gone, even when the lifetime pipe also closes.
      const cache = join(stackDir, 'dev-target-command-load-native');
      const reservations = (await readdir(cache)).filter(name => name.startsWith('linux.active.'));
      assert.equal(reservations.length, 1, 'failed cancellation must retain the dispatch reservation');
      const retained = join(cache, reservations[0]);
      const failedReap = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/true'], { ...spawnOptions(), encoding: 'utf8' });
      await access(retained).catch(() => assert.fail(`failed orphan cancellation lost custody: ${failedReap.stderr}`));
      await unlink(cancelFailure);
      const reaped = spawnSync('/bin/sh', [launcher, '--', '/usr/bin/true'], { ...spawnOptions(), encoding: 'utf8' });
      assert.equal(reaped.status, 0, reaped.stderr);
      assert.match(reaped.stderr, /reaping remote execution/);
      assert.equal(await access(retained).then(() => true, () => false), false,
        'successful cancellation or positive remote absence must retire the old reservation');
    }
  } finally {
    if (child.exitCode == null) child.kill('SIGKILL');
  }
});
}

test('native launcher cancels only its remote execution after an authoritative SSH connection is lost', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-ssh-loss-'));
  const binDir = join(root, 'bin');
  const stackDir = join(root, 'stack');
  const machineHome = join(root, 'machine-home');
  const configPath = join(stackDir, 'dev-targets.json');
  const startedMarker = join(root, 'remote-started');
  const childPidPath = join(root, 'remote-child.pid');
  const cancelArgsPath = join(root, 'cancel-ssh-args');
  const runtimeDir = join(root, 'runtime');
  const neighbor = spawn('/bin/sleep', ['300'], { stdio: 'ignore' });
  let remoteChildPid = null;
  t.after(async () => {
    if (remoteChildPid) {
      try { process.kill(remoteChildPid, 'SIGKILL'); } catch {}
    }
    if (neighbor.exitCode == null) neighbor.kill('SIGTERM');
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(configPath, '{"version":1,"targets":[]}\n', 'utf8');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='0'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    `target_1_repo_dir='${repoRoot}'`,
    `target_1_cli_home='${machineHome}'`,
    `target_1_remote_path='${binDir}:/usr/bin:/bin'`,
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    '  list) printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3" ;;',
    '  flush) exit 0 ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'remote-ignore-term'), [
    '#!/bin/sh',
    "trap '' TERM",
    'printf "%s\\n" "$$" > "$REMOTE_CHILD_PID_PATH"',
    ': > "$REMOTE_STARTED_MARKER"',
    'while :; do sleep 1; done',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'control_path=',
    'error_log=',
    'previous=',
    'for argument in "$@"; do',
    '  if [ "$previous" = -S ]; then control_path=$argument; fi',
    '  if [ "$previous" = -E ]; then error_log=$argument; fi',
    '  previous=$argument',
    '  remote_command=$argument',
    'done',
    'case "$*" in',
    '  *getconf*) printf "8 0.1 0.8 22000000 20 0 18000000 25000000 0 0 0 0 0 0 0 linux\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-O\\ check*) [ -f "$control_path" ] ;;',
    '  *-MNf*) mkdir -p "${control_path%/*}"; : > "$control_path" ;;',
    '  *remote-ignore-term*)',
    '    exec 3<&0',
    '    /bin/sh -c "$remote_command" >/dev/null 2>&1 <&3 &',
    '    attempt=0',
    '    while [ ! -f "$REMOTE_STARTED_MARKER" ] && [ "$attempt" -lt 250 ]; do sleep 0.02; attempt=$((attempt + 1)); done',
    '    [ -f "$REMOTE_STARTED_MARKER" ] || exit 97',
    // OpenSSH's own keepalive expiry diagnostic (clientloop.c), sent to -E.
    '    [ -z "$error_log" ] || printf "Timeout, server linux-host not responding.\\r\\n" >> "$error_log"',
    '    exit 255',
    '    ;;',
    '  *) printf "%s\\n" "$*" > "$REMOTE_CANCEL_ARGS_PATH"; /bin/sh -c "$remote_command" ;;',
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'remote-ignore-term'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_EXEC_CONFIG_PATH: configPath,
      HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
      PATH: `${binDir}:/usr/bin:/bin`,
      REMOTE_CHILD_PID_PATH: childPidPath,
      REMOTE_STARTED_MARKER: startedMarker,
      REMOTE_CANCEL_ARGS_PATH: cancelArgsPath,
      TMPDIR: root,
      XDG_RUNTIME_DIR: runtimeDir,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 255, result.stderr);
  // A dead peer is a named terminal failure, never a hang or a silent 255,
  // and AUTO placement (including re-dispatched coalesced followers) skips it.
  assert.match(result.stderr, /\[preferred-execution\] linux target unreachable \(keepalive\)/);
  const unavailable = await readFile(join(stackDir, 'dev-target-command-load-native', 'linux.cache'), 'utf8');
  assert.match(unavailable, / dispatch-ssh$/m);
  remoteChildPid = Number((await readFile(childPidPath, 'utf8')).trim());
  assert.ok(Number.isInteger(remoteChildPid) && remoteChildPid > 0);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      process.kill(remoteChildPid, 0);
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    } catch (error) {
      if (error?.code === 'ESRCH') {
        remoteChildPid = null;
        break;
      }
      throw error;
    }
  }
  assert.equal(remoteChildPid, null, 'remote descendant survived the SSH failure');
  const custodyEvents = result.stderr.split('\n').filter(line => line.startsWith('[preferred-execution] custody_signal '))
    .map(line => JSON.parse(line.slice('[preferred-execution] custody_signal '.length)));
  assert.ok(custodyEvents.some(event => event.reason === 'custody_cancel' && event.signal === 'TERM'
    && event.initiating_execution_id === event.execution_id), 'explicit cancellation must preserve attributed custody stderr on the controller');
  assert.doesNotThrow(() => process.kill(neighbor.pid, 0), 'an unrelated process was terminated');
  const cancelArgs = await readFile(cancelArgsPath, 'utf8');
  assert.match(cancelArgs, /ControlPath=none/);
  // SYSTEMIC-DELETE step 9: dispatch/cancel use the worker's configured
  // keepalive rather than overriding it with launcher-wide values.
  assert.doesNotMatch(cancelArgs, /ServerAlive(?:Interval|CountMax)=/);
});

test('native launcher executes locally when configured command targets are not POSIX', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-native-local-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  await mkdir(binDir, { recursive: true });
  await mkdir(stackDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "target_count='0'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'probe-command'), '#!/bin/sh\nprintf "local:%s\\n" "$1"\n');

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'local:ok\n');
});

test('native launcher exact target blocks dispatch when a clean cached probe is followed by a problem-bearing post-flush inspection', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-postflush-problem-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const remoteMarker = join(root, 'remote-command-ran');
  const localMarker = join(root, 'local-command-ran');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'openssh'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  const cachedAt = Math.floor(Date.now() / 1_000);
  await writeFile(join(cacheDir, 'linux.cache'), `${cachedAt} 1 0.000000 4\n`);
  await writeFile(join(cacheDir, `linux.command.${probeCommandCacheKey}.cache`), `${cachedAt} 1 ready \n`);
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_sync_name='named-linux-sync'",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'probe-command'), `#!/bin/sh\n: > "${localMarker}"\nprintf 'local:%s\\n' "$*"\n`);
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    `  flush) exit 0 ;;`,
    '  list) printf "%s|Watching|false|true|1|0/0|1/0|true|1|0/0|0/0|active|2|ok|0|0\\n" "$3"; exit 0 ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "4 0 0.5\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    `  *) : > "${remoteMarker}"; printf 'remote:%s\\n' "$*" ;;`,
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /sync flush failed|synchronization.*unhealthy|transition/i);
  await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });
  await assert.rejects(readFile(localMarker), { code: 'ENOENT' });
});

test('startup and explicit sync share the command dispatch barrier and preserve newer source bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-causal-flush-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const runtime = nativeFixtureRuntime(stackDir);
  const syncControlDir = `/tmp/happier-sync-control-${process.getuid()}${dirname(runtime.dataDir)}/hstack-control`;
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const sourceBytes = join(root, 'source-bytes');
  const mirrorBytes = join(root, 'mirror-bytes');
  const firstFlushStarted = join(root, 'first-flush-started');
  const releaseFirstFlush = join(root, 'release-first-flush');
  const flushLog = join(root, 'flush-log');
  const startupLock = join(syncControlDir, 'happier-linux.lock');
  const queuedLog = join(root, 'queued');
  const releaseLock = join(root, 'release-lock');
  const children = [];
  const outputs = [];
  t.after(async () => {
    await Promise.all([writeFile(releaseLock, ''), writeFile(releaseFirstFlush, '')]);
    for (const child of children) {
      if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM');
    }
    await rm(root, { recursive: true, force: true });
    await rm(`/tmp/happier-sync-control-${process.getuid()}${root}`, { recursive: true, force: true });
  });

  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await mkdir(syncControlDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeFile(sourceBytes, 'X\n');
  const cachedAt = Math.floor(Date.now() / 1_000);
  await writeFile(join(cacheDir, 'linux.cache'), `${cachedAt} 1 0.000000 4\n`);
  await writeFile(join(cacheDir, `linux.command.${probeCommandCacheKey}.cache`), `${cachedAt} 1 ready \n`);
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_sync_name='happier-linux'",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    `  flush) cp "${sourceBytes}" "${mirrorBytes}"; tr -d '\\n' < "${mirrorBytes}" >> "${flushLog}"; printf '\\n' >> "${flushLog}"; if grep -qx X "${mirrorBytes}" && [ ! -e "${releaseFirstFlush}" ]; then : > "${firstFlushStarted}"; while [ ! -e "${releaseFirstFlush}" ]; do sleep 0.02; done; fi ;;`,
    '  list) if [ "$5" = "{{json .}}" ]; then printf \'[{"name":"happier-linux","paused":false,"status":"watching","successfulCycles":2,"alpha":{"connected":true,"scanned":true},"beta":{"connected":true,"scanned":true}}]\\n\'; else printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|2|ok|0|0\\n" "$3"; fi ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *getconf*) printf "8 4 1 10000000 1 0 28000000 28000000 0 0 0 0 0 0 0 linux\\n28000000 0 28000000 0\\n-\\n" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    `  *) printf 'mirror:'; cat "${mirrorBytes}" ;;`,
    'esac',
    '',
  ].join('\n'));

  const env = {
    ...executionNeutralEnv,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
    DBUS_SESSION_BUS_ADDRESS: '',
  };
  // Observe the external flock boundary; all domain and admission logic is real.
  await executable(join(binDir, 'flock'), `#!/bin/sh\ncase "$*" in *--locked-sync-flush*) printf 'queued\\n' >> ${JSON.stringify(queuedLog)} ;; esac\nexec /usr/bin/flock "$@"\n`);
  const launch = (label) => {
    const child = spawn(
      '/bin/sh',
      [launcher, '--allow-target', '--target=linux', '--', 'probe-command', label],
      { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    children.push(child);
    return child;
  };
  const collect = (child) => new Promise((resolveResult) => {
    const output = { stdout: '', stderr: '' };
    outputs.push(output);
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    child.once('exit', (code, signal) => resolveResult({ code, signal, ...output }));
  });
  const waitForFile = async (path) => {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      try {
        await access(path);
        return;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
    }
    throw new Error(`timed out waiting for ${path}: ${JSON.stringify(outputs)}`);
  };

  const first = launch('first');
  const firstResult = collect(first);
  await waitForFile(firstFlushStarted);
  await writeFile(sourceBytes, 'Y\n');
  const second = launch('second');
  const secondResult = collect(second);
  await writeFile(releaseFirstFlush, 'release\n');

  const [firstCompleted, secondCompleted] = await Promise.all([firstResult, secondResult]);
  assert.equal(firstCompleted.code, 0, firstCompleted.stderr);
  assert.equal(secondCompleted.code, 0, secondCompleted.stderr);
  assert.equal(secondCompleted.stdout, 'mirror:Y\n');
  assert.deepEqual((await readFile(flushLog, 'utf8')).trim().split('\n'), ['X', 'Y']);

  const held = spawn('/usr/bin/flock', [startupLock, 'sh', '-c', `: > ${JSON.stringify(root)}/lock-held; while [ ! -e ${JSON.stringify(releaseLock)} ]; do sleep 0.02; done`], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(held);
  const heldResult = collect(held);
  await waitForFile(join(root, 'lock-held'));
  await writeFile(sourceBytes, 'Z\n');
  await writeFile(queuedLog, '');
  const startup = flushDevTargetSync({ target: { name: 'linux' }, env: { ...env, MUTAGEN_DATA_DIRECTORY: runtime.dataDir } });
  const explicit = syncDevTarget({ target: { name: 'linux' }, stackBaseDir: stackDir, env });
  const command = collect(launch('shared'));
  let prematureDispatch;
  try {
    for (let attempt = 0; attempt < 250; attempt++) {
      if ((await readFile(queuedLog, 'utf8')).trim().split('\n').filter(Boolean).length >= 3) break;
      await new Promise(resolveWait => setTimeout(resolveWait, 20));
    }
    assert.equal((await readFile(queuedLog, 'utf8')).trim().split('\n').filter(Boolean).length, 3, 'all three callers reached lock admission before release');
    prematureDispatch = (await readFile(flushLog, 'utf8')).trim().split('\n');
  } finally {
    await writeFile(releaseLock, '');
  }
  const [, , completed] = await Promise.all([startup, explicit, command, heldResult]);
  assert.deepEqual(prematureDispatch, ['X', 'Y'], 'all paths must wait behind the same session barrier');
  assert.equal(completed.code, 0, completed.stderr);
  assert.equal(completed.stdout, 'mirror:Z\n');
  assert.deepEqual((await readFile(flushLog, 'utf8')).trim().split('\n'), ['X', 'Y', 'Z'], 'all pre-start demands share one fresh flush');
});


test('native launcher flushes an automatically selected mirror and retries another target after a flush failure', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-moving-mirror-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const remoteMarker = join(root, 'remote-command-ran');
  const localMarker = join(root, 'local-command-ran');
  const flushMarker = join(root, 'mutagen-flush-ran');
  const freshMarker = `${remoteMarker}.fresh`;
  t.after(async () => await rm(root, { recursive: true, force: true }));

  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  await writeFile(join(cacheDir, 'provenance.jsonl'), '');
  const cachedAt = Math.floor(Date.now() / 1_000);
  await writeFile(join(cacheDir, 'linux.cache'), `${cachedAt} 1 0.000000 4\n`);
  await writeFile(join(cacheDir, `linux.command.${probeCommandCacheKey}.cache`), `${cachedAt} 1 ready \n`);
  await writeFile(join(cacheDir, 'mac2.cache'), `${cachedAt} 1 0.500000 4\n`);
  await writeFile(join(cacheDir, `mac2.command.${probeCommandCacheKey}.cache`), `${cachedAt} 1 ready \n`);
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='error'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='2'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_sync_name='named-linux-sync'",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    "target_2_name='mac2'",
    "target_2_ssh='mac2-host'",
    "target_2_ssh_config=''",
    "target_2_sync_name='named-mac2-sync'",
    "target_2_repo_dir='/remote/repo'",
    "target_2_cli_home='/remote/home'",
    "target_2_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'probe-command'), `#!/bin/sh\n: > "${localMarker}"\nprintf 'local:%s\\n' "$*"\n`);
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'if [ "$2" = "list" ]; then',
    '  if [ "$3" = --template ]; then printf "[]\\n"; exit 0; fi',
    '  printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|2|ok|0|0\\n" "$3"',
    '  exit 0',
    'fi',
    'if [ "$2" != flush ]; then exit 0; fi',
    `printf '%s\\n' "$3" >> "${flushMarker}"`,
    'case "$3" in named-linux-sync|happier-*-linux) exit 73 ;; esac',
    `: > "${freshMarker}"`,
    'exit 0',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    // The joint probe observes tools and load on the same SSH request. Return
    // its real telemetry shape rather than relying on legacy keyless caches.
    'case "$*" in *getconf*) case "$*" in *linux-host*) sample_load=0 ;; *) sample_load=2 ;; esac; printf "4 %s 1 10000000 1 0 28000000 28000000 0 0 0 0 0 0 0 linux\\n28000000 0 28000000 0\\n-\\n" "$sample_load"; exit 0 ;; esac',
    'case "$*" in *"&& command -v "*) exit 0 ;; esac',
    `if [ ! -e "${freshMarker}" ]; then printf '%s\\n' 'remote dispatch attempted before sync flush' >&2; exit 74; fi`,
    'case "$*" in',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    `  *) : > "${remoteMarker}"; printf 'remote:%s\\n' "$*" ;;`,
    'esac',
    '',
  ].join('\n'));

  const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env: {
      ...executionNeutralEnv,
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /selected linux /);
  assert.match(result.stderr, /selected mac2 /);
  assert.match(result.stdout, /remote:.*probe-command.*ok/);
  assert.deepEqual((await readFile(flushMarker, 'utf8')).trim().split('\n'), [
    'named-linux-sync',
    'named-mac2-sync',
  ]);
  await readFile(remoteMarker);
  await assert.rejects(readFile(localMarker), { code: 'ENOENT' });

  await t.test('AUTO retains prerequisite exclusions after another host fails synchronization', async () => {
    const originalSsh = await readFile(join(binDir, 'ssh'), 'utf8');
    const originalMutagen = await readFile(join(binDir, 'mutagen'), 'utf8');
    const prerequisiteFailed = join(root, 'prerequisite-failed');
    const probes = join(root, 'prerequisite-probes');
    try {
      // The OS transport fails mac2's prerequisite once. A later selected-host
      // sync failure expires shared observations without changing this request.
      await executable(join(binDir, 'ssh'), originalSsh.replace('#!/bin/sh', [
        '#!/bin/sh',
        `case "$*" in *mac2-host*getconf*) printf 'probe\\n' >> '${probes}'; if [ ! -e '${prerequisiteFailed}' ]; then : > '${prerequisiteFailed}'; exit 73; fi ;; esac`,
      ].join('\n')));
      await executable(join(binDir, 'mutagen'), originalMutagen.replace('#!/bin/sh', [
        '#!/bin/sh',
        `if [ "$2" = flush ] && [ "$3" = named-linux-sync ]; then rm -f -- '${join(cacheDir, 'mac2.cache')}'; fi`,
      ].join('\n')));
      for (const name of ['linux', 'mac2']) await rm(join(cacheDir, `${name}.cache`), { force: true });
      const result = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'request-exhausted'], {
        cwd: repoRoot, encoding: 'utf8',
        env: { ...executionNeutralEnv, HOME: root, XDG_RUNTIME_DIR: root,
          HAPPIER_STACK_STORAGE_DIR: storageDir, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root },
      });
      assert.notEqual(result.status, 0, 'a failed prerequisite must stay excluded for the entire request');
      assert.match(result.stderr, /HSTACK_EXEC_DISPATCH_REFUSED/);
      assert.match(result.stderr, /mac2=prerequisite/);
      assert.doesNotMatch(result.stdout, /remote:/, 'no payload may start after the pool is exhausted');
      assert.equal((await readFile(probes, 'utf8')).trim().split('\n').length, 1,
        'cache expiry must not re-probe a prerequisite already refused for this request');
    } finally {
      await executable(join(binDir, 'ssh'), originalSsh);
      await executable(join(binDir, 'mutagen'), originalMutagen);
      for (const name of ['linux', 'mac2']) await rm(join(cacheDir, `${name}.cache`), { force: true });
    }
  });

  await t.test('AUTO returns a typed prerequisite failure when local fallback is configured', async () => {
    const projectionPath = join(stackDir, 'dev-target-exec-v1.sh');
    const originalProjection = await readFile(projectionPath, 'utf8');
    const originalSsh = await readFile(join(binDir, 'ssh'), 'utf8');
    try {
      await writeFile(projectionPath, originalProjection.replace("fallback_mode='error'", "fallback_mode='local'"));
      await executable(join(binDir, 'ssh'), originalSsh.replace('#!/bin/sh\n',
        '#!/bin/sh\ncase "$*" in *getconf*) exit 73 ;; esac\n'));
      for (const name of ['linux', 'mac2']) await rm(join(cacheDir, `${name}.cache`), { force: true });
      const exhausted = spawnSync('/bin/sh', [launcher, '--', 'probe-command', 'prerequisite-exhausted'], {
        cwd: repoRoot, encoding: 'utf8',
        env: { ...executionNeutralEnv, HOME: root, XDG_RUNTIME_DIR: root,
          HAPPIER_STACK_STORAGE_DIR: storageDir, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root },
      });
      assert.notEqual(exhausted.status, 0);
      assert.match(exhausted.stderr, /HSTACK_EXEC_DISPATCH_REFUSED/);
      assert.doesNotMatch(exhausted.stdout, /remote:|local:/);
    } finally {
      await writeFile(projectionPath, originalProjection);
      await executable(join(binDir, 'ssh'), originalSsh);
      for (const name of ['linux', 'mac2']) await rm(join(cacheDir, `${name}.cache`), { force: true });
    }
  });

  // The same public retry must retain an authoritative sibling source, not
  // restart against the executor checkout after the first target fails.
  const sibling = await mkdtemp(join(dirname(repoRoot), 'hstack-sibling-retry-'));
  t.after(() => rm(sibling, { recursive: true, force: true }));
  await writeFile(join(sibling, 'package.json'), '{}');
  await writeFile(join(sibling, 'pnpm-lock.yaml'), '');
  await writeFile(join(sibling, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n');
  const configPath = join(stackDir, 'dev-targets.json');
  await writeFile(configPath, JSON.stringify({ version: 3,
    targets: ['linux', 'mac2'].map(name => ({ name, platform: 'posix', ssh: `${name}-host`, repoDir: '/remote/repo', cliHomeDir: '/remote/home' })),
    commandExecution: { mode: 'auto', targets: ['linux', 'mac2'], fallback: 'error' },
  }));
  const env = { ...executionNeutralEnv, HOME: root, XDG_RUNTIME_DIR: root, HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_EXEC_CONFIG_PATH: configPath, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root };
  const prepared = await prepareCommandRepository({ configPath, repoRoot: sibling, executorRepoRoot: repoRoot, synchronize: false, env });
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: dirname(prepared.path), sourceDir: sibling, env });
  await mkdir(dirname(runtime.projectFile), { recursive: true });
  await writeFile(runtime.projectFile, renderMutagenProject({ sourceDir: sibling, targets: prepared.config.targets, config: prepared.config, ownerId: 'dev-target-sync-service' }));
  await writeFile(runtime.syncServiceStateFile, JSON.stringify({ version: 1, state: 'ready', targets: {
    linux: { state: 'ready' }, mac2: { state: 'ready' },
  } }));
  const siblingCache = join(dirname(prepared.path), 'dev-target-command-load-native');
  await mkdir(siblingCache);
  for (const [name, score] of [['linux', 0], ['mac2', 0.5]]) {
    await writeFile(join(siblingCache, `${name}.cache`), `${Math.floor(Date.now() / 1000)} 1 ${score} 4\n`);
    await writeFile(join(siblingCache, `${name}.command.2560848116.cache`), `${Math.floor(Date.now() / 1000)} 1\n`);
  }
  await executable(join(binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  await rm(flushMarker);
  const siblingResult = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--', 'probe-command', 'sibling'], {
    cwd: sibling, env, encoding: 'utf8',
  });
  assert.equal(siblingResult.status, 0, siblingResult.stderr);
  assert.match(siblingResult.stdout, /remote:.*probe-command.*sibling/);
  assert.deepEqual((await readFile(flushMarker, 'utf8')).trim().split('\n'),
    ['linux', 'mac2'].map(name => resolveMutagenSessionName(name, sibling)));
  // An absolute --repo names the command checkout; the caller's cwd elsewhere
  // (normally the executor checkout) runs the command from that checkout's root.
  const fromExecutor = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--', 'probe-command', 'from-executor'], {
    cwd: repoRoot, env, encoding: 'utf8',
  });
  assert.equal(fromExecutor.status, 0, fromExecutor.stderr);
  assert.match(fromExecutor.stdout, /remote:.*probe-command.*from-executor/);
  await t.test('a cold selected replica runs a relative executable from the source seeded at its barrier', async () => {
    const sourceCommand = join(sibling, 'bin/source-relative');
    const replica = join(root, 'seeded-replica');
    await mkdir(dirname(sourceCommand), { recursive: true });
    await executable(sourceCommand, '#!/bin/sh\nprintf "source-current:%s\\n" "$1"\n');
    const originalSsh = await readFile(join(binDir, 'ssh'), 'utf8');
    const originalMutagen = await readFile(join(binDir, 'mutagen'), 'utf8');
    const originalProject = await readFile(runtime.projectFile, 'utf8');
    const originalPreparation = await readFile(runtime.syncServiceStateFile, 'utf8');
    await writeFile(runtime.projectFile, renderMutagenProject({ sourceDir: sibling,
      targets: prepared.config.targets.filter(target => target.name === 'linux'), config: prepared.config,
      ownerId: 'dev-target-sync-service' }));
    await writeFile(runtime.syncServiceStateFile, JSON.stringify({ version: 1, state: 'ready', targets: { linux: { state: 'ready' } } }));
    await executable(join(binDir, 'ssh-base'), originalSsh);
    await executable(join(binDir, 'mutagen-base'), originalMutagen);
    // Model only the external transports: Mutagen materializes the relative
    // executable on flush, and SSH maps its remote cwd onto the fixture root.
    await executable(join(binDir, 'mutagen'), [
      '#!/bin/sh',
      `if [ "$2" = flush ]; then mkdir -p ${posixQuote(join(replica, 'bin'))}; cp ${posixQuote(sourceCommand)} ${posixQuote(join(replica, 'bin/source-relative'))}; fi`,
      `exec ${posixQuote(join(binDir, 'mutagen-base'))} "$@"`,
    ].join('\n'));
    // The shared SSH fixture restores the frame as custody's final operand.
    // Unwrap the login, custody and borrowed dependency view's shell operands.
    const transport = join(binDir, 'seeded-transport.cjs');
    await executable(transport, [
      `#!${process.execPath}`,
      'const { spawnSync } = require("node:child_process");',
      'const args = process.argv.slice(2); const command = args.at(-1) ?? "";',
      'let result;',
      'if (command.includes("remote_execution_custody.sh") && command.includes("./bin/source-relative")) {',
      `  const unquote = value => value.replaceAll(${JSON.stringify(`'"'"'`)}, "'");`,
      "  const login = /^exec bash -lc '(.*)'$/s.exec(command);",
      "  const custody = / bash -c '(.*)'$/s.exec(login ? unquote(login[1]) : '');",
      "  const script = custody ? unquote(custody[1]) : '';",
      String.raw`  const borrowed = / exec "\$\{validation_runner\[@\]\}" bash -c '(.*)';$/s.exec(script);`,
      "  const payload = borrowed ? unquote(borrowed[1]) : script;",
      `  if (!payload.includes(${JSON.stringify(`cd -- '/remote/${sibling.split('/').at(-1)}';`)}) || !payload.includes("'./bin/source-relative' 'after-seed'")) {`,
      '    console.error("Expected the seeded replica cwd and relative command in the custody payload");',
      '    process.exit(93);',
      '  }',
      `  result = spawnSync('./bin/source-relative', ['after-seed'], { cwd: ${JSON.stringify(replica)}, stdio: 'inherit' });`,
      '} else {',
      `  result = spawnSync(${JSON.stringify(join(binDir, 'ssh-base'))}, args, { stdio: 'inherit' });`,
      '}',
      'if (result.error) throw result.error; process.exit(result.status ?? 1);',
    ].join('\n'));
    await executable(join(binDir, 'ssh'), `#!/bin/sh\nexec ${posixQuote(transport)} "$@"\n`);
    try {
      const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--allow-target', '--target=mac2', '--', './bin/source-relative', 'after-seed'], {
        cwd: sibling, env, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'source-current:after-seed\n');
    } finally {
      await executable(join(binDir, 'ssh'), originalSsh);
      await executable(join(binDir, 'mutagen'), originalMutagen);
      await writeFile(runtime.projectFile, originalProject);
      await writeFile(runtime.syncServiceStateFile, originalPreparation);
    }
  });
  await t.test('a sibling without local dependencies prepares Protocol only on the executing worker', async () => {
    const protocol = join(sibling, 'packages/protocol');
    const installerLog = join(root, 'controller-installs');
    await mkdir(join(protocol, 'scripts'), { recursive: true });
    await writeFile(join(protocol, 'package.json'), JSON.stringify({ name: '@happier-dev/protocol', type: 'module' }));
    // The target generator needs its own workspace links. A controller-side
    // temporary tools view cannot resolve this private checkout's package ABI.
    await writeFile(join(protocol, 'scripts/generate-exports.mjs'),
      "import '@happier-dev/agents/acpPresets'; export async function prepareProtocolExports() {}\n");
    await executable(join(binDir, 'pnpm'), `#!/bin/sh
      printf 'install\\n' >> ${JSON.stringify(installerLog)}
      exit 98
    `);
    try {
      await assert.rejects(access(join(sibling, 'node_modules')), { code: 'ENOENT' });
      const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--allow-target', '--target=mac2', '--',
        'node', '--test', 'apps/stack/scripts/example.test.mjs'], {
        cwd: repoRoot, env: { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' }, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /remote:/);
      const script = result.stdout.replaceAll(`'"'"'`, "'");
      const bootstrap = script.indexOf('remote_dependency_bootstrap.mjs');
      const exports = script.indexOf('--prepare-protocol-exports');
      const preparation = script.indexOf('remote_validation_preparation.mjs');
      assert.ok(bootstrap >= 0 && exports > bootstrap && preparation > exports,
        'the executing worker must prepare Protocol after dependencies and before workspace validation');
      await assert.rejects(access(join(sibling, 'node_modules')), { code: 'ENOENT' });
      await assert.rejects(access(installerLog), { code: 'ENOENT' });
    } finally {
      await rm(protocol, { recursive: true });
      await rm(join(binDir, 'pnpm'));
    }
  });
  // Bootstrap failures must defeat even a previously healthy command/load
  // cache. Only SSH and Mutagen are fixtures; the --repo composition is real.
  const bootstrapLog = join(root, 'replica-bootstrap-targets');
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    'host=',
    'for arg; do case "$arg" in linux-host|mac2-host) host=$arg ;; esac; done',
    'case "$*" in',
    '  *__HAPPIER_COMMAND_REPLICA_UNMATERIALIZED__*)',
    `    printf '%s\\n' "$host" >> ${JSON.stringify(bootstrapLog)}`,
    '    case "$host:$HSTACK_TEST_REPLICA_FAILURE" in',
    '      linux-host:unreachable) exit 255 ;;',
    '      linux-host:*) printf "%s\\n" "No space left on device" >&2; exit 1 ;;',
    '      mac2-host:all) printf "%s\\n" "Input/output error" >&2; exit 1 ;;',
    '    esac',
    '    exit 0 ;;',
    '  *getconf*) sample_load=2; if [ "$host" = linux-host ]; then sample_load=0; [ "${HSTACK_TEST_WARM_SELECTED-}" != 1 ] || sample_load=36; fi; printf "4 %s 1 10000000 1 0 28000000 28000000 0 0 0 0 0 0 0 linux\\n28000000 0 28000000 0\\n-\\n" "$sample_load" ;;',
    '  *"&& command -v "*) exit 0 ;;',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    '  *) [ "$host" != linux-host ] || exit 255; printf "remote:%s\\n" "$*" ;;',
    'esac',
  ].join('\n'));

  await t.test('warm AUTO prepares only its selected replica despite an unrelated unreachable peer', async () => {
    // SYSTEMIC-INTENT step7: the selected source barrier owns root admission;
    // an unchanged peer is not a root-preparation consumer of this command.
    const project = await readFile(runtime.projectFile, 'utf8');
    const preparation = await readFile(runtime.syncServiceStateFile, 'utf8');
    await writeFile(bootstrapLog, '');
    for (const [name, score] of [['linux', 9], ['mac2', 0.5]]) {
      await writeFile(join(siblingCache, `${name}.cache`), `${Math.floor(Date.now() / 1000)} 1 ${score} 4\n`);
    }
    try {
      const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--', 'probe-command', 'warm-selected'], {
        cwd: sibling, env: { ...env, HSTACK_TEST_REPLICA_FAILURE: 'unreachable', HSTACK_TEST_WARM_SELECTED: '1' }, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /remote:.*warm-selected/);
      assert.deepEqual((await readFile(bootstrapLog, 'utf8')).trim().split('\n'), ['mac2-host'],
        'warm AUTO must perform no root probe against the unrelated worker');
      assert.equal(await readFile(runtime.projectFile, 'utf8'), project,
        'an unrelated unreachable peer must retain its existing project membership');
    } finally {
      await writeFile(runtime.projectFile, project);
      await writeFile(runtime.syncServiceStateFile, preparation);
    }
  });

  await t.test('explicit pin retains existing peer mirrors without bootstrapping them', async () => {
    await writeFile(bootstrapLog, '');
    await writeFile(join(siblingCache, 'mac2.cache'), `${Math.floor(Date.now() / 1000)} 1 0.500000 4\n`);
    const project = await readFile(runtime.projectFile, 'utf8');
    const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--allow-target', '--target=mac2', '--', 'probe-command', 'retained-peer'], {
      cwd: sibling, env, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual((await readFile(bootstrapLog, 'utf8')).trim().split('\n'), ['mac2-host']);
    assert.ok(await readFile(runtime.projectFile, 'utf8') === project, 'pin must retain existing mirror membership');
  });

  await t.test('new explicit replica preserves and resumes an existing active peer without probing it', async () => {
    const peer = prepared.config.targets.find(target => target.name === 'linux');
    await writeFile(runtime.projectFile, renderMutagenProject({ sourceDir: sibling, targets: [peer], config: prepared.config, ownerId: 'dev-target-sync-service' }));
    await writeFile(runtime.syncServiceStateFile, JSON.stringify({ version: 1, state: 'ready', targets: { linux: { state: 'ready' } } }));
    await writeFile(bootstrapLog, '');
    await writeFile(join(siblingCache, 'mac2.cache'), `${Math.floor(Date.now() / 1000)} 1 0.500000 4\n`);
    const originalMutagen = await readFile(join(binDir, 'mutagen'), 'utf8');
    const resumed = join(root, 'retained-peer-resumed');
    const peerName = resolveMutagenSessionName('linux', sibling);
    const fixturePath = join(root, 'retained-mutagen.mjs');
    await writeFile(fixturePath, [
      'import fs from "node:fs";',
      'const args = process.argv.slice(2);',
      `if (args[0] === 'sync' && args[1] === 'resume') fs.appendFileSync(${JSON.stringify(resumed)}, args[2] + '\\n');`,
      `if (args[0] === 'sync' && args[1] === 'list' && args[2] === '--template') console.log(JSON.stringify([{name:${JSON.stringify(peerName)}, identifier:'retained-peer', mode:'one-way-replica', paused:false, alpha:{protocol:'local', path:${JSON.stringify(sibling)}}}]));`,
      'else if (args[0] === "sync" && args[1] === "list") console.log(args[2] + "|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|2|ok|0|0");',
    ].join('\n'));
    await executable(join(binDir, 'mutagen'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixturePath)} "$@"\n`);
    try {
      const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--allow-target', '--target=mac2', '--', 'probe-command', 'new-pin'], { cwd: sibling, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual((await readFile(bootstrapLog, 'utf8')).trim().split('\n'), ['mac2-host']);
      assert.ok(await readFile(runtime.projectFile, 'utf8') === renderMutagenProject({ sourceDir: sibling, targets: prepared.config.targets, config: prepared.config, ownerId: 'dev-target-sync-service' }), 'new pin must retain the existing peer');
      assert.ok((await readFile(resumed, 'utf8')).trim().split('\n').includes(peerName));
    } finally {
      await executable(join(binDir, 'mutagen'), originalMutagen);
    }
  });

  await t.test('AUTO retries a failed selected replica before starting its payload', async () => {
    for (const [name, score] of [['linux', 0], ['mac2', 0.5]]) {
      await writeFile(join(siblingCache, `${name}.cache`), `${Math.floor(Date.now() / 1000)} 1 ${score} 4\n`);
    }
    const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--', 'probe-command', 'bootstrap-auto'], {
      cwd: sibling, env, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /selected mac2 /);
    // SYSTEMIC-INTENT step7 moves replica preparation into the selected
    // source barrier. A failed selected root is excluded before any payload.
    assert.match(result.stderr, /selected linux /);
    assert.match(result.stderr, /linux.*replica directory bootstrap failed/);
    assert.match(result.stdout, /remote:.*bootstrap-auto/);
  });

  await t.test('explicit target bootstraps only its own replica', async () => {
    await writeFile(bootstrapLog, '');
    await writeFile(join(siblingCache, 'mac2.cache'), `${Math.floor(Date.now() / 1000)} 1 0.500000 4\n`);
    const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--allow-target', '--target=mac2', '--', 'probe-command', 'bootstrap-pin'], {
      cwd: sibling, env, encoding: 'utf8',
    });
    assert.deepEqual((await readFile(bootstrapLog, 'utf8')).trim().split('\n'), ['mac2-host']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /remote:.*bootstrap-pin/);
  });

  await t.test('all failed replicas settle with a typed error naming every target', () => {
    const result = spawnSync('/bin/sh', [launcher, `--repo=${sibling}`, '--', 'probe-command', 'bootstrap-all-failed'], {
      cwd: sibling, env: { ...env, HSTACK_TEST_REPLICA_FAILURE: 'all' }, encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DEV_TARGET_REPLICA_BOOTSTRAP_FAILED/);
    assert.match(result.stderr, /linux/);
    assert.match(result.stderr, /mac2/);
    assert.doesNotMatch(result.stdout, /remote:/);
  });
});

test('native launcher exact target flushes the selected Mutagen session before remote dispatch and fails closed after a flush failure', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-sync-flush-'));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, `repo-${repoToken}-native`);
  const cacheDir = join(stackDir, 'dev-target-command-load-native');
  const remoteMarker = join(root, 'remote-command-ran');
  const localMarker = join(root, 'local-command-ran');
  const flushMarker = join(root, 'mutagen-flushes');
  const flushWaitStarted = join(root, 'mutagen-flush-started');
  const flushWaitRelease = join(root, 'mutagen-flush-release');
  const flushWaitFinished = join(root, 'mutagen-flush-finished');
  const flushWaitTerminated = join(root, 'mutagen-flush-terminated');
  const { dataDir: mutagenDataDir, opensshDir: mutagenSshPath } = nativeFixtureRuntime(stackDir);
  t.after(async () => await rm(root, { recursive: true, force: true }));

  await mkdir(binDir, { recursive: true });
  await mkdir(mutagenDataDir, { recursive: true });
  await mkdir(mutagenSshPath, { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(stackDir, 'dev-targets.json'), '{"version":1,"targets":[]}\n');
  // Cached load keeps placement separate from prerequisite inspection. Only
  // payload execution requires the source flush, not the SSH tool preflight.
  const cachedAt = Math.floor(Date.now() / 1_000);
  await writeFile(join(cacheDir, 'linux.cache'), `${cachedAt} 1 0.000000 4\n`);
  await writeFile(join(cacheDir, `linux.command.${probeCommandCacheKey}.cache`), `${cachedAt} 1 ready \n`);
  await writeNativeProjectionFixture(join(stackDir, 'dev-target-exec-v1.sh'), [
    "HSTACK_EXEC_PROJECTION_VERSION='2'",
    `projection_repo_root='${repoRoot}'`,
    "command_mode='auto'",
    "include_local='0'",
    "fallback_mode='local'",
    "load_ttl_seconds='15'",
    "unavailable_ttl_seconds='120'",
    "target_count='1'",
    "target_1_name='linux'",
    "target_1_ssh='linux-host'",
    "target_1_ssh_config=''",
    "target_1_sync_name='named-linux-sync'",
    "target_1_repo_dir='/remote/repo'",
    "target_1_cli_home='/remote/home'",
    "target_1_remote_path='/usr/bin:/bin'",
    '',
  ].join('\n'));
  await executable(join(binDir, 'node'), '#!/bin/sh\nexit 97\n');
  await executable(join(binDir, 'probe-command'), `#!/bin/sh\n: > "${localMarker}"\nprintf 'local:%s\\n' "$*"\n`);
  await executable(join(binDir, 'mutagen'), [
    '#!/bin/sh',
    'case "$2" in',
    `  flush) : > "${remoteMarker}.fresh"; printf '%s|%s|%s\\n' "$MUTAGEN_DATA_DIRECTORY" "$MUTAGEN_SSH_PATH" "$3" >> "${flushMarker}"; if [ "\${FLUSH_WAIT-}" = 1 ]; then trap ': > "$FLUSH_WAIT_TERMINATED"; exit 0' TERM; : > "$FLUSH_WAIT_STARTED"; while [ ! -e "$FLUSH_WAIT_RELEASE" ]; do sleep 0.02; done; : > "$FLUSH_WAIT_FINISHED"; fi; [ "\${FLUSH_FAIL-}" != 1 ] || exit 73 ;;`,
    '  list) printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|2|ok|0|0\\n" "$3"; exit 0 ;;',
    '  *) exit 92 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'ssh'), [
    '#!/bin/sh',
    // Tool/load observation precedes source consumption; only the payload
    // needs the selected flush. The joint SSH probe must return telemetry.
    'case "$*" in *getconf*) printf "4 1 0.5 10000000 1 0 28000000 28000000 0 0 0 0 0 0 0 linux\\n28000000 0 28000000 0\\n-\\n"; exit 0 ;; esac',
    'last_argument=; for argument in "$@"; do last_argument=$argument; done',
    '[ "$last_argument" = : ] && exit 0',
    'case "$*" in *"&& command -v "*) exit 0 ;; esac',
    `if [ ! -e "${remoteMarker}.fresh" ]; then printf '%s\\n' 'remote dispatch attempted before sync flush' >&2; exit 74; fi`,
    'case "$*" in',
    '  *-MNf*|*-O\\ exit*) exit 0 ;;',
    `  *) : > "${remoteMarker}"; printf 'remote:%s\\n' "$*" ;;`,
    'esac',
    '',
  ].join('\n'));

  const env = {
    ...executionNeutralEnv,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
  };
  const successful = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', 'probe-command', 'ok'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(successful.status, 0, successful.stderr);
  assert.match(successful.stdout, /remote:.*probe-command.*ok/);
  assert.equal(
    await readFile(flushMarker, 'utf8'),
    `${mutagenDataDir}|${mutagenSshPath}|named-linux-sync\n`,
  );
  await readFile(remoteMarker);

  await rm(remoteMarker, { force: true });
  const exactFailure = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', 'probe-command', 'exact'], {
    cwd: repoRoot,
    env: { ...env, FLUSH_FAIL: '1' },
    encoding: 'utf8',
  });
  assert.equal(exactFailure.status, 1, exactFailure.stderr);
  assert.match(exactFailure.stderr, /sync flush failed.*linux/);
  assert.equal(exactFailure.stdout, '');
  await assert.rejects(readFile(localMarker), { code: 'ENOENT' });
  await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });
  assert.deepEqual((await readdir(cacheDir)).filter((entry) => entry.startsWith('linux.active.')), []);

  const waitForState = async (observe, label) => {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      try {
        if (await observe()) return;
      } catch {
        // Fixture producers may not have published their state yet.
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const waitForFile = (path, label) => waitForState(async () => {
    await readFile(path);
    return true;
  }, label);
  const waitForFlushExit = async () => {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      try {
        await readFile(flushWaitTerminated);
        return;
      } catch {
        try {
          await readFile(flushWaitFinished);
          return;
        } catch {
          await new Promise((resolveWait) => setTimeout(resolveWait, 20));
        }
      }
    }
    throw new Error('timed out waiting for the fake sync flush to exit');
  };
  const flushing = spawn('/bin/sh', [launcher, '--allow-target', '--target=linux', '--', 'probe-command', 'cancelled-flush'], {
    cwd: repoRoot,
    env: {
      ...env,
      FLUSH_WAIT: '1',
      FLUSH_WAIT_STARTED: flushWaitStarted,
      FLUSH_WAIT_RELEASE: flushWaitRelease,
      FLUSH_WAIT_FINISHED: flushWaitFinished,
      FLUSH_WAIT_TERMINATED: flushWaitTerminated,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForFile(flushWaitStarted, 'the selected sync flush');
    flushing.kill('SIGTERM');
    const exit = await new Promise((resolveExit) => flushing.once('exit', (code, signal) => resolveExit({ code, signal })));
    assert.deepEqual(exit, { code: 130, signal: null });
    await waitForFile(flushWaitTerminated, 'the interrupted sync flush to terminate');
    // The coalesced client closes its socket before the native owner finishes
    // cancelling the flush and releasing its dispatch reservation.
    await waitForState(async () => !(await readdir(cacheDir)).some(entry => entry.startsWith('linux.active.')),
      'the native owner to release the cancelled flush reservation');
    await assert.rejects(readFile(remoteMarker), { code: 'ENOENT' });
    assert.deepEqual((await readdir(cacheDir)).filter((entry) => entry.startsWith('linux.active.')), []);
  } finally {
    await writeFile(flushWaitRelease, '', 'utf8');
    await waitForFlushExit();
    if (flushing.exitCode == null && flushing.signalCode == null) flushing.kill('SIGTERM');
  }
});

test('native admission keeps its measured memory envelope and shares CPUs without pressure heuristics', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-cpu-saturation-'));
  const native = await installNativeAdmissionFixture({ root });
  const { launcher } = native;
  const binDir = join(root, 'bin');
  const cpuSamples = join(root, 'cpu-samples');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "%s\\n" "${FIXTURE_PLATFORM:-Linux}"\n');
  await executable(join(binDir, 'sysctl'), '#!/bin/sh\ncase "$*" in *hw.ncpu*) printf "4\\n" ;; *) printf "{ 99 99 99 }\\n" ;; esac\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "4\\n"\n');
  await executable(join(binDir, 'flock'), '#!/bin/sh\nexit 0\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    'case "$*" in */proc/loadavg*|*/proc/pressure/*) printf "sample\\n" >> "$FIXTURE_CPU_SAMPLES" ;; esac',
    'case "$*" in',
    '  */proc/loadavg*) printf "%s\\n" "${FIXTURE_RUN_QUEUE:-0}" ;;',
    '  */proc/meminfo*) printf "9437184 %s\\n" "${FIXTURE_TOTAL_MEMORY:-28311552}" ;;',
    '  */proc/pressure/cpu*) printf "%s\\n" "${FIXTURE_CPU_PSI:-0}" ;;',
    '  */proc/pressure/memory*) printf "%s\\n" "${FIXTURE_MEMORY_PSI:-0}" ;;',
    '  *) exec /usr/bin/awk "$@" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'systemctl'), '#!/bin/sh\nexit 1\n');
  // SYSTEMIC-CHALLENGE §4 step 6 replaces PSI/run-queue CPU heuristics with
  // cores/(admitted heavy jobs+1), on Linux and Darwin alike. No owner is
  // admitted in these fixtures, so pressure alone must not reduce four cores.
  for (const [telemetry, expectedBudget] of [
    [{ FIXTURE_RUN_QUEUE: '12', FIXTURE_CPU_PSI: '75' }, '4'],
    [{ FIXTURE_MEMORY_PSI: '11' }, '4'],
    [{ FIXTURE_TOTAL_MEMORY: '125829120' }, '4'],
    [{ GOMAXPROCS: '2' }, '2'],
    [{ FIXTURE_PLATFORM: 'Darwin' }, '4'],
  ]) {
    const result = spawnSync('/bin/sh', [launcher, '--heavyweight-admission', '--class=validation', '--machine=dedicated-worker', '--no-wait', '--', '/bin/sh', '-c', 'printf "admitted:%s" "${GOMAXPROCS-unset}"'], {
      cwd: repoRoot, encoding: 'utf8',
      env: { ...executionNeutralEnv, HOME: root, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root, FIXTURE_CPU_SAMPLES: cpuSamples, ...telemetry },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `admitted:${expectedBudget}`);
  }
  await holdNativeAdmissionFixtureMemory(t, native, { totalKiB: 28311552, availableKiB: 9437184 });
  const shared = spawnSync('/bin/sh', [launcher, '--heavyweight-admission', '--class=validation', '--machine=dedicated-worker', '--no-wait', '--', '/bin/sh', '-c', 'printf "admitted:%s" "${GOMAXPROCS-unset}"'], {
    cwd: repoRoot, encoding: 'utf8',
    env: { ...executionNeutralEnv, HOME: root, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root, FIXTURE_CPU_SAMPLES: cpuSamples },
  });
  assert.equal(shared.status, 0, shared.stderr);
  assert.equal(shared.stdout, 'admitted:2', 'one existing admitted owner shares four cores with the entering job');
  assert.equal(await readFile(cpuSamples, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  }), '', 'native CPU allowance performs zero PSI/run-queue samples');
});

const exportEnvelopeCandidateSources = {
  ...(process.env.HAPPIER_TEST_EXPORT_ENVELOPE_LAUNCHER ? { launcherSourcePath: resolve(repoRoot, process.env.HAPPIER_TEST_EXPORT_ENVELOPE_LAUNCHER) } : {}),
  ...(process.env.HAPPIER_TEST_EXPORT_ENVELOPE_POLICY ? { commandPolicySourcePath: resolve(repoRoot, process.env.HAPPIER_TEST_EXPORT_ENVELOPE_POLICY) } : {}),
};

test('source web export admission fits measured memory to its admitted thread count', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-export-envelope-'));
  const native = await installNativeAdmissionFixture({ root, ...exportEnvelopeCandidateSources });
  const { launcher } = native;
  const { resolveHeavyweightMemoryFloorKiB } = await import(exportEnvelopeCandidateSources.commandPolicySourcePath
    ?? new URL('./utils/dev_targets/remote_commands.mjs', import.meta.url));
  const binDir = join(root, 'bin');
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(binDir, { recursive: true });
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    'case "$*" in',
    '  */proc/meminfo*) printf "%s %s\\n" "$FIXTURE_MEMORY_KIB" "$FIXTURE_MEMORY_KIB" ;;',
    '  *) exec /usr/bin/awk "$@" ;;',
    'esac', '',
  ].join('\n'));
  const payload = 'printf "%s,%s" "$GOMAXPROCS" "$HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB"';
  for (const [memoryGiB, cpuBudget, override, expectedThreads, expectedGiB, custody, expectedStatus = 0] of [
    // Owner Q1: measured peaks rounded up without the former blanket margin.
    [26, 47, '', 8, 13, false],
    [125, 47, '', 8, 13, false],
    [26, 8, '', 8, 13, false],
    [26, 47, '8', 8, 13, false],
    [125, 47, '47', 47, 32, false],
    [26.7, 47, '', 8, 13, true],
    [13, 47, '', 8, 13, false],
    [10, 47, '', 4, 10, false],
    [10, 1, '', 1, 8, false],
    [8, 47, '', 1, 8, false],
    [7, 47, '', null, 8, false, 75],
    [125, 2, '0', null, 32, false],
  ]) {
    await native.setMemoryObservation({ availableMemoryKiB: Math.floor(memoryGiB * 1024 * 1024),
      totalMemoryKiB: Math.floor(memoryGiB * 1024 * 1024) });
    const result = spawnSync('/bin/sh', [launcher, '--heavyweight-admission', '--class=source-web-export',
      '--machine=dedicated-worker', '--no-wait', ...(custody ? ['--workspace-locks=[]'] : []), '--', '/bin/sh', '-c', payload, 'probe',
      join(root, 'native-owner/apps/stack/scripts/utils/dev_targets/native_command_policy.sh')], {
      cwd: repoRoot, encoding: 'utf8',
      env: { ...executionNeutralEnv, HOME: root, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root,
        GOMAXPROCS: String(cpuBudget), FIXTURE_MEMORY_KIB: String(Math.floor(memoryGiB * 1024 * 1024)),
        HAPPIER_STACK_EXPO_EXPORT_MAX_WORKERS: override },
    });
    assert.equal(result.status, expectedStatus, result.stderr);
    if (expectedStatus !== 0) {
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /capacity|CAPACITY/);
      continue;
    }
    const expectedCpuBudget = override ? cpuBudget : expectedThreads;
    assert.equal(result.stdout, `${expectedCpuBudget},${expectedGiB * 1024 * 1024}`);
    assert.equal(resolveHeavyweightMemoryFloorKiB('source-web-export', { workers: expectedThreads ?? undefined }),
      expectedGiB * 1024 * 1024);
  }
});

test('source web export peers account their admitted thread envelopes once', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-export-envelope-peers-'));
  const native = await installNativeAdmissionFixture({ root, ...exportEnvelopeCandidateSources });
  const { launcher } = native;
  const binDir = join(root, 'bin');
  const release = join(root, 'release');
  const { resolveHeavyweightMemoryFloorKiB } = await import(exportEnvelopeCandidateSources.commandPolicySourcePath
    ?? new URL('./utils/dev_targets/remote_commands.mjs', import.meta.url));
  const peerReservationKiB = 2 * resolveHeavyweightMemoryFloorKiB('source-web-export', { workers: 8 });
  await mkdir(binDir, { recursive: true });
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'awk'), `#!/bin/sh\ncase "$*" in */proc/meminfo*) printf "${peerReservationKiB} ${peerReservationKiB}\\n" ;; *) exec /usr/bin/awk "$@" ;; esac\n`);
  const env = { ...executionNeutralEnv, HOME: root, PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: root,
    GOMAXPROCS: '8', HAPPIER_STACK_EXPO_EXPORT_MAX_WORKERS: '' };
  const jobs = [];
  t.after(async () => {
    await writeFile(release, '');
    await Promise.all(jobs.map(child => child.exitCode === null ? new Promise(resolveExit => child.once('close', resolveExit)) : null));
    await rm(root, { recursive: true, force: true });
  });
  for (const index of [0, 1]) {
    const marker = join(root, `started-${index}`);
    const child = spawn('/bin/sh', [launcher, '--heavyweight-admission', '--class=source-web-export',
      '--machine=dedicated-worker', '--no-wait', '--', '/bin/sh', '-c',
      'printf "%s" "$GOMAXPROCS" > "$1"; while [ ! -e "$2" ]; do sleep 0.02; done', 'hold', marker, release],
    { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    jobs.push(child);
    let stderr = '';
    child.stderr.on('data', bytes => { stderr += bytes; });
    let observed;
    for (let attempt = 0; attempt < 250 && observed === undefined; attempt++) {
      observed = await readFile(marker, 'utf8').catch(() => undefined);
      if (observed === undefined) await new Promise(resolveWait => setTimeout(resolveWait, 20));
    }
    assert.equal(observed, '8', stderr);
  }
  assert.equal((await native.brokerStatus()).activeCount, 2);
  assert.equal((await native.brokerStatus()).reservedMemoryKiB, peerReservationKiB);
  const third = spawnSync('/bin/sh', [launcher, '--heavyweight-admission', '--class=validation',
    '--machine=dedicated-worker', '--no-wait', '--', '/bin/sh', '-c', 'exit 99'],
  { cwd: repoRoot, env, encoding: 'utf8' });
  assert.equal(third.status, 75, third.stderr);
  assert.equal((await native.brokerStatus()).reservedMemoryKiB, peerReservationKiB);
});

test('native launcher does not derive a fixed heavyweight job count from the worker profile', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-heavyweight-profile-'));
  const { launcher } = await installNativeAdmissionFixture({ root });
  const binDir = join(root, 'bin');
  const firstMarker = join(root, 'first-admitted');
  const secondMarker = join(root, 'second-admitted');
  const thirdMarker = join(root, 'third-admitted');
  const releaseMarker = join(root, 'release');
  t.after(async () => await rm(root, { recursive: true, force: true }));

  await mkdir(binDir, { recursive: true });
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
  await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "8\\n"\n');
  await executable(join(binDir, 'awk'), [
    '#!/bin/sh',
    'case "$*" in',
    '  */proc/loadavg*) case "$1" in *split*) printf "0\\n" ;; *) printf "0.1\\n" ;; esac ;;',
    // A VM configured with 24 GiB exposes less than 24 GiB as MemTotal after kernel overhead.
    '  */proc/meminfo*) case "$1" in *MemAvailable*) printf "23068672 24557560\\n" ;; *) printf "24557560\\n" ;; esac ;;',
    '  */proc/pressure/memory*) printf "1.4\\n" ;;',
    '  *) exec /usr/bin/awk "$@" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(binDir, 'hold'), [
    '#!/bin/sh',
    ': > "$1"',
    'while [ ! -e "$2" ]; do sleep 0.02; done',
    '',
  ].join('\n'));
  const env = {
    ...executionNeutralEnv,
    HOME: root,
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: root,
  };
  const waitForFile = async (path, label, diagnostic = () => '') => {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      try {
        await readFile(path);
        return;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
    }
    throw new Error(`timed out waiting for ${label}${diagnostic()}`);
  };
  const waitForExit = async (child) => {
    if (child.exitCode != null) return child.exitCode;
    return await new Promise((resolveExit) => child.once('exit', resolveExit));
  };
  const run = (marker) => spawn('/bin/sh', [
    launcher,
    '--heavyweight-admission',
    '--class=validation',
    '--machine=worker-profile',
    '--',
    'hold',
    marker,
    releaseMarker,
  ], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const first = run(firstMarker);
  let second;
  let third;
  const outputFor = (child) => {
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    return output;
  };
  const firstOutput = outputFor(first);
  let thirdStderr = '';
  try {
    await waitForFile(firstMarker, 'the first worker-profile admission', () =>
      ` (first exit=${first.exitCode}; stderr=${firstOutput.stderr})`,
    );
    second = run(secondMarker);
    await waitForFile(secondMarker, 'the second worker-profile admission');
    third = run(thirdMarker);
    third.stderr.on('data', (chunk) => { thirdStderr += chunk; });
    await waitForFile(thirdMarker, 'the third worker-profile admission');
    assert.doesNotMatch(thirdStderr, /active=2\/2/);
    await writeFile(releaseMarker, '', 'utf8');
    assert.equal(await waitForExit(first), 0);
    assert.equal(await waitForExit(second), 0);
    assert.equal(await waitForExit(third), 0);
  } finally {
    await writeFile(releaseMarker, '', 'utf8');
    for (const child of [first, second, third]) {
      if (child && child.exitCode == null) child.kill('SIGTERM');
    }
  }
});

test('native launcher scopes admitted Linux work only when the systemd user slice is ready', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-preferred-launcher-heavyweight-scope-'));
  const { launcher } = await installNativeAdmissionFixture({ root });
  const repoRoot = resolve(launcher, '../../../..');
  const readyBin = join(root, 'ready-bin');
  const fallbackBin = join(root, 'fallback-bin');
  const scopedMarker = join(root, 'scoped-command');
  const fallbackMarker = join(root, 'fallback-command');
  const scopedArguments = join(root, 'systemd-run-arguments');
  const scopeInvocations = join(root, 'scope-invocations');
  const scopeUnits = join(root, 'scope-units');
  const fallbackScopeAttempt = join(root, 'unexpected-systemd-run');
  t.after(async () => await rm(root, { recursive: true, force: true }));

  for (const binDir of [readyBin, fallbackBin]) {
    await mkdir(binDir, { recursive: true });
    await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Linux\\n"\n');
    await executable(join(binDir, 'getconf'), '#!/bin/sh\nprintf "4\\n"\n');
    await executable(join(binDir, 'awk'), [
      '#!/bin/sh',
      'case "$*" in',
      '  */proc/loadavg*) case "$1" in *split*) printf "0\\n" ;; *) printf "0.1\\n" ;; esac ;;',
      '  */proc/meminfo*) case "$1" in *MemAvailable*) printf "16777216 25165824\\n" ;; *) printf "25165824\\n" ;; esac ;;',
      '  */proc/pressure/memory*) printf "1.4\\n" ;;',
      '  *) exec /usr/bin/awk "$@" ;;',
      'esac',
      '',
    ].join('\n'));
    await executable(join(binDir, 'scoped-command'), '#!/bin/sh\nprintf "%s\\n" "$1" > "$SCOPED_MARKER"\nprintf "%s\\n" "$TEST_EFFECTIVE_NICE" > "$SCOPED_MARKER.nice"\n');
    await executable(join(binDir, 'rg'), '#!/bin/sh\nprintf "%s\\n" "$TEST_EFFECTIVE_NICE" > "$SCOPED_MARKER.nice"\n');
    await executable(join(binDir, 'sed'), [
      '#!/bin/sh',
      'case "$*" in *"/proc/self/cgroup") printf "%s\\n" "${TEST_CURRENT_CGROUP-/user.slice/unscoped}" ;; *) exec /usr/bin/sed "$@" ;; esac',
      '',
    ].join('\n'));
    // Scheduling tools and procfs are genuine OS boundaries. Observe the
    // priority received by the payload, independent of the test runner's nice.
    await executable(join(binDir, 'ps'), '#!/bin/sh\ncase "$*" in "-o ni= -p "*) printf "%s\\n" "$TEST_EFFECTIVE_NICE" ;; *) exec /usr/bin/ps "$@" ;; esac\n');
    await executable(join(binDir, 'nice'), '#!/bin/sh\nshift; adjustment=$1; shift; TEST_EFFECTIVE_NICE=$((TEST_EFFECTIVE_NICE + adjustment)); [ "$TEST_EFFECTIVE_NICE" -le 19 ] || TEST_EFFECTIVE_NICE=19; export TEST_EFFECTIVE_NICE; exec "$@"\n');
  }
  await executable(join(readyBin, 'systemctl'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *show-environment*) exit 0 ;;',
    '  *LoadState*) printf "loaded\\n"; exit 0 ;;',
    '  *) exit 1 ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(readyBin, 'systemd-run'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" > "$SYSTEMD_RUN_ARGUMENTS"',
    'unit=; slice=; literal_arguments=0',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in --expand-environment=no) literal_arguments=1 ;; --unit=*) unit=${1#--unit=} ;; --slice=*) slice=${1#--slice=} ;; --nice=*) if [ "${1#--nice=}" -lt "${TEST_INHERITED_NICE:-0}" ]; then printf "Failed to set nice level: Permission denied\\n" >&2; exit 1; fi ;; esac',
    '  case "$1" in --nice=*) TEST_EFFECTIVE_NICE=${1#--nice=}; export TEST_EFFECTIVE_NICE ;; esac',
    '  [ "$1" = -- ] && { shift; break; }',
    '  shift',
    'done',
    // systemd 259 identifies a default scope by process identity and execs the
    // payload in that process. Procfs and systemd are genuine OS boundaries.
    'if [ -z "$unit" ]; then token=$(/usr/bin/awk \'{print $22}\' /proc/$$/stat); unit=run-p$$-i$token.scope; fi',
    'mkdir -p -- "$SCOPE_UNITS"',
    'if ! mkdir "$SCOPE_UNITS/$unit"; then printf "Failed to start transient scope unit: Unit %s was already loaded or has a fragment file.\\n" "$unit" >&2; exit 42; fi',
    'printf "%s|%s\\n" "$unit" "$slice" >> "$SCOPE_INVOCATIONS"',
    'export TEST_CURRENT_CGROUP=/user.slice/user-1000.slice/user@1000.service/happier.slice/$slice/$unit',
    systemdOperandExpansionProbe,
    'exec "$@"',
    '',
  ].join('\n'));
  // OS boundary: systemd cannot raise an unprivileged child's inherited priority.
  await executable(join(readyBin, 'ps'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "-o ni= -p "*) printf "%s\\n" "${TEST_EFFECTIVE_NICE:-0}" ;;',
    '  *) exec /usr/bin/ps "$@" ;;',
    'esac',
    '',
  ].join('\n'));
  await executable(join(fallbackBin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(fallbackBin, 'systemd-run'), [
    '#!/bin/sh',
    'printf "unexpected\\n" > "$FALLBACK_SCOPE_ATTEMPT"',
    'exit 42',
    '',
  ].join('\n'));

  const run = (binDir, home, marker, { inheritedNice = 0, protectedLocal = false, local = false, command, literalProbe = false } = {}) => spawnSync('/bin/sh', [
    launcher,
    ...(protectedLocal || local ? ['--local'] : [
      '--heavyweight-admission',
      '--class=validation',
      '--machine=scope-profile',
    ]),
    '--',
    ...(command ?? ['scoped-command', marker === scopedMarker ? 'scoped' : 'fallback']),
  ], {
    cwd: join(root, 'native-owner'),
    env: {
      ...executionNeutralEnv,
      HOME: home,
      TEST_INHERITED_NICE: String(inheritedNice),
      TEST_EFFECTIVE_NICE: String(inheritedNice),
      ...(literalProbe ? { TEST_LITERAL_SCOPE_PROBE: '1', TEST_SCOPE_EXPANSIONS: join(root, 'scope-expansions'), GOMAXPROCS: '7' } : {}),
      ...(protectedLocal ? { HAPPIER_HSTACK_DISPATCH_CONTROL: '1' } : {}),
      SCOPED_MARKER: marker,
      SYSTEMD_RUN_ARGUMENTS: scopedArguments,
      SCOPE_UNITS: scopeUnits,
      SCOPE_INVOCATIONS: scopeInvocations,
      TEST_LAUNCHER: launcher,
      FALLBACK_SCOPE_ATTEMPT: fallbackScopeAttempt,
      PATH: `${binDir}:/usr/bin:/bin`,
      TMPDIR: root,
    },
    encoding: 'utf8',
  });

  const scoped = run(readyBin, join(root, 'ready-home'), scopedMarker);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.equal(await readFile(scopedMarker, 'utf8'), 'scoped\n');
  assert.match(
    await readFile(scopedArguments, 'utf8'),
    /--user --scope --quiet --slice=happier-jobs\.slice --nice=10 -- scoped-command scoped/,
  );

  const fallback = run(fallbackBin, join(root, 'fallback-home'), fallbackMarker);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(await readFile(fallbackMarker, 'utf8'), 'fallback\n');
  await assert.rejects(readFile(fallbackScopeAttempt), { code: 'ENOENT' });
  assert.equal((await readFile(fallbackMarker + '.nice', 'utf8')).trim(), '10',
    'admitted work keeps the background priority when the user manager is unavailable');

  for (const binDir of [readyBin, fallbackBin]) {
    for (const inheritedNice of [0, 5, 19]) {
      const local = run(binDir, join(root, 'local-priority-home'), scopedMarker, {
        local: true, inheritedNice, command: ['rg', 'needle'],
      });
      assert.equal(local.status, 0, local.stderr);
      assert.equal((await readFile(scopedMarker + '.nice', 'utf8')).trim(), String(Math.max(10, inheritedNice)),
        'explicit local source work gets the same priority floor without a dispatch-control marker');
    }
  }

  const literal = run(readyBin, join(root, 'literal-home'), scopedMarker, {
    literalProbe: true,
    command: ['/bin/sh', '-c', 'if [ -z "${GOMAXPROCS+x}" ]; then export GOMAXPROCS=1; fi; printf "%s\\n" "$GOMAXPROCS" > "$SCOPED_MARKER"'],
  });
  assert.equal(literal.status, 0, literal.stderr);
  assert.equal(await readFile(join(root, 'scope-expansions'), 'utf8'), '0', 'scope transport must interpret zero shell operands');
  assert.equal(await readFile(scopedMarker, 'utf8'), '7\n', 'the worker override belongs to the shell, not systemd');

  for (const protectedLocal of [false, true]) {
    const inherited = run(readyBin, join(root, `inherited-home-${protectedLocal}`), scopedMarker, {
      inheritedNice: 19,
      protectedLocal,
    });
    assert.equal(inherited.status, 0, inherited.stderr);
    assert.equal(await readFile(scopedMarker, 'utf8'), 'scoped\n');
    assert.match(await readFile(scopedArguments, 'utf8'), /--nice=19 -- scoped-command scoped/);
  }

  for (const throughCriticalScope of [false, true]) {
    await writeFile(scopeInvocations, '');
    const nestedCommand = '"$TEST_LAUNCHER" --heavyweight-admission --class=validation --machine=scope-profile -- scoped-command scoped';
    const command = throughCriticalScope
      ? `systemd-run --user --scope --quiet --slice=happier-critical.slice -- ${nestedCommand}; result=$?; exit "$result"`
      : `exec ${nestedCommand}`;
    const nested = run(readyBin, join(root, `nested-home-${throughCriticalScope}`), scopedMarker, {
      command: ['/bin/sh', '-c', command],
    });
    assert.equal(nested.status, 0, `critical transition: ${throughCriticalScope}\n${nested.stderr}`);
    assert.equal(await readFile(scopedMarker, 'utf8'), 'scoped\n');
    const scopes = (await readFile(scopeInvocations, 'utf8')).trim().split('\n');
    assert.equal(scopes.length, throughCriticalScope ? 3 : 1);
    assert.equal(scopes.at(-1).split('|')[1], 'happier-jobs.slice');
    assert.equal((await readFile(scopedMarker + '.nice', 'utf8')).trim(), '10',
      'nested admitted launches do not accumulate relative nice adjustments');
  }
});

test('Windows launcher is explicitly local-only and does not start the Node router', async () => {
  const cmd = await readFile(join(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec.cmd'), 'utf8');
  const powershell = await readFile(join(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec.ps1'), 'utf8');
  assert.doesNotMatch(cmd, /\bnode\b/i);
  assert.match(cmd, /powershell/i);
  assert.doesNotMatch(powershell, /HAPPIER_PREFERRED_EXECUTION/);
  assert.match(powershell, /\$invocation\[0\] -eq '--local'/);
});


for (const [kind, args, reusable] of [
  ['ordinary', ['probe-command'], false],
  ['search', ['rg', 'needle', 'apps/stack/scripts/utils'], false],
  ['test', ['vitest', 'run', 'fixture.test.ts'], false],
  // Identical typechecks share one fresh follower run (2026-11-16: 6 concurrent
  // apps/ui typecheck:local requests from different lanes, each 15-40 GiB).
  ['compiler', ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/cli/tsconfig.source.json'], true],
  ['entry-loads', ['node', 'apps/stack/scripts/perf/entry-load.mjs'], true],
]) test(`coalescing process cost: ${kind}`, { skip: process.platform !== 'linux' }, async t => {
  const fixture = await memoryRoutingFixture(t, {
    availableKiB: 40000000, totalKiB: 45000000,
    roomyAvailableKiB: 40000000, roomyTotalKiB: 45000000,
  });
  await executable(join(fixture.binDir, 'uname'), '#!/bin/sh\nprintf \"Linux\\n\"\n');
  delete fixture.invocation.env.HAPPIER_CONTROLLER_COALESCED;
  delete fixture.invocation.env.HSTACK_EXEC_CONTROLLER_LIFELINE;
  const counter = join(fixture.root, 'coalescing-processes');
  const preload = join(fixture.root, 'count-coalescing.cjs');
  await writeFile(preload, `if (process.argv[1]?.endsWith('/controller_coalescing.mjs')) {
    require('node:fs').appendFileSync(process.env.COALESCING_PROCESS_COUNT,
      (process.argv[2] === '--serve' ? 'owner' : 'client') + '\\n');
  }`);
  Object.assign(fixture.invocation.env, {
    NODE_OPTIONS: `--require=${preload}`, COALESCING_PROCESS_COUNT: counter,
  });
  const counts = async () => (await readFile(counter, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
  const result = spawnSync('/bin/sh', [launcher, '--', ...args], fixture.invocation);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /remote:/);
  const started = await counts();
  if (!reusable) assert.deepEqual(started, [], `${kind} must start zero coalescing clients and owners`);
  else {
    assert.equal(started.filter(processKind => processKind === 'client').length, 1);
    // An already resident owner may serve this client; only startup is counted.
    assert.ok(started.filter(processKind => processKind === 'owner').length <= 1);
  }
});


test('native cargo dispatch resolves worker CARGO_HOME outside login PATH', async t => {
  const fixture = await memoryRoutingFixture(t);
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  const workerRepo = resolve(native.launcher, '../../../..');
  await mkdir(join(workerRepo, 'packages/iroh-native/scripts'), { recursive: true });
  await writeFile(join(workerRepo, 'packages/iroh-native/scripts/ensure-rust-toolchain.mjs'),
    await readFile(join(repoRoot, 'packages/iroh-native/scripts/ensure-rust-toolchain.mjs')));
  const projection = join(fixture.stackDir, 'dev-target-exec-v1.sh');
  await writeNativeProjectionFixture(projection, (await readFile(projection, 'utf8'))
    .replace(/^target_2_repo_dir=.*$/m, `target_2_repo_dir='${workerRepo}'`)
    .replace(/^target_2_executor_repo_dir=.*$/m, `target_2_executor_repo_dir='${workerRepo}'`));
  await executable(join(fixture.binDir, 'node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  const cargoHome = join(fixture.root, 'worker cargo home');
  await mkdir(join(cargoHome, 'bin'), { recursive: true });
  await executable(join(cargoHome, 'bin/cargo'), '#!/bin/sh\nprintf "cargo worker-fixture\\n"\n');
  // SSH is the OS boundary: evaluate the actual generated probe and payload.
  await executable(join(fixture.binDir, 'ssh'), `#!/bin/sh
for argument in "$@"; do remote=$argument; done
case "$*" in *-O\\ check*|*-MNf*) exit 0 ;; esac
/bin/sh -c "$remote" 2>> "$WORKER_ERRORS"
exit $?
`);
  // A non-interactive worker has its own Cargo home, absent from login PATH.
  const loginEnv = join(fixture.root, 'worker-login');
  await writeFile(loginEnv, `export PATH='${fixture.binDir}':/usr/bin:/bin\nexport CARGO_HOME='${cargoHome}'\n`);
  const invocation = { ...fixture.invocation, env: { ...fixture.invocation.env,
    CARGO_HOME: cargoHome, BASH_ENV: loginEnv, WORKER_ERRORS: join(fixture.root, 'worker-errors') } };
  const result = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', 'cargo', '--version'], invocation);
  assert.equal(result.status, 0, result.stderr + await readFile(join(fixture.root, 'worker-errors'), 'utf8').catch(() => ''));
  assert.match(result.stdout, /cargo worker-fixture/);
  const warm = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', 'cargo', '--version'], invocation);
  assert.equal(warm.status, 0, warm.stderr);
  assert.match(warm.stdout, /cargo worker-fixture/);
  await unlink(join(cargoHome, 'bin/cargo'));
  await rm(join(fixture.stackDir, 'dev-target-command-load-native'), { recursive: true, force: true });
  const missing = spawnSync('/bin/sh', [launcher, '--allow-target', '--target=roomy', '--', 'cargo', '--version'], invocation);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /HSTACK_EXEC_DISPATCH_REFUSED/);
  assert.doesNotMatch(missing.stdout, /cargo worker-fixture/);
});
