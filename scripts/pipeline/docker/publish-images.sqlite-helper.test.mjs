import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

for (const entrypoint of ['direct', 'pipeline']) {
test(`${entrypoint} Docker publisher selects only the SQLite helper in both registries`, () => {
  const out = execFileSync(process.execPath, [
    ...(entrypoint === 'direct'
      ? [path.join(process.cwd(), 'scripts/pipeline/docker/publish-images.mjs')]
      : [path.join(process.cwd(), 'scripts/pipeline/run.mjs'), 'docker-publish', '--secrets-source', 'env']),
    '--channel', 'dev',
    '--sha', '0123456789abcdef0123456789abcdef01234567',
    '--registries', 'dockerhub,ghcr',
    '--dry-run',
    '--build-relay', 'false',
    '--build-dev-box', 'false',
    '--build-sqlite-helper', 'true',
  ], {
    cwd: process.cwd(),
    env: { ...process.env, GITHUB_ACTIONS: 'false', GHCR_NAMESPACE: 'ghcr.io/happier-dev' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  assert.match(out, /--file\s+\S*\/deploy\/sqlite-helper\/Dockerfile\s/);
  assert.match(out, /--platform\s+linux\/amd64,linux\/arm64/);
  assert.match(out, /--tag\s+happierdev\/sqlite-helper:dev\b/);
  assert.match(out, /--tag\s+ghcr\.io\/happier-dev\/sqlite-helper:dev\b/);
  assert.match(out, /--sbom=true/);
  assert.match(out, /--provenance=true/);
  assert.match(out, /--metadata-file/);
  assert.match(out, /docker buildx imagetools inspect --raw happierdev\/sqlite-helper@sha256:/);
  assert.match(out, /docker buildx imagetools inspect --raw ghcr\.io\/happier-dev\/sqlite-helper@sha256:/);
  assert.match(out, /deploy\/sqlite-helper(?:\s|$)/);
  const builds = out.split('\n').filter((line) => line.includes('docker buildx build')).join('\n');
  assert.doesNotMatch(builds, /relay-server|iroh-relay|dev-box/);
  assert.doesNotMatch(out, /resolve-artifact/);
  assert.doesNotMatch(out, /\[pipeline\] verified pushed image index/);
});
}

for (const [label, architecture, armDigest, expectedStatus] of [
  ['without predicate annotations', 'arm64', 'sha256:' + 'b'.repeat(64), 0],
  ['with the wrong architecture', 'riscv64', 'sha256:' + 'b'.repeat(64), 1],
  ['without an immutable platform digest', 'arm64', 'invalid', 1],
]) {
test(`canonical Docker publisher verifies the immutable sqlite-helper multiarch index ` + label, () => {
  const repoRoot = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-sqlite-helper-index-'));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const dockerPath = path.join(binDir, 'docker');
  const indexDigest = `sha256:${'0'.repeat(64)}`;
  const amd64Digest = `sha256:${'a'.repeat(64)}`;
  const index = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [
      { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: amd64Digest, platform: { os: 'linux', architecture: 'amd64' } },
      { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: armDigest, platform: { os: 'linux', architecture } },
    ],
  };
  fs.writeFileSync(dockerPath, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    `const indexDigest = ${JSON.stringify(indexDigest)};`,
    `const index = ${JSON.stringify(index)};`,
    'const args = process.argv.slice(2);',
    "if (args[0] === 'info' || args[0] === 'login') process.exit(0);",
    "if (args[0] !== 'buildx') process.exit(2);",
    "if (args[1] === 'inspect') { console.log('Driver: docker-container'); process.exit(0); }",
    "if (args[1] === 'build') {",
    "  const metadataIndex = args.indexOf('--metadata-file');",
    "  fs.writeFileSync(args[metadataIndex + 1], JSON.stringify({ 'containerimage.digest': indexDigest }));",
    '  process.exit(0);',
    '}',
    "if (args[1] === 'imagetools' && args[2] === 'inspect' && args[3] === '--raw') {",
    `  if (args[4] !== 'happierdev/sqlite-helper@' + indexDigest) process.exit(2);`,
    "  process.stdout.write(JSON.stringify(index));",
    '  process.exit(0);',
    '}',
    'process.exit(2);',
  ].join('\n'), { mode: 0o700 });

  try {
    const result = spawnSync(process.execPath, [
      path.join(repoRoot, 'scripts/pipeline/docker/publish-images.mjs'),
      '--channel', 'dev',
      '--registries', 'dockerhub',
      '--sha', '0123456789abcdef0123456789abcdef01234567',
      '--build-relay', 'false',
      '--build-dev-box', 'false',
      `--build-sqlite-helper`, 'true',
    ], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        DOCKERHUB_USERNAME: 'happierdev',
        DOCKERHUB_TOKEN: 'docker-token',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, expectedStatus, result.stderr);
    if (expectedStatus === 0) assert.match(result.stdout, /verified pushed image index/);
    else assert.match(result.stderr, /linux\/arm64/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
}
