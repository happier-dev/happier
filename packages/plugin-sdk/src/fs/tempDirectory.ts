/** @moduleRealm daemon */
import { createHappierTempDir as allocate, type HappierTempDirInput } from '@happier-dev/cli-common/tempDirs';

export { removeHappierTempDirAsync, type HappierTempDirInput } from '@happier-dev/cli-common/tempDirs';
export { reportTempDirCleanupFailure } from '@happier-dev/cli-common/tempDirOwnership';

/** Allocate through the native owner, including its Windows ACL and process ownership checks. */
export async function createHappierTempDir(input: HappierTempDirInput): Promise<string> {
  return allocate(input);
}
