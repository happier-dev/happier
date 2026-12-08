import type { readFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { readRecordedCliDistBuildVersion } from '@happier-dev/cli-common/cliDistBuildManifest';

import { resolveDaemonLaunchVersionedEntrypoint } from './runtime/resolveDaemonLaunchSpec';

type ResolveComparableCliVersionOptions = {
  fallbackVersion: string;
  readFileSyncImpl?: typeof readFileSync;
};

/** Compare running code with the build selected for a daemon relaunch. */
export function resolveComparableCliVersion(options: ResolveComparableCliVersionOptions): string {
  const fallbackVersion = String(options.fallbackVersion ?? '').trim();
  if (!fallbackVersion) {
    throw new Error('fallbackVersion is required');
  }

  const entrypoint = resolveDaemonLaunchVersionedEntrypoint();
  if (!entrypoint) return fallbackVersion;

  return readRecordedCliDistBuildVersion(dirname(entrypoint), options.readFileSyncImpl) ?? fallbackVersion;
}
