import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tests = dirname(fileURLToPath(import.meta.url));
const ios = resolve(tests, '../ios');
const fixture = resolve(tests, '../../../../../packages/protocol/src/crypto/fixtures/sessionMessageContentV1.json');

test('Swift native worker opens shared historical/current content and seals byte AES', { skip: process.platform !== 'darwin' }, () => {
  // Host libsodium is the same C API the app module imports through Clibsodium.
  const vendor = resolve(tests, '../../../../../node_modules/@more-tech/react-native-libsodium/libsodium/build/libsodium-apple/macos');
  const sodium = [process.env.HAPPIER_NATIVE_TEST_LIBSODIUM_ROOT, vendor, '/opt/homebrew/opt/libsodium', '/usr/local/opt/libsodium']
    .find(path => path && existsSync(join(path, 'include/sodium/crypto_kem_xwing.h')));
  assert.ok(sodium, 'libsodium with X-Wing headers is required for the native test');
  const work = mkdtempSync(join(tmpdir(), 'happier-content-codec-'));
  try {
    const include = join(sodium, 'include');
    if (!existsSync(join(include, 'module.modulemap'))) {
      writeFileSync(join(work, 'module.modulemap'), `module Clibsodium { header "${include}/sodium.h" export * }\n`);
    }
    const binary = join(work, 'content-tests');
    execFileSync('swiftc', ['-I', work, '-I', include, '-L', join(sodium, 'lib'), '-lsodium', '-lz', '-o', binary,
      join(ios, 'HappierCryptoWorkerBase64.swift'), join(ios, 'HappierCryptoWorkerAesGcm.swift'),
      join(ios, 'HappierCryptoWorkerSecretbox.swift'), join(ios, 'HappierCryptoWorkerSessionCrypto.swift'),
      join(ios, 'HappierCryptoWorkerDataKeyEnvelope.swift'), join(ios, 'HappierCryptoWorkerOtherDataKeyEnvelope.swift'),
      join(tests, 'ContentCodecTests.swift')], { stdio: 'pipe' });
    assert.match(execFileSync(binary, [fixture, resolve(tests, '../../../../../packages/protocol/src/crypto/fixtures/contentInflateBoundsV1.json'), resolve(tests, '../../../../../packages/protocol/src/crypto/fixtures/xWingDraft11Vectors.json')], { encoding: 'utf8' }), /round trips passed/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
