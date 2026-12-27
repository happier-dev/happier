import { readUntrackedFileStats } from '@happier-dev/plugin-sdk/scm/backend';
import { readRepositoryFileSystem } from './repositoryFileSystem.js';
import { join } from 'node:path';

import type {
  ScmWorkingEntry,
  ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import type { BackendRuntimeDetection as ScmRepoDetection } from '@happier-dev/plugin-sdk/scm/backend';

import { createSaplingCapabilities } from './capabilities.js';
import { runSaplingCommand as runScmCommand, type SaplingExecResult } from './runtime.js';
import { parseGitPatchDiffStats } from './parsing/diffStats.js';
import { parseSaplingPaths } from './parsing/remotePathsParser.js';
import { parseSaplingStatusLine, toRepositoryPath } from './parsing/statusParser.js';


function detectionUnavailable(detail: string): Error {
    return Object.assign(
        new Error(`Unable to determine whether this path is a Sapling repository: ${detail}`),
        { errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE },
    );
}

function commandProducedNoAnswer(result: SaplingExecResult): boolean {
    return result.timedOut === true || result.outputLimitExceeded === true || result.exitCode < 0;
}

export async function detectSaplingRepo(input: { cwd: string }): Promise<ScmRepoDetection> {
    const root = await runScmCommand({
        cwd: input.cwd,
        args: ['root'],
        // Discovery reads plain stdout. A terminal-only executable named sl must not animate.
        env: { TERM: '' },
        timeoutMs: 5000,
    });
    if (root.workingDirectoryMissing === true) {
        throw Object.assign(new Error('The workspace folder no longer exists on this machine'), {
            errorCode: SCM_OPERATION_ERROR_CODES.ROOT_NOT_FOUND,
        });
    }
    if (root.executableMissing === true) {
        throw Object.assign(new Error(root.stderr || 'Sapling is not installed'), {
            errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_NOT_INSTALLED,
        });
    }
    if (!root.success) {
        if (commandProducedNoAnswer(root)) {
            throw detectionUnavailable(root.stderr.trim() || 'the repository probe did not complete');
        }

        const diagnostic = root.stderr.trim();
        if (diagnostic === 'Error opening terminal: unknown.') {
            throw Object.assign(new Error('The sl executable requires a terminal and cannot run Sapling discovery'), {
                errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_NOT_INSTALLED,
            });
        }
        // This absence diagnostic is pinned by Sapling's eden/scm/tests/test-root.t.
        // Every other refusal remains undetermined, even when `sl --version` succeeds.
        if (!/^abort: '[^\r\n]+' is not inside a repository, but this command requires a repository!(?:\r?\n|$)/.test(diagnostic)) {
            throw detectionUnavailable(diagnostic || 'the repository probe was refused');
        }
        return {
            isRepo: false,
            rootPath: null,
            mode: null,
        };
    }

    const rawRootPath = root.stdout.trim();
    const files = readRepositoryFileSystem();
    const rootPath = files.commandPaths?.fromCommandPath(rawRootPath) ?? rawRootPath;
    let hasSlDir = false;
    try {
        await files.stat(join(rootPath, '.sl'));
        hasSlDir = true;
    } catch {
        hasSlDir = false;
    }
    const mode = hasSlDir ? '.sl' : '.git';
    return {
        isRepo: true,
        rootPath,
        mode,
    };
}

const SAPLING_PATH_COLLATOR = new Intl.Collator();

export async function getSaplingHead(cwd: string): Promise<string | null> {
    const current = await runScmCommand({
        cwd,
        args: ['whereami'],
        timeoutMs: 5000,
    });
    if (!current?.success) return null;
    const value = current.stdout.trim();
    if (!value || /^0+$/.test(value)) return null;
    return value;
}

function parseSaplingResolveList(rawOutput: string): Set<string> {
    const unresolved = new Set<string>();
    for (const rawLine of rawOutput.split(/\r?\n/g)) {
        const line = rawLine.trimEnd();
        if (!line.startsWith('U ')) continue;
        const path = toRepositoryPath(line.slice(2));
        if (!path) continue;
        unresolved.add(path);
    }
    return unresolved;
}

function buildSnapshotEntries(
    statusEntries: ReturnType<typeof parseSaplingStatusLine>[],
    unresolvedPaths: Set<string>
): ScmWorkingEntry[] {
    const entriesByPath = new Map<string, ScmWorkingEntry>();
    for (const statusEntry of statusEntries) {
        if (!statusEntry) continue;
        const isConflicted = unresolvedPaths.has(statusEntry.path);
        entriesByPath.set(statusEntry.path, {
            path: statusEntry.path,
            previousPath: null,
            kind: isConflicted ? 'conflicted' : statusEntry.kind,
            includeStatus: ' ',
            pendingStatus: isConflicted ? 'U' : statusEntry.pendingStatus,
            hasIncludedDelta: false,
            hasPendingDelta: true,
            stats: {
                includedAdded: 0,
                includedRemoved: 0,
                pendingAdded: 0,
                pendingRemoved: 0,
                isBinary: false,
            },
        });
    }

    for (const path of unresolvedPaths) {
        if (entriesByPath.has(path)) continue;
        entriesByPath.set(path, {
            path,
            previousPath: null,
            kind: 'conflicted',
            includeStatus: ' ',
            pendingStatus: 'U',
            hasIncludedDelta: false,
            hasPendingDelta: true,
            stats: {
                includedAdded: 0,
                includedRemoved: 0,
                pendingAdded: 0,
                pendingRemoved: 0,
                isBinary: false,
            },
        });
    }

    return Array.from(entriesByPath.values()).sort((a, b) => SAPLING_PATH_COLLATOR.compare(a.path, b.path));
}

export async function getSaplingSnapshot(input: {
    cwd: string;
    projectKey: string;
    detection: ScmRepoDetection;
}): Promise<ScmWorkingSnapshot> {
    // Before the first read: what changes while Sapling reads is newer than this answer.
    const fetchedAt = Date.now();
    const repoRoot = input.detection.rootPath ?? input.cwd;
    // Launch all five independent read-only Sapling commands in parallel while preserving exact
    // invocation order and checking fatal errors (`status`, then `paths`) in deterministic order.
    const statusPromise = runScmCommand({
        cwd: input.cwd,
        args: ['status', '--root-relative'],
        timeoutMs: 10_000,
    });
    const resolveListPromise = runScmCommand({
        cwd: input.cwd,
        args: ['resolve', '--list'],
        timeoutMs: 5000,
    });
    const diffPromise = runScmCommand({
        cwd: input.cwd,
        args: ['diff', '-g'],
        timeoutMs: 10_000,
    });
    const remotesPromise = runScmCommand({
        cwd: repoRoot,
        args: ['paths'],
        timeoutMs: 5000,
    });
    const headPromise = getSaplingHead(input.cwd);

    // Overlap untracked file stats with the still-running diff/resolve/paths/whereami commands as
    // soon as `sl status` completes.
    const parsedStatusPromise = statusPromise.then(async (status) => {
        if (!status?.success) return null;
        const statusEntries = status.stdout
            .split(/\r?\n/g)
            .map(parseSaplingStatusLine)
            .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
        const untrackedPaths = statusEntries
            .filter((entry) => entry.kind === 'untracked')
            .map((entry) => entry.path);
        const untrackedStatsByPath = repoRoot && untrackedPaths.length > 0
            ? await readUntrackedFileStats(repoRoot, untrackedPaths)
            : {};
        return { statusEntries, untrackedStatsByPath };
    });

    const [statusSettled, resolveSettled, diffSettled, remotesSettled, headSettled, parsedStatusSettled] =
        await Promise.allSettled([
            statusPromise,
            resolveListPromise,
            diffPromise,
            remotesPromise,
            headPromise,
            parsedStatusPromise,
        ]);

    if (statusSettled.status === 'rejected') throw statusSettled.reason;
    const status = statusSettled.value;
    if (!status?.success) {
        const message = status?.stderr?.trim() || 'Failed to read sapling status';
        throw new Error(message);
    }

    if (remotesSettled.status === 'rejected') throw remotesSettled.reason;
    const remotesResult = remotesSettled.value;
    if (!remotesResult?.success) {
        throw new Error(remotesResult?.stderr || 'Failed to read sapling remote paths');
    }

    if (parsedStatusSettled.status === 'rejected') throw parsedStatusSettled.reason;
    const { statusEntries, untrackedStatsByPath } = parsedStatusSettled.value!;

    const resolveList = resolveSettled.status === 'fulfilled' ? resolveSettled.value : null;
    const unresolvedPaths = resolveList?.success ? parseSaplingResolveList(resolveList.stdout) : new Set<string>();

    const diff = diffSettled.status === 'fulfilled' ? diffSettled.value : null;
    const diffSuccess = diff?.success === true;
    const diffStatsByPath = diffSuccess ? parseGitPatchDiffStats(diff.stdout) : new Map();

    const remotes = parseSaplingPaths(remotesResult.stdout);

    const entries = buildSnapshotEntries(statusEntries, unresolvedPaths).map((entry) => {
        if (entry.kind === 'untracked') {
            const stats = untrackedStatsByPath[entry.path] ?? null;
            return {
                ...entry,
                stats: {
                    ...entry.stats,
                    pendingAdded: stats ? Math.max(0, Number(stats.pendingAdded) || 0) : 0,
                    pendingRemoved: 0,
                    isBinary: stats ? Boolean(stats.isBinary) : false,
                    ...(stats ? {} : { isComplete: false }),
                },
            };
        }

        const stats = diffStatsByPath.get(entry.path) ?? null;
        if (!diffSuccess) return { ...entry, stats: { ...entry.stats, isComplete: false } };
        if (!stats) return entry;
        return {
            ...entry,
            stats: {
                ...entry.stats,
                pendingAdded: Math.max(0, Number(stats.pendingAdded) || 0),
                pendingRemoved: Math.max(0, Number(stats.pendingRemoved) || 0),
                isBinary: Boolean(stats.isBinary),
            },
        };
    });
    const head = headSettled.status === 'fulfilled' ? headSettled.value : null;

    const pendingAdded = entries.reduce((acc, entry) => acc + (entry.stats?.pendingAdded ?? 0), 0);
    const pendingRemoved = entries.reduce((acc, entry) => acc + (entry.stats?.pendingRemoved ?? 0), 0);

    return {
        projectKey: input.projectKey,
        fetchedAt,
        repo: {
            isRepo: true,
            rootPath: input.detection.rootPath,
            backendId: 'sapling',
            mode: input.detection.mode,
            worktrees: [],
            remotes,
        },
        capabilities: createSaplingCapabilities(),
        branch: {
            head,
            upstream: null,
            ahead: 0,
            behind: 0,
            detached: false,
        },
        hasConflicts: unresolvedPaths.size > 0 || entries.some((entry) => entry.kind === 'conflicted'),
        entries,
        totals: {
            ...(entries.some((entry) => entry.stats.isComplete === false) ? { isComplete: false } : {}),
            includedFiles: 0,
            pendingFiles: entries.length,
            untrackedFiles: entries.filter((entry) => entry.kind === 'untracked').length,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded,
            pendingRemoved,
        },
    };
}
