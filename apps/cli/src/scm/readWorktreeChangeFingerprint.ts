import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

import { runScmCommand } from './runtime';
import { hashWorkspaceFile } from './workspace/workspaceExportPackaging/hashWorkspaceFile';

/**
 * An unavailable fingerprint always means "changed" to callers: review again,
 * never skip or refuse work because SCM could not supply a fingerprint.
 */
export type WorktreeChangeFingerprintResult =
    | Readonly<{ kind: 'available'; fingerprint: string }>
    | Readonly<{ kind: 'unavailable' }>;

export async function readWorktreeChangeFingerprint(cwd: string): Promise<WorktreeChangeFingerprintResult> {
    try {
        // Relative to the request's cwd: a placed Session's Git reports the target's own absolute paths,
        // which this Machine's path space (the workspace source's addressing) does not contain.
        const root = await runScmCommand({ bin: 'git', cwd, args: ['rev-parse', '--show-cdup'] });
        if (!root.success) return { kind: 'unavailable' };
        // Remove Git's line terminator only: spaces/newlines can belong to the directory name.
        const repoRoot = resolve(cwd, root.stdout.replace(/\n$/, ''));

        const [status, modified, untracked] = await Promise.all([
            runScmCommand({
                bin: 'git', cwd: repoRoot,
                args: ['status', '--porcelain=v2', '-z', '--branch',
                    '--untracked-files=all', '--no-renames', '--ignore-submodules=none'],
            }),
            runScmCommand({
                bin: 'git', cwd: repoRoot,
                args: ['diff', '--name-only', '-z', '--no-ext-diff',
                    '--no-textconv', '--ignore-submodules=none'],
            }),
            runScmCommand({
                bin: 'git', cwd: repoRoot,
                args: ['ls-files', '-z', '--others', '--exclude-standard'],
            }),
        ]);
        if (!status.success || !modified.success || !untracked.success) return { kind: 'unavailable' };

        // The SCM snapshot's porcelain-v2 basis includes staged blob identities and modes.
        // Status alone misses successive pending edits. Git supplies the pending/untracked
        // names separately so we need neither another status parser nor a full workspace scan.
        // Unlike ls-files --modified, diff also exposes dirty submodule contents.
        const hash = createHash('sha256').update(JSON.stringify(status.stdout));
        const paths = [...new Set([...modified.stdout.split('\0'), ...untracked.stdout.split('\0')]
            .filter(Boolean))].sort();
        const entries = await mapWithConcurrency(paths, 16, async relativePath => {
            const filePath = join(repoRoot, relativePath);
            // Git ran where the workspace lives (the admitted source); its entries are read there too.
            const info = await currentWorkspaceSource().lstat(filePath).catch((error: unknown) => {
                if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
                throw error;
            });
            if (info === null) {
                return [relativePath, 'absent'];
            } else if (info.isSymbolicLink()) {
                return [relativePath, 'symlink', await currentWorkspaceSource().readlink(filePath)];
            } else if (info.isFile()) {
                return [relativePath, 'file', info.mode & 0o111, await hashWorkspaceFile({ filePath })];
            } else {
                // Git can list a nested repository/submodule as a directory. Its status
                // does not describe every nested edit, so never claim an unchanged tree.
                return null;
            }
        });
        for (const entry of entries) {
            if (entry === null) return { kind: 'unavailable' };
            hash.update(JSON.stringify(entry));
        }
        return { kind: 'available', fingerprint: `sha256:${hash.digest('hex')}` };
    } catch {
        // Missing/unreadable content or SCM failure must not suppress a fresh review.
        return { kind: 'unavailable' };
    }
}
