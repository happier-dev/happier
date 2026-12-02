import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { downloadWebKitSdk, webKitSdkAsset } from './download-tauri-webkit.mjs';

test('exact recipe selects one versioned SDK and checksum, rejecting altered bytes before installation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webkit-download-'));
  try {
    const asset = webKitSdkAsset();
    assert.match(asset.tag, /^tauri-webkit-jammy-x64-[a-f0-9]{64}$/);
    const bytes = Buffer.from('sdk fixture');
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const urls = [];
    const fetchBoundary = async (url) => {
      urls.push(url);
      return new Response(url.endsWith('.sha256') ? `${checksum}  ${asset.name}\n` : bytes);
    };
    const archive = await downloadWebKitSdk({ repository: 'happier-dev/happier', directory: dir, fetch: fetchBoundary });
    assert.deepEqual(await readFile(archive), bytes);
    assert.deepEqual(urls, [asset.name + '.sha256', asset.name].map(name => `https://github.com/happier-dev/happier/releases/download/${asset.tag}/${name}`));
    await assert.rejects(downloadWebKitSdk({ repository: 'happier-dev/happier', directory: dir, fetch: async url => new Response(url.endsWith('.sha256') ? `${checksum}  ${asset.name}\n` : 'corrupted') }), /checksum mismatch/);
    await assert.rejects(readFile(archive), {code: 'ENOENT'});
  } finally { await rm(dir, {recursive: true, force: true}); }
});
