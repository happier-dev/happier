import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import { sourcePluginUiBuildOptions } from '../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { buildUniversalPluginUiArtifacts } from '../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { PLUGIN_MANIFEST } from './manifest.js';

it('publishes the portable Cloudflare Account action artifact with its separate authentication artifact', async () => {
  const output = await mkdtemp(join(tmpdir(), 'happier-cloudflare-account-artifacts-'));
  try {
    const manifestPath = join(output, 'plugin.json');
    await writeFile(manifestPath, JSON.stringify(PLUGIN_MANIFEST));
    const options = await sourcePluginUiBuildOptions({ repoRoot: fileURLToPath(new URL('../../../..', import.meta.url)) });
    const { manifest } = await buildUniversalPluginUiArtifacts(fileURLToPath(new URL('..', import.meta.url)),
      manifestPath, { ...options, outputDir: join(output, 'artifacts') });

    expect(manifest.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ artifactId: 'account-runtime', tier: 'reactNative' }),
      expect.objectContaining({ artifactId: 'connected-account-authentication', tier: 'reactNative' }),
    ]));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
