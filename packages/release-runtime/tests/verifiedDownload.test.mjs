import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { downloadVerifiedReleaseAssetBundle } from '../dist/verifiedDownload.js';
import { createMinisignTestSigner } from '../../../scripts/testing/releaseArtifactFixtures.mjs';

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('downloadVerifiedReleaseAssetBundle downloads archive and verifies checksums + signature', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'happier-release-runtime-verified-'));
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      throw new Error('global fetch should not be used');
    };
    const { publicKeyFile: pubkeyFile, sign } = createMinisignTestSigner();
    const archiveName = 'happier-server-v1.2.3-preview.1-linux-x64.tar.gz';
    const archiveBytes = Buffer.from('hello archive', 'utf-8');
    const archiveSha = sha256Hex(archiveBytes);

    const checksumsText = `${archiveSha} ${archiveName}\n`;
    const sigFile = sign(checksumsText);

    const archiveUrl = `data:application/octet-stream;base64,${archiveBytes.toString('base64')}`;
    const checksumsUrl = `data:text/plain,${encodeURIComponent(checksumsText)}`;
    const sigUrl = `data:text/plain,${encodeURIComponent(sigFile)}`;

    const bundle = {
      version: '1.2.3-preview.1',
      archive: { name: archiveName, url: archiveUrl },
      checksums: { name: `checksums-happier-server-v1.2.3-preview.1.txt`, url: checksumsUrl },
      checksumsSig: { name: `checksums-happier-server-v1.2.3-preview.1.txt.minisig2`, url: sigUrl },
    };

    const progress = [];
    const result = await downloadVerifiedReleaseAssetBundle({
      bundle,
      destDir: tmp,
      pubkeyFile,
      onProgress: (sample) => progress.push(sample),
    });

    assert.equal(progress.at(-1).phase, 'verifying');
    assert.ok(progress.some((sample) => sample.phase === 'downloading' && sample.receivedBytes === archiveBytes.length && sample.totalBytes === archiveBytes.length));

    assert.equal(result.version, '1.2.3-preview.1');
    assert.equal(result.archiveName, archiveName);
    assert.ok(result.archivePath.endsWith(archiveName));
    const downloaded = await readFile(result.archivePath);
    assert.equal(downloaded.toString('utf-8'), archiveBytes.toString('utf-8'));
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('downloadVerifiedReleaseAssetBundle never fetches the archive for an untrusted checksums file', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'happier-release-runtime-verified-unsigned-'));
  const originalFetch = globalThis.fetch;
  const fetched = [];
  try {
    globalThis.fetch = async (url) => {
      fetched.push(String(url));
      throw new Error('the archive must not be fetched before the checksums file is trusted');
    };
    const { publicKeyFile: pubkeyFile } = createMinisignTestSigner();
    const attacker = createMinisignTestSigner();
    const archiveName = 'happier-server-v1.2.3-linux-x64.tar.gz';
    const checksumsText = `${'0'.repeat(64)} ${archiveName}\n`;
    const sigFile = attacker.sign(checksumsText);

    const bundle = {
      version: '1.2.3',
      archive: { name: archiveName, url: 'https://releases.invalid/happier-server-v1.2.3-linux-x64.tar.gz' },
      checksums: { name: 'checksums.txt', url: `data:text/plain,${encodeURIComponent(checksumsText)}` },
      checksumsSig: { name: 'checksums.txt.minisig2', url: `data:text/plain,${encodeURIComponent(sigFile)}` },
    };

    await assert.rejects(
      () => downloadVerifiedReleaseAssetBundle({ bundle, destDir: tmp, pubkeyFile }),
      { code: 'release_signature_invalid', message: /signature verification failed for checksums file/ },
    );
    assert.deepEqual(fetched, []);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('downloadVerifiedReleaseAssetBundle reports a signed checksums file that omits the archive', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'happier-release-runtime-verified-missing-'));
  const originalFetch = globalThis.fetch;
  const fetched = [];
  try {
    globalThis.fetch = async (url) => {
      fetched.push(String(url));
      throw new Error('the archive must not be fetched when no trusted digest exists');
    };
    const { publicKeyFile: pubkeyFile, sign } = createMinisignTestSigner();
    const checksumsText = `${'0'.repeat(64)} happier-server-v1.2.3-darwin-arm64.tar.gz\n`;
    const sigFile = sign(checksumsText);

    const bundle = {
      version: '1.2.3',
      archive: {
        name: 'happier-server-v1.2.3-linux-x64.tar.gz',
        url: 'https://releases.invalid/happier-server-v1.2.3-linux-x64.tar.gz',
      },
      checksums: { name: 'checksums.txt', url: `data:text/plain,${encodeURIComponent(checksumsText)}` },
      checksumsSig: { name: 'checksums.txt.minisig2', url: `data:text/plain,${encodeURIComponent(sigFile)}` },
    };

    await assert.rejects(
      () => downloadVerifiedReleaseAssetBundle({ bundle, destDir: tmp, pubkeyFile }),
      { code: 'release_checksum_missing', message: /sha256 not found for happier-server-v1\.2\.3-linux-x64\.tar\.gz/ },
    );
    assert.deepEqual(fetched, []);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('downloadVerifiedReleaseAssetBundle rejects checksum mismatches', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'happier-release-runtime-verified-bad-'));
  try {
    const { publicKeyFile: pubkeyFile, sign } = createMinisignTestSigner();
    const archiveName = 'happier-server-v1.2.3-linux-x64.tar.gz';
    const archiveBytes = Buffer.from('hello archive', 'utf-8');
    const checksumsText = `${'0'.repeat(64)} ${archiveName}\n`;
    const sigFile = sign(checksumsText);

    const bundle = {
      version: '1.2.3',
      archive: { name: archiveName, url: `data:application/octet-stream;base64,${archiveBytes.toString('base64')}` },
      checksums: { name: `checksums-happier-server-v1.2.3.txt`, url: `data:text/plain,${encodeURIComponent(checksumsText)}` },
      checksumsSig: { name: `checksums-happier-server-v1.2.3.txt.minisig2`, url: `data:text/plain,${encodeURIComponent(sigFile)}` },
    };

    await assert.rejects(
      () => downloadVerifiedReleaseAssetBundle({ bundle, destDir: tmp, pubkeyFile }),
      { code: 'release_checksum_mismatch', message: /checksum/i },
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
