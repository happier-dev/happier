import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

test('release-runtime exposes a prebuilt CommonJS releaseRings entrypoint for config-time consumers', () => {
  const pkgDir = process.cwd();
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const require = createRequire(import.meta.url);

  assert.equal(pkg?.exports?.['./releaseRings']?.import, './dist/releaseRings.js');
  assert.equal(pkg?.exports?.['./releaseRings']?.require, './releaseRings.cjs');
  assert.ok(fs.existsSync(path.join(pkgDir, 'releaseRings.cjs')));
  assert.equal(
    pkg?.scripts?.['build:releaseRings:cjs'],
    undefined,
    'release-runtime should ship the checked-in releaseRings.cjs entrypoint instead of compiling a deprecated secondary CJS build'
  );

  const releaseRings = require(path.join(pkgDir, 'releaseRings.cjs'));
  assert.deepEqual(releaseRings.RELEASE_RING_IDS, ['stable', 'preview', 'publicdev', 'alpha', 'internalpreview', 'internaldev']);
  assert.deepEqual(releaseRings.PUBLIC_RELEASE_RING_IDS, ['stable', 'preview', 'publicdev', 'alpha']);
  assert.equal(releaseRings.normalizePublicReleaseRingId('dev'), 'publicdev');
  assert.deepEqual(releaseRings.listPublicReleaseRingLabels(), ['stable', 'preview', 'dev', 'alpha']);
  assert.equal(releaseRings.resolvePublicReleaseRingIdForLabel('dev'), 'publicdev');
  assert.equal(releaseRings.resolvePublicReleaseRingLabelForId('publicdev'), 'dev');
  assert.equal(releaseRings.resolvePublicReleaseRingIdForAnyRingId('internalpreview'), 'preview');
  assert.equal(releaseRings.normalizePublicReleaseRingLabel('publicdev'), 'dev');
  assert.equal(releaseRings.resolveCliInvokerNameForPublicRing('publicdev'), 'hdev');
  assert.equal(releaseRings.resolvePublicReleaseRingIdForCliInvokerName('hprev'), 'preview');
  assert.equal(releaseRings.resolvePublicReleaseRingIdForCliInvokerName('halpha'), 'alpha');
  assert.equal(releaseRings.resolveCliInvokerNameForPublicRing('alpha'), 'halpha');
  const alpha = releaseRings.getReleaseRingCatalogEntry('alpha');
  assert.equal(alpha.sourceBranch, 'v0.3');
  assert.equal(alpha.rollingReleaseSuffix, 'alpha');
  assert.equal(alpha.expoAppEnv, 'alpha');
  assert.equal(alpha.expoUpdatesChannel, 'alpha');
  assert.equal(alpha.appScheme, 'happier-alpha');
  assert.equal(alpha.appBundleId, 'dev.happier.app.alpha');
});
