import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import type { ScmWorktreeCreateResponse } from '@happier-dev/plugin-sdk/scm';

import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { runScmCommand } from '../runtime.js';

export type WorktreeIncludeCopySummary = NonNullable<Extract<ScmWorktreeCreateResponse, { success: true }>['worktreeInclude']>;
type WorktreeIncludeRefusedEntry = WorktreeIncludeCopySummary['refusedPaths'][number];
type WorktreeIncludeRefusalReason = WorktreeIncludeRefusedEntry['reason'];

const WORKTREE_INCLUDE_FILENAME = '.worktreeinclude';
const WORKTREE_INCLUDE_CONCURRENCY = 16;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/u;
const GLOB_META_RE = /[*?[\]{}]/u;

async function mapBounded<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            if (index >= items.length) return;
            nextIndex = index + 1;
            results[index] = await worker(items[index]!);
        }
    }));
    return results;
}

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
        return {
            copiedPaths: [],
            skippedPaths: [],
            refusedPaths: [{ path: WORKTREE_INCLUDE_FILENAME, reason: 'copy_failed' }],
        };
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

    let rawContent: string;
    try {
        rawContent = Buffer.from(await files.readFile(includeFilePath)).toString('utf8');
    } catch {
        return {
            copiedPaths: [],
            skippedPaths: [],
            refusedPaths: [{ path: WORKTREE_INCLUDE_FILENAME, reason: 'copy_failed' }],
        };
    }
    const rawEntries = rawContent
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#'));

    if (rawEntries.length === 0) {
        return { copiedPaths: [], skippedPaths: [], refusedPaths: [] };
    }

    const [canonicalRepoRoot, canonicalWorktreeRoot] = await Promise.all([
        files.realpath(resolve(input.repoRoot)).catch(() => resolve(input.repoRoot)),
        files.realpath(resolve(input.worktreePath)).catch(() => resolve(input.worktreePath)),
    ]);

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
        const segments = slashNormalized.split('/').filter((segment) => segment !== '' && segment !== '.');
        if (segments.some((segment) => segment === '..')) {
            refusedPaths.push({ path: raw, reason: 'path_traversal' });
            continue;
        }
        // Git lists paths without `.` or empty parts, so both literal and glob entries compare in that form.
        const normalized = segments.join('/');
        if (!normalized) {
            refusedPaths.push({ path: raw, reason: 'invalid_path' });
            continue;
        }
        if (GLOB_META_RE.test(normalized)) {
            globEntries.push({ raw, pattern: normalized, matcher: compileGlobToRegExp(normalized) });
        } else {
            literalEntries.push({ raw, normalized });
        }
    }

    const candidateRelativePaths = new Set<string>();

    // Keep Git's argv independent of the number of includes. The common literal
    // prefix is only a candidate filter; the existing matcher still decides glob matches.
    let commonPrefix = '';
    if (globEntries.length > 0) {
        const [firstPrefix, ...remainingPrefixes] = [
            ...globEntries.map(({ pattern }) => pattern.slice(0, pattern.search(GLOB_META_RE))),
            ...literalEntries.map(({ normalized }) => normalized),
        ];
        commonPrefix = firstPrefix ?? '';
        for (const prefix of remainingPrefixes) {
            let matchingLength = 0;
            for (const character of commonPrefix) {
                if (!prefix.startsWith(character, matchingLength)) break;
                matchingLength += character.length;
            }
            commonPrefix = commonPrefix.slice(0, matchingLength);
            if (!commonPrefix) break;
        }
    }

    // Validate literal entries in bounded parallel while fetching ignored files when globs are present.
    const [literalValidations, ignoredFilesResult] = await Promise.all([
        mapBounded(literalEntries, WORKTREE_INCLUDE_CONCURRENCY, (entry) =>
            validateSourceRelativeFile(canonicalRepoRoot, entry.normalized),
        ),
        globEntries.length > 0
            ? runScmCommand({
                bin: 'git',
                cwd: canonicalRepoRoot,
                args: ['ls-files', '--others', '--ignored', '--exclude-standard', '-z',
                    ...(commonPrefix ? ['--', `:(top)${commonPrefix}*`] : [])],
                timeoutMs: 15_000,
                env: buildScmNonInteractiveEnv(),
            })
            : Promise.resolve(null),
    ]);

    const validLiteralPaths: string[] = [];
    for (let index = 0; index < literalEntries.length; index += 1) {
        const entry = literalEntries[index]!;
        const validation = literalValidations[index]!;
        if (validation.ok) {
            validLiteralPaths.push(validation.relativePath);
        } else if (validation.kind === 'missing') {
            skippedPaths.push(entry.normalized);
        } else {
            refusedPaths.push({ path: entry.raw, reason: validation.reason });
        }
    }

    const ignoredFiles = ignoredFilesResult && ignoredFilesResult.success && !ignoredFilesResult.outputLimitExceeded
        ? ignoredFilesResult.stdout
            .split('\0')
            .map((item) => item.replace(/\\/gu, '/'))
            .filter(Boolean)
        : null;

    if (validLiteralPaths.length > 0) {
        let ignoredSet: Set<string> | null;
        if (ignoredFiles !== null) {
            ignoredSet = new Set(ignoredFiles);
        } else {
            const checkIgnore = await runScmCommand({
                bin: 'git',
                cwd: canonicalRepoRoot,
                args: ['check-ignore', '-z', '--stdin'],
                stdin: `${validLiteralPaths.join('\0')}\0`,
                timeoutMs: 15_000,
                env: buildScmNonInteractiveEnv(),
            });
            // Exit 1 means no paths are ignored; execution failures are copy refusals.
            ignoredSet = (!checkIgnore.success && checkIgnore.exitCode !== 1) || checkIgnore.outputLimitExceeded || checkIgnore.timedOut
                ? null
                : new Set(
                    checkIgnore.stdout
                        .split('\0')
                        .map((item) => item.replace(/\\/gu, '/'))
                        .filter(Boolean),
                );
        }
        for (const relPath of validLiteralPaths) {
            if (ignoredSet === null) {
                refusedPaths.push({ path: relPath, reason: 'copy_failed' });
            } else if (ignoredSet.has(relPath)) {
                candidateRelativePaths.add(relPath);
            } else {
                skippedPaths.push(relPath);
            }
        }
    }

    // Resolve glob patterns strictly against gitignored files inside the repository root.
    if (ignoredFiles !== null) {
        const matchedGlobFiles = ignoredFiles.filter((ignoredFile) =>
            !candidateRelativePaths.has(ignoredFile)
            && globEntries.some((entry) => entry.matcher.test(ignoredFile)),
        );
        const globValidations = await mapBounded(
            matchedGlobFiles,
            WORKTREE_INCLUDE_CONCURRENCY,
            (ignoredFile) => validateSourceRelativeFile(canonicalRepoRoot, ignoredFile),
        );
        for (let index = 0; index < matchedGlobFiles.length; index += 1) {
            const ignoredFile = matchedGlobFiles[index]!;
            const validation = globValidations[index]!;
            if (validation.ok) {
                candidateRelativePaths.add(validation.relativePath);
            } else if (validation.kind === 'refused') {
                refusedPaths.push({ path: ignoredFile, reason: validation.reason });
            }
        }
    } else {
        for (const entry of globEntries) {
            refusedPaths.push({ path: entry.raw, reason: 'copy_failed' });
        }
    }

    const hasExclusiveCopy = Boolean(files.filePublication?.copyFileExclusive);
    const allCandidates = Array.from(candidateRelativePaths);
    let destIgnoredSet = new Set<string>();
    if (allCandidates.length > 0) {
        // Confirm each candidate is also ignored in the destination worktree so local
        // configs/credentials never become stageable untracked files on a different baseRef.
        const destCheckIgnore = await runScmCommand({
            bin: 'git',
            cwd: canonicalWorktreeRoot,
            args: ['check-ignore', '-z', '--stdin'],
            stdin: `${allCandidates.join('\0')}\0`,
            timeoutMs: 15_000,
            env: buildScmNonInteractiveEnv(),
        });
        if ((!destCheckIgnore.success && destCheckIgnore.exitCode !== 1) || destCheckIgnore.outputLimitExceeded || destCheckIgnore.timedOut) {
            return {
                copiedPaths,
                skippedPaths,
                refusedPaths: [...refusedPaths, ...allCandidates.map((path): WorktreeIncludeRefusedEntry => ({ path, reason: 'copy_failed' }))],
            };
        }
        destIgnoredSet = new Set(
            destCheckIgnore.stdout
                .split('\0')
                .map((item) => item.replace(/\\/gu, '/'))
                .filter(Boolean),
        );
    }
    const copyOutcomes = await mapBounded(
        allCandidates,
        WORKTREE_INCLUDE_CONCURRENCY,
        async (relativePath): Promise<
            | { kind: 'copied'; path: string }
            | { kind: 'skipped'; path: string }
            | { kind: 'refused'; path: string; reason: WorktreeIncludeRefusalReason }
        > => {
            const sourcePath = join(canonicalRepoRoot, relativePath);
            const destPath = join(canonicalWorktreeRoot, relativePath);
            if (!isCanonicalAbsolutePathInsideRoot(canonicalWorktreeRoot, destPath)) {
                return { kind: 'refused', path: relativePath, reason: 'outside_repo_root' };
            }
            if (await hasSymlinkInExistingDestinationParents(canonicalWorktreeRoot, relativePath)) {
                return { kind: 'refused', path: relativePath, reason: 'symlink' };
            }
            const ignoredInDestination = destIgnoredSet.has(relativePath);
            // Git also omits tracked paths from check-ignore. An already present
            // file is a skip. The ignore requirement applies to new files.
            if (!ignoredInDestination || !hasExclusiveCopy) {
                try {
                    await files.lstat(destPath);
                    return { kind: 'skipped', path: relativePath };
                } catch (error) {
                    if (!isEnoent(error)) {
                        return { kind: 'refused', path: relativePath, reason: 'invalid_path' };
                    }
                }
            }
            if (!ignoredInDestination) {
                return { kind: 'refused', path: relativePath, reason: 'not_ignored_in_destination' };
            }

            try {
                await files.mkdir(dirname(destPath), { recursive: true });
                const copyOutcome = await copyFileNoOverwrite(sourcePath, destPath);
                return copyOutcome === 'copied'
                    ? { kind: 'copied', path: relativePath }
                    : { kind: 'skipped', path: relativePath };
            } catch {
                return { kind: 'refused', path: relativePath, reason: 'copy_failed' };
            }
        },
    );
    for (const outcome of copyOutcomes) {
        if (outcome.kind === 'copied') {
            copiedPaths.push(outcome.path);
        } else if (outcome.kind === 'skipped') {
            skippedPaths.push(outcome.path);
        } else {
            refusedPaths.push({ path: outcome.path, reason: outcome.reason });
        }
    }

    return {
        copiedPaths,
        skippedPaths,
        refusedPaths,
    };
}
