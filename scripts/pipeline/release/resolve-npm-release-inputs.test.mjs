import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveNpmReleaseInputs } from './resolve-npm-release-inputs.mjs';

test('plugin-only publication is an admitted npm release target', () => {
  assert.equal(resolveNpmReleaseInputs({ channel: 'preview', npmTag: 'next', sourceRef: 'auto', authorizedSha: 'a'.repeat(40), publishPlugins: ['asciinema'] }).channel, 'preview');
});

test('alpha npm admission binds v0.3 and the alpha dist-tag', () => {
  const input = { channel: 'alpha', npmTag: 'alpha', sourceRef: 'auto', authorizedSha: 'a'.repeat(40), publishCli: true };
  assert.deepEqual(resolveNpmReleaseInputs(input), {
    channel: 'alpha', npmTag: 'alpha', sourceRef: 'v0.3', authorizedSha: input.authorizedSha,
  });
  assert.throws(() => resolveNpmReleaseInputs({ ...input, npmTag: 'next' }), /npm_tag must be 'alpha'/);
  assert.throws(() => resolveNpmReleaseInputs({ ...input, sourceRef: 'dev' }), /Alpha releases must run from v0.3/);
});

test('resolveNpmReleaseInputs gives preview releases their sole permitted source and dist-tag', () => {
  assert.deepEqual(
    resolveNpmReleaseInputs({
      channel: 'preview',
      npmTag: 'next',
      sourceRef: 'auto',
      authorizedSha: 'a'.repeat(40),
      publishCli: true,
      publishStack: false,
      publishServer: false,
      publishPluginSdk: false,
      publishSdk: false,
    }),
    {
      channel: 'preview',
      npmTag: 'next',
      sourceRef: 'preview',
      authorizedSha: 'a'.repeat(40),
    },
  );
});

test('resolveNpmReleaseInputs gives dev releases their sole permitted source and dist-tag', () => {
  assert.deepEqual(
    resolveNpmReleaseInputs({
      channel: 'dev',
      npmTag: 'dev',
      sourceRef: 'auto',
      authorizedSha: 'f'.repeat(40),
      publishCli: true,
      publishStack: false,
      publishServer: false,
      publishPluginSdk: false,
      publishSdk: false,
      publishChannelsProtocol: false,
    }),
    { channel: 'dev', npmTag: 'dev', sourceRef: 'dev', authorizedSha: 'f'.repeat(40) },
  );
});

test('resolveNpmReleaseInputs admits a Channels-protocol-only publication request', () => {
    // The Channels protocol is a publication target in its own right: an
    // operator can select it without also publishing the CLI or an SDK, and
    // the at-least-one-target contract must count it.
    assert.deepEqual(
        resolveNpmReleaseInputs({
            channel: 'preview',
            npmTag: 'next',
            sourceRef: 'auto',
            authorizedSha: 'd'.repeat(40),
            publishCli: false,
            publishStack: false,
            publishServer: false,
            publishPluginSdk: false,
            publishSdk: false,
            publishChannelsProtocol: true,
        }),
        {
            channel: 'preview',
            npmTag: 'next',
            sourceRef: 'preview',
            authorizedSha: 'd'.repeat(40),
        },
    );
});

test('resolveNpmReleaseInputs rejects a mismatched tag, source, or empty publication request', () => {
  const valid = {
    channel: 'production',
    npmTag: 'latest',
    sourceRef: 'auto',
    authorizedSha: 'b'.repeat(40),
    publishCli: true,
    publishStack: false,
    publishServer: false,
    publishPluginSdk: false,
    publishSdk: false,
  };

  assert.throws(
    () => resolveNpmReleaseInputs({ ...valid, npmTag: 'next' }),
    /npm_tag must be 'latest'/,
  );
  assert.throws(
    () => resolveNpmReleaseInputs({ ...valid, sourceRef: 'preview' }),
    /Production releases must run from main/,
  );
  assert.throws(
    () => resolveNpmReleaseInputs({ ...valid, publishCli: false }),
    /At least one/,
  );
});

test('resolveNpmReleaseInputs requires an exact caller-authorized candidate SHA', () => {
  const valid = {
    channel: 'preview',
    npmTag: 'next',
    sourceRef: 'auto',
    authorizedSha: 'c'.repeat(40),
    publishCli: true,
    publishStack: false,
    publishServer: false,
    publishPluginSdk: false,
    publishSdk: false,
  };

  assert.throws(
    () => resolveNpmReleaseInputs({ ...valid, authorizedSha: '' }),
    /authorized_sha must be exactly 40 lowercase hexadecimal characters/,
  );
  assert.throws(
    () => resolveNpmReleaseInputs({ ...valid, authorizedSha: 'C'.repeat(40) }),
    /authorized_sha must be exactly 40 lowercase hexadecimal characters/,
  );
});


test('npm release inputs accept the admitted exact candidate before channel promotion', () => {
  const authorizedSha = 'e'.repeat(40);
  const input = { channel: 'production', npmTag: 'latest', sourceRef: authorizedSha, authorizedSha, publishCli: true };
  assert.equal(resolveNpmReleaseInputs(input).authorizedSha, authorizedSha);
  assert.throws(() => resolveNpmReleaseInputs({ ...input, sourceRef: 'f'.repeat(40) }), /releases must run from/);
});
