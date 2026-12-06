import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { ensurePinnedAndroidNdk, ensureReactNativeLibsodiumNativeBuild } from './libsodiumNativeBuild.mjs';
import { LIBSODIUM_VERSION } from './libsodiumRelease.mjs';

test('native preparation rejects a tampered signed-source archive before exposing build inputs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hs-libsodium-tampered-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'apps', 'ui');
  const packageDir = join(projectDir, 'node_modules', '@more-tech', 'react-native-libsodium');
  const libsodiumDir = join(packageDir, 'libsodium');
  await mkdir(libsodiumDir, { recursive: true });
  await writeFile(join(packageDir, 'package.json'), '{}');

  const cacheDir = join(root, 'cache');
  const archive = `libsodium-${LIBSODIUM_VERSION}.tar.gz`;
  const prepare = fetchImpl => ensureReactNativeLibsodiumNativeBuild({
    projectDir, platform: 'android', cacheDir, fetchImpl, quiet: true,
  });
  await assert.rejects(prepare(async () => new Response('tampered')), /source SHA-256 mismatch/);
  await assert.rejects(readFile(join(cacheDir, archive)), { code: 'ENOENT' });

  // A corrupted cached tarball must also stop the build, even with no network.
  await mkdir(cacheDir);
  await writeFile(join(cacheDir, archive), 'tampered');
  await assert.rejects(prepare(() => assert.fail('cached archive must be checked before refetch')), /source SHA-256 mismatch/);
  await assert.rejects(readFile(join(libsodiumDir, 'build', 'libsodium-android-armv8-a+crypto', 'lib', 'libsodium.so')), { code: 'ENOENT' });
});

test('native preparation installs the required NDK when the runner only has a different revision', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hs-libsodium-android-sdk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const log = join(root, 'sdkmanager.log');
  const revision = '27.1.12297006';
  const ndk = join(root, 'ndk', revision);
  await mkdir(bin);
  await mkdir(join(root, 'ndk', '27.3.13750724'), { recursive: true });
  await writeFile(join(bin, 'sdkmanager'), `#!/bin/sh
set -eu
[ "$#" = 3 ]
[ "$1" = "--sdk_root=$PQC_TEST_SDK_HOME" ]
[ "$2" = "--install" ]
[ "$3" = "ndk;${revision}" ]
printf 'sdkmanager ran\n' >> "$PQC_TEST_SDK_LOG"
mkdir -p "$PQC_TEST_SDK_HOME/ndk/${revision}"
printf 'Pkg.Revision = ${revision}\n' > "$PQC_TEST_SDK_HOME/ndk/${revision}/source.properties"
`, { mode: 0o755 });
  const options = { cwd: root, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    PQC_TEST_SDK_HOME: root, PQC_TEST_SDK_LOG: log }, stdio: 'ignore' };

  assert.equal(await ensurePinnedAndroidNdk(root, options), ndk);
  assert.equal(await ensurePinnedAndroidNdk(root, options), ndk);
  await writeFile(join(ndk, 'source.properties'), 'Pkg.Revision = 27.3.13750724\n');
  await assert.rejects(ensurePinnedAndroidNdk(root, options), /requires Android NDK 27\.1\.12297006/);
  assert.equal(await readFile(log, 'utf8'), 'sdkmanager ran\n');
});
