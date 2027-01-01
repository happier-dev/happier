import type { Stats } from 'node:fs';
import { lstat } from 'node:fs/promises';

function unsafeTargetDirectory(): Error {
  return Object.assign(new Error('Workspace sync target root must be a real directory'), {
    code: 'workspace_root_unsafe',
  });
}

export async function readWorkspaceSyncTargetDirectory(path: string, requireNewTarget?: true): Promise<Stats | null> {
  const stat = await lstat(path).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    if (code === 'ENOTDIR') throw unsafeTargetDirectory();
    throw error;
  });
  if (stat && requireNewTarget) {
    throw Object.assign(new Error('Workspace sync copy requires a new target directory'), { code: 'workspace_root_unsafe' });
  }
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw unsafeTargetDirectory();
  return stat;
}
