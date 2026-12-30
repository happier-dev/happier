import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { ScmWorkspaceIntegrationWorkspaceTransferInput } from '../types.js';
import {
    createScmWorkspaceIntegrationWorkspaceTransferEntry,
    type ScmWorkspaceIntegrationWorkspaceTransferEntry,
} from '../workspace/workspaceTransfer.js';
import { runScmCommand } from '../runtime.js';
import { canonicalizeRepositoryPath, readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { repositoryJoin, repositoryPathApi } from '../repositoryPath.js';
import { parseGitStatusPorcelainV2Z } from '../statusParser.js';

const DEFAULT_GIT_LS_FILES_MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

function resolveGitLsFilesMaxOutputBytes(): number {
    const rawEnv = process.env.HAPPIER_SCM_GIT_LS_FILES_MAX_OUTPUT_BYTES;
    if (!rawEnv) return DEFAULT_GIT_LS_FILES_MAX_OUTPUT_BYTES;
    const parsed = Number(rawEnv);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return DEFAULT_GIT_LS_FILES_MAX_OUTPUT_BYTES;
    }
    return Math.floor(parsed);
}

async function runGitNullSeparatedPathList(params: Readonly<{
    cwd: string;
    args: readonly string[];
    maxStdoutBytes?: number;
    stdin?: string;
    allowNoMatches?: true;
    inspectUnreadableSelection?: boolean;
}>): Promise<Readonly<{ paths: readonly string[]; skippedUnreadableDirectory: boolean }>> {
    const maxStdoutBytes = params.maxStdoutBytes ?? resolveGitLsFilesMaxOutputBytes();
    const result = await runScmCommand({
        bin: 'git',
        cwd: params.cwd,
        args: [...params.args],
        maxOutputBytes: maxStdoutBytes,
        ...(params.inspectUnreadableSelection ? { env: { LC_ALL: 'C' } } : {}),
        ...(params.stdin !== undefined ? { stdin: params.stdin } : {}),
    });
    if (!result.success && !(params.allowNoMatches && result.exitCode === 1)) {
        throw new Error((result.stderr || `git exited with code ${result.exitCode}`).trim());
    }

    return {
        paths: result.stdout.split('\0').filter(entry => entry.length > 0),
        // ls-files can succeed while skipping a directory it could not open.
        skippedUnreadableDirectory: params.inspectUnreadableSelection === true
            && /^warning: could not open directory /mu.test(result.stderr),
    };
}

async function listSelectedIgnoredPaths(
    sourcePath: string, pathspecs: readonly string[], inspectUnreadableSelection: boolean,
) {
    return await runGitNullSeparatedPathList({
        cwd: sourcePath,
        inspectUnreadableSelection,
        args: [
            '-C',
            sourcePath,
            'ls-files',
            '-z',
            '--others',
            '-i',
            '--exclude-standard',
            '--',
            ...pathspecs,
        ],
    });
}

async function listSelectedManagedPaths(sourcePath: string, pathspecs: readonly string[]) {
    return await runGitNullSeparatedPathList({
        cwd: sourcePath,
        inspectUnreadableSelection: true,
        args: [
            '-C',
            sourcePath,
            'ls-files',
            '-z',
            '--cached',
            '--others',
            '--exclude-standard',
            '--',
            ...pathspecs,
        ],
    });
}

const MAX_WORKSPACE_POLICY_PATTERNS = 128;
const MAX_WORKSPACE_POLICY_PATTERN_LENGTH = 1024;

function validatePolicyPatterns(patterns: readonly string[]): void {
    if (patterns.length > MAX_WORKSPACE_POLICY_PATTERNS
        || patterns.some((pattern) => pattern.length < 1
            || pattern.length > MAX_WORKSPACE_POLICY_PATTERN_LENGTH
            || pattern.includes('\0'))) {
        throw Object.assign(new Error('Workspace seed content policy is invalid'), {
            code: 'git_selection_unavailable',
        });
    }
}

async function listExtraIgnoredPaths(sourcePath: string, patterns: readonly string[]): Promise<readonly string[]> {
    if (patterns.length === 0) return [];
    validatePolicyPatterns(patterns);
    const { paths } = await runGitNullSeparatedPathList({
        cwd: sourcePath,
        args: [
            '-C',
            sourcePath,
            'ls-files',
            '-z',
            '--cached',
            '--others',
            '-i',
            ...patterns.map((pattern) => `--exclude=${pattern}`),
            '--',
            '.',
        ],
    });
    return paths;
}

async function assertNoSelectedDirtySubmodule(
    input: ScmWorkspaceIntegrationWorkspaceTransferInput,
    relativePaths: ReadonlySet<string>,
): Promise<void> {
    if (relativePaths.size === 0) return;
    const { cwd, detection } = input.context;
    const status = await runScmCommand({
        bin: 'git',
        cwd,
        args: [
            '--no-optional-locks', '-c', 'diff.ignoreSubmodules=none', '-c', 'status.showUntrackedFiles=normal',
            'status', '--porcelain=v2', '-z', '--no-renames', '--ignore-submodules=none', '--untracked-files=normal',
            '--', '.',
        ],
        maxOutputBytes: resolveGitLsFilesMaxOutputBytes(),
    });
    if (!status.success) {
        throw new Error((status.stderr || `git exited with code ${status.exitCode}`).trim());
    }
    const dirtySubmodules = parseGitStatusPorcelainV2Z(status.stdout).files.filter(entry => entry.dirtySubmodule);
    if (dirtySubmodules.length === 0) return;

    // Porcelain v2 uses repository-root paths. The selected entries are relative to cwd.
    let prefix = '';
    if (detection.rootPath && detection.rootPath !== cwd) {
        const [root, source] = await Promise.all([
            canonicalizeRepositoryPath(detection.rootPath),
            canonicalizeRepositoryPath(cwd),
        ]);
        const scope = repositoryPathApi().relative(root, source);
        if (scope) prefix = scope.split(repositoryPathApi().sep).join('/') + '/';
    }
    for (const entry of dirtySubmodules) {
        if (!entry.path.startsWith(prefix)) continue;
        const path = entry.path.slice(prefix.length);
        if (!relativePaths.has(path)) continue;
        const message = `${path} is a Git submodule with changes that would not be copied. Commit and push them there, or copy it separately.`;
        throw new PluginError({
            code: 'workspace_file_unsupported', message, details: { path }, effectAttempted: false,
        });
    }
}

const TRANSFER_LSTAT_CONCURRENCY = 32;
const transferPathCollator = new Intl.Collator();

export async function resolveGitWorkspaceTransferSelection(input: ScmWorkspaceIntegrationWorkspaceTransferInput): Promise<Readonly<{
    entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[];
    excludedPaths: readonly string[];
    emptyAfterUnreadableSkips?: true;
}>> {
    const sourcePath = input.context.cwd;
    const exclusionCandidates = input.workspaceTransfer.exclusionCandidates ?? [];
    const extraIgnorePatterns = input.workspaceTransfer.extraIgnorePatterns ?? [];
    const explicitIncludes = input.workspaceTransfer.includeIgnoredMode === 'include_selected'
        ? [...input.workspaceTransfer.ignoredIncludeGlobs]
        : null;
    if (explicitIncludes !== null) {
        validatePolicyPatterns(explicitIncludes);
    }

    const includeAllIgnored = input.workspaceTransfer.includeAllIgnored === true;
    const noPaths = { paths: [], skippedUnreadableDirectory: false };
    const [
        managed,
        ignored,
        ignoredCandidatePaths,
        extraIgnoredPaths,
        selectedManaged,
        selectedIgnored,
    ] = await Promise.all([
        runGitNullSeparatedPathList({
            cwd: sourcePath,
            args: ['-C', sourcePath, 'ls-files', '-z', '-t', '--stage', '--cached', '--others', '--exclude-standard', '--', '.'],
            inspectUnreadableSelection: true,
        }),
        listSelectedIgnoredPaths(sourcePath, ['.'], includeAllIgnored),
        !includeAllIgnored && exclusionCandidates.length > 0
            ? runGitNullSeparatedPathList({
                cwd: sourcePath,
                args: ['-C', sourcePath, 'check-ignore', '-z', '--stdin'],
                stdin: `${exclusionCandidates.join('\0')}\0`,
                allowNoMatches: true,
            }).then(({ paths }) => paths)
            : Promise.resolve([] as string[]),
        listExtraIgnoredPaths(sourcePath, extraIgnorePatterns),
        explicitIncludes?.length ? listSelectedManagedPaths(sourcePath, explicitIncludes) : Promise.resolve(noPaths),
        explicitIncludes?.length ? listSelectedIgnoredPaths(sourcePath, explicitIncludes, true) : Promise.resolve(noPaths),
    ]);

    const relativePaths = new Set<string>();
    const gitlinks = new Set<string>();
    for (const record of managed.paths) {
        if (record.startsWith('? ')) {
            relativePaths.add(record.slice(2));
            continue;
        }
        // Tagged index records start with the mode and end with a tab and the exact path.
        const tab = record.indexOf('\t');
        if (tab === -1) continue;
        const path = record.slice(tab + 1);
        relativePaths.add(path);
        if (record.startsWith('160000 ', 2)) gitlinks.add(path);
    }
    const excludedPaths = new Set<string>();
    const ignoredCandidates = new Set(ignoredCandidatePaths);
    for (const relativePath of ignoredCandidates) excludedPaths.add(relativePath);

    if (includeAllIgnored) {
        for (const relativePath of ignored.paths) {
            relativePaths.add(relativePath);
        }
    } else {
        for (const relativePath of ignored.paths) excludedPaths.add(relativePath);
    }

    for (const relativePath of extraIgnoredPaths) {
        relativePaths.delete(relativePath);
        excludedPaths.add(relativePath);
    }

    // Explicit re-includes have final precedence, matching the continuous
    // Git-worktree policy compiled by the Mutagen owner.
    if (explicitIncludes !== null) {
        for (const relativePath of selectedManaged.paths) {
            relativePaths.add(relativePath);
            excludedPaths.delete(relativePath);
        }
        for (const relativePath of selectedIgnored.paths) {
            relativePaths.add(relativePath);
            excludedPaths.delete(relativePath);
        }
    }

    // An ignored embedded repository is listed as a directory placeholder, not as its files.
    // Preserve its omission from portable copies even when ignored files are explicitly included.
    if (input.artifactDirectory) {
        for (const relativePath of ignored.paths) {
            if (relativePath.endsWith('/')) relativePaths.delete(relativePath);
        }
    }

    const selectedGitlinks = new Set([...gitlinks].filter(path => relativePaths.has(path)));
    await assertNoSelectedDirtySubmodule(input, selectedGitlinks);
    // A gitlink's contents belong to its own checkout. Portable Git metadata retains
    // the parent's recorded commit. A file replacing the checkout is ordinary content.
    const { lstat } = readRepositoryFileSystem();
    for (const path of selectedGitlinks) {
        const stats = await lstat(repositoryJoin(sourcePath, path)).catch((error: unknown) => {
            if (typeof error === 'object' && error !== null && 'code' in error
                && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
            throw error;
        });
        if (stats?.isDirectory()) relativePaths.delete(path);
    }

    // Checkout administration is machine-local state, not workspace content.
    // Portable checkout bootstrap belongs to the SCM materialization owner.
    const entries = [...relativePaths]
        .sort(transferPathCollator.compare)
        .map((relativePath) => createScmWorkspaceIntegrationWorkspaceTransferEntry({
            relativePath,
            sourcePath: repositoryJoin(sourcePath, relativePath),
        }));

    const sortedExcluded = [...excludedPaths].sort(transferPathCollator.compare);
    const keepFlags = new Array<boolean>(sortedExcluded.length);
    let nextIndex = 0;
    let firstError: unknown = null;
    const workerCount = Math.min(TRANSFER_LSTAT_CONCURRENCY, sortedExcluded.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            if (firstError !== null) return;
            const index = nextIndex;
            if (index >= sortedExcluded.length) return;
            nextIndex = index + 1;
            const relativePath = sortedExcluded[index]!;
            try {
                const stats = await lstat(repositoryJoin(sourcePath, relativePath)).catch((error: unknown) => {
                    if (typeof error === 'object' && error !== null && 'code' in error
                        && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
                    throw error;
                });
                keepFlags[index] = Boolean((stats && !stats.isDirectory()) || (!stats && ignoredCandidates.has(relativePath)));
            } catch (error) {
                if (firstError === null) firstError = error;
                return;
            }
        }
    }));
    if (firstError !== null) throw firstError;

    const excludedFiles: string[] = [];
    for (let index = 0; index < sortedExcluded.length; index += 1) {
        if (keepFlags[index]) excludedFiles.push(sortedExcluded[index]!);
    }
    let emptyAfterUnreadableSkips = false;
    if (entries.length === 0) {
        emptyAfterUnreadableSkips = selectedManaged.skippedUnreadableDirectory || selectedIgnored.skippedUnreadableDirectory;
        if (!emptyAfterUnreadableSkips && (managed.skippedUnreadableDirectory || ignored.skippedUnreadableDirectory)) {
            // Let Git distinguish a skipped directory from one intentionally excluded by the extra policy.
            emptyAfterUnreadableSkips = extraIgnorePatterns.length === 0 || (await runGitNullSeparatedPathList({
                cwd: sourcePath,
                args: ['-C', sourcePath, 'ls-files', '-z', '--others',
                    ...(includeAllIgnored ? [] : ['--exclude-standard']),
                    ...extraIgnorePatterns.map(pattern => `--exclude=${pattern}`),
                    '--', '.'],
                inspectUnreadableSelection: true,
            })).skippedUnreadableDirectory;
        }
    }
    return { entries, excludedPaths: excludedFiles, ...(emptyAfterUnreadableSkips ? { emptyAfterUnreadableSkips: true } : {}) };
}

export async function resolveGitWorkspaceTransferEntries(input: ScmWorkspaceIntegrationWorkspaceTransferInput): Promise<readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[]> {
    return (await resolveGitWorkspaceTransferSelection(input)).entries;
}
