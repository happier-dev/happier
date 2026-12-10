import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { repositoryResolve as resolve } from './repositoryPath.js';
import { readCurrentBackendRuntimeServices, type BackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';

const FICLONE_FALLBACK_ERROR_CODES: ReadonlySet<string> = new Set([
    'EXDEV',
    'ENOTSUP',
    'EOPNOTSUPP',
    'ENOSYS',
    'EINVAL',
    'EPERM',
]);

function isFicloneFallbackError(error: unknown): boolean {
    const code = error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
    return typeof code === 'string' && FICLONE_FALLBACK_ERROR_CODES.has(code);
}

type RepositoryFileSystem = NonNullable<BackendRuntimeServices['repositoryFileSystem']>;
const standaloneFileSystem: RepositoryFileSystem = {
    lstat, realpath, readlink, mkdir, mkdtemp, readdir, rename, rm, rmdir, unlink, readFile, writeFile, stat,
    filePublication: {
        async copyFileExclusive(from, to) {
            const { atime, mtime } = await stat(from);
            const ficloneFlag = constants.COPYFILE_FICLONE ?? 0;
            if (ficloneFlag === 0) {
                await copyFile(from, to, constants.COPYFILE_EXCL);
            } else {
                try {
                    await copyFile(from, to, constants.COPYFILE_EXCL | ficloneFlag);
                } catch (error) {
                    if (!isFicloneFallbackError(error)) throw error;
                    await copyFile(from, to, constants.COPYFILE_EXCL);
                }
            }
            return { atime, mtime };
        },
        setFileTimes: utimes,
        accessExecutable: path => access(path, constants.X_OK),
        async openExclusiveFile(path) {
            const handle = await open(path, 'wx');
            try {
                const { mode } = await handle.stat();
                return {
                    mode,
                    async writeFrom(sourcePath, mode) {
                        if (mode !== undefined) await handle.chmod(mode);
                        await handle.writeFile(await readFile(sourcePath));
                        await handle.sync();
                    },
                    close: () => handle.close(),
                };
            } catch (error) {
                await handle.close();
                await unlink(path);
                throw error;
            }
        },
    },
    openDirectory: path => open(path, 'r'),
    writeExclusiveFile: (path, contents) => writeFile(path, contents, { flag: 'wx', mode: 0o600 }),
};

/** A host-bound backend never substitutes the plugin process's disk for its admitted source. */
export function readRepositoryFileSystem(): RepositoryFileSystem {
    const services = readCurrentBackendRuntimeServices();
    if (!services) return standaloneFileSystem;
    if (!services.repositoryFileSystem) throw Object.assign(new Error('SCM workspace filesystem is unavailable'), {
        code: 'BACKEND_UNAVAILABLE',
    });
    return services.repositoryFileSystem;
}

export async function canonicalizeRepositoryPath(targetPath: string): Promise<string> {
    const resolved = resolve(targetPath);
    try {
        return await readRepositoryFileSystem().realpath(resolved);
    } catch {
        return resolved;
    }
}
