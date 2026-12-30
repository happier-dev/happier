import path, { dirname, join, posix } from 'node:path';

import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

import type { AttachmentTransferConfig } from './resolveAttachmentTransferTarget';

async function resolveGitDirBestEffort(workingDirectory: string): Promise<string | null> {
    const source = currentWorkspaceSource();
    const dotGitPath = join(workingDirectory, '.git');
    try {
        const dotGitStat = await source.stat(dotGitPath);
        if (dotGitStat.isDirectory()) return dotGitPath;
        if (!dotGitStat.isFile()) return null;

        const { resolveGitAdminPath } = await import('@happier-dev/plugins-scm-git');
        const contents = (await source.readFile(dotGitPath)).toString('utf8').trim();
        const paths = source.commandPaths;
        const gitDirPath = resolveGitAdminPath(paths?.toCommandPath(workingDirectory) ?? workingDirectory, contents, paths ? posix : path);
        if (!gitDirPath) return null;
        const gitDir = paths?.fromCommandPath(gitDirPath) ?? gitDirPath;
        return (await source.stat(gitDir)).isDirectory() ? gitDir : null;
    } catch {
        return null;
    }
}

export async function ensureWorkspaceLocalGitExcludeRule(workingDirectory: string, ruleLine: string): Promise<void> {
    const gitDir = await resolveGitDirBestEffort(workingDirectory);
    if (!gitDir) return;

    const source = currentWorkspaceSource();
    const raw = await source.readFile(join(gitDir, 'commondir')).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
    });
    let commonDir = gitDir;
    if (raw) {
        const { resolveGitCommonDirPath } = await import('@happier-dev/plugins-scm-git');
        const paths = source.commandPaths;
        const commonDirPath = resolveGitCommonDirPath(paths?.toCommandPath(gitDir) ?? gitDir, raw.toString('utf8'), paths ? posix : path);
        commonDir = paths?.fromCommandPath(commonDirPath) ?? commonDirPath;
        if (commonDir !== gitDir && !(await source.stat(commonDir)).isDirectory()) return;
    }

    await ensureFileContainsRule(join(commonDir, 'info', 'exclude'), ruleLine);
}

export function toWorkspaceIgnoreRule(workspaceRelativeDir: string): string {
    const normalized = workspaceRelativeDir.replace(/^[\\/]+/, '').replace(/[\\]+/g, '/');
    return `/${normalized}/`;
}

export async function ensureFileContainsRule(filePath: string, ruleLine: string): Promise<void> {
    let current = '';
    try {
        current = (await currentWorkspaceSource().readFile(filePath)).toString('utf8');
    } catch {
        await currentWorkspaceSource().mkdir(dirname(filePath), { recursive: true });
    }

    const lines = current.split('\n').map((line) => line.trim());
    if (lines.includes(ruleLine)) {
        return;
    }

    const next = current && !current.endsWith('\n') ? `${current}\n${ruleLine}\n` : `${current}${ruleLine}\n`;
    await currentWorkspaceSource().mkdir(dirname(filePath), { recursive: true });
    await currentWorkspaceSource().writeFile(filePath, Buffer.from(next, 'utf8'));
}

export async function ensureAttachmentIgnoreRule(params: Readonly<{
    workingDirectory: string;
    config: AttachmentTransferConfig;
}>): Promise<void> {
    if (
        params.config.uploadLocation !== 'workspace'
        || !params.config.vcsIgnoreWritesEnabled
        || params.config.vcsIgnoreStrategy === 'none'
    ) {
        return;
    }

    const ruleLine = toWorkspaceIgnoreRule(params.config.workspaceRelativeDir);

    if (params.config.vcsIgnoreStrategy === 'git_info_exclude') {
        await ensureWorkspaceLocalGitExcludeRule(params.workingDirectory, ruleLine);
        return;
    }

    if (params.config.vcsIgnoreStrategy === 'gitignore') {
        const gitDir = await resolveGitDirBestEffort(params.workingDirectory);
        if (!gitDir) {
            return;
        }
        await ensureFileContainsRule(join(params.workingDirectory, '.gitignore'), ruleLine);
    }
}
