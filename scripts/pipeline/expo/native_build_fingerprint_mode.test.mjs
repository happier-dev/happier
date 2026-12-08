import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

function readRepoFile(relPath) {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, '..', '..', '..');
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

test('native-build supports fingerprint-gated builds (if-changed)', () => {
  const src = readRepoFile('scripts/pipeline/expo/native-build.mjs');

  // CLI surface
  assert.match(src, /fingerprint-mode/, 'expected native-build.mjs to accept a fingerprint mode flag');

  assert.match(src, /build:list/, "expected previous builds to be compared");
  assert.match(src, /--fingerprint-hash/, "expected in-flight builds to be reused");

  assert.match(
    src,
    /EXPO_UPDATES_FINGERPRINT_OVERRIDE/,
    'expected native-build.mjs to pass the canonical fingerprint into EAS local builds',
  );
  assert.match(
    src,
    /HAPPIER_EXPO_RUNTIME_VERSION/,
    'expected native-build.mjs to align app.config runtimeVersion with the canonical fingerprint',
  );
});
