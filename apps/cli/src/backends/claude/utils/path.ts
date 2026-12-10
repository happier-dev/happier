import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, isAbsolute, join, resolve, win32 } from 'node:path';

import { expandHomeDirPath } from '@happier-dev/cli-common/providers';

import { resolveConfiguredClaudeConfigDir } from './resolveConfiguredClaudeConfigDir';

const CLAUDE_PROJECT_ID_MAX_LENGTH = 120;
const CLAUDE_PROJECT_ID_HASH_LENGTH = 16;
const CLAUDE_PROJECT_ID_PREFIX_LENGTH = 48;

function sanitizeClaudeProjectId(value: string): string {
  return value.replace(/[^a-zA-Z0-9-]/g, '-');
}

function resolveShortClaudeProjectId(resolvedWorkingDirectory: string): string {
  const directoryName = sanitizeClaudeProjectId(basename(resolvedWorkingDirectory).trim()) || 'workspace';
  const shortDirectoryName = directoryName.slice(0, CLAUDE_PROJECT_ID_PREFIX_LENGTH).replace(/^-+|-+$/g, '') || 'workspace';
  const digest = createHash('sha256').update(resolvedWorkingDirectory, 'utf8').digest('hex').slice(0, CLAUDE_PROJECT_ID_HASH_LENGTH);
  return `${shortDirectoryName}-${digest}`;
}

function resolveWorkingDirectoryForClaudeProjectId(workingDirectory: string): string {
  // A Windows absolute path (`C:\Users\me`) is relative to POSIX `resolve`, which would graft it
  // onto the process cwd; Claude Code keeps it verbatim, so its project id is `C--Users-me`.
  if (!isAbsolute(workingDirectory) && win32.isAbsolute(workingDirectory)) {
    return win32.resolve(workingDirectory);
  }
  const resolvedWorkingDirectory = resolve(workingDirectory);
  try {
    return realpathSync(resolvedWorkingDirectory);
  } catch {
    return resolvedWorkingDirectory;
  }
}

export function resolveClaudeProjectId(workingDirectory: string): string {
  const resolvedWorkingDirectory = resolveWorkingDirectoryForClaudeProjectId(workingDirectory);
  const projectId = sanitizeClaudeProjectId(resolvedWorkingDirectory);
  if (projectId.length <= CLAUDE_PROJECT_ID_MAX_LENGTH) {
    return projectId;
  }
  return resolveShortClaudeProjectId(resolvedWorkingDirectory);
}

export function getProjectPath(workingDirectory: string, claudeConfigDirOverride?: string | null) {
  const claudeConfigDirRaw = typeof claudeConfigDirOverride === 'string' ? claudeConfigDirOverride.trim() : '';
  const claudeConfigDir = claudeConfigDirRaw.length > 0
    ? expandHomeDirPath(claudeConfigDirRaw, process.env) || claudeConfigDirRaw
    : resolveConfiguredClaudeConfigDir({ env: process.env });
  return join(claudeConfigDir, 'projects', resolveClaudeProjectId(workingDirectory));
}
