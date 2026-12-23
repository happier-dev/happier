import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempFixture } from './temp_fixture.mjs';
import { installNativeAdmissionFixture } from './native_admission_fixture.mjs';

// 0.3-main 2026-12-23: a caller linked the checkout's packages/cli-common to the
// shared source, and the fixture's module forwards replaced the shared owners.
test('the native admission fixture never writes its module forwards through a linked directory', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-native-fixture-link-' });
  const outside = fixture.path('outside-cli-common');
  await mkdir(outside, { recursive: true });
  const owner = join(outside, 'workspaceBundleLock.mjs');
  await writeFile(owner, 'export const outside = true;\n');
  await mkdir(fixture.path('native-owner/packages'), { recursive: true });
  await symlink(outside, fixture.path('native-owner/packages/cli-common'), 'dir');

  await assert.rejects(installNativeAdmissionFixture({ root: fixture.root }), /outside its checkout/u);
  assert.equal(await readFile(owner, 'utf8'), 'export const outside = true;\n');
});
