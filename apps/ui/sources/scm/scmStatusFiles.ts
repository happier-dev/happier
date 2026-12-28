/**
 * Source-control status file-level functionality.
 * Uses the canonical working snapshot as single source of truth.
 */

import type { ScmDiffArea } from '@happier-dev/protocol/scm';
import type { ScmWorkingEntry, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import { isDirectoryLikeScmFileStatus } from './isDirectoryLikeScmFileStatus';
import { normalizeScmChangeKind } from './scmChangeKind';
import { normalizeRepoPathParts } from '@/utils/path/normalizeRepoPathParts';
import { scmSnapshotLineTotals, type ScmSnapshotLineTotals } from './scmLineDelta';

export function resolveScmBeforePath(path: string, previousPath: string | null | undefined, area: ScmDiffArea): string {
    return area === 'pending' ? path : previousPath ?? path;
}

export interface ScmFileStatus {
    fileName: string;
    filePath: string;
    fullPath: string;
    status: 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'conflicted';
    isIncluded: boolean;
    /** Snapshot fact, independent of the area this status row represents. */
    hasIncludedDelta?: boolean;
    linesAdded: number;
    linesRemoved: number;
    oldPath?: string;
    isBinary?: boolean;
    isComplete?: boolean;
}

export interface ScmStatusFiles {
    includedFiles: ScmFileStatus[];
    pendingFiles: ScmFileStatus[];
    changeSetModel?: 'index' | 'working-copy';
    branch: string | null;
    upstream?: string | null;
    ahead?: number;
    behind?: number;
    detached?: boolean;
    totalIncluded: number;
    totalPending: number;
}

/** Captured comparison projections use the same file-row model as working status. */
export function scmFileStatusFromChange(change: Readonly<{ path: string; changeKind: string; added: number; removed: number; previousPath?: string | null }>): ScmFileStatus {
    const { name, dir } = normalizeRepoPathParts({ fullPath: change.path });
    return { fullPath: change.path, fileName: name, filePath: dir ?? '', status: normalizeScmChangeKind(change.changeKind),
        isIncluded: false, linesAdded: change.added, linesRemoved: change.removed,
        ...(change.previousPath ? { oldPath: change.previousPath } : {}) };
}

const snapshotStatusFilesCache = new WeakMap<ScmWorkingSnapshot, ScmStatusFiles>();
const snapshotChangedFilesCache = new WeakMap<ScmWorkingSnapshot, {
    readonly files: readonly ScmFileStatus[];
    readonly byPath: ReadonlyMap<string, Readonly<{ file: ScmFileStatus; index: number }>>;
    readonly deletedPaths: ReadonlySet<string>;
    paths?: readonly string[];
}>();
const snapshotLineTotalsCache = new WeakMap<ScmWorkingSnapshot, ScmSnapshotLineTotals>();

function toFileStatus(entry: ScmWorkingEntry, isIncluded: boolean): ScmFileStatus {
    const path = entry.path;
    const lastSlash = path.lastIndexOf('/');
    const fileName = lastSlash >= 0 ? (path.slice(lastSlash + 1) || path) : path;
    const filePath = lastSlash >= 0 ? path.slice(0, lastSlash) : '';

    return {
        fileName,
        filePath,
        fullPath: path,
        status: entry.kind,
        isIncluded,
        hasIncludedDelta: entry.hasIncludedDelta,
        linesAdded: isIncluded ? entry.stats.includedAdded : entry.stats.pendingAdded,
        linesRemoved: isIncluded ? entry.stats.includedRemoved : entry.stats.pendingRemoved,
        oldPath: entry.previousPath ?? undefined,
        isBinary: entry.stats.isBinary,
        ...(entry.stats.isComplete === undefined ? {} : { isComplete: entry.stats.isComplete }),
    };
}

export function snapshotToScmStatusFiles(snapshot: ScmWorkingSnapshot): ScmStatusFiles {
    const cached = snapshotStatusFilesCache.get(snapshot);
    if (cached) return cached;

    const includedFiles: ScmFileStatus[] = [];
    const pendingFiles: ScmFileStatus[] = [];
    const entries = snapshot.entries;
    for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        if (entry.hasIncludedDelta) {
            includedFiles.push(toFileStatus(entry, true));
        }
        if (entry.hasPendingDelta) {
            pendingFiles.push(toFileStatus(entry, false));
        }
    }

    const result: ScmStatusFiles = {
        includedFiles,
        pendingFiles,
        changeSetModel: snapshot.capabilities?.changeSetModel ?? 'index',
        branch: snapshot.branch.head,
        upstream: snapshot.branch.upstream,
        ahead: snapshot.branch.ahead,
        behind: snapshot.branch.behind,
        detached: snapshot.branch.detached,
        totalIncluded: includedFiles.length,
        totalPending: pendingFiles.length,
    };

    snapshotStatusFilesCache.set(snapshot, result);
    return result;
}

let cachedScmCollatorCtor: typeof Intl.Collator | null = null;
let cachedScmPathOrder: Intl.Collator | null = null;
let cachedScmPathTiebreak: Intl.Collator | null = null;

function resolveScmCollatorCtor(): typeof Intl.Collator | null {
    const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.Collator : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedScmCollatorCtor !== Ctor) {
        cachedScmCollatorCtor = Ctor;
        cachedScmPathOrder = null;
        cachedScmPathTiebreak = null;
    }
    return Ctor;
}

function getScmPathOrderCollator(): Intl.Collator | null {
    const Ctor = resolveScmCollatorCtor();
    if (!Ctor) return null;
    if (cachedScmPathOrder === null) {
        try {
            cachedScmPathOrder = new Ctor(undefined, { numeric: true, sensitivity: 'base' });
        } catch {
            return null;
        }
    }
    return cachedScmPathOrder;
}

function getScmPathTiebreakCollator(): Intl.Collator | null {
    const Ctor = resolveScmCollatorCtor();
    if (!Ctor) return null;
    if (cachedScmPathTiebreak === null) {
        try {
            cachedScmPathTiebreak = new Ctor(undefined, { numeric: true });
        } catch {
            return null;
        }
    }
    return cachedScmPathTiebreak;
}

/**
 * The one order for changed paths and path segments: natural (`group-2` before `group-10`) and
 * case-insensitive, with case only breaking ties. The changed-file list, its tree and the walkthrough's
 * code map all read it.
 */
export function compareScmPaths(left: string, right: string): number {
    if (left === right) return 0;
    const order = getScmPathOrderCollator();
    if (order !== null) {
        const primary = order.compare(left, right);
        if (primary !== 0) return primary;
        const tiebreak = getScmPathTiebreakCollator();
        if (tiebreak !== null) return tiebreak.compare(left, right);
    }
    const leftLower = left.toLowerCase();
    const rightLower = right.toLowerCase();
    if (leftLower !== rightLower) return leftLower < rightLower ? -1 : 1;
    return left < right ? -1 : 1;
}

/**
 * The working copy's changed files: one row per changed path (a file staged and then edited again is
 * one file), untracked files included, and directories collapsed by the backend (`scratch/`) left
 * out because they are not a file a person can open, stage or commit. Sorted by path ({@link compareScmPaths}).
 *
 * This list is the one change-count truth: its length is the count on the rail badge and its tooltip,
 * the Git and Files headers, the Changes tab and the phone cockpit (`ScmStatus.changedFileCount`).
 */
export function selectScmChangedFiles(snapshot: ScmWorkingSnapshot): readonly ScmFileStatus[] {
    const cached = snapshotChangedFilesCache.get(snapshot);
    if (cached) return cached.files;

    const statusFiles = snapshotToScmStatusFiles(snapshot);
    const mergedByPath = new Map<string, ScmFileStatus>();
    // The pending row wins for a file in both areas: it carries the edit the person sees last.
    for (let i = 0; i < statusFiles.pendingFiles.length; i += 1) {
        const file = statusFiles.pendingFiles[i]!;
        if (isDirectoryLikeScmFileStatus(file) || mergedByPath.has(file.fullPath)) continue;
        mergedByPath.set(file.fullPath, file);
    }
    for (let i = 0; i < statusFiles.includedFiles.length; i += 1) {
        const file = statusFiles.includedFiles[i]!;
        if (isDirectoryLikeScmFileStatus(file) || mergedByPath.has(file.fullPath)) continue;
        mergedByPath.set(file.fullPath, file);
    }
    const result = Array.from(mergedByPath.values()).sort((a, b) => compareScmPaths(a.fullPath, b.fullPath));
    const byPath = new Map<string, Readonly<{ file: ScmFileStatus; index: number }>>();
    for (let i = 0; i < result.length; i += 1) {
        const file = result[i]!;
        byPath.set(file.fullPath, { file, index: i });
    }
    const deletedPaths = new Set<string>();
    for (let i = 0; i < snapshot.entries.length; i += 1) {
        const entry = snapshot.entries[i]!;
        if (entry.kind === 'deleted') deletedPaths.add(entry.path);
    }
    snapshotChangedFilesCache.set(snapshot, { files: result, byPath, deletedPaths });
    return result;
}

/**
 * The one change count: the producer's full count on summary and paged deliveries, otherwise the
 * length of {@link selectScmChangedFiles} (the same rule applied to the rows).
 */
export function selectScmChangedFileCount(snapshot: ScmWorkingSnapshot): number {
    if ((snapshot.detail === 'summary' || snapshot.entriesPage) && snapshot.summary) return snapshot.summary.changedFiles;
    if (snapshot.entriesPage) return snapshot.entriesPage.totalFiles;
    return selectScmChangedFiles(snapshot).length;
}

/** The changed files' paths, one array per snapshot: consumers that key work on it (a File page's review rows) share it across opens. */
export function selectScmChangedPaths(snapshot: ScmWorkingSnapshot): readonly string[] {
    const files = selectScmChangedFiles(snapshot);
    const projection = snapshotChangedFilesCache.get(snapshot)!;
    return projection.paths ??= files.map(file => file.fullPath);
}

/** Aggregate presentation shares one projection per snapshot without building file rows. */
export function selectScmSnapshotLineTotals(snapshot: ScmWorkingSnapshot): ScmSnapshotLineTotals {
    let totals = snapshotLineTotalsCache.get(snapshot);
    if (!totals) {
        totals = scmSnapshotLineTotals(snapshot);
        snapshotLineTotalsCache.set(snapshot, totals);
    }
    return totals;
}

/** Path facts share the canonical changed-file projection and its snapshot lifetime. */
export function selectScmChangedFileByPath(snapshot: ScmWorkingSnapshot, path: string): ScmFileStatus | undefined {
    selectScmChangedFiles(snapshot);
    return snapshotChangedFilesCache.get(snapshot)?.byPath.get(path)?.file;
}

export function selectScmDeletedPaths(snapshot: ScmWorkingSnapshot): ReadonlySet<string> {
    selectScmChangedFiles(snapshot);
    return snapshotChangedFilesCache.get(snapshot)!.deletedPaths;
}

export function selectScmChangedFilesForPaths(snapshot: ScmWorkingSnapshot, paths: readonly string[]): readonly ScmFileStatus[] {
    selectScmChangedFiles(snapshot);
    const byPath = snapshotChangedFilesCache.get(snapshot)!.byPath;
    return [...new Set(paths)].flatMap(path => {
        const indexed = byPath.get(path);
        return indexed ? [indexed] : [];
    }).sort((a, b) => a.index - b.index).map(indexed => indexed.file);
}

/**
 * The same working copy seen through one scope of its changed files (this session's changes, the files
 * selected for the next commit): the entries whose path is in `paths`. Every count read from the result
 * still goes through {@link selectScmChangedFiles}, so a scoped view (the Git tree's folders) counts
 * exactly the rows it shows.
 */
export function narrowScmSnapshotToPaths(snapshot: ScmWorkingSnapshot, paths: ReadonlySet<string>): ScmWorkingSnapshot {
    const entries = snapshot.entries.filter((entry) => paths.has(entry.path));
    return entries.length === snapshot.entries.length ? snapshot : { ...snapshot, entries };
}

/**
 * A fixed list of changed files (one turn's evidence) in the snapshot shape the changed-only tree reads,
 * so a turn is drawn by the same tree, letters and counts as the working copy. It describes those files
 * only: it carries no branch, capability or freshness fact and must never stand in for the working copy.
 */
export function projectChangedFilesAsScmSnapshot(
    files: readonly ScmFileStatus[],
    identity: Readonly<{ projectKey: string; rootPath: string | null }>,
): ScmWorkingSnapshot {
    const entries = files.map((file): ScmWorkingEntry => ({
        path: file.fullPath,
        previousPath: file.oldPath ?? null,
        kind: file.status,
        includeStatus: '',
        pendingStatus: '',
        hasIncludedDelta: false,
        hasPendingDelta: true,
        stats: {
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: Math.max(0, file.linesAdded),
            pendingRemoved: Math.max(0, file.linesRemoved),
            isBinary: file.isBinary === true,
            ...(file.isComplete === false ? { isComplete: false } : {}),
        },
    }));
    return {
        projectKey: identity.projectKey,
        fetchedAt: 0,
        repo: { isRepo: true, rootPath: identity.rootPath },
        branch: { head: null, upstream: null, ahead: 0, behind: 0, detached: false },
        hasConflicts: files.some((file) => file.status === 'conflicted'),
        entries,
        totals: {
            includedFiles: 0,
            pendingFiles: entries.length,
            untrackedFiles: files.filter((file) => file.status === 'untracked').length,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: entries.reduce((sum, entry) => sum + entry.stats.pendingAdded, 0),
            pendingRemoved: entries.reduce((sum, entry) => sum + entry.stats.pendingRemoved, 0),
        },
    };
}

/** Paths in conflict, ready for the existing file-open action in the Git and Review panes. */
export function selectScmConflictFiles(snapshot: ScmWorkingSnapshot): readonly Readonly<{ path: string; openPath: string }>[] {
    return selectScmChangedFiles(snapshot)
        .filter((file) => file.status === 'conflicted')
        .map((file) => ({ path: file.fullPath, openPath: file.fullPath }));
}
