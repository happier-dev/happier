import type {
  ScmWorktree,
  ScmOperationState,
  ScmWorkingEntry,
  ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';

import { parseGitStatusPorcelainV2Z, parseNumStatZ } from './statusParser.js';
import { parseGitWorktreeListPorcelain } from './worktreeListParser.js';
import { parseGitRemoteVerbose } from './remoteListParser.js';
import { parseGitRemoteHeadRefs } from './remoteHeadRefParser.js';
import { projectPullRequestStatus } from './operations/pullRequestStatusProjection.js';
import type { PullRequestStatusProjectionRegistry } from './operations/pullRequestStatusProjection.js';
import { createGitCapabilities } from './capabilities.js';

function detectEntryKind(includeStatus: string, pendingStatus: string): ScmWorkingEntry['kind'] {
    if (includeStatus === 'U' || pendingStatus === 'U') return 'conflicted';
    if (includeStatus === '?' || pendingStatus === '?') return 'untracked';
    if (includeStatus === 'R' || pendingStatus === 'R') return 'renamed';
    if (includeStatus === 'C' || pendingStatus === 'C') return 'copied';
    if (includeStatus === 'A' || pendingStatus === 'A') return 'added';
    if (includeStatus === 'D' || pendingStatus === 'D') return 'deleted';
    return 'modified';
}

function isMeaningfulStatus(statusChar: string): boolean {
    return statusChar !== ' ' && statusChar !== '.';
}

function extractUpstreamRemoteName(upstreamRef: string | null | undefined): string | null {
    if (!upstreamRef) return null;
    const slashIndex = upstreamRef.indexOf('/');
    if (slashIndex <= 0) return null;
    return upstreamRef.slice(0, slashIndex).trim() || null;
}

function uniqueRemoteNames(names: readonly (string | null | undefined)[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const name of names) {
        const trimmed = name?.trim() ?? '';
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}

export function resolveRemoteDefaultBranch(input: Readonly<{
    remoteHeadRefsOutput?: string;
    remotes: readonly { name: string }[];
    upstreamRef: string | null | undefined;
}>): string | null {
    const ref = resolveGitDefaultRef(input);
    return ref ? ref.slice(ref.indexOf('/') + 1) : null;
}

/** Preserve the selected remote identity; a verified local default is the final fallback. */
export function resolveGitDefaultRef(input: Readonly<{
    remoteHeadRefsOutput?: string;
    remotes: readonly { name: string }[];
    upstreamRef: string | null | undefined;
    /** Fully qualified local branch ref, positively verified by the Git reader. */
    localDefaultRef?: string | null;
}>): string | null {
    const refs = parseGitRemoteHeadRefs(input.remoteHeadRefsOutput ?? '');
    if (refs.length === 0) return input.localDefaultRef ?? null;

    const refsByRemote = new Map(refs.map((ref) => [ref.remoteName, ref.branch]));
    const preferredRemoteNames = uniqueRemoteNames([
        extractUpstreamRemoteName(input.upstreamRef),
        'origin',
        ...input.remotes
            .map((remote) => remote.name)
            .slice()
            .sort((left, right) => left.localeCompare(right)),
    ]);

    for (const remoteName of preferredRemoteNames) {
        const branch = refsByRemote.get(remoteName);
        if (branch) return `${remoteName}/${branch}`;
    }

    const fallback = refs
        .slice()
        .sort((left, right) => left.remoteName.localeCompare(right.remoteName))[0]
        ?? null;
    return fallback ? `${fallback.remoteName}/${fallback.branch}` : null;
}

export function buildGitSnapshot(input: {
    projectKey: string;
    fetchedAt: number;
    rootPath: string | null;
    currentWorktreePath?: string | null;
    mainWorktreePath?: string | null;
    statusOutput: string;
    upstreamOid?: string;
    upstreamTarget?: ScmWorkingSnapshot['branch']['upstreamTarget'];
    includedNumStatOutput: string;
    pendingNumStatOutput: string;
    includedNumStatSuccess?: boolean;
    pendingNumStatSuccess?: boolean;
    untrackedStatsByPath?: Record<string, { pendingAdded: number; isBinary: boolean }>;
    worktreesOutput?: string;
    fromCommandPath?: (path: string) => string;
    remotesOutput?: string;
    remoteHeadRefsOutput?: string;
    operationState?: ScmOperationState | null;
    operationStateVersion?: 1;
    hostingProviderRegistry?: PullRequestStatusProjectionRegistry;
}): ScmWorkingSnapshot {
    const parsedStatus = parseGitStatusPorcelainV2Z(input.statusOutput);
    const includedSummary = parseNumStatZ(input.includedNumStatOutput);
    const pendingSummary = parseNumStatZ(input.pendingNumStatOutput);
    const includedMap = new Map(includedSummary.files.map((item) => [item.file, item]));
    const pendingMap = new Map(pendingSummary.files.map((item) => [item.file, item]));
    const entries = new Map<string, ScmWorkingEntry>();

    for (const statusEntry of parsedStatus.files) {
        const includedStats = includedMap.get(statusEntry.path);
        const pendingStats = pendingMap.get(statusEntry.path);
        entries.set(statusEntry.path, {
            path: statusEntry.path,
            previousPath: statusEntry.from,
            kind: detectEntryKind(statusEntry.index, statusEntry.workingDir),
            includeStatus: statusEntry.index,
            pendingStatus: statusEntry.workingDir,
            hasIncludedDelta: (isMeaningfulStatus(statusEntry.index) && statusEntry.index !== '?') || Boolean(includedStats),
            hasPendingDelta: isMeaningfulStatus(statusEntry.workingDir) || statusEntry.workingDir === '?' || Boolean(pendingStats),
            stats: {
                includedAdded: includedStats?.insertions ?? 0,
                includedRemoved: includedStats?.deletions ?? 0,
                pendingAdded: pendingStats?.insertions ?? 0,
                pendingRemoved: pendingStats?.deletions ?? 0,
                isBinary: Boolean(includedStats?.binary || pendingStats?.binary),
                ...((isMeaningfulStatus(statusEntry.index) && input.includedNumStatSuccess === false)
                    || (isMeaningfulStatus(statusEntry.workingDir) && input.pendingNumStatSuccess === false)
                    ? { isComplete: false } : {}),
            },
        });
    }

    for (const path of parsedStatus.notAdded) {
        if (entries.has(path)) continue;
        const untrackedStats = input.untrackedStatsByPath?.[path] ?? null;
        entries.set(path, {
            path,
            previousPath: null,
            kind: 'untracked',
            includeStatus: '?',
            pendingStatus: '?',
            hasIncludedDelta: false,
            hasPendingDelta: true,
            stats: {
                includedAdded: 0,
                includedRemoved: 0,
                pendingAdded: untrackedStats ? Math.max(0, Number(untrackedStats.pendingAdded) || 0) : 0,
                pendingRemoved: 0,
                isBinary: untrackedStats ? Boolean(untrackedStats.isBinary) : false,
                ...(untrackedStats ? {} : { isComplete: false }),
            },
        });
    }

    const ensureEntry = (path: string) => {
        if (entries.has(path)) return;
        const includedStats = includedMap.get(path);
        const pendingStats = pendingMap.get(path);
        const hasIncluded = includedMap.has(path);
        const hasPending = pendingMap.has(path);
        entries.set(path, {
            path,
            previousPath: null,
            kind: 'modified',
            includeStatus: hasIncluded ? 'M' : ' ',
            pendingStatus: hasPending ? 'M' : ' ',
            hasIncludedDelta: hasIncluded,
            hasPendingDelta: hasPending,
            stats: {
                includedAdded: includedStats?.insertions ?? 0,
                includedRemoved: includedStats?.deletions ?? 0,
                pendingAdded: pendingStats?.insertions ?? 0,
                pendingRemoved: pendingStats?.deletions ?? 0,
                isBinary: Boolean(includedStats?.binary || pendingStats?.binary),
            },
        });
    };

    const allNumstatPaths = new Set([...includedMap.keys(), ...pendingMap.keys()]);
    for (const path of allNumstatPaths) ensureEntry(path);

    const sortedEntries = Array.from(entries.values()).sort((a, b) => a.path.localeCompare(b.path));
    const headRaw = parsedStatus.branch.head ?? null;
    const detached =
        headRaw === null ||
        headRaw === '(unknown)' ||
        headRaw === '(no branch)' ||
        headRaw.startsWith('(detached');
    const worktrees: ScmWorktree[] = input.worktreesOutput
        ? [...parseGitWorktreeListPorcelain({
            worktreesOutput: input.worktreesOutput,
            currentWorktreePath: input.currentWorktreePath ?? input.rootPath,
            mainWorktreePath: input.mainWorktreePath ?? input.rootPath,
            fromCommandPath: input.fromCommandPath,
        })]
        : [];
    const remotes = parseGitRemoteVerbose(input.remotesOutput ?? '');
    const defaultRef = resolveGitDefaultRef({
        remoteHeadRefsOutput: input.remoteHeadRefsOutput,
        remotes,
        upstreamRef: parsedStatus.branch.upstream ?? null,
    });

    const snapshot: ScmWorkingSnapshot = {
        projectKey: input.projectKey,
        fetchedAt: input.fetchedAt,
        repo: {
            isRepo: true,
            rootPath: input.rootPath,
            backendId: 'git',
            mode: '.git',
            ...(defaultRef ? { defaultBranch: defaultRef.slice(defaultRef.indexOf('/') + 1), defaultRef } : {}),
            worktrees,
            remotes,
        },
        capabilities: createGitCapabilities(),
        branch: {
            head: detached ? null : headRaw,
            ...(parsedStatus.branch.oid && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(parsedStatus.branch.oid) ? { headOid: parsedStatus.branch.oid } : {}),
            upstream: parsedStatus.branch.upstream ?? null,
            ...(input.upstreamOid ? { upstreamOid: input.upstreamOid } : {}),
            ...(input.upstreamTarget ? { upstreamTarget: input.upstreamTarget } : {}),
            ahead: parsedStatus.branch.ahead ?? 0,
            behind: parsedStatus.branch.behind ?? 0,
            detached,
        },
        stashCount: parsedStatus.stashCount,
        operationState: input.operationState ?? null,
        ...(input.operationStateVersion === 1 ? { operationStateVersion: 1 as const } : {}),
        hasConflicts: sortedEntries.some((entry) => entry.kind === 'conflicted'),
        entries: sortedEntries,
        totals: {
            ...(sortedEntries.some((entry) => entry.stats.isComplete === false) ? { isComplete: false } : {}),
            includedFiles: sortedEntries.filter((entry) => entry.hasIncludedDelta).length,
            pendingFiles: sortedEntries.filter((entry) => entry.hasPendingDelta).length,
            untrackedFiles: sortedEntries.filter((entry) => entry.kind === 'untracked').length,
            includedAdded: sortedEntries.reduce((acc, entry) => acc + entry.stats.includedAdded, 0),
            includedRemoved: sortedEntries.reduce((acc, entry) => acc + entry.stats.includedRemoved, 0),
            pendingAdded: sortedEntries.reduce((acc, entry) => acc + entry.stats.pendingAdded, 0),
            pendingRemoved: sortedEntries.reduce((acc, entry) => acc + entry.stats.pendingRemoved, 0),
        },
    };

    if (!input.hostingProviderRegistry) {
        return snapshot;
    }

    return projectPullRequestStatus({
        snapshot,
        registry: input.hostingProviderRegistry,
    });
}
