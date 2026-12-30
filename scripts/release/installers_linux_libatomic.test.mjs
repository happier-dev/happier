import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A minimal Linux server: the payload can't start until libatomic is there. The package manager is the boundary. */
function installOnMinimalServer(uid) {
  const root = mkdtempSync(join(tmpdir(), 'happier-installer-libatomic-'));
  const bin = join(root, 'bin');
  const assets = join(root, 'assets');
  const installDir = join(root, 'install');
  const library = join(root, 'libatomic.so.1');
  const script = (path, body) => writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const stem = 'happier-v1.2.3-linux-x64';
  mkdirSync(bin);
  mkdirSync(join(assets, stem), { recursive: true });
  script(join(assets, stem, 'happier'), [
    `[[ -f '${library}' ]] || { echo 'happier: error while loading shared libraries: libatomic.so.1' >&2; exit 127; }`,
    '[[ "$1" == "--version" ]] && echo 1.2.3',
    '[[ "$1" == "self" ]] && { echo "Unknown self subcommand: __install-payload" >&2; exit 1; }',
    'exit 0',
  ].join('\n'));
  assert.equal(spawnSync('tar', ['-czf', join(assets, `${stem}.tar.gz`), '-C', assets, stem]).status, 0);
  const sha = createHash('sha256').update(readFileSync(join(assets, `${stem}.tar.gz`))).digest('hex');
  writeFileSync(join(assets, 'checksums-happier-v1.2.3.txt'), `${sha}  ${stem}.tar.gz\n`);
  writeFileSync(join(assets, 'checksums-happier-v1.2.3.txt.minisig'), 'stub\n');
  script(join(bin, 'uname'), '[[ "${1:-}" == "-m" ]] && echo x86_64 || echo Linux');
  script(join(bin, 'minisign'), 'exit 0');
  script(join(bin, 'id'), `echo ${uid}`);
  // The loader goes on listing libraries after the missing one.
  script(join(bin, 'ldd'), `[[ -f '${library}' ]] && echo 'libatomic.so.1 => /lib/libatomic.so.1' || echo 'libatomic.so.1 => not found'\nsleep 0.1\necho 'libc.so.6 => /lib/libc.so.6'`);
  script(join(bin, 'apt-get'), `if [[ "$*" == "install -y libatomic1" ]]; then touch '${library}'; fi`);
  const result = spawnSync('bash', [join(repoRoot, 'scripts/release/installers/install.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:/usr/bin:/bin`,
      HAPPIER_RELEASE_ASSETS_DIR: assets,
      HAPPIER_PRODUCT: 'cli',
      HAPPIER_CHANNEL: 'stable',
      HAPPIER_INSTALL_DIR: installDir,
      HAPPIER_BIN_DIR: join(root, 'out'),
      HAPPIER_NO_PATH_UPDATE: '1',
      HAPPIER_NONINTERACTIVE: '1',
      HAPPIER_WITH_DAEMON: '0',
    },
  });
  const installed = existsSync(join(installDir, 'bin', 'happier'));
  rmSync(root, { recursive: true, force: true });
  return { ...result, installed };
}

test('install.sh adds the missing libatomic itself when it runs as root', () => {
  const result = installOnMinimalServer(0);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.installed, true);
});

test('install.sh tells an ordinary user how to add the missing libatomic and changes nothing', () => {
  const result = installOnMinimalServer(1000);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /sudo .*apt-get install -y libatomic1/);
  assert.doesNotMatch(result.stderr, /error while loading shared libraries/);
  assert.equal(result.installed, false);
});
