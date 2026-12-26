import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readRecordedCliDistBuildManifestFingerprint } from '@happier-dev/cli-common/cliDistBuildManifest';

/**
 * The build an `npm install -g @happier-dev/cli` carries. It is that install's version id: npm keeps no version folder,
 * and the next npm update replaces the files in place. Null for every other root, a checkout and our own installer included.
 */
export function readNpmInstalledCliBuild(runtimeRoot: string): Readonly<{ id: string; version: string | null }> | null {
  if (!/[\\/]node_modules[\\/]@happier-dev[\\/]cli[\\/]?$/iu.test(runtimeRoot)) return null;
  const id = readRecordedCliDistBuildManifestFingerprint(join(runtimeRoot, 'package-dist'));
  return id ? { id, version: readPackageVersion(runtimeRoot) } : null;
}

function readPackageVersion(runtimeRoot: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

export function readNpmInstalledCliBuildId(runtimeRoot: string): string | null {
  return readNpmInstalledCliBuild(runtimeRoot)?.id ?? null;
}
