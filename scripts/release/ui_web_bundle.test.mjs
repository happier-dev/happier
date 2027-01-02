import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createUiWebReleaseArtifacts } from '../pipeline/release/lib/ui-web-bundle.mjs';
import { BROWSER_IROH_STAGED_FILES } from '../../apps/ui/tools/iroh/browserIrohAssetPackaging.mjs';
import { precompressUiWebAssets } from '../../apps/stack/scripts/build/precompress_ui_web_assets.mjs';

process.env.LC_ALL = 'C';
process.env.LANG = 'C';

const publicDir = fileURLToPath(new URL('../../apps/ui/public', import.meta.url));

/** The App's own start page and manifest, so a change there is checked against what the release accepts. */
async function writeInstallablePwaFixture(distDir) {
  await mkdir(join(distDir, 'icons'), { recursive: true });
  await Promise.all(['index.html', 'manifest.webmanifest'].map(name => copyFile(join(publicDir, name), join(distDir, name))));
  await Promise.all([
    writeFile(join(distDir, 'icons', 'icon-192.png'), '192'),
    writeFile(join(distDir, 'icons', 'icon-512.png'), '512'),
    writeFile(join(distDir, 'icons', 'apple-touch-icon.png'), 'apple'),
  ]);
}

test('--skip-build refuses a prebuilt export missing the Voice detector assets', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ui-web-skip-voice-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const distDir = join(root, 'export');
  const outDir = join(root, 'release');
  const iroh = join(distDir, 'vendor', 'iroh');
  await writeInstallablePwaFixture(distDir);
  await mkdir(iroh, { recursive: true });
  await Promise.all(BROWSER_IROH_STAGED_FILES.map(name => writeFile(join(iroh, name), 'test iroh asset')));
  const originalEntries = (await readdir(distDir)).sort();
  const script = fileURLToPath(new URL('../pipeline/release/build-ui-web-bundle.mjs', import.meta.url));

  const result = spawnSync(process.execPath, [script, '--skip-build', '--dist-dir', distDir, '--out-dir', outDir], {
    encoding: 'utf8',
    env: { ...process.env, MINISIGN_SECRET_KEY: '', MINISIGN_PASSPHRASE: '', MINISIGN2_SECRET_KEY: '', MINISIGN2_PASSPHRASE: '' },
  });

  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.match(result.stderr, /Web Voice detector asset.*voice-vad\.mjs/u);
  assert.deepEqual((await readdir(distDir)).sort(), originalEntries);
  await assert.rejects(stat(outDir), { code: 'ENOENT' });
});

test('createUiWebReleaseArtifacts packages dist into a deterministic ui-web tarball', async () => {
  const prevKey = process.env.MINISIGN_SECRET_KEY;
  const prevPassphrase = process.env.MINISIGN_PASSPHRASE;
  process.env.MINISIGN_SECRET_KEY = '';
  const prevKey2 = process.env.MINISIGN2_SECRET_KEY;
  process.env.MINISIGN2_SECRET_KEY = '';
  process.env.MINISIGN_PASSPHRASE = '';

  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-bundle-'));
  try {
    const distDir = join(root, 'dist');
    const outDir = join(root, 'out');
    await mkdir(join(distDir, 'assets'), { recursive: true });
    await writeInstallablePwaFixture(distDir);
    await writeFile(join(distDir, 'assets', 'health.txt'), 'ok\n', 'utf8');

    const result = await createUiWebReleaseArtifacts({
      version: '1.2.3-preview.1.1',
      distDir,
      outDir,
    });

    assert.equal(result.product, 'happier-ui-web');
    assert.equal(result.version, '1.2.3-preview.1.1');
    assert.ok(result.artifacts.length === 1);
    assert.equal(result.artifacts[0].name, 'happier-ui-web-v1.2.3-preview.1.1-web-any.tar.gz');

    const outEntries = await readdir(outDir);
    assert.ok(
      !outEntries.includes('.tmp-ui-web-stage'),
      'expected createUiWebReleaseArtifacts to clean up its staging directory',
    );

    const list = spawnSync('tar', ['-tzf', result.artifacts[0].path], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    });
    assert.equal(list.status, 0, `tar failed: ${String(list.stderr ?? '')}`);
    const output = String(list.stdout ?? '');
    assert.match(output, /happier-ui-web-v1\.2\.3-preview\.1\.1-web-any\/index\.html/);
    assert.match(output, /happier-ui-web-v1\.2\.3-preview\.1\.1-web-any\/assets\/health\.txt/);
  } finally {
    await rm(root, { recursive: true, force: true });
    if (prevKey == null) delete process.env.MINISIGN_SECRET_KEY;
    else process.env.MINISIGN_SECRET_KEY = prevKey;
    if (prevKey2 == null) delete process.env.MINISIGN2_SECRET_KEY;
    else process.env.MINISIGN2_SECRET_KEY = prevKey2;
    if (prevPassphrase == null) delete process.env.MINISIGN_PASSPHRASE;
    else process.env.MINISIGN_PASSPHRASE = prevPassphrase;
  }
});

test('createUiWebReleaseArtifacts rejects a web dist without its installable PWA contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-bundle-pwa-missing-'));
  try {
    const distDir = join(root, 'dist');
    const outDir = join(root, 'out');
    await mkdir(distDir, { recursive: true });
    await writeFile(join(distDir, 'index.html'), '<!doctype html><html></html>\n', 'utf8');

    await assert.rejects(
      () => createUiWebReleaseArtifacts({ version: '1.2.3', distDir, outDir }),
      /manifest/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('createUiWebReleaseArtifacts rejects a PWA manifest with a missing icon asset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-bundle-pwa-icon-missing-'));
  try {
    const distDir = join(root, 'dist');
    const outDir = join(root, 'out');
    await writeInstallablePwaFixture(distDir);
    await rm(join(distDir, 'icons', 'icon-512.png'));

    await assert.rejects(
      () => createUiWebReleaseArtifacts({ version: '1.2.3', distDir, outDir }),
      /icon-512\.png/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('createUiWebReleaseArtifacts rejects a PWA manifest that opens another page or another address', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-bundle-pwa-start-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const distDir = join(root, 'dist');
  await writeInstallablePwaFixture(distDir);
  const manifestPath = join(distDir, 'manifest.webmanifest');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  for (const [change, refusal] of [
    [{ start_url: './settings' }, /root start_url and scope/],
    [{ scope: './settings/' }, /root start_url and scope/],
    [{ start_url: undefined }, /root start_url and scope/],
    [{ start_url: 'https://example.com/' }, /own address/],
  ]) {
    await writeFile(manifestPath, JSON.stringify({ ...manifest, ...change }));
    await assert.rejects(() => createUiWebReleaseArtifacts({ version: '1.2.3', distDir, outDir: join(root, 'out') }), refusal);
  }
});

test('createUiWebReleaseArtifacts rejects dist directories missing index.html', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-bundle-missing-'));
  const distDir = join(root, 'dist');
  const outDir = join(root, 'out');
  await mkdir(distDir, { recursive: true });

  await assert.rejects(
    () => createUiWebReleaseArtifacts({ version: '1.2.3', distDir, outDir }),
    /index\.html/i,
  );

  await rm(root, { recursive: true, force: true });
});

test('precompressUiWebAssets can generate gzip-only sidecars for nginx static serving', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-precompress-gzip-'));
  try {
    await writeFile(join(root, 'main.js'), 'console.log("gzip only");\n'.repeat(300), 'utf8');

    const result = await precompressUiWebAssets({ dir: root, encodings: ['gzip'] });

    assert.equal(result.scannedFiles, 1);
    assert.equal(result.gzipFiles, 1);
    assert.equal(result.brotliFiles, 0);
    await stat(join(root, 'main.js.gz'));
    await assert.rejects(() => stat(join(root, 'main.js.br')), /ENOENT/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('web precompression includes small HTML and refreshes sidecars when original bytes change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ui-web-precompress-html-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'index.html');
  for (const word of ['first', 'second']) {
    const html = `<html><body>${word.repeat(100)}</body></html>`;
    await writeFile(path, html);
    await precompressUiWebAssets({ dir: root });
    assert.equal(brotliDecompressSync(await readFile(`${path}.br`)).toString(), html);
    assert.equal(gunzipSync(await readFile(`${path}.gz`)).toString(), html);
  }
});
