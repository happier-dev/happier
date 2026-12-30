import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyReleasedHomeUpdate } from './verify-released-home-update.mjs';

test('rejects a release asset whose contents do not match the fixed 0.2.30 checksum', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url),
      'https://github.com/happier-dev/happier/releases/download/server-v0.2.30/happier-server-v0.2.30-linux-x64.tar.gz');
    return new Response('changed release asset');
  });

  await assert.rejects(
    verifyReleasedHomeUpdate('unused-candidate.tar.gz', 'linux-x64'),
    /SHA-256 mismatch.*happier-server-v0\.2\.30-linux-x64\.tar\.gz/,
  );
});
