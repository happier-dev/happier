import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const validSignature = Buffer.from(
  [
    'untrusted comment: signature from tauri secret key',
    `${'A'.repeat(88)}==`,
    'trusted comment: timestamp:1775372442\tfile:Happier.app.tar.gz',
    `${'B'.repeat(88)}==`,
    '',
  ].join('\n'),
  'utf8',
).toString('base64');

async function writePlatformArtifact(root, platformKey, artifactName) {
  const dir = join(root, platformKey);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, artifactName), 'artifact', 'utf8');
  await writeFile(join(dir, `${artifactName}.sig`), `${validSignature}\n`, 'utf8');
}

async function listFilesRecursive(root) {
  const out = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

for (const environment of ['preview', 'dev', 'alpha', 'production']) {
  test(`pipeline CLI can prepare tauri publish assets for ${environment} in dry-run`, async () => {
    const out = execFileSync(
      process.execPath,
      [
        resolve(repoRoot, 'scripts', 'pipeline', 'run.mjs'),
        'tauri-prepare-assets',
        '--environment',
        environment,
        '--repo',
        'happier-dev/happier',
        '--ui-version',
        '1.2.3',
        '--dry-run',
        '--secrets-source',
        'env',
      ],
      {
        cwd: repoRoot,
        env: { ...process.env },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      },
    );

    assert.match(out, /scripts\/pipeline\/tauri\/prepare-publish-assets\.mjs/);
    assert.match(out, new RegExp(`\\[pipeline\\] tauri publish assets: env=${environment}`));
    const tag = environment === 'production' ? 'ui-desktop-v1.2.3' : `ui-desktop-${environment}`;
    assert.ok(out.includes(`release_tag=${tag}`));
  });
}

const PLATFORM_ARTIFACTS = {
  'linux-x86_64': 'happier-ui-desktop-linux-x86_64-v1.2.3.AppImage',
  'windows-x86_64': 'happier-ui-desktop-windows-x86_64-v1.2.3.exe',
  'darwin-x86_64': 'happier-ui-desktop-darwin-x86_64-v1.2.3.app.tar.gz',
  'darwin-aarch64': 'happier-ui-desktop-darwin-aarch64-v1.2.3.app.tar.gz',
};

// Runs the script with a stand-in minisign that writes the name of the file it was asked for.
async function withPreparedAssets({ environment, signed = true }, check) {
  const root = await mkdtemp(join(tmpdir(), 'happier-tauri-prepare-assets-'));
  try {
    const artifactsDir = join(root, 'updates');
    const publishDir = join(root, 'publish');
    const binDir = join(root, 'bin');
    const keyPath = join(root, 'release.key');
    await mkdir(binDir);
    await writeFile(keyPath, 'test release key\n');
    await writeFile(
      join(binDir, 'minisign'),
      '#!/bin/sh\nset -eu\nIFS= read -r passphrase\nout=""\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "-x" ]; then out="$2"; shift 2; continue; fi\n  shift\ndone\nprintf "test signature %s\\n" "$(basename "$out")" > "$out"\n',
    );
    await chmod(join(binDir, 'minisign'), 0o755);
    for (const [platform, name] of Object.entries(PLATFORM_ARTIFACTS)) await writePlatformArtifact(artifactsDir, platform, name);

    const keys = signed
      ? { MINISIGN_SECRET_KEY: keyPath, MINISIGN_PASSPHRASE: '', MINISIGN2_SECRET_KEY: keyPath, MINISIGN2_PASSPHRASE: '' }
      : { MINISIGN_SECRET_KEY: '', MINISIGN2_SECRET_KEY: '' };
    const result = spawnSync(
      process.execPath,
      [
        resolve(repoRoot, 'scripts', 'pipeline', 'tauri', 'prepare-publish-assets.mjs'),
        '--environment', environment,
        '--repo', 'happier-dev/happier',
        '--ui-version', '1.2.3',
        '--artifacts-dir', artifactsDir,
        '--publish-dir', publishDir,
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}`, ...keys },
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    await check({ result, publishDir });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

test('production desktop publish assets are a flat signed immutable envelope', async () => {
  await withPreparedAssets({ environment: 'production' }, async ({ result, publishDir }) => {
    assert.equal(result.status, 0, result.stderr);
    const versionedDir = join(publishDir, 'ui-desktop-v');
    assert.deepEqual((await readdir(versionedDir)).sort(), [
      ...Object.values(PLATFORM_ARTIFACTS).flatMap((name) => [name, `${name}.sig`]),
      'checksums-happier-ui-desktop-v1.2.3.txt',
      'checksums-happier-ui-desktop-v1.2.3.txt.minisig',
      'checksums-happier-ui-desktop-v1.2.3.txt.minisig2',
      'latest-v2.json',
      'latest.json',
    ].sort());
    const checksums = await readFile(join(versionedDir, 'checksums-happier-ui-desktop-v1.2.3.txt'), 'utf8');
    assert.match(checksums, /happier-ui-desktop-linux-x86_64-v1\.2\.3\.AppImage/);
    assert.match(checksums, / {2}latest-v2\.json$/m);
    await assert.rejects(readdir(join(publishDir, 'ui-desktop-stable')), { code: 'ENOENT' });
  });
});

for (const [environment, folder] of [['production', 'ui-desktop-v'], ['alpha', 'ui-desktop-alpha']]) {
  test(`${environment} desktop publishes one feed for 0.2 and one with minisign 2 signatures`, async () => {
    await withPreparedAssets({ environment }, async ({ result, publishDir }) => {
      assert.equal(result.status, 0, result.stderr);
      const latest = await readJson(join(publishDir, folder, 'latest.json'));
      const latestV2 = await readJson(join(publishDir, folder, 'latest-v2.json'));
      for (const [platform, name] of Object.entries(PLATFORM_ARTIFACTS)) {
        assert.equal(latest.platforms[platform].signature, validSignature);
        assert.equal(latestV2.platforms[platform].signature, Buffer.from(`test signature ${name}.minisig2\n`).toString('base64'));
        latestV2.platforms[platform].signature = validSignature;
      }
      assert.deepEqual(latestV2, latest, 'both feeds name the same version and artifacts');
    });
  });
}

test('desktop assets are not published without the signing keys', async () => {
  await withPreparedAssets({ environment: 'alpha', signed: false }, async ({ result, publishDir }) => {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /MINISIGN2_SECRET_KEY/);
    await assert.rejects(readdir(join(publishDir, 'ui-desktop-alpha')), { code: 'ENOENT' });
  });
});
