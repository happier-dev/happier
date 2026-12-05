import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import cliDistBuildManifest from '@happier-dev/cli-common/cliDistBuildManifest';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

import { resolveComparableCliVersion } from './resolveComparableCliVersion';

describe('resolveComparableCliVersion', () => {
  const originalEntrypoint = process.argv[1];

  beforeEach(() => {
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_PREFER_TSX', '0');
  });

  afterEach(() => {
    process.argv[1] = originalEntrypoint;
    vi.unstubAllEnvs();
  });

  it('compares against the selected package-dist runtime instead of a different dist build', async () => {
    await withTempDir('happier-daemon-launch-version-', async (root) => {
      const packagedEntrypoint = join(root, 'package-dist', 'index.mjs');
      for (const [entrypoint, version] of [
        [packagedEntrypoint, '1.2.3'],
        [join(root, 'dist', 'index.mjs'), '2.0.0'],
      ] as const) {
        mkdirSync(dirname(entrypoint), { recursive: true });
        writeFileSync(entrypoint, 'export {};\n');
        cliDistBuildManifest.writeCliDistBuildManifest(entrypoint, { buildVersion: version });
      }
      process.argv[1] = packagedEntrypoint;
      expect(resolveComparableCliVersion({ fallbackVersion: '1.0.0' })).toBe('1.2.3');
    });
  });

  it.each([
    { label: 'missing', manifest: null },
    { label: 'from an earlier build', manifest: {} },
    { label: 'malformed', manifest: { buildVersion: 'not-a-semver' } },
  ])('uses the running version when the manifest is $label, even if source metadata has changed', async ({ manifest }) => {
    await withTempDir('happier-daemon-launch-version-', async (root) => {
      process.argv[1] = join(root, 'dist', 'index.mjs');
      mkdirSync(dirname(process.argv[1]));
      writeFileSync(process.argv[1], 'export {};\n');
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '9.9.9' }));
      if (manifest !== null) {
        writeFileSync(join(root, 'dist', cliDistBuildManifest.CLI_DIST_BUILD_MANIFEST), JSON.stringify(manifest));
      }
      expect(resolveComparableCliVersion({ fallbackVersion: '1.2.3' })).toBe('1.2.3');
    });
  });
});
