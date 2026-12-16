import fs from 'fs/promises';
import { constants } from 'node:fs';
import { isAbsolute } from 'node:path';

import { isWindowsAbsoluteWorkspacePathV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';

import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { projectWorkspaceSpawnFailure, SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import type { SessionWorkspaceFailureCodeV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

export type EnsureSessionDirectoryResult =
  | { ok: true; directoryCreated: boolean }
  | {
      ok: false;
      response: Extract<SpawnSessionResult, { type: 'requestToApproveDirectoryCreation' | 'error' }>;
    };

export async function ensureSessionDirectory(opts: {
  directory: string;
  approvedNewDirectoryCreation: boolean;
}): Promise<EnsureSessionDirectoryResult> {
  const refuse = (code: SessionWorkspaceFailureCodeV1): EnsureSessionDirectoryResult => ({
    ok: false, response: projectWorkspaceSpawnFailure(SPAWN_SESSION_ERROR_CODES.DIRECTORY_CREATE_FAILED, code),
  });
  if (!isAbsolute(opts.directory) && isWindowsAbsoluteWorkspacePathV1(opts.directory)) {
    return refuse('workspace_path_invalid');
  }
  try {
    if (!(await fs.stat(opts.directory)).isDirectory()) {
      return refuse('workspace_not_directory');
    }
    await fs.access(opts.directory, constants.X_OK);
    return { ok: true, directoryCreated: false };
  } catch (accessError: unknown) {
    const code = (accessError as NodeJS.ErrnoException | undefined)?.code;
    switch (code) {
      case 'ENOENT': break;
      case 'ENOTDIR': return refuse('workspace_not_directory');
      case 'EACCES':
      case 'EPERM': return refuse('workspace_access_denied');
      default: return refuse('workspace_unavailable');
    }
    if (!opts.approvedNewDirectoryCreation) {
      return {
        ok: false,
        response: {
          type: 'requestToApproveDirectoryCreation',
          directory: opts.directory,
        },
      };
    }

    try {
      await fs.mkdir(opts.directory, { recursive: true });
      return { ok: true, directoryCreated: true };
    } catch (mkdirError: unknown) {
      switch ((mkdirError as NodeJS.ErrnoException | undefined)?.code) {
        case 'EACCES':
        case 'EPERM': return refuse('workspace_access_denied');
        case 'EEXIST':
        case 'ENOTDIR': return refuse('workspace_not_directory');
        case 'ENOSPC': return refuse('workspace_disk_full');
        case 'EROFS': return refuse('workspace_read_only');
        default: return refuse('workspace_create_failed');
      }
    }
  }
}
