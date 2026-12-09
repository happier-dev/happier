import assert from 'node:assert/strict';
import test from 'node:test';

import { isBuildCompleteForPublishSurface, resolveRollingPublishVersion } from './rolling-version-allocation.mjs';

const candidate = { run: 4, attempt: 1, version: '0.1.0-preview.4' };

test('requires the final npm dist-tag even for a single-package product', () => {
  const product = { npmPackage: '@happier-dev/sdk' };
  const builds = [{ ...candidate, surface: 'npm', target: '@happier-dev/sdk' }];
  const completion = {
    npmDistTagsByPackage: new Map([
      ['@happier-dev/sdk', { next: '0.1.0-preview.3' }],
    ]),
    finalNpmDistTag: 'next',
  };

  assert.equal(
    isBuildCompleteForPublishSurface(product, builds, candidate, 'npm', completion),
    false,
  );
  completion.npmDistTagsByPackage.set('@happier-dev/sdk', { next: candidate.version });
  assert.equal(
    isBuildCompleteForPublishSurface(product, builds, candidate, 'npm', completion),
    true,
  );
});

const sdk = '@happier-dev/sdk';
const pluginSdk = '@happier-dev/plugin-sdk';
const pluginUi = '@happier-dev/plugin-ui';
const allocate = (productId, npm, npmDistTags) => resolveRollingPublishVersion({
  repoRoot: process.cwd(),
  productId,
  channel: 'preview',
  baseVersion: '0.1.0',
  publishSurface: 'npm',
  env: { HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ npm, npmDistTags }) },
});

test('retries the public SDK version when npm has its bytes but next still points to the prior version', async () => {
  const npm = { [sdk]: [candidate.version] };
  const pending = await allocate('sdk', npm, { [sdk]: { next: '0.1.0-preview.3' } });
  assert.equal(pending.version, candidate.version);
  const complete = await allocate('sdk', npm, { [sdk]: { next: candidate.version } });
  assert.equal(complete.version, '0.1.0-preview.5');
});

test('retries the same Plugin SDK version after Plugin UI upload or activation fails', async () => {
  const verified = { next: candidate.version };
  const firstUpload = { [pluginSdk]: [candidate.version], [pluginUi]: [] };
  const afterUploadFailure = await allocate('plugin_sdk', firstUpload, { [pluginSdk]: verified });
  assert.equal(afterUploadFailure.version, candidate.version);

  const bothUploaded = { ...firstUpload, [pluginUi]: [candidate.version] };
  const afterActivationFailure = await allocate('plugin_sdk', bothUploaded, { [pluginSdk]: verified });
  assert.equal(afterActivationFailure.version, candidate.version);
  const complete = await allocate('plugin_sdk', bothUploaded, { [pluginSdk]: verified, [pluginUi]: verified });
  assert.equal(complete.version, '0.1.0-preview.5');
});
