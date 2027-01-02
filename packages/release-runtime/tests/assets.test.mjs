import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveReleaseArtifactArchiveName, resolveReleaseAssetBundle } from '../dist/assets.js';

test('resolveReleaseArtifactArchiveName binds Runner product, version, and target to one ZIP name', () => {
  assert.equal(resolveReleaseArtifactArchiveName({
    product: 'happier-runner',
    version: '0.3.0-preview.1',
    os: 'linux',
    arch: 'x64',
  }), 'happier-runner-v0.3.0-preview.1-linux-x64.zip');
});

test('resolveReleaseAssetBundle selects tar.gz + checksums + minisig2 for linux artifacts', () => {
  const assets = [
    { name: 'happier-server-v1.2.3-preview.1-linux-x64.tar.gz', browser_download_url: 'https://example/server.tgz' },
    { name: 'checksums-happier-server-v1.2.3-preview.1.txt', browser_download_url: 'https://example/checksums.txt' },
    { name: 'checksums-happier-server-v1.2.3-preview.1.txt.minisig2', browser_download_url: 'https://example/checksums.txt.minisig2' },
  ];

  const resolved = resolveReleaseAssetBundle({
    assets,
    product: 'happier-server',
    os: 'linux',
    arch: 'x64',
  });

  assert.equal(resolved.version, '1.2.3-preview.1');
  assert.equal(resolved.archive.name, 'happier-server-v1.2.3-preview.1-linux-x64.tar.gz');
  assert.equal(resolved.checksums.name, 'checksums-happier-server-v1.2.3-preview.1.txt');
  assert.equal(resolved.checksumsSig.name, 'checksums-happier-server-v1.2.3-preview.1.txt.minisig2');
});

test('a release that has only the .minisig file for 0.2 is refused', () => {
  const name = 'checksums-happier-server-v1.2.3.txt';
  const assets = ['happier-server-v1.2.3-linux-x64.tar.gz', name, `${name}.minisig`]
    .map((asset) => ({ name: asset, browser_download_url: `https://example/${asset}` }));
  assert.throws(
    () => resolveReleaseAssetBundle({ assets, product: 'happier-server', os: 'linux', arch: 'x64' }),
    { code: 'release_signature_missing', message: /missing release asset: checksums-happier-server-v1\.2\.3\.txt\.minisig2$/ },
  );
});

test('resolveReleaseAssetBundle prefers windows zip when available', () => {
  const assets = [
    { name: 'happier-server-v1.2.3-windows-x64.tar.gz', browser_download_url: 'https://example/server.tgz' },
    { name: 'happier-server-v1.2.3-windows-x64.zip', browser_download_url: 'https://example/server.zip' },
    { name: 'checksums-happier-server-v1.2.3.txt', browser_download_url: 'https://example/checksums.txt' },
    { name: 'checksums-happier-server-v1.2.3.txt.minisig2', browser_download_url: 'https://example/checksums.txt.minisig2' },
  ];

  const resolved = resolveReleaseAssetBundle({
    assets,
    product: 'happier-server',
    os: 'windows',
    arch: 'x64',
  });

  assert.equal(resolved.archive.name, 'happier-server-v1.2.3-windows-x64.zip');
});

test('resolveReleaseAssetBundle permits an explicitly unsigned local-build checksum envelope', () => {
  const assets = [
    { name: 'happier-difftastic-v1.2.3-linux-arm64.tar.gz', browser_download_url: 'https://example/difft.tar.gz' },
    { name: 'checksums-happier-difftastic-v1.2.3.txt', browser_download_url: 'https://example/checksums.txt' },
  ];

  const resolved = resolveReleaseAssetBundle({
    assets,
    product: 'happier-difftastic',
    os: 'linux',
    arch: 'arm64',
    requireChecksumsSignature: false,
  });

  assert.equal(resolved.archive.name, 'happier-difftastic-v1.2.3-linux-arm64.tar.gz');
  assert.equal(resolved.checksums.name, 'checksums-happier-difftastic-v1.2.3.txt');
  assert.equal(resolved.checksumsSig, null);
  assert.throws(
    () => resolveReleaseAssetBundle({ assets, product: 'happier-difftastic', os: 'linux', arch: 'arm64' }),
    /missing release asset: checksums-happier-difftastic-v1\.2\.3\.txt\.minisig2/,
    'signed release resolution must remain fail-closed by default',
  );
});

test('resolveReleaseAssetBundle selects ui web bundle artifacts', () => {
  const assets = [
    { name: 'happier-ui-web-v0.3.0-preview.1.1-web-any.tar.gz', browser_download_url: 'https://example/ui.tgz' },
    { name: 'checksums-happier-ui-web-v0.3.0-preview.1.1.txt', browser_download_url: 'https://example/ui-checksums.txt' },
    { name: 'checksums-happier-ui-web-v0.3.0-preview.1.1.txt.minisig2', browser_download_url: 'https://example/ui-checksums.txt.minisig2' },
  ];

  const resolved = resolveReleaseAssetBundle({
    assets,
    product: 'happier-ui-web',
    os: 'web',
    arch: 'any',
  });

  assert.equal(resolved.archive.name, 'happier-ui-web-v0.3.0-preview.1.1-web-any.tar.gz');
  assert.equal(resolved.version, '0.3.0-preview.1.1');
});


test('Runner selects its single ZIP format on every platform', () => {
  for (const os of ['linux', 'darwin', 'windows']) {
    const prefix = `happier-runner-v0.3.0-${os}-x64`;
    const assets = [prefix + '.zip', prefix + '.tar.gz', 'checksums-happier-runner-v0.3.0.txt', 'checksums-happier-runner-v0.3.0.txt.minisig2'].map((name) => ({ name, browser_download_url: 'https://example.test/' + name }));
    assert.equal(resolveReleaseAssetBundle({ assets, product: 'happier-runner', os, arch: 'x64' }).archive.name, prefix + '.zip');
    assert.throws(() => resolveReleaseAssetBundle({ assets: assets.filter((asset) => !asset.name.endsWith('.zip')), product: 'happier-runner', os, arch: 'x64' }));
  }
});
