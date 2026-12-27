import { join, resolve, sep } from 'node:path';

import { getReleaseRingPublicLabel, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

export const HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY = 'HAPPIER_DAEMON_INITIAL_TITLE_FILE';

function resolvePublicReleaseRingSuffix(ring: PublicReleaseRingId): 'stable' | 'preview' | 'dev' {
  return getReleaseRingPublicLabel(ring);
}

export function resolveSessionAttachBaseDir(happyHomeDir: string, publicReleaseRing: PublicReleaseRingId = 'stable'): string {
  const suffix = resolvePublicReleaseRingSuffix(publicReleaseRing);
  const dirName = suffix === 'stable' ? 'session-attach' : `session-attach.${suffix}`;
  return resolve(join(happyHomeDir, 'tmp', dirName));
}

export function resolveInitialSessionTitleBaseDir(happyHomeDir: string, publicReleaseRing: PublicReleaseRingId = 'stable'): string {
  return join(resolveSessionAttachBaseDir(happyHomeDir, publicReleaseRing), 'initial-titles');
}

export function assertSessionAttachFilePathWithinBaseDir(baseDir: string, filePath: string): void {
  const resolvedBaseDir = resolve(baseDir);
  const resolvedFilePath = resolve(filePath);
  if (!(resolvedFilePath === resolvedBaseDir || resolvedFilePath.startsWith(resolvedBaseDir + sep))) {
    throw new Error('Invalid session attach file location');
  }
}
