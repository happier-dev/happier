import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ensureReactNativeLibsodiumNativeBuild } from './libsodiumNativeBuild.mjs';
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
