import { writeExclusiveSecureFileSync } from '../../secureFileSync.mjs';
import { createWindowsProtectedAclBoundarySync, type WindowsProtectedAclBoundarySync } from './windowsProtectedAcl.js';

export type SecureFileBoundarySync = Readonly<{
  platform?: NodeJS.Platform;
  windowsAclBoundary?: WindowsProtectedAclBoundarySync;
}>;

let windowsAclBoundary: WindowsProtectedAclBoundarySync | undefined;

export function resolveSecureFileWindowsAclBoundarySync(boundary: SecureFileBoundarySync = {}): WindowsProtectedAclBoundarySync {
  return boundary.windowsAclBoundary ?? (windowsAclBoundary ??= createWindowsProtectedAclBoundarySync());
}

/** Creates an exclusive private file; Windows protection is verified before any contents are written. */
export function writeSecureFileSync(path: string, contents: string, boundary: SecureFileBoundarySync = {}): void {
  const windows = (boundary.platform ?? process.platform) === 'win32';
  writeExclusiveSecureFileSync(path, contents, windows ? resolveSecureFileWindowsAclBoundarySync(boundary) : undefined);
}
