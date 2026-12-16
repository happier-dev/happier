import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { prepareCliBinaryArtifactCodePayload } from '../../../packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts';

const { readCliDistBuildManifest } = createRequire(import.meta.url)('../../../packages/cli-common/cliDistBuildManifest.cjs');

// Run in a worker's clean source checkout with the same dependency view as
// the release build. This stops before the platform-specific SEA compiler.
test('release CLI code payload admits copied private plugin entries', async () => {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const payloadDir = await mkdtemp(join(tmpdir(), 'happier-cli-payload-test-'));
  try {
    await prepareCliBinaryArtifactCodePayload({ repoRoot, payloadDir });
    const manifest = readCliDistBuildManifest(join(payloadDir, 'package-dist', 'index.mjs'));
    assert.equal(manifest.ok, true, manifest.reason);

    const files = await readdir(join(payloadDir, 'package-dist', 'chunks'));
    for (const base of ['sqlite.js', 'forkAtMessage.js']) {
      assert.ok(files.some(file => file.startsWith(base + '-') && file.endsWith('.mjs')), `missing copied ${base} entry`);
    }
    process.stdout.write(`[cli-payload-build] manifest admitted ${manifest.fileCount} files\n`);
  } finally {
    await rm(payloadDir, { recursive: true, force: true });
  }
});
