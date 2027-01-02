import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createMinisignProgramKey, createMinisignTestSigner, useMinisignProgram } from '../testing/releaseArtifactFixtures.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const installers = join(repoRoot, 'scripts', 'release', 'installers');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const powerShell = process.env.HAPPIER_TEST_POWERSHELL || 'pwsh';
const powerShellRuns = process.platform !== 'win32' && spawnSync(powerShell, ['-NoProfile', '-Command', 'exit 0']).status === 0;
const quote = (value) => `'${value.replaceAll("'", "''")}'`;

useMinisignProgram();
const minisign2 = execFileSync('bash', ['-c', 'command -v minisign'], { encoding: 'utf8' }).trim();
const oldKey = createMinisignProgramKey({ kind: '0.2' });
const newKey = createMinisignTestSigner();
const foreignKey = createMinisignTestSigner({ keyIdByte: 2 });

// The facts the scripts have to agree with, read from their owners.
const owners = JSON.parse(execFileSync(process.execPath, [
  '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', '--input-type=module', '-e',
  `import { DEFAULT_MINISIGN_PUBLIC_KEY } from './packages/release-runtime/src/minisign.ts';
   import { describeCliPayloadDowngrade } from './packages/cli-common/src/firstPartyRuntime/installVersionedPayload.ts';
   const versions = ['0.1.0', '0.2.0', '0.2.18', '0.2.99-dev.7', '0.3.0-dev.1', '0.3.0-preview.2', '0.3.0', '0.10.1', '0.20.0', '1.0.0', '1.2.3', '10.2.0'];
   console.log(JSON.stringify({ publicKey: DEFAULT_MINISIGN_PUBLIC_KEY, before03: versions.map((candidateVersion) => [candidateVersion,
     describeCliPayloadDowngrade({ installedVersion: '99.0.0', candidateVersion, explicitlyRequested: true }).keepInstalled]) }));`,
], { cwd: repoRoot, encoding: 'utf8' }));

function executable(path, source) {
  writeFileSync(path, source);
  chmodSync(path, 0o755);
}

/** One release folder as it is published: an archive for each script, their checksums, and the given signatures. */
function createRelease(root, { version, minisig, minisig2, change }) {
  const assets = join(root, 'assets');
  mkdirSync(assets);
  const checksums = [];
  for (const target of [`linux-${arch}`, `darwin-${arch}`, 'windows-x64']) {
    const stem = `happier-v${version}-${target}`;
    const payload = join(root, 'payload', stem);
    mkdirSync(payload, { recursive: true });
    executable(join(payload, target === 'windows-x64' ? 'happier.exe' : 'happier'), `#!/usr/bin/env bash
: > "$HAPPIER_TEST_STARTED"
if [[ "$1" == self && "$2" == __install-payload ]]; then
  : > "$HAPPIER_TEST_INSTALLED"
  mkdir -p "$HAPPIER_INSTALL_DIR/bin" && cp "$0" "$HAPPIER_INSTALL_DIR/bin/hprev.exe"
fi
if [[ "$1" == --version ]]; then echo ${version}; fi
exit 0
`);
    execFileSync('tar', ['-czf', join(assets, `${stem}.tar.gz`), '-C', join(root, 'payload'), stem]);
    checksums.push(`${createHash('sha256').update(readFileSync(join(assets, `${stem}.tar.gz`))).digest('hex')}  ${stem}.tar.gz\n`);
  }
  const checksumsPath = join(assets, `checksums-happier-v${version}.txt`);
  writeFileSync(checksumsPath, checksums.join(''));
  oldKey.signFile(checksumsPath);
  const oldSignature = readFileSync(`${checksumsPath}.minisig`);
  rmSync(`${checksumsPath}.minisig`);
  const signatures = {
    old: () => oldSignature,
    new: () => newKey.sign(readFileSync(checksumsPath)),
    foreign: () => foreignKey.sign(readFileSync(checksumsPath)),
    garbage: () => 'not a signature\n',
  };
  if (minisig) writeFileSync(`${checksumsPath}.minisig`, signatures[minisig]());
  if (minisig2) writeFileSync(`${checksumsPath}.minisig2`, signatures[minisig2]());
  if (change === 'checksums') writeFileSync(checksumsPath, `${checksums.join('')}${'0'.repeat(64)}  added.tar.gz\n`);
  return assets;
}

const scripts = {
  'install.sh': ({ assets, env, version }) => spawnSync('bash', [join(installers, 'install.sh'), '--without-daemon'], {
    encoding: 'utf8', env: { ...env, HAPPIER_INSTALL_VERSION: version },
  }),
  'install.ps1': ({ root, env, version, upgradedProgram }) => {
    const source = readFileSync(join(installers, 'install.ps1'), 'utf8').replace(/^\uFEFF/, '');
    // Registry writes, Windows inventory, window visibility and winget are OS boundaries.
    writeFileSync(join(root, 'install.ps1'), source.replaceAll('[Environment]::SetEnvironmentVariable', '[InstallerTest.Environment]::SetEnvironmentVariable'));
    executable(join(root, 'tools', 'tar.exe'), '#!/bin/sh\nexec tar "$@"\n');
    writeFileSync(join(root, 'run.ps1'), [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -TypeDefinition 'namespace InstallerTest { public static class Environment { public static void SetEnvironmentVariable(string name, string value, System.EnvironmentVariableTarget target) {} } }'",
      'function Get-CimInstance { param($ClassName, $Filter, $ErrorAction) }',
      'function Get-ScheduledTask { param($TaskPath, $ErrorAction) }',
      'function Start-Process { param($FilePath, $ArgumentList, [switch]$PassThru, $RedirectStandardOutput, $RedirectStandardError, $WindowStyle) $PSBoundParameters.Remove("WindowStyle") | Out-Null; Microsoft.PowerShell.Management\\Start-Process @PSBoundParameters }',
      upgradedProgram
        ? `function winget { Copy-Item -Force ${quote(minisign2)} ${quote(join(root, 'tools', 'minisign'))}; $global:LASTEXITCODE = 0 }`
        : 'function winget { $global:LASTEXITCODE = 1 }',
      `& ${quote(join(root, 'install.ps1'))} -Channel preview -Version ${version} -Yes -WithoutDaemon`,
    ].join('\n'));
    return spawnSync(powerShell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'run.ps1')], { encoding: 'utf8', env, maxBuffer: 2 ** 22 });
  },
  'fetch-verified-release-artifact.sh': ({ root, env, version, publicKey }) => {
    writeFileSync(join(root, 'old.pub'), oldKey.publicKeyFile);
    writeFileSync(join(root, 'new.pub'), publicKey === 'old' ? foreignKey.publicKeyFile : newKey.publicKeyFile);
    const result = spawnSync('sh', [join(repoRoot, 'scripts', 'pipeline', 'docker', 'fetch-verified-release-artifact.sh'),
      '--base-url', `file://${root}`, '--release-tag', 'assets', '--product', 'happier', '--version', version, '--os', 'linux', '--arch', arch,
      '--dest', join(root, 'dest'), '--pubkey', join(root, 'old.pub'), '--pubkey2', join(root, 'new.pub')], { encoding: 'utf8', env });
    if (existsSync(join(root, 'dest', 'happier'))) writeFileSync(env.HAPPIER_TEST_INSTALLED, '');
    return result;
  },
};

/** The computer's own unpacking programs; the minisign they unpack can't start. */
function unpackMinisignThatCannotStart(tools) {
  const program = join(tools, 'cannot-start');
  executable(program, '#!/bin/sh\nkill -9 $$\n');
  for (const name of ['tar', 'ditto', 'unzip']) {
    const found = spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' });
    if (found.status !== 0) continue;
    executable(join(tools, name), `#!/bin/sh
${found.stdout.trim()} "$@" || exit
for folder; do :; done
if [ -d "$folder" ]; then find "$folder" -type f -name minisign -exec cp ${program} {} \\;; fi
`);
  }
}

/** Runs one real script against one release. `publicKey` is the key the person's own setting names, if any. */
function run(script, { publicKey, oldProgram = false, upgradedProgram = true, downloadedProgramStarts = true, ...release }) {
  const root = mkdtempSync(join(tmpdir(), 'happier-installer-signature-'));
  try {
    const assets = createRelease(root, release);
    mkdirSync(join(root, 'tools'));
    if (oldProgram) executable(join(root, 'tools', 'minisign'), `#!/bin/sh
if [ "$1" = -v ]; then echo 'minisign 0.12'; exit 0; fi
case "$*" in *.minisig2*) echo 'Unsupported signature algorithm' >&2; exit 1 ;; esac
exec ${minisign2} "$@"
`);
    if (!downloadedProgramStarts) unpackMinisignThatCannotStart(join(root, 'tools'));
    const env = {
      ...process.env,
      PATH: `${join(root, 'tools')}:${process.env.PATH}`,
      HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), HAPPIER_HOME_DIR: join(root, 'state'),
      HAPPIER_INSTALL_DIR: join(root, 'install'), HAPPIER_BIN_DIR: join(root, 'install', 'bin'),
      HAPPIER_RELEASE_ASSETS_DIR: assets, HAPPIER_TEST_INSTALLED: join(root, 'installed'), HAPPIER_TEST_STARTED: join(root, 'started'),
      HAPPIER_NO_PATH_UPDATE: '1', HAPPIER_NONINTERACTIVE: '1', NO_COLOR: '1', GITHUB_TOKEN: '', HAPPIER_GITHUB_TOKEN: '',
    };
    mkdirSync(env.HOME);
    for (const name of ['HAPPIER_MINISIGN_PUBKEY', 'HAPPIER_MINISIGN_PUBKEY_URL', 'HAPPIER_CHANNEL', 'HAPPIER_PRODUCT', 'HAPPIER_INSTALL_VERSION', 'HAPPIER_INSTALLER_RUN_ACTION', 'HAPPIER_INSTALLER_ACTION']) delete env[name];
    if (publicKey) env.HAPPIER_MINISIGN_PUBKEY = { old: oldKey.publicKeyFile, new: newKey.publicKeyFile }[publicKey];
    const result = scripts[script]({ root, assets, env, version: release.version, upgradedProgram, publicKey });
    const output = `${result.stdout}\n${result.stderr}`;
    return {
      installed: existsSync(env.HAPPIER_TEST_INSTALLED), started: existsSync(env.HAPPIER_TEST_STARTED), status: result.status, output,
      // PowerShell draws an error as a block with a bar at each line start.
      text: output.replace(/\u001b\[[0-9;]*m/g, '').replace(/\s*\n[\s|]*/g, ' '),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const refusal = (version) => new RegExp(`The release signature of [Hh]appier(?: CLI)? ${version.replaceAll('.', '\\.')} is missing or not valid`, 'g');

const accepted = {
  '0.3 with its signature': { version: '0.3.0', minisig: 'old', minisig2: 'new', publicKey: 'new' },
  '0.3 on a computer with an older minisign': { version: '0.3.0', minisig: 'old', minisig2: 'new', publicKey: 'new', oldProgram: true },
  '0.2 with its signature': { version: '0.2.18', minisig: 'old', publicKey: 'old' },
  '0.2 on a computer with an older minisign': { version: '0.2.18', minisig: 'old', publicKey: 'old', oldProgram: true },
  '0.2 without looking at a second signature beside it': { version: '0.2.18', minisig: 'old', minisig2: 'garbage', publicKey: 'old' },
};
const refused = {
  '0.3 whose checksums were changed': { version: '0.3.0', minisig: 'old', minisig2: 'new', publicKey: 'new', change: 'checksums' },
  '0.3 that has only the 0.2 signature': { version: '0.3.0', minisig: 'old', publicKey: 'new' },
  '0.3 that has only the 0.2 signature, with the 0.2 key set': { version: '0.3.0', minisig: 'old', publicKey: 'old' },
  '0.3 whose signature was made with the 0.2 key': { version: '0.3.0', minisig: 'old', minisig2: 'old', publicKey: 'new' },
  '0.3 signed with a key that is not built in': { version: '0.3.0', minisig: 'old', minisig2: 'foreign' },
};

for (const script of Object.keys(scripts)) {
  const docker = script === 'fetch-verified-release-artifact.sh';
  const options = { skip: script === 'install.ps1' && !powerShellRuns && 'Requires PowerShell with POSIX executable fixtures' };
  for (const [name, release] of Object.entries(accepted)) {
    // The image brings its own minisign; there is no computer with an older one.
    if (docker && release.oldProgram) continue;
    test(`${script} installs ${name}`, options, () => {
      const result = run(script, release);
      assert.equal(result.status, 0, result.output);
      assert.equal(result.installed, true, result.output);
    });
  }
  for (const [name, release] of Object.entries(refused)) {
    test(`${script} refuses ${name}`, options, () => {
      const result = run(script, release);
      assert.notEqual(result.status, 0, result.output);
      assert.equal(result.installed, false, result.output);
      assert.equal(result.text.match(refusal(release.version))?.length, 1, result.output);
    });
  }
  test(`${script} decides like the rest of Happier which version is before 0.3`, options, () => {
    for (const [version, before03] of owners.before03) {
      const result = run(script, { version, minisig: 'old', publicKey: 'old' });
      assert.equal(result.installed, before03, `${version}\n${result.output}`);
    }
  });
}

test('fetch-verified-release-artifact.sh names the minisign it needs for 0.3', () => {
  const result = run('fetch-verified-release-artifact.sh', { version: '0.3.0', minisig: 'old', minisig2: 'new', publicKey: 'new', oldProgram: true });
  assert.notEqual(result.status, 0);
  assert.equal(result.installed, false);
  assert.match(result.text, /minisign 2 or newer is required/);
});

test("install.sh installs nothing and says why when the minisign it downloaded can't start", () => {
  const result = run('install.sh', {
    version: '0.3.0', minisig: 'old', minisig2: 'new', publicKey: 'new', oldProgram: true, downloadedProgramStarts: false,
  });
  assert.equal(result.status, 1, result.output);
  assert.equal(result.started, false, result.output);
  assert.equal(result.installed, false, result.output);
  assert.doesNotMatch(result.text, /verification passed/i);
  assert.match(result.text, /The downloaded minisign doesn't run on this computer\./);
  assert.match(result.text, /Happier CLI 0\.3\.0 needs minisign 2 or newer .* nothing was installed\. Install minisign \(https:\S+\)/);
});

test('install.ps1 names the minisign it needs for 0.3 when none can be installed', {
  skip: !powerShellRuns && 'Requires PowerShell with POSIX executable fixtures',
}, () => {
  const result = run('install.ps1', { version: '0.3.0', minisig: 'old', minisig2: 'new', publicKey: 'new', oldProgram: true, upgradedProgram: false });
  assert.notEqual(result.status, 0);
  assert.equal(result.installed, false);
  assert.match(result.text, /minisign 2 or newer is not available and could not be installed automatically/);
});

test('the installers bring the minisign that the release tools use', () => {
  const pinned = readFileSync(join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh'), 'utf8');
  const [version] = pinned.match(/(?<=minisign_version=")[^"]+/);
  const [linux, macos, windows] = pinned.match(/(?<=expected_sha=")[a-f0-9]{64}/g);
  for (const [name, hashes] of [['install.sh', [linux, macos]], ['install.ps1', [windows]]]) {
    const source = readFileSync(join(installers, name), 'utf8');
    for (const expected of [version, ...hashes]) assert.ok(source.includes(expected), `${name} does not have ${expected}`);
  }
});

test('every installer carries the release key that 0.3 itself checks with', () => {
  const key = owners.publicKey.trim();
  for (const name of ['install.sh', 'install.ps1', 'happier-release2.pub']) {
    assert.ok(readFileSync(join(installers, name), 'utf8').includes(key), `${name} does not carry it`);
  }
});
