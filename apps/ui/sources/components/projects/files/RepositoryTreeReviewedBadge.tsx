import * as React from 'react';
import { resolveScmLiveReviewedDiffArea } from '@happier-dev/protocol/scm/reviewedMarks';

import { useScmReviewedMarks } from '@/components/sessions/files/comparison/useScmReviewedMarks';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useBooleanSignal, useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { RepositoryTreePathMapping } from '@/components/workspaces/files/repositoryTree/repositoryTreePathMapping';
import { buildHunkReviewSummary, getLiveReviewBase, type HunkReviewFile } from '@/components/workspaces/scm/review/hunkReview/hunkReviewModel';
import { fetchWorkspaceUnifiedDiffForPath } from '@/scm/diff/fetchWorkspaceUnifiedDiffForPath';
import { buildScmFileDiffSnapshotSignature } from '@/scm/diffCache/scmDiffCacheKey';
import type { ScmWorkingEntry, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { buildWorkspaceCacheKey, tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';

const EMPTY_ENTRIES: ReadonlyMap<string, ScmWorkingEntry> = new Map();
const EMPTY_MARKS: ReadonlySet<string> = new Set();

export function useRepositoryTreeReviewedEntries(scope: WorkspaceScopeBase, snapshot: ScmWorkingSnapshot | null, listVisible: boolean) {
    const presented = useLayoutPresentationActive();
    const visible = presented && listVisible;
    const readDemand = useBooleanSignal(visible);
    const repositoryRootPath = snapshot?.repo.rootPath;
    const { record } = useScmReviewedMarks({ comparison: null, serverId: scope.serverId, host: null, readDemand,
        source: repositoryRootPath ? { repositoryRootPath, source: { kind: 'workingTree' }, changeKeys: [] } : undefined,
    });
    const files = record?.viewedFiles;
    const entries = React.useMemo(() => {
        if (!visible || !files?.length || !snapshot) return EMPTY_ENTRIES;
        const paths = new Set(files.map(file => file.path));
        return new Map(snapshot.entries.filter(entry => paths.has(entry.path)).map(entry => [entry.path, entry]));
    }, [files, snapshot, visible]);
    const marked = React.useMemo(() => files?.length && record ? new Set(record.reviewedChangeKeys) : EMPTY_MARKS, [files, record]);

    const presentationKey = snapshot ? tryBuildWorkspaceCacheKey(scope) : null;
    const presentation = React.useMemo(() => ({
        snapshot: null as ScmWorkingSnapshot | null,
        refreshPaths: new Set<string>(),
    }), [presentationKey, repositoryRootPath, visible]);
    React.useLayoutEffect(() => {
        if (!visible || !record || !snapshot) return;
        const previous = presentation.snapshot;
        // Reopening, or a new publication with a reused timestamp, cannot use an old cached diff.
        if (!previous || (previous !== snapshot && snapshot.fetchedAt <= previous.fetchedAt)) {
            for (const file of files ?? []) presentation.refreshPaths.add(file.path);
        }
        presentation.snapshot = snapshot;
    }, [files, presentation, record, snapshot, visible]);
    // Marks added during the current presentation can reuse the open file's comparison.
    const refreshOnEntry = React.useCallback((path: string) => presentation.refreshPaths.delete(path), [presentation]);
    return React.useMemo(() => ({ entries, marked, presentationKey, refreshOnEntry }), [entries, marked, presentationKey, refreshOnEntry]);
}

const noFallback = async () => null;
const ignoreError = () => '';

export function RepositoryTreeReviewedBadge({ scope, pathMapping, snapshot, entry, marked, refreshOnEntry, color, testID }: Readonly<{
    scope: WorkspaceScopeBase;
    pathMapping?: RepositoryTreePathMapping;
    snapshot: ScmWorkingSnapshot;
    entry: ScmWorkingEntry;
    marked: ReadonlySet<string>;
    refreshOnEntry: (path: string) => boolean;
    color: string;
    testID: string;
}>) {
    const path = entry.path;
    const area = resolveScmLiveReviewedDiffArea(snapshot, entry);
    const workspacePath = pathMapping ? pathMapping.toWorkspacePath(path) : path;
    const requestScope = workspacePath === null && snapshot.repo.rootPath ? { ...scope, rootPath: snapshot.repo.rootPath } : scope;
    const requestPath = workspacePath ?? path;
    const oldPath = entry.previousPath && workspacePath !== null && pathMapping
        ? pathMapping.toWorkspaceActionPath(entry.previousPath) ?? pathMapping.toRepositoryAbsolutePath(entry.previousPath)
        : entry.previousPath ?? undefined;
    const scopeKey = buildWorkspaceCacheKey(requestScope);
    const signature = buildScmFileDiffSnapshotSignature(snapshot, entry);
    const [proof, setProof] = React.useState<Readonly<{ snapshot: ScmWorkingSnapshot; scopeKey: string; presentation: typeof refreshOnEntry; row: HunkReviewFile }> | null>(null);
    const request = area && { scope: requestScope, path: requestPath, snapshotSignature: signature, diffArea: area,
        file: { status: entry.kind, hasIncludedDelta: entry.hasIncludedDelta, isBinary: entry.stats.isBinary, oldPath },
        normalizeError: ignoreError, fallbackError: '', readFileForFallback: noFallback };
    const requestRef = React.useRef(request);
    requestRef.current = request;
    React.useEffect(() => {
        const input = requestRef.current;
        if (!input) return;
        let active = true;
        void fetchWorkspaceUnifiedDiffForPath({ ...input, forceRefresh: refreshOnEntry(path) }).then(result => {
            if (active && result.success && result.diff) {
                const keys = getLiveReviewBase([{ path, unifiedDiff: result.diff }]).files[0]!.keys;
                setProof({ snapshot, scopeKey, presentation: refreshOnEntry, row: { path, keys } });
            }
        }, () => { /* An unavailable comparison cannot prove completion. */ });
        return () => { active = false; };
    }, [path, refreshOnEntry, requestPath, scopeKey, signature, snapshot]);

    if (!area || proof?.snapshot !== snapshot || proof.scopeKey !== scopeKey || proof.presentation !== refreshOnEntry
        || !buildHunkReviewSummary([proof.row], marked).reviewedPaths.has(path)) return null;
    return <Icon name="check-circle" size={ICON_SIZE.xxs} color={color} accessibilityLabel={t('hunkReview.fileReviewed')} testID={testID} />;
}
