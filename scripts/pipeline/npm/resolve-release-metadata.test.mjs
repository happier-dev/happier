import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveNpmReleaseMetadata, resolveNpmVersionSources } from './resolve-release-metadata.mjs';

test('alpha npm metadata preserves its exact 0.3.0 candidate version', () => {
  const input = {
    channel: 'alpha', sourceRef: 'v0.3', sha: 'a'.repeat(40), npmTag: 'alpha',
    versions: { cli: '0.3.0-alpha.12' }, requested: { cli: true },
  };
  assert.deepEqual(resolveNpmReleaseMetadata(input).versions, { cli: '0.3.0-alpha.12' });
  assert.throws(() => resolveNpmReleaseMetadata({ ...input, versions: { cli: '0.3.0-dev.12' } }), /non-canonical cli version/);
});

test('resolveNpmVersionSources reuses admitted candidate versions and allocates only missing requests', () => {
  assert.deepEqual(
    resolveNpmVersionSources({
      requested: {
        cli: true,
        stack: true,
        server: true,
        pluginSdk: true,
        sdk: false,
        channelsProtocol: true,
      },
      suppliedVersions: {
        cli: '1.2.3-preview.7',
        stack: '',
        server: '7.8.9-preview.7',
      },
    }),
    {
      allocationRequested: {
        cli: false,
        stack: true,
        server: false,
        pluginSdk: true,
        sdk: false,
        channelsProtocol: true,
      },
      reusedVersions: {
        cli: '1.2.3-preview.7',
        server: '7.8.9-preview.7',
      },
    },
  );
});

test('resolveNpmReleaseMetadata returns only requested package versions and source identity', () => {
  assert.deepEqual(
    resolveNpmReleaseMetadata({
      channel: 'preview',
      sourceRef: 'preview',
      sha: 'a'.repeat(40),
      npmTag: 'next',
      versions: {
        cli: '1.2.3-preview.7',
        stack: '4.5.6-preview.7',
        server: '7.8.9-preview.7',
      },
      requested: { cli: true, stack: false, server: true, pluginSdk: false, sdk: false },
    }),
    {
      sha: 'a'.repeat(40),
      sourceRef: 'preview',
      channel: 'preview',
      npmTag: 'next',
      versions: { cli: '1.2.3-preview.7', server: '7.8.9-preview.7' },
    },
  );
});

test('resolveNpmReleaseMetadata accepts dev candidate versions and the dev dist-tag', () => {
  assert.deepEqual(
    resolveNpmReleaseMetadata({
      channel: 'dev',
      sourceRef: 'dev',
      sha: 'c'.repeat(40),
      npmTag: 'dev',
      versions: { cli: '1.2.3-dev.8' },
      requested: { cli: true, stack: false, server: false, pluginSdk: false, sdk: false, channelsProtocol: false },
    }),
    { sha: 'c'.repeat(40), sourceRef: 'dev', channel: 'dev', npmTag: 'dev', versions: { cli: '1.2.3-dev.8' } },
  );
});

test('resolveNpmReleaseMetadata emits the requested Channels protocol version', () => {
  assert.deepEqual(
    resolveNpmReleaseMetadata({
      channel: 'preview',
      sourceRef: 'preview',
      sha: 'b'.repeat(40),
      npmTag: 'next',
      versions: { cli: '1.2.3-preview.7', channelsProtocol: '0.1.0-preview.7' },
      requested: {
        cli: false,
        stack: false,
        server: false,
        pluginSdk: false,
        sdk: false,
        channelsProtocol: true,
      },
    }),
    {
      sha: 'b'.repeat(40),
      sourceRef: 'preview',
      channel: 'preview',
      npmTag: 'next',
      versions: { channelsProtocol: '0.1.0-preview.7' },
    },
  );
});

test('resolveNpmReleaseMetadata rejects a version that could forge a GitHub output', () => {
  assert.throws(
    () =>
      resolveNpmReleaseMetadata({
        channel: 'preview',
        sourceRef: 'preview',
        sha: 'a'.repeat(40),
        npmTag: 'next',
        versions: { cli: '1.2.3-preview.7\nsha=attacker-controlled' },
        requested: { cli: true, stack: false, server: false, pluginSdk: false, sdk: false },
      }),
    /rejected non-canonical cli version/,
  );
});
