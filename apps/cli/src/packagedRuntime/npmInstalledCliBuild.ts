import { join } from 'node:path';

import { CLI_DIST_BUILD_MANIFEST, readRecordedCliDistBuildManifestFingerprint } from '@happier-dev/cli-common/cliDistBuildManifest';

/**
 * The build an `npm install -g @happier-dev/cli` carries. It is that install's version id: npm keeps no version folder,
 * and the next npm update replaces the files in place. Null for every other root, a checkout and our own installer included.
 */
export function readNpmInstalledCliBuild(runtimeRoot: string): Readonly<{ id: string; manifestPath: string }> | null {
  if (!/[\\/]node_modules[\\/]@happier-dev[\\/]cli[\\/]?$/iu.test(runtimeRoot)) return null;
  const packageDist = join(runtimeRoot, 'package-dist');
  const id = readRecordedCliDistBuildManifestFingerprint(packageDist);
  return id ? { id, manifestPath: join(packageDist, CLI_DIST_BUILD_MANIFEST) } : null;
}

export function readNpmInstalledCliBuildId(runtimeRoot: string): string | null {
  return readNpmInstalledCliBuild(runtimeRoot)?.id ?? null;
}
