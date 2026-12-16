import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { nativeBuildCacheDigest } from './native-build-cache-inputs.mjs';

test('native caches bind to exact source inputs and distinguish the Android and iOS toolchains', (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'happier-native-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  const tree = (name, value) => {
    fs.mkdirSync(dirname(join(root, name)), { recursive: true });
    fs.writeFileSync(join(root, name), value);
    git('add', '--', name);
    return git('write-tree');
  };
  const keys = (sha) => ['android', 'ios'].map((platform) => nativeBuildCacheDigest(root, sha, platform));

  const config = tree('apps/ui/app.config.js', 'initial config');
  const js = tree('apps/ui/sources/screens/Home.tsx', 'JavaScript-only change');
  assert.deepEqual(keys(config), keys(js));
  const android = tree('apps/ui/modules/example/android/src/Example.kt', 'Android prebuild input');
  assert.notEqual(keys(android)[0], keys(js)[0]);
  assert.equal(keys(android)[1], keys(js)[1]);
  const ios = tree('packages/example-native/Example.podspec', 'iOS pod configuration');
  assert.equal(keys(ios)[0], keys(android)[0]);
  assert.notEqual(keys(ios)[1], keys(android)[1]);
  const cert = tree('apps/ui/certs/updates.pem', 'public certificate fixture');
  assert.notEqual(keys(cert)[0], keys(ios)[0]);
  assert.notEqual(keys(cert)[1], keys(ios)[1]);
  assert.deepEqual(keys(config), keys(js), 'a lookup of old source bytes ignores the current worktree');
});
