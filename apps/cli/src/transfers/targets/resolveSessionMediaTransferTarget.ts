import { createHappierTempDir } from '@happier-dev/cli-common/tempDirs';
import {
  buildSessionMediaCategoryDirectory,
  SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT,
  type SessionMediaTransferCategory,
} from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { normalizeAttachmentRelativePathV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPathV1';

import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';

export type SessionMediaUploadLocation = 'workspace' | 'os_temp';
export type SessionMediaVcsIgnoreStrategy = 'git_info_exclude' | 'gitignore' | 'none';
export type { SessionMediaTransferCategory } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
export type PersistedSessionMediaCategory = 'attachment' | 'generated' | 'tool-artifact';

export type SessionMediaTransferConfig = Readonly<{
  uploadLocation: SessionMediaUploadLocation;
  workspaceRelativeDir: string;
  vcsIgnoreStrategy: SessionMediaVcsIgnoreStrategy;
  vcsIgnoreWritesEnabled: boolean;
}>;

export type SessionMediaTransferTarget = Readonly<{
  uploadBasePath: string;
  additionalAllowedReadDirs: readonly string[];
  additionalAllowedWriteDirs: readonly string[];
}>;

export type ConfiguredSessionMediaTransferTargetResult =
  | Readonly<{
      success: true;
      target: SessionMediaTransferTarget;
      uploadBasePath: string;
    }>
  | Readonly<{
      success: false;
      error: string;
    }>;

export const DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG: SessionMediaTransferConfig = {
  uploadLocation: 'workspace',
  workspaceRelativeDir: SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT,
  vcsIgnoreStrategy: 'git_info_exclude',
  vcsIgnoreWritesEnabled: true,
};

export function normalizeSessionMediaWorkspaceRelativeDir(value: unknown): string | null {
  return typeof value === 'string' ? normalizeAttachmentRelativePathV1(value.trim()) : null;
}

export function persistedSessionMediaCategoryToTransferCategory(
  category: PersistedSessionMediaCategory,
): SessionMediaTransferCategory {
  if (category === 'attachment') return 'messages';
  if (category === 'tool-artifact') return 'artifacts';
  return 'generated';
}

function isDurableSessionMediaCategory(category: SessionMediaTransferCategory): boolean {
  return category === 'generated' || category === 'artifacts';
}

export function createSessionMediaTransferTargetResolver() {
  // Keep the allowance scoped to its consumer and retain OS-temp media after transfer finalization.
  let tempUploadRoot: string | undefined;

  return (input: Readonly<{
    config: SessionMediaTransferConfig;
    workingDirectory: string;
    category: SessionMediaTransferCategory;
    accessPolicy?: FilesystemAccessPolicy;
  }>): ConfiguredSessionMediaTransferTargetResult => {
    const workspaceRelativeDir = normalizeSessionMediaWorkspaceRelativeDir(input.config.workspaceRelativeDir);
    if (!workspaceRelativeDir) {
      return { success: false, error: 'Invalid workspaceRelativeDir' };
    }

    let uploadRoot = workspaceRelativeDir;
    let additionalAllowedDirs: readonly string[] = [];
    if (input.config.uploadLocation === 'os_temp') {
      if (isDurableSessionMediaCategory(input.category)) {
        return { success: false, error: `Session media category ${input.category} must use workspace storage` };
      }
      try {
        tempUploadRoot ??= createHappierTempDir({ purpose: 'session-media' });
      } catch {
        return { success: false, error: 'Could not allocate temporary Session media storage' };
      }
      uploadRoot = tempUploadRoot;
      additionalAllowedDirs = [tempUploadRoot];
    }

    const uploadBasePath = buildSessionMediaCategoryDirectory(input.category, uploadRoot);
    const authorization = authorizeFilesystemPath({
      targetPath: uploadBasePath,
      defaultDirectory: input.workingDirectory,
      accessPolicy: input.accessPolicy ?? { kind: 'osUser' },
      additionalAllowedDirs,
    });
    if (!authorization.valid) {
      return { success: false, error: authorization.error };
    }

    return {
      success: true,
      target: {
        uploadBasePath,
        additionalAllowedReadDirs: additionalAllowedDirs,
        additionalAllowedWriteDirs: additionalAllowedDirs,
      },
      uploadBasePath,
    };
  };
}
