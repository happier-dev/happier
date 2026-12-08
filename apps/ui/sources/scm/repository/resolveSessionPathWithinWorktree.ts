import { normalizeLiteralFileSystemPath } from '@happier-dev/protocol';

function normalizePath(value: string): string {
    return normalizeLiteralFileSystemPath(value)
        .replace(/^([A-Z]):/, (_match, driveLetter: string) => `${driveLetter.toLowerCase()}:`);
}

function isWindowsPath(value: string): boolean {
    return /^[a-z]:($|\/)/i.test(value) || value.startsWith('//');
}

function normalizePathForComparison(value: string): string {
    return isWindowsPath(value) ? value.toLowerCase() : value;
}

function isPathAtOrWithinRoot(path: string, rootPath: string): boolean {
    const comparablePath = normalizePathForComparison(path);
    const comparableRootPath = normalizePathForComparison(rootPath);

    if (comparablePath === comparableRootPath) {
        return true;
    }

    const prefix = comparableRootPath.endsWith('/') ? comparableRootPath : `${comparableRootPath}/`;
    return comparablePath.startsWith(prefix);
}

export function resolveSessionPathWithinWorktree(params: Readonly<{
    selectedPath: string;
    worktreePath: string;
    sourceRootPath: string;
}>): string {
    const normalizedSelectedPath = normalizePath(params.selectedPath);
    const normalizedWorktreePath = normalizePath(params.worktreePath);
    const normalizedSourceRootPath = normalizePath(params.sourceRootPath);

    if (!isPathAtOrWithinRoot(normalizedSelectedPath, normalizedSourceRootPath)) {
        return params.worktreePath;
    }

    const relativePath = normalizedSelectedPath.slice(normalizedSourceRootPath.length).replace(/^\/+/, '');
    if (!relativePath) {
        return params.worktreePath;
    }

    const worktreePrefix = normalizedWorktreePath.endsWith('/') ? normalizedWorktreePath : `${normalizedWorktreePath}/`;
    return `${worktreePrefix}${relativePath}`;
}
