import { join } from 'node:path';

import { readRecordedCliDistBuildManifestFingerprint } from '@happier-dev/cli-common/cliDistBuildManifest';

/**
 * The build an `npm install -g @happier-dev/cli` carries. It is that install's version id: npm keeps no version folder,
 * and the next npm update replaces the files in place. Null for every other root, a checkout and our own installer included.
 */
export function readNpmInstalledCliBuildId(runtimeRoot: string): string | null {
  if (!/[\\/]node_modules[\\/]@happier-dev[\\/]cli[\\/]?$/iu.test(runtimeRoot)) return null;
  return readRecordedCliDistBuildManifestFingerprint(join(runtimeRoot, 'package-dist'));
}
