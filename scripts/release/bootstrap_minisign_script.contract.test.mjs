import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('bootstrap-minisign script uses portable find grouping syntax', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh'), 'utf8');
  assert.doesNotMatch(raw, /find [^\n]*\\\\\(/, 'bootstrap-minisign should not double-escape find grouping');
  assert.match(
    raw,
    /find [^\n]*\\\( -name minisign -o -name minisign\.exe \\\)/,
    'bootstrap-minisign should use single-escaped find grouping for minisign binary lookup',
  );
});

test('bootstrap-minisign retries transient download failures without weakening checksum verification', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh'), 'utf8');
  assert.match(raw, /curl -fsSL[\s\S]*?--retry 4[\s\S]*?--retry-all-errors[\s\S]*?--connect-timeout 30[\s\S]*?--max-time 300/);
  assert.match(raw, /actual_sha=.*sha256sum[\s\S]*?actual_sha.*expected_sha/, 'retrying downloads must remain checksum-pinned');
});

test('bootstrap-minisign script selects linux minisign binary by runner architecture first', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh'), 'utf8');
  assert.match(raw, /case "\$\{arch\}" in[\s\S]*?x86_64\|amd64\)[\s\S]*?linux_arch="x86_64"/);
  assert.match(raw, /case "\$\{arch\}" in[\s\S]*?aarch64\|arm64\)[\s\S]*?linux_arch="aarch64"/);
  assert.match(
    raw,
    /candidate="\$\{extract_dir\}\/minisign-linux\/\$\{linux_arch\}\/minisign"/,
    'bootstrap-minisign should prefer architecture-specific minisign path on linux',
  );
});

test('bootstrap-minisign script selects the Windows minisign binary by runner architecture before generic discovery', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh'), 'utf8');
  assert.match(raw, /if \[\[ -z "\$\{bin_path\}" && \( "\$\{os\}" == msys\* \|\| "\$\{os\}" == mingw\* \|\| "\$\{os\}" == cygwin\* \) \]\]; then[\s\S]*?case "\$\{arch\}" in[\s\S]*?x86_64\|amd64\)[\s\S]*?windows_arch="x86_64"/);
  assert.match(raw, /if \[\[ -z "\$\{bin_path\}" && \( "\$\{os\}" == msys\* \|\| "\$\{os\}" == mingw\* \|\| "\$\{os\}" == cygwin\* \) \]\]; then[\s\S]*?case "\$\{arch\}" in[\s\S]*?aarch64\|arm64\)[\s\S]*?windows_arch="aarch64"/);
  assert.match(
    raw,
    /candidate="\$\{extract_dir\}\/minisign-win64\/\$\{windows_arch\}\/minisign\.exe"/,
    'bootstrap-minisign should prefer architecture-specific minisign path on Windows',
  );
});

test('bootstrap-minisign script accepts Windows sha256sum output that prefixes the checksum with a backslash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bootstrap-minisign-win-sha-'));
  const binDir = join(root, 'bin');
  const runnerTemp = join(root, 'runner-temp');
  const fixtureDir = join(root, 'fixture');
  await mkdir(binDir, { recursive: true });
  await mkdir(runnerTemp, { recursive: true });
  await mkdir(fixtureDir, { recursive: true });

  const expectedSha = 'c96dba875b7b8ad9c0e5f1341182ee1854f03f8b0315dfd7faa39a9770297bf9';
  const assetName = 'minisign-2.0.1-win64.zip';
  const fixtureArchivePath = join(fixtureDir, assetName);
  await writeFile(fixtureArchivePath, 'dummy-minisign-zip', 'utf8');

  const unameStubPath = join(binDir, 'uname');
  await writeFile(
    unameStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" = "-s" ]]; then
  echo MINGW64_NT-10.0
  exit 0
fi
if [[ "$1" = "-m" ]]; then
  echo x86_64
  exit 0
fi
echo MINGW64_NT-10.0
`,
    'utf8',
  );
  await chmod(unameStubPath, 0o755);

  const curlStubPath = join(binDir, 'curl');
  await writeFile(
    curlStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
out=""
for ((i=1; i<=$#; i++)); do
  if [[ "\${!i}" = "-o" ]]; then
    j=$((i+1))
    out="\${!j}"
  fi
done
cp ${JSON.stringify(fixtureArchivePath)} "$out"
`,
    'utf8',
  );
  await chmod(curlStubPath, 0o755);

  const sha256sumStubPath = join(binDir, 'sha256sum');
  await writeFile(
    sha256sumStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
echo "\\\\${expectedSha}  $1"
`,
    'utf8',
  );
  await chmod(sha256sumStubPath, 0o755);

  const unzipStubPath = join(binDir, 'unzip');
  await writeFile(
    unzipStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
archive=""
destination=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    -d)
      destination="$2"
      shift 2
      ;;
    -q)
      shift
      ;;
    *)
      archive="$1"
      shift
      ;;
  esac
done
mkdir -p "$destination/minisign-win"
printf '#!/usr/bin/env bash\\nexit 0\\n' > "$destination/minisign-win/minisign.exe"
chmod +x "$destination/minisign-win/minisign.exe"
`,
    'utf8',
  );
  await chmod(unzipStubPath, 0o755);

  const bootstrapPath = join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh');
  const result = spawnSync('bash', [bootstrapPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
      RUNNER_TEMP: runnerTemp,
      GITHUB_PATH: '',
    },
    encoding: 'utf8',
  });

  assert.equal(
    result.status,
    0,
    `bootstrap script should accept Windows-style escaped sha256sum output:\nstdout=${String(result.stdout ?? '')}\nstderr=${String(result.stderr ?? '')}`,
  );
  assert.match(String(result.stdout ?? '').trim(), /minisign-win$/, 'expected stdout to contain the bootstrapped minisign directory');

  await rm(root, { recursive: true, force: true });
});

for (const { os, arch } of [
  { os: 'MINGW64_NT-10.0', arch: 'x86_64' },
  { os: 'Darwin', arch: 'x86_64' },
  { os: 'Darwin', arch: 'arm64' },
]) {
test(`bootstrap-minisign selects a compatible binary on ${os} ${arch}`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'bootstrap-minisign-win-arch-'));
  const binDir = join(root, 'bin');
  const runnerTemp = join(root, 'runner-temp');
  const fixtureDir = join(root, 'fixture');
  await mkdir(binDir, { recursive: true });
  await mkdir(runnerTemp, { recursive: true });
  await mkdir(fixtureDir, { recursive: true });

  const expectedSha = 'c96dba875b7b8ad9c0e5f1341182ee1854f03f8b0315dfd7faa39a9770297bf9';
  const assetName = 'minisign-2.0.1-win64.zip';
  const fixtureArchivePath = join(fixtureDir, assetName);
  await writeFile(fixtureArchivePath, 'dummy-minisign-zip', 'utf8');

  const unameStubPath = join(binDir, 'uname');
  await writeFile(
    unameStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" = "-s" ]]; then
  echo ${os}
  exit 0
fi
if [[ "$1" = "-m" ]]; then
  echo ${arch}
  exit 0
fi
echo ${os}
`,
    'utf8',
  );
  await chmod(unameStubPath, 0o755);

  const curlStubPath = join(binDir, 'curl');
  await writeFile(
    curlStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
out=""
for ((i=1; i<=$#; i++)); do
  if [[ "\${!i}" = "-o" ]]; then
    j=$((i+1))
    out="\${!j}"
  fi
done
cp ${JSON.stringify(fixtureArchivePath)} "$out"
for arg in "$@"; do
  if [[ "$arg" == https://github.com/jedisct1/minisign/releases/download/* ]]; then
    version="\${arg%/*}"
    version="\${version##*/}"
    [[ "\${arg##*/}" == "minisign-$version-"* ]] || exit 96
  fi
done
`,
    'utf8',
  );
  await chmod(curlStubPath, 0o755);

  const sha256sumStubPath = join(binDir, 'sha256sum');
  await writeFile(
    sha256sumStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  *minisign-2.0.1-macos.zip) echo "ee31659a00637be255009ebfe056a3cd99d7fce08bc4e48dfdabf7e89c95aea6  $1" ;;
  *) echo "${expectedSha}  $1" ;;
esac
`,
    'utf8',
  );
  await chmod(sha256sumStubPath, 0o755);

  const unzipStubPath = join(binDir, 'unzip');
  await writeFile(
    unzipStubPath,
    `#!/usr/bin/env bash
set -euo pipefail
destination=""
archive=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    -d)
      destination="$2"
      shift 2
      ;;
    -q)
      shift
      ;;
    *)
      archive="$1"
      shift
      ;;
  esac
done
if [[ "${os}" == Darwin ]]; then
  # The upstream macOS binary is universal.
  printf '#!/usr/bin/env bash\\nexit 0\\n' > "$destination/minisign"
  chmod +x "$destination/minisign"
  exit 0
fi
mkdir -p "$destination/minisign-win64/aarch64"
printf '#!/usr/bin/env bash\\nexit 0\\n' > "$destination/minisign-win64/aarch64/minisign.exe"
  mkdir -p "$destination/minisign-win64/x86_64"
printf '#!/usr/bin/env bash\\nexit 0\\n' > "$destination/minisign-win64/x86_64/minisign.exe"
chmod +x "$destination/minisign-win64/aarch64/minisign.exe" "$destination/minisign-win64/x86_64/minisign.exe"
`,
    'utf8',
  );
  await chmod(unzipStubPath, 0o755);

  const bootstrapPath = join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh');
  const result = spawnSync('bash', [bootstrapPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
      RUNNER_TEMP: runnerTemp,
      GITHUB_PATH: '',
    },
    encoding: 'utf8',
  });

  assert.equal(
    result.status,
    0,
    `bootstrap script should select the Windows minisign binary matching the runner architecture:\nstdout=${String(result.stdout ?? '')}\nstderr=${String(result.stderr ?? '')}`,
  );
  const selectedDirectory = String(result.stdout ?? '').trim();
  if (os === 'Darwin') {
    assert.equal(spawnSync(join(selectedDirectory, 'minisign'), ['-v']).status, 0,
      'bootstrapped macOS minisign must execute on the runner architecture');
  } else {
    assert.match(selectedDirectory, /minisign-win64\/x86_64$/,
      'expected the x86_64 minisign directory on x64 Windows runners');
  }

  await rm(root, { recursive: true, force: true });
});
}

test('bootstrap-minisign extracts the Windows archive with the system tar when Git Bash has no unzip', async () => {
  const { readdir, symlink } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'bootstrap-minisign-win-tar-'));
  const binDir = join(root, 'bin');
  const sysDir = join(root, 'sys');
  const systemRoot = join(root, 'Windows');
  const runnerTemp = join(root, 'runner-temp');
  const fixtureDir = join(root, 'fixture');
  for (const dir of [binDir, sysDir, join(systemRoot, 'System32'), runnerTemp, fixtureDir]) {
    await mkdir(dir, { recursive: true });
  }
  // The host's own tools, minus unzip: Windows runner images ship Git Bash without it.
  for (const hostDir of ['/usr/bin', '/bin']) {
    for (const name of await readdir(hostDir).catch(() => [])) {
      if (name === 'unzip') continue;
      await symlink(join(hostDir, name), join(sysDir, name)).catch(() => {});
    }
  }

  const expectedSha = 'c96dba875b7b8ad9c0e5f1341182ee1854f03f8b0315dfd7faa39a9770297bf9';
  const fixtureArchivePath = join(fixtureDir, 'minisign-2.0.1-win64.zip');
  await writeFile(fixtureArchivePath, 'dummy-minisign-zip', 'utf8');
  const stubs = {
    uname: `#!/usr/bin/env bash\nif [[ "$1" = "-m" ]]; then echo x86_64; else echo MINGW64_NT-10.0; fi\n`,
    curl: `#!/usr/bin/env bash\nset -euo pipefail\nout=""\nfor ((i=1; i<=$#; i++)); do if [[ "\${!i}" = "-o" ]]; then j=$((i+1)); out="\${!j}"; fi; done\ncp ${JSON.stringify(fixtureArchivePath)} "$out"\n`,
    sha256sum: `#!/usr/bin/env bash\necho "${expectedSha}  $1"\n`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    await writeFile(join(binDir, name), body, 'utf8');
    await chmod(join(binDir, name), 0o755);
  }
  // Windows' bsdtar (System32\tar.exe) reads zip archives: tar.exe -xf <archive> -C <dir>.
  const systemTar = join(systemRoot, 'System32', 'tar.exe');
  await writeFile(
    systemTar,
    `#!/usr/bin/env bash\nset -euo pipefail\n[[ "$1" = "-xf" && "$3" = "-C" ]] || exit 2\nmkdir -p "$4/minisign-win64/x86_64"\nprintf '#!/usr/bin/env bash\\nexit 0\\n' > "$4/minisign-win64/x86_64/minisign.exe"\nchmod +x "$4/minisign-win64/x86_64/minisign.exe"\n`,
    'utf8',
  );
  await chmod(systemTar, 0o755);

  const result = spawnSync('/bin/bash', [join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh')], {
    cwd: repoRoot,
    env: { HOME: root, PATH: `${binDir}:${sysDir}`, SYSTEMROOT: systemRoot, RUNNER_TEMP: runnerTemp, GITHUB_PATH: '' },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  assert.match(String(result.stdout).trim(), /minisign-win64[\\/]x86_64$/);
  await rm(root, { recursive: true, force: true });
});

for (const [present, reused] of [['minisign 0.12', false], ['minisign 2.0.1', true]]) {
test(`bootstrap-minisign ${reused ? 'uses' : 'replaces'} an installed ${present}`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'bootstrap-minisign-present-'));
  try {
    const binDir = join(root, 'bin');
    await mkdir(binDir);
    // The download boundary: reaching it means the installed program was not accepted.
    for (const [name, body] of [['minisign', `echo ${present}`], ['curl', 'exit 42']]) {
      await writeFile(join(binDir, name), `#!/bin/sh\n${body}\n`);
      await chmod(join(binDir, name), 0o755);
    }
    const result = spawnSync('bash', [join(repoRoot, '.github', 'actions', 'bootstrap-minisign', 'bootstrap-minisign.sh')], {
      cwd: repoRoot,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, RUNNER_TEMP: root, GITHUB_PATH: '' },
      encoding: 'utf8',
    });
    assert.equal(result.status, reused ? 0 : 42, result.stderr);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
}
