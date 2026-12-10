// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { renderNativeExecutionProjection } from './utils/dev_targets/native_execution_projection.mjs';

const repoRoot = resolve(import.meta.dirname, '..', '..', '..');
const launcher = join(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec');

const gibKiB = (gib) => Math.round(gib * 1024 * 1024);

const placementSample = ({
  platform = 'linux',
  cores = 8,
  load = 0.1,
  runQueue = 0,
  availableKiB = 0,
  totalKiB = 33554432,
  unreservedKiB = 0,
  achievableKiB = 'unknown',
  queuedKiB = 0,
  ceilingKiB = 'unknown',
  expectedStartMs = 'unknown',
  identityFloorKiB = 'unknown',
}) => `${cores} ${load} ${availableKiB / totalKiB} 22000000 20 ${runQueue} ${availableKiB} ${totalKiB} 0 0 0 0 0 0 0 ${platform} ${unreservedKiB} 0 ${achievableKiB} ${queuedKiB} ${cores} 0 ${cores} 0 ${ceilingKiB} ${expectedStartMs} ${identityFloorKiB}`;

async function executable(path, content) {
  await writeFile(path, content, 'utf8');
  await chmod(path, 0o755);
}

const executionNeutralEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => (
    !key.startsWith('HAPPIER_')
    && !key.startsWith('HSTACK_')
    && !key.startsWith('MUTAGEN_')
  )),
);

async function createDarwinOverflowFixture(t, samples) {
  const root = await mkdtemp(join(tmpdir(), 'happier-darwin-source-test-overflow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  const storageDir = join(root, 'stacks');
  const stackDir = join(storageDir, 'repo-darwin-overflow');
  const configPath = join(stackDir, 'dev-targets.json');
  await mkdir(binDir, { recursive: true });
  await mkdir(join(stackDir, 'mutagen', 'data'), { recursive: true });

  const names = Object.keys(samples);
  const config = {
    version: 3,
    targets: names.map((name) => ({
      name,
      platform: 'posix',
      ssh: `${name}-host`,
      repoDir: repoRoot,
      cliHomeDir: join(root, name),
      remotePath: [binDir, '/usr/bin', '/bin'],
    })),
    runtimePlacement: {
      server: { mode: 'local' },
      expo: { mode: 'local' },
      daemon: { mode: 'local' },
    },
    commandExecution: { mode: 'auto', targets: names, includeLocal: false, fallback: 'error' },
  };
  await writeFile(configPath, JSON.stringify(config));
  const mutagenDataDir = join(stackDir, 'mutagen', 'data');
  const opensshDir = join(stackDir, 'mutagen', 'openssh');
  await mkdir(mutagenDataDir, { recursive: true });
  await mkdir(opensshDir, { recursive: true });
  const rawProjection = renderNativeExecutionProjection(config, { repoRoot })
    .replace(/^projection_mutagen_(?:data_dir|ssh_path)=.*\n/gm, '');
  await writeFile(
    join(stackDir, 'dev-target-exec-v1.sh'),
    `projection_mutagen_data_dir=${JSON.stringify(mutagenDataDir)}\nprojection_mutagen_ssh_path=${JSON.stringify(opensshDir)}\n${rawProjection}`,
  );

  await executable(join(binDir, 'date'), '#!/bin/sh\ncase "$*" in +%s) printf "1700000000\\n" ;; *) exec /bin/date "$@" ;; esac\n');
  await executable(join(binDir, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n');
  await executable(join(binDir, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await executable(join(binDir, 'node'), `#!/bin/sh
case "\${1-}" in
  */native_execution_projection.mjs|*/remote_commands.mjs|*/controller_coalescing.mjs|*/workspace_build_admission.mjs|*/admission_client.mjs|*/admission_broker.mjs|*/worker_disk_budget.mjs|*/remote_dependency_bootstrap.mjs|*/remote_validation_preparation.mjs|*/execution_provenance.mjs)
    exec ${JSON.stringify(process.execPath)} "$@" ;;
esac
case "$*" in *service_memory.mjs*) printf "service 0\\n"; exit 0 ;; esac
exit 0
`);
  await executable(join(binDir, 'mutagen'), '#!/bin/sh\nif [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi\nexit 0\n');
  await executable(join(binDir, 'ssh'), `#!/bin/sh
for argument in "$@"; do remote=$argument; done
[ "$remote" != : ] || exit 0
case "$*" in
  *getconf*) case "$*" in
${names.map((name) => `    *${name}-host*) printf '%s\\n' '${samples[name]}' ;;`).join('\n')}
  esac ;;
  *"&& command -v "*|*-O\\ check*|*-MNf*) exit 0 ;;
  *) for name in ${names.join(' ')}; do case "$*" in *"$name-host"*) printf 'remote:%s\\n' "$name"; exit 0 ;; esac; done ;;
esac
`);

  return {
    invocation: {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...executionNeutralEnv,
        HOME: root,
        TMPDIR: root,
        XDG_RUNTIME_DIR: root,
        HAPPIER_EXEC_CONFIG_PATH: configPath,
        HAPPIER_STACK_STORAGE_DIR: storageDir,
        HAPPIER_STACK_HOME_DIR: join(root, 'home'),
        HAPPIER_STACK_REPO_DIR: '',
        HAPPIER_STACK_ENV_FILE: '',
        HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
        PATH: `${binDir}:${process.execPath.slice(0, process.execPath.lastIndexOf('/'))}:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin`,
      },
    },
  };
}

test('A2: AUTO overflows source-test Vitest runs to idle Darwin mac-host instead of excluding as overflow-only', async (t) => {
  const busyLinux = placementSample({
    achievableKiB: gibKiB(16),
    ceilingKiB: gibKiB(100),
    queuedKiB: gibKiB(32),
    expectedStartMs: 600_000,
  });
  const idleMac = placementSample({
    platform: 'darwin',
    cores: 18,
    load: 4,
    totalKiB: gibKiB(128),
    availableKiB: gibKiB(60),
    unreservedKiB: gibKiB(60),
  });

  // 1. full-validation + source-test (vitest run fixture.test.ts)
  const fullFixture = await createDarwinOverflowFixture(t, { nl1: busyLinux, 'mac-host': idleMac });
  const fullVitest = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], fullFixture.invocation);
  assert.equal(fullVitest.status, 0, fullVitest.stderr);
  assert.equal(fullVitest.stdout, 'remote:mac-host\n', 'queued Linux fleet must overflow full-validation source-test Vitest to mac-host');
  assert.doesNotMatch(fullVitest.stderr, /HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=overflow-only/,
    'mac-host must not be excluded as overflow-only for source-test Vitest');

  // 2. targeted-validation + source-test (pnpm --filter @happier-dev/cli exec vitest run src/foo.test.ts)
  const targetedFixture = await createDarwinOverflowFixture(t, { nl1: busyLinux, 'mac-host': idleMac });
  const targetedVitest = spawnSync('/bin/sh', [launcher, '--', 'pnpm', '--filter', '@happier-dev/cli', 'exec', 'vitest', 'run', 'src/foo.test.ts'], targetedFixture.invocation);
  assert.equal(targetedVitest.status, 0, targetedVitest.stderr);
  assert.equal(targetedVitest.stdout, 'remote:mac-host\n', 'queued Linux fleet must overflow targeted-validation source-test Vitest to mac-host');
  assert.doesNotMatch(targetedVitest.stderr, /HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=overflow-only/,
    'mac-host must not be excluded as overflow-only for targeted-validation source-test Vitest');

  // 3. Fitting Linux worker still precedes mac-host for source-test Vitest.
  const fittingLinux = placementSample({
    achievableKiB: gibKiB(16),
    ceilingKiB: gibKiB(100),
    unreservedKiB: gibKiB(8),
    expectedStartMs: 0,
  });
  const fittingFixture = await createDarwinOverflowFixture(t, { nl1: fittingLinux, 'mac-host': idleMac });
  const linuxFirst = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], fittingFixture.invocation);
  assert.equal(linuxFirst.status, 0, linuxFirst.stderr);
  assert.equal(linuxFirst.stdout, 'remote:nl1\n', 'a Linux worker that can start now must still precede mac-host');

  // 4. Overloaded mac-host (load >= cores) rejects source-test overflow.
  const loadedMac = placementSample({
    platform: 'darwin',
    cores: 18,
    load: 244,
    totalKiB: gibKiB(128),
    availableKiB: gibKiB(60),
    unreservedKiB: gibKiB(60),
  });
  const loadedFixture = await createDarwinOverflowFixture(t, { nl1: busyLinux, 'mac-host': loadedMac });
  const overloaded = spawnSync('/bin/sh', [launcher, '--', 'vitest', 'run', 'fixture.test.ts'], loadedFixture.invocation);
  assert.equal(overloaded.status, 0, overloaded.stderr);
  assert.equal(overloaded.stdout, 'remote:nl1\n', 'an overloaded mac-host must reject source-test overflow');
  assert.match(overloaded.stderr, /^HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=overflow-only\b/m);

  // 5. Compilers remain excluded from Darwin overflow.
  const compilerFixture = await createDarwinOverflowFixture(t, { nl1: busyLinux, 'mac-host': idleMac });
  const compiler = spawnSync('/bin/sh', [launcher, '--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'apps/ui/tsconfig.json'], compilerFixture.invocation);
  assert.equal(compiler.status, 0, compiler.stderr);
  assert.equal(compiler.stdout, 'remote:nl1\n', 'compilers must remain on Linux');
  assert.match(compiler.stderr, /^HSTACK_PLACEMENT_EXCLUDED target=mac-host reason=overflow-only class=compilation-ui\S*$/m);
});
