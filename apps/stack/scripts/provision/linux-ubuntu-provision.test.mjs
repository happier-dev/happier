import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, readFile, mkdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { writeFakeBin } from '../testkit/core/fake_bin_harness.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const pinnedAgentBrowserVersion = (await readFile(join(__dirname, '.agent-browser-version'), 'utf8')).trim();

test('Bun-only provisioning repairs missing or stale compilers without unrelated host setup and is idempotent', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-bun-only-' });
  const pin = (await readFile(join(__dirname, '.bun-version'), 'utf8')).trim();
  const shellBoundary = join(root, 'os-boundary.sh');
  const writes = join(root, 'writes');
  // OS/download/install boundaries only; execute the actual provisioner and
  // its version/architecture decisions without writing system directories.
  await writeFile(shellBoundary, `
id() { printf '1000\\n'; }
sudo() { "$@"; }
uname() { printf '%s\\n' "$TEST_ARCH"; }
bun() { test -f "$TEST_HOST/bun.version" && /bin/cat "$TEST_HOST/bun.version"; }
curl() {
  printf '%s\\n' "$*" >> "$TEST_HOST/writes";
  while [ "$#" -gt 0 ]; do
    if [ "$1" = -o ]; then shift; : > "$1"; return; fi
    shift
  done
  return 79
}
unzip() { :; }
install() {
  [ "$4" = /usr/local/bin/bun ] || return 79
  printf '%s\\n' "$TEST_PIN" > "$TEST_HOST/bun.version"
}
apt-get() { return 79; }
npm() { return 79; }
`);
  for (const [arch, oldVersion, asset] of [['x86_64', '', 'x64'], ['aarch64', '1.3.5', 'aarch64']]) {
    await writeFile(join(root, 'bun.version'), oldVersion);
    await writeFile(writes, '');
    const env = { ...process.env, BASH_ENV: shellBoundary, TEST_HOST: root, TEST_PIN: pin,
      TEST_ARCH: arch, TMPDIR: root, HAPPIER_PROVISION_BUN_VERSION: '' };
    const run = () => spawnSync('bash', [join(__dirname, 'linux-ubuntu-provision.sh'), '--profile=bun'], { env, encoding: 'utf8' });
    const first = run();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal((await readFile(join(root, 'bun.version'), 'utf8')).trim(), pin);
    const downloads = await readFile(writes, 'utf8');
    assert.ok(downloads.includes(`bun-v${pin}/bun-linux-${asset}.zip`));
    assert.equal(run().status, 0);
    assert.equal(await readFile(writes, 'utf8'), downloads, 'a pinned compiler needs no second download');
    await assert.rejects(readFile(join(root, '.codex/config.toml')), { code: 'ENOENT' });
  }
});

test('fresh Lima provisioning forwards its CRLF companion or explicit Bun override without executing a live guest', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-lima-bun-owner-' });
  const fixtureProvisionDir = join(root, 'apps', 'stack', 'scripts', 'provision');
  await mkdir(fixtureProvisionDir, { recursive: true });
  for (const name of ['macos-lima-vm.sh', 'linux-ubuntu-provision.sh']) {
    await writeFile(join(fixtureProvisionDir, name), await readFile(join(__dirname, name)));
  }
  await writeFile(join(fixtureProvisionDir, '.agent-browser-version'), '7.7.7\r\n');
  // limactl is the genuine VM/process boundary. Never execute the streamed
  // provisioner: unknown VM commands fail closed rather than reaching the host.
  const { binDir } = writeFakeBin({ root, name: 'limactl', content: [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'case "$1" in',
    '  create) /bin/mkdir -p "$(dirname "$TEST_LIMA_CONFIG")"; echo "images: []" > "$TEST_LIMA_CONFIG" ;;',
    '  start|stop) ;;',
    '  shell)',
    '    [[ "$4" == env && "$5" == "HAPPIER_PROVISION_BUN_VERSION=$TEST_EXPECTED_BUN_VERSION" ]] || exit 79',
    '    [[ "$6" == "HAPPIER_PROVISION_AGENT_BROWSER_VERSION=$TEST_EXPECTED_AGENT_BROWSER_VERSION" ]] || exit 80',
    '    /bin/cat > /dev/null',
    '    ;;',
    '  *) exit 79 ;;',
    'esac',
  ].join('\n') + '\n' });
  for (const [index, profile, override, expected] of [
    [0, 'happier', '', '9.9.9'],
    [1, 'happier', '8.8.8', '8.8.8'],
    [2, 'installer', '', ''],
  ]) {
    const limaHome = join(root, `lima-${index}`);
    if (profile === 'happier') await writeFile(join(fixtureProvisionDir, '.bun-version'), '9.9.9\r\n');
    else await unlink(join(fixtureProvisionDir, '.bun-version'));
    const result = spawnSync('bash', [join(fixtureProvisionDir, 'macos-lima-vm.sh'), 'fixture'], {
      env: { ...process.env, HOME: root, LIMA_HOME: limaHome, PATH: `${binDir}:${process.env.PATH}`,
        HSTACK_PROVISION_PROFILE: profile, HAPPIER_PROVISION_BUN_VERSION: override,
        TEST_LIMA_CONFIG: join(limaHome, 'fixture', 'lima.yaml'), TEST_EXPECTED_BUN_VERSION: expected,
        HAPPIER_PROVISION_AGENT_BROWSER_VERSION: override ? '6.6.6' : '',
        TEST_EXPECTED_AGENT_BROWSER_VERSION: override ? '6.6.6' : '7.7.7' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
});

test('downloaded happier provisioning fails before OS writes without a valid companion or explicit Bun version', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-bun-owner-' });
  const script = join(root, 'linux-ubuntu-provision.sh');
  await writeFile(script, await readFile(join(__dirname, 'linux-ubuntu-provision.sh')));
  const aptLog = join(root, 'apt.log');
  const { binDir } = writeFakeBin({ root, name: 'apt-get', content:
    '#!/bin/sh\nprintf apt > "$TEST_APT_LOG"\nexit 79\n' });
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: root,
    HAPPIER_PROVISION_BUN_VERSION: '', TEST_APT_LOG: aptLog };
  const absent = spawnSync('bash', [script, '--profile=happier'], { env, encoding: 'utf8' });
  assert.equal(absent.status, 2, absent.stderr);
  assert.match(absent.stderr, /missing Bun version owner/);
  await writeFile(join(root, '.bun-version'), 'not-a-version\n');
  const invalid = spawnSync('bash', [script, '--profile=happier'], { env, encoding: 'utf8' });
  assert.equal(invalid.status, 2, invalid.stderr);
  assert.match(invalid.stderr, /invalid Bun version/);
  await assert.rejects(readFile(aptLog), { code: 'ENOENT' });
});

test('QA provisioning reuses only the browser install owner and preserves user Agent configuration', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-qa-provision-' });
  const manifest = JSON.stringify({ packageManager: 'pnpm@12.14.0' });
  await writeFile(join(root, 'package.json'), manifest);
  const log = join(root, 'browser.log');
  const { binDir } = writeFakeBin({ root, name: 'agent-browser', content:
    `#!/bin/sh\nif [ "$1" = --version ]; then echo "agent-browser ${pinnedAgentBrowserVersion}"; else printf "%s\\n" "$*" >> "$QA_BROWSER_LOG"; fi\n` });
  writeFakeBin({ root, name: 'uname', content: '#!/bin/sh\necho x86_64\n' });
  // If QA takes the full worker setup path, fail at its first OS/package boundary.
  for (const name of ['sudo', 'apt-get', 'npm', 'python3']) {
    writeFakeBin({ root, name, content: '#!/bin/sh\necho "unexpected non-browser setup" >&2\nexit 77\n' });
  }
  const result = spawnSync('bash', [join(__dirname, 'linux-ubuntu-provision.sh'), '--profile=qa'], {
    env: { ...process.env, HOME: root, PATH: `${binDir}:${process.env.PATH}`, QA_BROWSER_LOG: log }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal((await readFile(log, 'utf8')).trim(), 'install --with-deps');
  await assert.rejects(readFile(join(root, '.codex', 'config.toml')), { code: 'ENOENT' });
  // An absent browser CLI must install through the narrow non-interactive root boundary.
  const installed = join(root, 'installed');
  const privilegeLog = join(root, 'privilege.log');
  // npm's package acquisition/install is the external boundary. The real
  writeFakeBin({ root, name: 'npm', content: `#!${process.execPath}

require('node:assert/strict').deepEqual(process.argv.slice(2), ['install', '--global', '--no-audit', '--no-fund', '--allow-scripts=agent-browser', 'agent-browser@${pinnedAgentBrowserVersion}']);
require('node:fs').writeFileSync(process.env.QA_INSTALLED, 'installed');
` });
  writeFakeBin({ root, name: 'id', content: '#!/bin/sh\necho 1000\n' });
  writeFakeBin({ root, name: 'agent-browser', content:
    `#!/bin/sh\nif [ "$1" = --version ]; then if [ -f "$QA_INSTALLED" ]; then echo "agent-browser ${pinnedAgentBrowserVersion}"; else echo 0.0.0; fi; fi\n` });
  writeFakeBin({ root, name: 'sudo', content:
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$QA_PRIVILEGE_LOG"\n[ "$1" = -n ] || exit 78\nshift\nexec "$@"\n' });
  writeFakeBin({ root, name: 'node', content:
    '#!/bin/sh\nif [ "$1" = -p ]; then printf "%s\\n" "$QA_NODE_EXEC"; else exec "$QA_NODE_REAL" "$@"; fi\n' });
  const initialSetup = spawnSync('bash', [join(__dirname, 'linux-ubuntu-provision.sh'), '--profile=qa'], {
    cwd: root,
    env: { ...process.env, HOME: root, PATH: `${binDir}:${process.env.PATH}`, QA_NODE_EXEC: join(binDir, 'node'),
      QA_INSTALLED: installed, QA_PRIVILEGE_LOG: privilegeLog, QA_NODE_REAL: process.execPath }, encoding: 'utf8',
  });
  assert.equal(initialSetup.status, 0, initialSetup.stderr);
  assert.equal(await readFile(installed, 'utf8'), 'installed');
  assert.equal(await readFile(join(root, 'package.json'), 'utf8'), manifest);
  assert.match(await readFile(privilegeLog, 'utf8'), new RegExp(`^-n env ${binDir}/node ${binDir}/npm install --global`));
});

async function readIfExists(path) {
  try {
    return await readFile(path, 'utf-8');
  } catch {
    return '';
  }
}

test('QA provisioning upgrades a stale browser to the shared pin and then keeps it', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-qa-browser-pin-' });
  const pin = pinnedAgentBrowserVersion;
  const installed = join(root, 'installed');
  const acquisitions = join(root, 'acquisitions');
  const { binDir } = writeFakeBin({ root, name: 'agent-browser', content: [
    '#!/bin/sh',
    'if [ "$1" = --version ]; then',
    '  if [ -f "$QA_INSTALLED" ]; then cat "$QA_INSTALLED"; else echo 0.34.0; fi',
    'fi',
  ].join('\n') });
  writeFakeBin({ root, name: 'uname', content: '#!/bin/sh\necho x86_64\n' });
  writeFakeBin({ root, name: 'id', content: '#!/bin/sh\necho 0\n' });
  // npm is the acquisition boundary; the real provisioner selects the version.
  writeFakeBin({ root, name: 'npm', content: [
    '#!/bin/sh',
    'for arg do case "$arg" in agent-browser@*)',
    '  printf "%s\\n" "${arg#agent-browser@}" > "$QA_INSTALLED"',
    '  printf "%s\\n" "$arg" >> "$QA_ACQUISITIONS" ;; esac; done',
  ].join('\n') });
  const run = () => spawnSync('bash', [join(__dirname, 'linux-ubuntu-provision.sh'), '--profile=qa'], {
    env: { ...process.env, HOME: root, PATH: `${binDir}:${process.env.PATH}`,
      HAPPIER_PROVISION_AGENT_BROWSER_VERSION: '', QA_INSTALLED: installed, QA_ACQUISITIONS: acquisitions },
    encoding: 'utf8',
  });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal((await readIfExists(installed)).trim(), pin, 'a stale launcher must be replaced by the shared pin');
  assert.equal(run().status, 0);
  assert.equal((await readFile(acquisitions, 'utf8')).trim(), `agent-browser@${pin}`);
  await assert.rejects(readFile(join(root, '.codex', 'config.toml')), { code: 'ENOENT' });
});

test('linux provision consumes its companion Bun pin and installs browser tools through npm', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-linux-provision-test-'));
  const binDir = join(root, 'bin');
  const logDir = join(root, 'logs');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(binDir, { recursive: true });
  await mkdir(logDir, { recursive: true });
  await mkdir(join(root, '.codex'), { recursive: true });
  await writeFile(
    join(root, '.codex', 'config.toml'),
    [
      'model = "older-model"',
      'unrelated_root = "preserve-me"',
      '',
      '[features]',
      'hooks = false',
      'unrelated_feature = "preserve-me-too"',
      '',
      '[[preserved_items]]',
      'hooks = false',
      'name = "array-entry"',
      '',
      '[mcp_servers.preserved]',
      'command = "preserved-command"',
      '',
    ].join('\n'),
    'utf8',
  );

  const npmLog = join(logDir, 'npm.log');
  const aptLog = join(logDir, 'apt.log');
  const mutagenLog = join(logDir, 'mutagen.log');
  const bunDownloadLog = join(logDir, 'bun-download.log');
  const apparmorLog = join(logDir, 'apparmor.log');
  const agentBrowserLog = join(logDir, 'agent-browser.log');
  const agentBrowserInstalled = join(logDir, 'agent-browser-installed');
  const bashEnvPath = join(root, 'test-bash-env');
  await writeFile(
    bashEnvPath,
    `bun() { if [[ -x ${JSON.stringify(join(binDir, 'bun'))} ]]; then ${JSON.stringify(join(binDir, 'bun'))} "$@"; else echo 0.0.0; fi; }\n`
      // The script puts /usr/local/bin first; this computer's own Node and npm must stay behind the stand-ins.
      + `export() { builtin export "$@"; PATH=${JSON.stringify(binDir)}:"$PATH"; }\n`,
    'utf8',
  );

  const idPath = join(binDir, 'id');
  await writeFile(
    idPath,
    ['#!/usr/bin/env bash', 'if [[ "${1:-}" == "-u" ]]; then echo 1000; else echo "uid=1000"; fi'].join('\n') + '\n',
    'utf-8'
  );
  await chmod(idPath, 0o755);

  const sudoPath = join(binDir, 'sudo');
  await writeFile(
    sudoPath,
    ['#!/usr/bin/env bash', 'export RUN_AS_ROOT=1', 'exec "$@"'].join('\n') + '\n',
    'utf-8'
  );
  await chmod(sudoPath, 0o755);

  const aptPath = join(binDir, 'apt-get');
  await writeFile(
    aptPath,
    [
      '#!/usr/bin/env bash',
      `echo "apt-get $*" >> ${JSON.stringify(aptLog)}`,
      'exit 0',
    ].join('\n') + '\n',
    'utf-8'
  );
  await chmod(aptPath, 0o755);


  const nodePath = join(binDir, 'node');
  await writeFile(nodePath, ['#!/usr/bin/env bash', 'if [[ "${1:-}" == "--version" ]]; then echo v26.0.0; elif [[ "${1:-}" == "-p" ]]; then echo ' + JSON.stringify(nodePath) + '; else exec "$@"; fi'].join('\n') + '\n', 'utf-8');
  await chmod(nodePath, 0o755);

  const npmPath = join(binDir, 'npm');
  await writeFile(
    npmPath,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'echo "npm $* root=${RUN_AS_ROOT:-0}" >> ' + JSON.stringify(npmLog),
      'if [[ "${1:-}" == "--version" ]]; then',
      '  echo "11.0.0"',
      '  exit 0',
      'fi',
      `if [[ "\${1:-}" == "install" && "$*" == *"agent-browser@${pinnedAgentBrowserVersion}"* ]]; then : > ${JSON.stringify(agentBrowserInstalled)}; fi`,
      'if [[ "${1:-}" == "exec" && "$*" == *"playwright@1.58.2"* ]]; then',
      '  browser_dir="$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-1208/chrome-linux"',
      '  /bin/mkdir -p "$browser_dir"',
      '  : > "$browser_dir/headless_shell"',
      '  chmod 755 "$browser_dir/headless_shell"',
      'fi',
      'exit 0',
    ].join('\n') + '\n',
    'utf-8'
  );
  await chmod(npmPath, 0o755);


  const agentBrowserPath = join(binDir, 'agent-browser');
  await writeFile(
    agentBrowserPath,
    [
      '#!/usr/bin/env bash',
      `echo "agent-browser $*" >> ${JSON.stringify(agentBrowserLog)}`,
      `if [[ "\${1:-}" == "--version" ]]; then if [[ -f ${JSON.stringify(agentBrowserInstalled)} ]]; then echo ${pinnedAgentBrowserVersion}; else echo 0.0.0; fi; fi`,
    ].join('\n') + '\n',
    'utf-8',
  );
  await chmod(agentBrowserPath, 0o755);

  const existingMutagenPath = join(binDir, 'mutagen');
  await writeFile(existingMutagenPath, '#!/usr/bin/env bash\necho 0.0.0\n', 'utf-8');
  await chmod(existingMutagenPath, 0o755);

  const unamePath = join(binDir, 'uname');
  await writeFile(unamePath, '#!/usr/bin/env bash\necho aarch64\n', 'utf-8');
  await chmod(unamePath, 0o755);

  const curlPath = join(binDir, 'curl');
  await writeFile(
    curlPath,
    [
      '#!/usr/bin/env bash',
      `echo "curl $*" >> ${JSON.stringify(mutagenLog)}`,
      `if [[ "$*" == *"github.com/oven-sh/bun/releases/download"* ]]; then echo "curl $*" >> ${JSON.stringify(bunDownloadLog)}; fi`,
      'output=""',
      'while [[ $# -gt 0 ]]; do',
      '  if [[ "$1" == "-o" ]]; then output="$2"; shift 2; else shift; fi',
      'done',
      ': > "$output"',
    ].join('\n') + '\n',
    'utf-8',
  );
  await chmod(curlPath, 0o755);

  const tarPath = join(binDir, 'tar');
  await writeFile(
    tarPath,
    [
      '#!/usr/bin/env bash',
      'destination=""',
      'while [[ $# -gt 0 ]]; do',
      '  if [[ "$1" == "-C" ]]; then destination="$2"; shift 2; else shift; fi',
      'done',
      'printf "#!/usr/bin/env bash\\necho 0.18.1\\n" > "$destination/mutagen"',
      'chmod 755 "$destination/mutagen"',
      ': > "$destination/mutagen-agents.tar.gz"',
    ].join('\n') + '\n',
    'utf-8',
  );
  await chmod(tarPath, 0o755);

  const unzipPath = join(binDir, 'unzip');
  await writeFile(
    unzipPath,
    [
      '#!/usr/bin/env bash',
      'destination=""',
      'while [[ $# -gt 0 ]]; do',
      '  if [[ "$1" == "-d" ]]; then destination="$2"; shift 2; else shift; fi',
      'done',
      'bundle_dir="$destination/bun-linux-aarch64"',
      '/bin/mkdir -p "$bundle_dir"',
      'printf "#!/usr/bin/env bash\\necho 9.9.9\\n" > "$bundle_dir/bun"',
      'chmod 755 "$bundle_dir/bun"',
    ].join('\n') + '\n',
    'utf-8',
  );
  await chmod(unzipPath, 0o755);

  const installPath = join(binDir, 'install');
  await writeFile(
    installPath,
    [
      '#!/usr/bin/env bash',
      `echo "install $*" >> ${JSON.stringify(mutagenLog)}`,
      'source="${@: -2:1}"',
      'destination="${@: -1}"',
      `if [[ "$destination" == "/usr/local/bin/mutagen" ]]; then cp "$source" ${JSON.stringify(join(binDir, 'mutagen'))}; chmod 755 ${JSON.stringify(join(binDir, 'mutagen'))}; fi`,
      `if [[ "$destination" == "/usr/local/bin/bun" ]]; then cp "$source" ${JSON.stringify(join(binDir, 'bun'))}; chmod 755 ${JSON.stringify(join(binDir, 'bun'))}; fi`,
      `if [[ "$destination" == ${JSON.stringify(join(root, '.agent-browser', 'config.json'))} ]]; then cp "$source" "$destination"; chmod 644 "$destination"; fi`,
    ].join('\n') + '\n',
    'utf-8',
  );
  await chmod(installPath, 0o755);

  const apparmorParserPath = join(binDir, 'apparmor_parser');
  await writeFile(
    apparmorParserPath,
    `#!/usr/bin/env bash\necho "apparmor_parser $*" >> ${JSON.stringify(apparmorLog)}\n`,
    'utf-8',
  );
  await chmod(apparmorParserPath, 0o755);

  const aaEnabledPath = join(binDir, 'aa-enabled');
  await writeFile(aaEnabledPath, '#!/usr/bin/env bash\nexit 0\n');
  await chmod(aaEnabledPath, 0o755);

  // A downloaded provision script has no checkout. Its same-ref companion pin
  // must drive the real install path, independently of the caller's cwd.
  const scriptPath = join(root, 'linux-ubuntu-provision.sh');
  await writeFile(scriptPath, await readFile(join(__dirname, 'linux-ubuntu-provision.sh')));
  await writeFile(join(root, '.agent-browser-version'), pinnedAgentBrowserVersion);
  // Windows checkout line endings must not change the scalar version.
  await writeFile(join(root, '.bun-version'), '9.9.9\r\n');
  const res = spawnSync('bash', [scriptPath, '--profile=happier'], {
    cwd: root,
    env: {
      ...process.env,
      HOME: root,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      HAPPIER_PROVISION_BUN_VERSION: '',
      BASH_ENV: bashEnvPath,
    },
    encoding: 'utf-8',
  });

  assert.equal(res.status, 0, `expected exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

  const userSystemdUnitDir = join(root, '.config', 'systemd', 'user');
  const happierSliceUnit = await readFile(join(userSystemdUnitDir, 'happier.slice'), 'utf8');
  const happierCriticalSliceUnit = await readFile(join(userSystemdUnitDir, 'happier-critical.slice'), 'utf8');
  const happierJobsSliceUnit = await readFile(join(userSystemdUnitDir, 'happier-jobs.slice'), 'utf8');
  assert.match(happierSliceUnit, /^\[Unit\]$/m);
  assert.match(happierCriticalSliceUnit, /^\[Slice\]$/m);
  assert.match(happierCriticalSliceUnit, /^MemoryLow=4G$/m);
  assert.doesNotMatch(happierCriticalSliceUnit, /^(?:MemoryMax|MemoryHigh|TasksMax|OOM\w*)=/mu);
  assert.match(happierJobsSliceUnit, /^\[Slice\]$/m);
  assert.match(happierJobsSliceUnit, /^CPUWeight=50$/m);
  assert.match(happierJobsSliceUnit, /^IOWeight=50$/m);
  assert.doesNotMatch(happierJobsSliceUnit, /^(?:MemoryHigh|MemoryMax|TasksMax|OOM\w*)=/mu);

  const npmOut = await readIfExists(npmLog);

  const aptOut = await readIfExists(aptLog);
  assert.match(aptOut, /apt-get update/, 'expected apt-get update to run');
  assert.match(aptOut, /apt-get install/, 'expected apt-get install to run');
  assert.match(aptOut, /ripgrep/, 'expected the worker source-search tool to be installed');
  assert.match(aptOut, /(?:^|\s)gh(?:\s|$)/, 'expected the GitHub CLI to be installed');
  assert.match(aptOut, /(?:^|\s)golang-go(?:\s|$)/, 'expected the daemon support build toolchain to be installed');
  assert.match(aptOut, /apt-get install[^\n]*[\s\S]*bubblewrap/, 'expected the agent sandbox runtime to be installed');
  const aptArguments = aptOut.split(/\s+/u);
  for (const developmentPackage of ['libgstreamer1.0-dev', 'libgstreamer-plugins-base1.0-dev', 'libx11-dev']) {
    assert.ok(aptArguments.includes(developmentPackage), `expected the capture build dependency ${developmentPackage}`);
  }
  const mutagenOut = await readIfExists(mutagenLog);
  assert.match(
    mutagenOut,
    /mutagen_linux_arm64_v0\.18\.1\.tar\.gz/,
    'expected the matching ARM64 Mutagen release to be installed',
  );
  assert.match(mutagenOut, /install .*mutagen-agents\.tar\.gz \/usr\/local\/bin\/mutagen-agents\.tar\.gz/);
  assert.match(await readIfExists(bunDownloadLog), /bun-v9\.9\.9\/bun-linux-aarch64\.zip/);
  assert.match(mutagenOut, /install .*\/bun-linux-aarch64\/bun \/usr\/local\/bin\/bun/);
  assert.equal(spawnSync(join(binDir, 'bun'), ['--version'], { encoding: 'utf-8' }).stdout.trim(), '9.9.9');
  assert.match(mutagenOut, /install .* \/etc\/apparmor\.d\/happier-bwrap/);
  assert.match(await readIfExists(apparmorLog), /apparmor_parser -r \/etc\/apparmor\.d\/happier-bwrap/);
  assert.ok(npmOut.includes(
    `npm install --global --no-audit --no-fund --allow-scripts=agent-browser agent-browser@${pinnedAgentBrowserVersion} root=1`,
  ));
  assert.match(
    npmOut,
    /npm exec --yes --package=playwright@1\.58\.2 -- playwright install --with-deps chromium-headless-shell root=0/,
  );
  assert.doesNotMatch(await readIfExists(agentBrowserLog), /agent-browser install --with-deps/);
  assert.deepEqual(
    JSON.parse(await readFile(join(root, '.agent-browser', 'config.json'), 'utf8')),
    {
      executablePath: join(
        root,
        '.cache',
        'happier',
        'agent-browser-browsers',
        'chromium_headless_shell-1208',
        'chrome-linux',
        'headless_shell',
      ),
      args: '--no-sandbox',
    },
  );

  const codexConfigPath = join(root, '.codex', 'config.toml');
  const codexConfig = await readFile(codexConfigPath, 'utf8');
  for (const expected of [
    'model = "gpt-5.6-sol"',
    'model_reasoning_effort = "medium"',
    'cli_auth_credentials_store = "file"',
    'project_doc_max_bytes = 98304',
    'startup_timeout_sec = 20',
    'web_search = "live"',
    'preferred_auth_method = "chatgpt"',
    'personality = "pragmatic"',
    'approval_policy = "never"',
    'sandbox_mode = "danger-full-access"',
    'service_tier = "default"',
    'hooks = true',
    'unified_exec = true',
    'shell_snapshot = true',
    'multi_agent = true',
    'goals = true',
    'terminal_resize_reflow = false',
    'js_repl = false',
    '[features.multi_agent_v2]',
    'hide_spawn_agent_metadata = false',
    'tool_namespace = "agents"',
    'max_concurrent_threads_per_session = 42',
    '[agents]',
    'max_threads = 100',
    '[sandbox_workspace_write]',
    'network_access = true',
  ]) {
    assert.match(codexConfig, new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  }
  assert.match(codexConfig, /^unrelated_root = "preserve-me"$/m);
  assert.match(codexConfig, /^unrelated_feature = "preserve-me-too"$/m);
  assert.match(codexConfig, /^\[\[preserved_items\]\]\nhooks = false\nname = "array-entry"$/m);
  assert.match(codexConfig, /^\[mcp_servers\.preserved\]$/m);
  assert.match(codexConfig, /^command = "preserved-command"$/m);

  const secondResult = spawnSync('bash', [scriptPath, '--profile=happier'], {
    cwd: root,
    env: {
      ...process.env,
      HOME: root,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      HAPPIER_PROVISION_BUN_VERSION: '9.9.9',
      BASH_ENV: bashEnvPath,
    },
    encoding: 'utf-8',
  });
  assert.equal(secondResult.status, 0, `expected second exit 0\nstdout:\n${secondResult.stdout}\nstderr:\n${secondResult.stderr}`);
  // aa-enabled and apparmor_parser are OS boundaries: WSL can ship the
  // userspace parser without exposing the kernel profile-loading interface.
  await writeFile(aaEnabledPath, '#!/usr/bin/env bash\nexit 1\n');
  await writeFile(join(binDir, 'apparmor_parser'), '#!/usr/bin/env bash\nexit 17\n');
  const unsupportedKernel = spawnSync('bash', [scriptPath, '--profile=happier'], {
    cwd: root, env: { ...process.env, HOME: root, PATH: `${binDir}:${process.env.PATH ?? ''}`, HAPPIER_PROVISION_BUN_VERSION: '9.9.9', BASH_ENV: bashEnvPath }, encoding: 'utf8',
  });
  assert.equal(unsupportedKernel.status, 0, `unsupported AppArmor kernel must remain provisionable: ${unsupportedKernel.stderr}`);
  assert.equal(await readFile(codexConfigPath, 'utf8'), codexConfig, 'expected Codex config convergence to be idempotent');
  assert.equal(await readFile(join(userSystemdUnitDir, 'happier.slice'), 'utf8'), happierSliceUnit);
  assert.equal(await readFile(join(userSystemdUnitDir, 'happier-critical.slice'), 'utf8'), happierCriticalSliceUnit);
  assert.equal(await readFile(join(userSystemdUnitDir, 'happier-jobs.slice'), 'utf8'), happierJobsSliceUnit);
  assert.equal(
    (await readIfExists(bunDownloadLog)).match(/bun-v9\.9\.9\/bun-linux-aarch64\.zip/g)?.length,
    1,
    'expected an already-pinned Bun installation to avoid a second download',
  );
});

test('linux provision (installer profile) does not touch node/npm', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-linux-provision-installer-test-'));
  const binDir = join(root, 'bin');
  const logDir = join(root, 'logs');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(binDir, { recursive: true });
  await mkdir(logDir, { recursive: true });

  const npmLog = join(logDir, 'npm.log');

  const idPath = join(binDir, 'id');
  await writeFile(idPath, ['#!/usr/bin/env bash', 'echo 1000'].join('\n') + '\n', 'utf-8');
  await chmod(idPath, 0o755);

  const sudoPath = join(binDir, 'sudo');
  await writeFile(sudoPath, ['#!/usr/bin/env bash', 'export RUN_AS_ROOT=1', 'exec "$@"'].join('\n') + '\n', 'utf-8');
  await chmod(sudoPath, 0o755);

  const aptPath = join(binDir, 'apt-get');
  await writeFile(aptPath, ['#!/usr/bin/env bash', 'exit 0'].join('\n') + '\n', 'utf-8');
  await chmod(aptPath, 0o755);

  const npmPath = join(binDir, 'npm');
  await writeFile(
    npmPath,
    [
      '#!/usr/bin/env bash',
      `echo "npm $*" >> ${JSON.stringify(npmLog)}`,
      'exit 0',
    ].join('\n') + '\n',
    'utf-8'
  );
  await chmod(npmPath, 0o755);

  const scriptPath = join(__dirname, 'linux-ubuntu-provision.sh');
  const res = spawnSync('bash', [scriptPath, '--profile=installer'], {
    cwd: root,
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
    encoding: 'utf-8',
  });

  assert.equal(res.status, 0, `expected exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

  const npmOut = await readIfExists(npmLog);
  assert.equal(npmOut.trim(), '', 'expected no npm calls in installer profile');
});


test('resource-only provisioning installs the existing policy in the worker home without host setup', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-user-resources-' });
  const home = join(root, 'worker-home');
  await mkdir(home);
  const { binDir } = writeFakeBin({ root, name: 'apt-get', content: '#!/bin/sh\nexit 79\n' });
  const reload = join(root, 'manager-reload');
  writeFakeBin({ root, name: 'id', content: '#!/bin/sh\nprintf "1604\\n"\n' });
  writeFakeBin({ root, name: 'sudo', content: '#!/bin/sh\nexport TEST_SYSTEM_MANAGER=1\nexec "$@"\n' });
  writeFakeBin({ root, name: 'systemctl', content: `#!/bin/sh
if [ "$1" = --user ]; then
  printf '%s\\n' "$*" > '${reload}'
else
  [ "$TEST_SYSTEM_MANAGER" = 1 ] || exit 78
  printf '%s\\n' "$*" >> '${join(root, 'system-manager')}'
fi
` });
  const run = (...args) => spawnSync('bash', [join(__dirname, 'linux-ubuntu-provision.sh'), '--profile=resources', ...args], {
    env: { ...process.env, HOME: home, PATH: `${binDir}:${process.env.PATH}`, DBUS_SESSION_BUS_ADDRESS: '' },
    encoding: 'utf8',
  });
  const result = run();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal((await readFile(reload, 'utf8')).trim(), '--user daemon-reload',
    'noninteractive SSH can reach a user manager without an explicit bus variable');
  const directory = join(home, '.config/systemd/user');
  const jobs = await readFile(join(directory, 'happier-jobs.slice'), 'utf8');
  const critical = await readFile(join(directory, 'happier-critical.slice'), 'utf8');
  assert.match(jobs, /^CPUWeight=50$/mu);
  assert.match(jobs, /^IOWeight=50$/mu);
  assert.match(critical, /^MemoryLow=4G$/mu);
  assert.doesNotMatch(jobs + critical, /^(?:MemoryHigh|MemoryMax|TasksMax|OOM\w*)=/mu);
  assert.equal(await readIfExists(join(root, 'system-manager')), '', 'worker provisioning needs no system manager writes');
  const controller = run('--controller');
  assert.equal(controller.status, 0, controller.stderr || controller.stdout);
  assert.equal((await readFile(join(root, 'system-manager'), 'utf8')).trim(),
    'set-property user-1604.slice CPUWeight=50 IOWeight=50');
  const repeated = run('--controller');
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(await readFile(join(directory, 'happier-jobs.slice'), 'utf8'), jobs);
});
