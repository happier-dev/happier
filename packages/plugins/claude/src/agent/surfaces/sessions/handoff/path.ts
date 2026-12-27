import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RuntimeDescriptorV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { resolveClaudeConfigDir } from '../../../environment.js';
import { CLAUDE_PROJECT_ID_MAX_LENGTH, sanitizeClaudeProjectId } from '../../../projectScope.js';

export function readClaudeRuntimeConfigDir(descriptor: RuntimeDescriptorV1 | undefined): string | null {
    if (descriptor?.agentId !== 'claude') return null;
    const configDir = descriptor.agent.configDir;
    return typeof configDir === 'string' ? configDir.trim() || null : null;
}

function resolveWorkingDirectoryForClaudeProjectId(workingDirectory: string): string {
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
    let hash = 0;
    for (let index = 0; index < resolvedWorkingDirectory.length; index++) {
        hash = ((hash << 5) - hash + resolvedWorkingDirectory.charCodeAt(index)) | 0;
    }
    return `${projectId.slice(0, CLAUDE_PROJECT_ID_MAX_LENGTH)}-${Math.abs(hash).toString(36)}`;
}

export function getClaudeProjectPath(
    workingDirectory: string,
    claudeConfigDirOverride?: string | null,
    env: Readonly<Record<string, string | undefined>> = process.env,
): string {
    const claudeConfigDirTrimmed = claudeConfigDirOverride?.trim();
    const claudeConfigDir = claudeConfigDirTrimmed || resolveClaudeConfigDir(env);
    return join(claudeConfigDir, 'projects', resolveClaudeProjectId(workingDirectory));
}
