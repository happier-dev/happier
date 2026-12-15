import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMobileImmutableReleaseMetadata, resolveMobileReleaseMetadata } from '../pipeline/expo/mobile-release-environments.mjs';

test('rolling APK releases use the public mobile tags and titles', () => {
  for (const [environment, suffix, title] of [
    ['production', 'stable', 'Stable'],
    ['preview', 'preview', 'Preview'],
    ['publicdev', 'dev', 'Dev'],
  ]) {
    const metadata = resolveMobileReleaseMetadata({ environment, appVersion: '1.2.3' });
    assert.equal(metadata.tag, `ui-mobile-${suffix}`);
    assert.equal(metadata.title, `Happier UI Mobile ${title}`);
  }
});

test('production mobile APK publishing keeps an immutable version tag alongside the rolling stable tag', () => {
  const meta = resolveMobileReleaseMetadata({ environment: 'production', appVersion: '1.2.3' });
  const immutableMeta = resolveMobileImmutableReleaseMetadata({ environment: 'production', appVersion: '1.2.3' });

  assert.equal(meta.rollingTag, true);
  assert.equal(meta.prerelease, false);
  assert.equal(meta.generateNotes, false);
  assert.equal(immutableMeta?.tag, 'ui-mobile-v1.2.3');
  assert.equal(immutableMeta?.rollingTag, false);
  assert.equal(immutableMeta?.generateNotes, true);
});
