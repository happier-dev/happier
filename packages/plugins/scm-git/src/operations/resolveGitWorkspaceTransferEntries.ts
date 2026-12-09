import { join } from 'node:path';

import type { ScmWorkspaceIntegrationWorkspaceTransferInput } from '../types.js';
import {
    createScmWorkspaceIntegrationWorkspaceTransferEntry,
    type ScmWorkspaceIntegrationWorkspaceTransferEntry,
} from '../workspace/workspaceTransfer.js';
import { runScmCommand } from '../runtime.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';

function normalizeRelativePath(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
}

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
}>): Promise<readonly string[]> {
    const maxStdoutBytes = params.maxStdoutBytes ?? resolveGitLsFilesMaxOutputBytes();
    const result = await runScmCommand({
        bin: 'git',
        cwd: params.cwd,
        args: [...params.args],
        maxOutputBytes: maxStdoutBytes,
        ...(params.stdin !== undefined ? { stdin: params.stdin } : {}),
    });
    if (!result.success && !(params.allowNoMatches && result.exitCode === 1)) {
        throw new Error((result.stderr || `git exited with code ${result.exitCode}`).trim());
    }

    return result.stdout
        .split('\0')
        .map(normalizeRelativePath)
        .filter((entry) => entry.length > 0);
}

async function listGitManagedPaths(sourcePath: string): Promise<readonly string[]> {
    return await runGitNullSeparatedPathList({
        cwd: sourcePath,
        args: ['-C', sourcePath, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'],
    });
}

async function listSelectedIgnoredPaths(sourcePath: string, pathspecs: readonly string[]): Promise<readonly string[]> {
    if (pathspecs.length === 0) {
        return [];
    }

    return await runGitNullSeparatedPathList({
        cwd: sourcePath,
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

async function listSelectedManagedPaths(sourcePath: string, pathspecs: readonly string[]): Promise<readonly string[]> {
    if (pathspecs.length === 0) {
        return [];
    }

    return await runGitNullSeparatedPathList({
        cwd: sourcePath,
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
    return await runGitNullSeparatedPathList({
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
}

const TRANSFER_LSTAT_CONCURRENCY = 32;
const transferPathCollator = new Intl.Collator();

export async function resolveGitWorkspaceTransferSelection(input: ScmWorkspaceIntegrationWorkspaceTransferInput): Promise<Readonly<{
    entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[];
    excludedPaths: readonly string[];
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

    const [
        managedPaths,
        ignoredPaths,
        ignoredCandidatePaths,
        extraIgnoredPaths,
        selectedManagedPaths,
        selectedIgnoredPaths,
    ] = await Promise.all([
        listGitManagedPaths(sourcePath),
        listSelectedIgnoredPaths(sourcePath, ['.']),
        input.workspaceTransfer.includeAllIgnored !== true && exclusionCandidates.length > 0
            ? runGitNullSeparatedPathList({
                cwd: sourcePath,
                args: ['-C', sourcePath, 'check-ignore', '-z', '--stdin'],
                stdin: `${exclusionCandidates.join('\0')}\0`,
                allowNoMatches: true,
            })
            : Promise.resolve([] as string[]),
        listExtraIgnoredPaths(sourcePath, extraIgnorePatterns),
        explicitIncludes !== null ? listSelectedManagedPaths(sourcePath, explicitIncludes) : Promise.resolve([] as string[]),
        explicitIncludes !== null ? listSelectedIgnoredPaths(sourcePath, explicitIncludes) : Promise.resolve([] as string[]),
    ]);

    const relativePaths = new Set(managedPaths);
    const excludedPaths = new Set<string>();
    const ignoredCandidates = new Set(ignoredCandidatePaths);
    for (const relativePath of ignoredCandidates) excludedPaths.add(relativePath);

    if (input.workspaceTransfer.includeAllIgnored === true) {
        for (const relativePath of ignoredPaths) {
            relativePaths.add(relativePath);
        }
    } else {
        for (const relativePath of ignoredPaths) excludedPaths.add(relativePath);
    }

    for (const relativePath of extraIgnoredPaths) {
        relativePaths.delete(relativePath);
        excludedPaths.add(relativePath);
    }

    // Explicit re-includes have final precedence, matching the continuous
    // Git-worktree policy compiled by the Mutagen owner.
    if (explicitIncludes !== null) {
        for (const relativePath of selectedManagedPaths) {
            relativePaths.add(relativePath);
            excludedPaths.delete(relativePath);
        }
        for (const relativePath of selectedIgnoredPaths) {
            relativePaths.add(relativePath);
            excludedPaths.delete(relativePath);
        }
    }

    // Checkout administration is machine-local state, not workspace content.
    // Portable checkout bootstrap belongs to the SCM materialization owner.
    const entries = [...relativePaths]
        .sort(transferPathCollator.compare)
        .map((relativePath) => createScmWorkspaceIntegrationWorkspaceTransferEntry({
            relativePath,
            sourcePath: join(sourcePath, relativePath),
        }));

    const sortedExcluded = [...excludedPaths].sort(transferPathCollator.compare);
    const keepFlags = new Array<boolean>(sortedExcluded.length);
    const { lstat } = readRepositoryFileSystem();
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
                const stats = await lstat(join(sourcePath, relativePath)).catch((error: unknown) => {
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
    return { entries, excludedPaths: excludedFiles };
}

export async function resolveGitWorkspaceTransferEntries(input: ScmWorkspaceIntegrationWorkspaceTransferInput): Promise<readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[]> {
    return (await resolveGitWorkspaceTransferSelection(input)).entries;
}
