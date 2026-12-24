import { readdir, realpath, stat } from 'node:fs/promises';
import { sep } from 'node:path';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { WorkspaceManifestRelativePathSchema } from '@happier-dev/protocol/workspaces/manifestSchema';

import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { authorizeFilesystemPath, authorizeFilesystemPathWithinRoot } from './accessPolicy/filesystemPathAuthorization';
import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { commitGuardedFileReplace, type GuardedFileReplaceInput, type GuardedFileReplaceResult } from './commitGuardedFileReplace';
import { readFileRange } from './readFileRange';

export type WorktreeCheckout = Omit<NonNullable<Awaited<ReturnType<NonNullable<NonNullable<PluginServices['worktreeEnvironment']>['admitCheckout']>>>>, 'openReadTransfer'>;
export type WorktreeCheckoutReplaceInput = Parameters<NonNullable<WorktreeCheckout['replaceFile']>>[0];
type WorktreeCheckoutFile = Omit<WorktreeCheckoutReplaceInput, 'bytes'> & Readonly<{
    source: Extract<GuardedFileReplaceInput['source'], { kind: 'staged' | 'bytes' }>;
}>;

function missing(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Execute where the filesystem effect owner placed this request, under that process's OS identity. */
export async function openLocalWorktreeCheckout(input: Readonly<{
    rootPath: string; accessPolicy: FilesystemAccessPolicy; signal?: AbortSignal;
}>): Promise<(Required<WorktreeCheckout> & Readonly<{
    replace(input: WorktreeCheckoutFile): Promise<GuardedFileReplaceResult | Readonly<{ success: false; errorCode: 'access_denied'; error: string }>>;
}>) | undefined> {
    const denied = () => new PluginError({ code: 'access_denied', message: 'Path is outside the admitted checkout' });
    input.signal?.throwIfAborted();
    const authorized = runWithWorkspaceSource(localWorkspaceSource, () => authorizeFilesystemPath({
        targetPath: input.rootPath, defaultDirectory: input.rootPath, accessPolicy: input.accessPolicy }));
    if (!authorized.valid) throw denied();
    const root = await (async () => {
        const path = await realpath(authorized.resolvedPath);
        return (await stat(path)).isDirectory() ? path : undefined;
    })().catch((error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
    });
    if (root === undefined) return undefined;
    const resolvePath = (path: string, directory = false) => {
        if (!((directory && path === '.') || (WorkspaceManifestRelativePathSchema.safeParse(path).success && !/[\0:]/u.test(path)))) {
            throw denied();
        }
        const result = runWithWorkspaceSource(localWorkspaceSource, () => authorizeFilesystemPathWithinRoot({ rootPath: root,
            targetPath: path.replace(/[\\/]/gu, sep), defaultDirectory: root, accessPolicy: input.accessPolicy }));
        if (!result.valid) throw denied();
        return result.resolvedPath;
    };
    const replace = async ({ path, expectedHash, expectedOperandHashes, source }: WorktreeCheckoutFile) => {
        input.signal?.throwIfAborted();
        try {
            const destPath = resolvePath(path);
            const operandHashes = expectedOperandHashes && Object.fromEntries(Object.entries(expectedOperandHashes)
                .map(([operand, hash]) => [resolvePath(operand), hash]));
            let refusal: unknown;
            const result = await commitGuardedFileReplace({ destPath, expectation: expectedHash, source, projectFile: true,
                expectedOperandHashes: operandHashes, prepareCommit: async () => {
                    input.signal?.throwIfAborted();
                    try {
                        resolvePath(path);
                        for (const operand of Object.keys(expectedOperandHashes ?? {})) resolvePath(operand);
                    } catch (error) { refusal = error; throw error; }
                } });
            if (!result.success) input.signal?.throwIfAborted();
            if (refusal) throw refusal;
            return result;
        } catch (error) {
            if (error instanceof PluginError && error.code === 'access_denied') {
                return { success: false as const, error: error.message, errorCode: 'access_denied' as const };
            }
            throw error;
        }
    };
    return Object.freeze({
        replace,
        replaceFile: ({ bytes, ...request }: WorktreeCheckoutReplaceInput) => replace({ ...request, source: { kind: 'bytes', bytes } }),
        async readFiles(paths: readonly string[]) {
            input.signal?.throwIfAborted();
            const files = await Promise.all(paths.map(async path => {
                try { return await localWorkspaceSource.readFile(resolvePath(path)); }
                catch (error) {
                    const code = (error as NodeJS.ErrnoException | undefined)?.code;
                    if (missing(error) || code === 'EISDIR' || code === 'workspace_file_not_regular') return undefined;
                    throw error;
                }
            }));
            input.signal?.throwIfAborted();
            return files;
        },
        async readFileRange({ path, offset, length }: Parameters<NonNullable<WorktreeCheckout['readFileRange']>>[0]) {
            input.signal?.throwIfAborted();
            let file;
            try { file = await localWorkspaceSource.open(resolvePath(path)); }
            catch (error) {
                if (missing(error) || (error as NodeJS.ErrnoException).code === 'workspace_file_not_regular') return undefined;
                throw error;
            }
            try {
                const stats = await file.stat();
                if (!stats.isFile()) return undefined;
                const sizeBytes = stats.size;
                const bytes = await readFileRange(file, offset, Math.min(length, Math.max(0, sizeBytes - offset)),
                    () => input.signal?.throwIfAborted());
                input.signal?.throwIfAborted();
                return { bytes, sizeBytes };
            } finally {
                await file.close();
            }
        },
        async listDirectory(path: string) {
            input.signal?.throwIfAborted();
            try {
                const entries = await readdir(resolvePath(path, true), { withFileTypes: true });
                input.signal?.throwIfAborted();
                return entries.flatMap<Readonly<{ name: string; kind: 'file' | 'directory' }>>(entry =>
                    entry.isFile() ? [{ name: entry.name, kind: 'file' }]
                        : entry.isDirectory() ? [{ name: entry.name, kind: 'directory' }] : []);
            } catch (error) {
                if (missing(error)) return undefined;
                throw error;
            }
        },
    });
}
