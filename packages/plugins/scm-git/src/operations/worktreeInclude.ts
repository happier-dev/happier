import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';

import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { runScmCommand } from '../runtime.js';

export type WorktreeIncludeRefusalReason =
    | 'path_traversal'
    | 'outside_repo_root'
    | 'symlink'
    | 'invalid_path'
    | 'not_regular_file';

export type WorktreeIncludeRefusedEntry = Readonly<{
    path: string;
    reason: WorktreeIncludeRefusalReason;
}>;

export type WorktreeIncludeCopySummary = Readonly<{
    copiedPaths: readonly string[];
    skippedPaths: readonly string[];
    refusedPaths: readonly WorktreeIncludeRefusedEntry[];
}>;

const WORKTREE_INCLUDE_FILENAME = '.worktreeinclude';
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/u;
const GLOB_META_RE = /[*?[\]{}]/u;

function isEnoent(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

function isEexist(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST');
}

function isRegularFileStat(info: Readonly<{ isFile?: () => boolean; isDirectory: () => boolean; isSymbolicLink: () => boolean }>): boolean {
    return typeof info.isFile === 'function'
        ? info.isFile()
        : (!info.isDirectory() && !info.isSymbolicLink());
}

function compileGlobToRegExp(pattern: string): RegExp {
    let source = '^';
    let index = 0;
    while (index < pattern.length) {
        const ch = pattern[index]!;
        if (ch === '*') {
            if (pattern[index + 1] === '*') {
                if (pattern[index + 2] === '/') {
                    source += '(?:.*/)?';
                    index += 3;
                } else {
                    source += '.*';
                    index += 2;
                }
            } else {
                source += '[^/]*';
                index += 1;
            }
        } else if (ch === '?') {
            source += '[^/]';
            index += 1;
        } else if ('\\.^$+()|[]{}'.includes(ch)) {
            source += `\\${ch}`;
            index += 1;
        } else {
            source += ch;
            index += 1;
        }
    }
    source += '$';
    return new RegExp(source, 'u');
}

type ValidatedSourceFile =
    | { ok: true; relativePath: string }
    | { ok: false; kind: 'missing' }
    | { ok: false; kind: 'refused'; reason: WorktreeIncludeRefusalReason };

async function validateSourceRelativeFile(
    canonicalRepoRoot: string,
    relativePath: string,
): Promise<ValidatedSourceFile> {
    const files = readRepositoryFileSystem();
    const segments = relativePath.split('/').filter(Boolean);
    if (segments.length === 0) {
        return { ok: false, kind: 'refused', reason: 'invalid_path' };
    }

    let current = canonicalRepoRoot;
    for (let index = 0; index < segments.length; index += 1) {
        current = join(current, segments[index]!);
        let statInfo;
        try {
            statInfo = await files.lstat(current);
        } catch (error) {
            if (isEnoent(error)) return { ok: false, kind: 'missing' };
            return { ok: false, kind: 'refused', reason: 'invalid_path' };
        }
        if (statInfo.isSymbolicLink()) {
            return { ok: false, kind: 'refused', reason: 'symlink' };
        }
        if (index === segments.length - 1 && !isRegularFileStat(statInfo)) {
            return { ok: false, kind: 'refused', reason: 'not_regular_file' };
        }
    }

    let canonicalSource: string;
    try {
        canonicalSource = await files.realpath(current);
    } catch {
        return { ok: false, kind: 'refused', reason: 'invalid_path' };
    }
    if (!isCanonicalAbsolutePathInsideRoot(canonicalRepoRoot, canonicalSource)) {
        return { ok: false, kind: 'refused', reason: 'outside_repo_root' };
    }
    return { ok: true, relativePath };
}

async function hasSymlinkInExistingDestinationParents(
    canonicalWorktreeRoot: string,
    relativePath: string,
): Promise<boolean> {
    const files = readRepositoryFileSystem();
    const segments = relativePath.split('/').filter(Boolean);
    let current = canonicalWorktreeRoot;
    for (let index = 0; index < segments.length - 1; index += 1) {
        current = join(current, segments[index]!);
        try {
            const info = await files.lstat(current);
            if (info.isSymbolicLink()) return true;
        } catch (error) {
            if (isEnoent(error)) return false;
            return true;
        }
    }
    return false;
}

async function copyFileNoOverwrite(sourcePath: string, destPath: string): Promise<'copied' | 'exists'> {
    const files = readRepositoryFileSystem();
    try {
        if (files.filePublication?.copyFileExclusive) {
            await files.filePublication.copyFileExclusive(sourcePath, destPath);
        } else {
            const content = await files.readFile(sourcePath);
            await files.writeFile(destPath, content);
        }
        return 'copied';
    } catch (error) {
        if (isEexist(error)) return 'exists';
        throw error;
    }
}

/**
 * Safely copies gitignored local files listed in `<repoRoot>/.worktreeinclude`
 * into a newly created worktree.
 *
 * Returns `undefined` with zero git calls when `.worktreeinclude` is absent.
 */
export async function copyWorktreeIncludeFiles(input: Readonly<{
    repoRoot: string;
    worktreePath: string;
}>): Promise<WorktreeIncludeCopySummary | undefined> {
    const files = readRepositoryFileSystem();
    const includeFilePath = join(input.repoRoot, WORKTREE_INCLUDE_FILENAME);

    let includeStat;
    try {
        includeStat = await files.lstat(includeFilePath);
    } catch (error) {
        if (isEnoent(error)) return undefined;
        throw error;
    }

    if (includeStat.isSymbolicLink()) {
        return {
            copiedPaths: [],
            skippedPaths: [],
            refusedPaths: [{ path: WORKTREE_INCLUDE_FILENAME, reason: 'symlink' }],
        };
    }
    if (!isRegularFileStat(includeStat)) {
        return {
            copiedPaths: [],
            skippedPaths: [],
            refusedPaths: [{ path: WORKTREE_INCLUDE_FILENAME, reason: 'not_regular_file' }],
        };
    }

    const rawContent = Buffer.from(await files.readFile(includeFilePath)).toString('utf8');
    const rawEntries = rawContent
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#'));

    if (rawEntries.length === 0) {
        return { copiedPaths: [], skippedPaths: [], refusedPaths: [] };
    }

    const canonicalRepoRoot = await files.realpath(resolve(input.repoRoot)).catch(() => resolve(input.repoRoot));
    const canonicalWorktreeRoot = await files.realpath(resolve(input.worktreePath)).catch(() => resolve(input.worktreePath));

    const copiedPaths: string[] = [];
    const skippedPaths: string[] = [];
    const refusedPaths: WorktreeIncludeRefusedEntry[] = [];
    const literalEntries: { raw: string; normalized: string }[] = [];
    const globEntries: { raw: string; pattern: string; matcher: RegExp }[] = [];

    for (const raw of rawEntries) {
        if (raw.includes('\0')) {
            refusedPaths.push({ path: raw, reason: 'invalid_path' });
            continue;
        }
        const slashNormalized = raw.replace(/\\/gu, '/');
        if (slashNormalized.startsWith('/') || isAbsolute(raw) || WINDOWS_DRIVE_RE.test(slashNormalized)) {
            refusedPaths.push({ path: raw, reason: 'outside_repo_root' });
            continue;
        }
        const trimmedLeading = slashNormalized.replace(/^\.\/+/u, '').replace(/\/+$/u, '');
        const segments = trimmedLeading.split('/');
        if (segments.some((segment) => segment === '..')) {
            refusedPaths.push({ path: raw, reason: 'path_traversal' });
            continue;
        }
        if (!trimmedLeading || trimmedLeading === '.') {
            refusedPaths.push({ path: raw, reason: 'invalid_path' });
            continue;
        }
        if (GLOB_META_RE.test(trimmedLeading)) {
            globEntries.push({ raw, pattern: trimmedLeading, matcher: compileGlobToRegExp(trimmedLeading) });
        } else {
            literalEntries.push({ raw, normalized: trimmedLeading });
        }
    }

    const candidateRelativePaths = new Set<string>();

    // Validate literal entries first so symlinks and traversal are refused explicitly.
    const validLiteralPaths: string[] = [];
    for (const entry of literalEntries) {
        const validation = await validateSourceRelativeFile(canonicalRepoRoot, entry.normalized);
        if (validation.ok) {
            validLiteralPaths.push(validation.relativePath);
        } else if (validation.kind === 'missing') {
            skippedPaths.push(entry.normalized);
        } else {
            refusedPaths.push({ path: entry.raw, reason: validation.reason });
        }
    }

    if (validLiteralPaths.length > 0) {
        const checkIgnore = await runScmCommand({
            bin: 'git',
            cwd: canonicalRepoRoot,
            args: ['check-ignore', '-z', '--stdin'],
            stdin: `${validLiteralPaths.join('\0')}\0`,
            timeoutMs: 15_000,
            env: buildScmNonInteractiveEnv(),
        });
        const ignoredSet = new Set(
            checkIgnore.stdout
                .split('\0')
                .map((item) => item.replace(/\\/gu, '/'))
                .filter(Boolean),
        );
        for (const relPath of validLiteralPaths) {
            if (ignoredSet.has(relPath)) {
                candidateRelativePaths.add(relPath);
            } else {
                skippedPaths.push(relPath);
            }
        }
    }

    // Resolve glob patterns strictly against gitignored files inside the repository root.
    if (globEntries.length > 0) {
        const ignoredFilesResult = await runScmCommand({
            bin: 'git',
            cwd: canonicalRepoRoot,
            args: ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
            timeoutMs: 15_000,
            env: buildScmNonInteractiveEnv(),
        });
        if (ignoredFilesResult.success && !ignoredFilesResult.outputLimitExceeded) {
            const ignoredFiles = ignoredFilesResult.stdout
                .split('\0')
                .map((item) => item.replace(/\\/gu, '/'))
                .filter(Boolean);
            for (const ignoredFile of ignoredFiles) {
                if (candidateRelativePaths.has(ignoredFile)) continue;
                if (!globEntries.some((entry) => entry.matcher.test(ignoredFile))) continue;
                const validation = await validateSourceRelativeFile(canonicalRepoRoot, ignoredFile);
                if (validation.ok) {
                    candidateRelativePaths.add(validation.relativePath);
                } else if (validation.kind === 'refused') {
                    refusedPaths.push({ path: ignoredFile, reason: validation.reason });
                }
            }
        }
    }

    for (const relativePath of candidateRelativePaths) {
        const sourcePath = join(canonicalRepoRoot, relativePath);
        const destPath = join(canonicalWorktreeRoot, relativePath);
        if (!isCanonicalAbsolutePathInsideRoot(canonicalWorktreeRoot, destPath)) {
            refusedPaths.push({ path: relativePath, reason: 'outside_repo_root' });
            continue;
        }
        if (await hasSymlinkInExistingDestinationParents(canonicalWorktreeRoot, relativePath)) {
            refusedPaths.push({ path: relativePath, reason: 'symlink' });
            continue;
        }
        try {
            await files.lstat(destPath);
            skippedPaths.push(relativePath);
            continue;
        } catch (error) {
            if (!isEnoent(error)) {
                refusedPaths.push({ path: relativePath, reason: 'invalid_path' });
                continue;
            }
        }

        await files.mkdir(dirname(destPath), { recursive: true });
        const copyOutcome = await copyFileNoOverwrite(sourcePath, destPath);
        if (copyOutcome === 'copied') {
            copiedPaths.push(relativePath);
        } else {
            skippedPaths.push(relativePath);
        }
    }

    return {
        copiedPaths,
        skippedPaths,
        refusedPaths,
    };
}
