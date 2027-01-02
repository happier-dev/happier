import { resolveSecureFileWindowsAclBoundarySync, type SecureFileBoundarySync } from '../fs/writeSecureFileSync.js';
import { createHappierTempDir as allocate } from '@happier-dev/cli-common/tempDirOwnership';

export { getHappierTempRoot, getHappierTempDirOwnerPath, readHappierTempDirOwner, readHappierTempDirOwnerLiveness,
  prepareHappierTempDirOwnerCleanup, removeHappierTempDir, removeHappierTempDirAsync, reportTempDirCleanupFailure,
  type HappierTempDirOwnerV1, type HappierTempDirOwnerLiveness } from '@happier-dev/cli-common/tempDirOwnership';

export type HappierTempDirInput = Parameters<typeof allocate>[0];

export function createHappierTempDir(input: HappierTempDirInput, boundary: SecureFileBoundarySync = {}): string {
  const platform = boundary.platform ?? process.platform;
  return allocate(input, platform === 'win32'
    ? { platform, windowsAcl: resolveSecureFileWindowsAclBoundarySync(boundary) }
    : { platform });
}
