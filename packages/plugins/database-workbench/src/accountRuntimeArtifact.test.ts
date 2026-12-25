import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import { sourcePluginUiBuildOptions } from '../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { buildUniversalPluginUiArtifacts } from '../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { PLUGIN_MANIFEST } from './manifest.js';

// The App runs this artifact itself, so a database driver or a Node module in it stops the build.
it('publishes the Account action that names a request’s saved data as an artifact the App can run', async () => {
  const output = await mkdtemp(join(tmpdir(), 'happier-database-account-artifact-'));
  try {
    const manifestPath = join(output, 'plugin.json');
    await writeFile(manifestPath, JSON.stringify(PLUGIN_MANIFEST));
    const options = await sourcePluginUiBuildOptions({ repoRoot: fileURLToPath(new URL('../../../..', import.meta.url)) });
    const { manifest } = await buildUniversalPluginUiArtifacts(fileURLToPath(new URL('..', import.meta.url)),
      manifestPath, { ...options, outputDir: join(output, 'artifacts') });
    expect(manifest.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ artifactId: 'database-account-runtime', tier: 'reactNative' }),
    ]));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
