import * as React from 'react';
import { matchFindText, type FindController, type FindOptions, type FindStatus, type FindTextRange } from '@happier-dev/plugin-ui/presentation';
import type { ChangedFilesReviewDiffStateSource } from './ChangedFilesReviewDiffStore';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { isTextReadableFileViewerKind, resolveFileViewerKind } from '@/scm/utils/filePresentation';
import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';
import { expandUnifiedDiffContext } from '@/components/ui/code/model/expandUnifiedDiffContext';
import { reconcileCodeLineFindRanges } from '@/components/ui/code/model/reconcileCodeLineFindRanges';
import { retainShallow } from '@/sync/domains/state/structuralSharing';

export type ReviewFindTarget = Readonly<{ filePath: string; lineId: string }>;
type FileSnapshot = Readonly<{ targetLineId?: string; count: number; ranges: ReadonlyMap<string, readonly FindTextRange[]>; lines?: readonly CodeLine[] }>;
export type ReviewFindSnapshot = Readonly<{ open: boolean; query: string; options: FindOptions; status: FindStatus }>;
type Input = Readonly<{
    paths: readonly string[];
    binaryPaths?: ReadonlySet<string>;
    intraLineDiff?: Parameters<typeof buildCodeLinesFromUnifiedDiff>[0]['intraLineDiff'];
    diffStateSource: ChangedFilesReviewDiffStateSource;
    reveal(target: ReviewFindTarget | null): void;
    /** When one file is shown in several places (a walkthrough's stops), each place is its own key; this names its file. */
    filePathOf?(key: string): string;
}>;
const EMPTY_FILE: FileSnapshot = { count: 0, ranges: new Map() };
type Match = ReviewFindTarget & Readonly<{ start: number; end: number }>;

function sameFile(left: FileSnapshot, right: FileSnapshot): boolean {
    return left.count === right.count && left.ranges === right.ranges && left.lines === right.lines
        && left.targetLineId === right.targetLineId;
}

/** Ephemeral projection of the review loader's bytes; the loader remains the only fetch owner. */
export function createChangedFilesReviewFind() {
    let snapshot: ReviewFindSnapshot = { open: false, query: '', options: { matchCase: false, regex: false }, status: { kind: 'idle' } };
    const listeners = new Set<() => void>();
    const fileListeners = new Map<string, Set<() => void>>();
    const files = new Map<string, FileSnapshot>();
    const parsed = new Map<string, {
        diff: string;
        baseText: string | undefined;
        intraLineDiff: Input['intraLineDiff'];
        lines: readonly CodeLine[];
        incomplete: boolean;
        matched?: Readonly<{ query: string; options: FindOptions; matches: readonly Match[] }>;
    }>();
    let input: Input | null = null;
    let unsubscribes: Array<() => void> = [];
    let totalMatches = 0;
    let current: Match | null = null;
    let currentIndex = -1;
    let invalidPattern = false;
    let pendingCount = 0;
    let partialCount = 0;
    const EMPTY_MATCHES: readonly Match[] = [];
    type PathEval = Readonly<{ pending: boolean; partial: boolean; matches: readonly Match[] }>;
    // Filled in display order. Updating one entry keeps its position.
    const pathEvals = new Map<string, PathEval>();
    const pathPositions = new Map<string, number>();
    const logicalFileMatchCounts = new Map<string, number>();
    const refolders = new Map<string, NonNullable<FindController['refold']>>();
    const publish = () => { for (const listener of listeners) listener(); };

    const logicalPathOf = (path: string): string => input?.filePathOf?.(path) ?? path;

    const decoratePaths = (targetPaths: Iterable<string>) => {
        for (const path of targetPaths) {
            const pathMatches = snapshot.open && !invalidPattern ? (pathEvals.get(path)?.matches ?? EMPTY_MATCHES) : EMPTY_MATCHES;
            let draft: Map<string, FindTextRange[]> | undefined;
            if (pathMatches.length > 0) {
                draft = new Map<string, FindTextRange[]>();
                for (const match of pathMatches) {
                    let line = draft.get(match.lineId);
                    if (!line) { line = []; draft.set(match.lineId, line); }
                    line.push({ start: match.start, end: match.end, current: match === current });
                }
            }
            const ranges = draft ? reconcileCodeLineFindRanges((files.get(path) ?? EMPTY_FILE).ranges, draft) : EMPTY_FILE.ranges;
            const lines = snapshot.open ? parsed.get(path)?.lines : undefined;
            const next = ranges.size === 0 && !lines ? EMPTY_FILE : {
                targetLineId: current?.filePath === path ? current.lineId : undefined,
                count: pathMatches.length,
                ranges,
                ...(lines ? { lines } : {}),
            };
            if (sameFile(files.get(path) ?? EMPTY_FILE, next)) continue;
            if (next === EMPTY_FILE) files.delete(path);
            else files.set(path, next);
            for (const listener of fileListeners.get(path) ?? []) listener();
        }
    };

    const evaluatePath = (path: string, currentInput: Input): PathEval => {
        const viewer = resolveFileViewerKind({ path: currentInput.filePathOf?.(path) ?? path, isBinaryContent: currentInput.binaryPaths?.has(path) });
        if (!isTextReadableFileViewerKind(viewer.kind)) return { pending: false, partial: true, matches: EMPTY_MATCHES };
        const state = currentInput.diffStateSource.getDiffState(path);
        if (state.status === 'idle' || state.status === 'loading') return { pending: true, partial: false, matches: EMPTY_MATCHES };
        if (state.status === 'error' || /^Binary files .* differ$/m.test(state.diff) || /^GIT binary patch$/m.test(state.diff)) {
            return { pending: false, partial: true, matches: EMPTY_MATCHES };
        }
        let pending = state.context?.status === 'loading';
        let partial = state.context?.status === 'unavailable';
        const baseText = state.context?.status === 'loaded' ? state.context.baseText : undefined;
        let projection = parsed.get(path);
        if (!projection || projection.diff !== state.diff || projection.baseText !== baseText || projection.intraLineDiff !== currentInput.intraLineDiff) {
            const lines = buildCodeLinesFromUnifiedDiff({ unifiedDiff: state.diff, hideFilePrelude: true, intraLineDiff: currentInput.intraLineDiff });
            const expanded = baseText === undefined ? lines : expandUnifiedDiffContext({ unifiedDiff: state.diff, baseText, lines });
            projection = { diff: state.diff, baseText, intraLineDiff: currentInput.intraLineDiff, lines: expanded ?? lines, incomplete: expanded === null };
            parsed.set(path, projection);
        }
        if (projection.incomplete) partial = true;
        const cached = projection.matched;
        if (!cached || cached.query !== snapshot.query || cached.options.regex !== snapshot.options.regex
            || cached.options.matchCase !== snapshot.options.matchCase) {
            const fileMatches: Match[] = [];
            for (const line of projection.lines) {
                if (line.renderIsHeaderLine) continue;
                const result = matchFindText(line.renderCodeText, snapshot.query, snapshot.options);
                if ('ranges' in result) for (const [start, end] of result.ranges) fileMatches.push({ filePath: path, lineId: line.id, start, end });
            }
            projection.matched = { query: snapshot.query, options: snapshot.options, matches: fileMatches };
        }
        return { pending, partial, matches: projection.matched!.matches };
    };

    const buildStatus = (): FindStatus => (
        !snapshot.open || !snapshot.query ? { kind: 'idle' }
            : invalidPattern ? { kind: 'invalidPattern' }
            : pendingCount > 0 ? { kind: 'searching', current: currentIndex >= 0 ? currentIndex + 1 : null, total: totalMatches }
            : { kind: 'results', total: totalMatches, current: currentIndex >= 0 ? currentIndex + 1 : null,
                files: logicalFileMatchCounts.size, coverage: partialCount > 0 ? 'partialErrors' : 'complete' }
    );

    const updateStatus = () => {
        const status = retainShallow(snapshot.status, buildStatus());
        if (status === snapshot.status) return false;
        snapshot = { ...snapshot, status };
        return true;
    };

    const matchAt = (index: number): Match | null => {
        for (const { matches } of pathEvals.values()) {
            if (index < matches.length) return matches[index]!;
            index -= matches.length;
        }
        return null;
    };

    const reconcileCurrent = (previousCurrent: Match | null, previousIndex: number, resetCurrent: boolean) => {
        if (previousCurrent && !resetCurrent) {
            const fileMatches = pathEvals.get(previousCurrent.filePath)?.matches ?? EMPTY_MATCHES;
            const offset = fileMatches.findIndex((match) => match.lineId === previousCurrent.lineId
                && match.start === previousCurrent.start && match.end === previousCurrent.end);
            if (offset >= 0) {
                currentIndex = offset;
                for (const [path, evaluation] of pathEvals) {
                    if (path === previousCurrent.filePath) break;
                    currentIndex += evaluation.matches.length;
                }
                current = fileMatches[offset]!;
                return;
            }
        }
        if (totalMatches === 0) {
            currentIndex = -1;
            current = null;
            return;
        }
        currentIndex = resetCurrent ? 0 : Math.max(0, Math.min(previousIndex, totalMatches - 1));
        current = matchAt(currentIndex);
    };

    const refresh = (resetCurrent = false) => {
        const previousCurrent = current;
        const previousIndex = currentIndex;
        pathEvals.clear();
        pathPositions.clear();
        logicalFileMatchCounts.clear();
        totalMatches = 0;
        pendingCount = 0;
        partialCount = 0;
        const searchInput = snapshot.open && snapshot.query ? input : null;
        invalidPattern = searchInput !== null && 'invalidPattern' in matchFindText('', snapshot.query, snapshot.options);
        if (searchInput && !invalidPattern) {
            for (const path of searchInput.paths) {
                pathPositions.set(path, pathPositions.size);
                const evalResult = evaluatePath(path, searchInput);
                pathEvals.set(path, evalResult);
                if (evalResult.pending) pendingCount += 1;
                if (evalResult.partial) partialCount += 1;
                totalMatches += evalResult.matches.length;
                if (evalResult.matches.length > 0) {
                    const logical = logicalPathOf(path);
                    logicalFileMatchCounts.set(logical, (logicalFileMatchCounts.get(logical) ?? 0) + evalResult.matches.length);
                }
            }
        }
        reconcileCurrent(previousCurrent, previousIndex, resetCurrent);
        updateStatus();
        decoratePaths(new Set([...files.keys(), ...(input?.paths ?? [])]));
        publish();
        if (previousCurrent && !current) input?.reveal(null);
        if (current && (resetCurrent || !previousCurrent || current.filePath !== previousCurrent.filePath || current.lineId !== previousCurrent.lineId)) {
            input?.reveal({ filePath: current.filePath, lineId: current.lineId });
        }
    };

    const refreshPath = (changedPath: string) => {
        if (!snapshot.open || !snapshot.query || !input || invalidPattern) return;
        const previousCurrent = current;
        const previousIndex = currentIndex;
        const prevEval = pathEvals.get(changedPath);
        const nextEval = evaluatePath(changedPath, input);
        pathEvals.set(changedPath, nextEval);

        if (prevEval) {
            if (prevEval.pending !== nextEval.pending) pendingCount += nextEval.pending ? 1 : -1;
            if (prevEval.partial !== nextEval.partial) partialCount += nextEval.partial ? 1 : -1;
        } else {
            if (nextEval.pending) pendingCount += 1;
            if (nextEval.partial) partialCount += 1;
        }

        const prevMatchCount = prevEval?.matches.length ?? 0;
        const nextMatchCount = nextEval.matches.length;
        if (prevMatchCount !== nextMatchCount) {
            totalMatches += nextMatchCount - prevMatchCount;
            const logical = logicalPathOf(changedPath);
            const nextLogicalCount = (logicalFileMatchCounts.get(logical) ?? 0) - prevMatchCount + nextMatchCount;
            if (nextLogicalCount > 0) logicalFileMatchCounts.set(logical, nextLogicalCount);
            else logicalFileMatchCounts.delete(logical);
        }

        const matchesChanged = prevEval?.matches !== nextEval.matches && (prevMatchCount > 0 || nextMatchCount > 0);
        if (matchesChanged) {
            if (!previousCurrent || previousCurrent.filePath === changedPath) {
                reconcileCurrent(previousCurrent, previousIndex, false);
            } else if (pathPositions.get(changedPath)! < pathPositions.get(previousCurrent.filePath)!) {
                currentIndex += nextMatchCount - prevMatchCount;
            }
        }

        const statusChanged = updateStatus();
        const dirtyPaths = new Set<string>([changedPath]);
        if (previousCurrent && previousCurrent !== current) dirtyPaths.add(previousCurrent.filePath);
        if (current && current !== previousCurrent) dirtyPaths.add(current.filePath);
        decoratePaths(dirtyPaths);
        if (statusChanged) publish();
        if (previousCurrent && !current) input.reveal(null);
        if (current && (!previousCurrent || current.filePath !== previousCurrent.filePath || current.lineId !== previousCurrent.lineId)) {
            input.reveal({ filePath: current.filePath, lineId: current.lineId });
        }
    };

    const observe = () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
        unsubscribes = snapshot.open && input ? input.paths.map((path) => input!.diffStateSource.subscribe(path, () => refreshPath(path))) : [];
    };
    return {
        get query() { return snapshot.query; }, get options() { return snapshot.options; },
        get status() { return snapshot.status; }, capabilities: { regex: true, stop: false },
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        subscribeFile(path: string, listener: () => void) {
            const set = fileListeners.get(path) ?? new Set(); set.add(listener); fileListeners.set(path, set);
            return () => { set.delete(listener); if (!set.size) fileListeners.delete(path); };
        },
        getFileSnapshot: (path: string) => files.get(path) ?? EMPTY_FILE,
        registerRefold(path: string, refold: NonNullable<FindController['refold']>) {
            refolders.set(path, refold);
            return () => { if (refolders.get(path) === refold) refolders.delete(path); };
        },
        refold(): ReturnType<NonNullable<FindController['refold']>> {
            if (!current) return 'noRevealedFold';
            return refolders.get(current.filePath)?.() ?? 'unsupported';
        },
        connect(next: Input) {
            input = next;
            const allowedPaths = new Set(next.paths);
            for (const path of parsed.keys()) if (!allowedPaths.has(path)) parsed.delete(path);
            observe(); refresh();
            return () => { for (const unsubscribe of unsubscribes) unsubscribe(); unsubscribes = []; input = null; };
        },
        open() { if (snapshot.open) return; snapshot = { ...snapshot, open: true }; observe(); refresh(); },
        setQuery(query: string) { if (snapshot.query === query) return; snapshot = { ...snapshot, query }; refresh(true); },
        setOptions(options: FindOptions) {
            if (options.regex === snapshot.options.regex && options.matchCase === snapshot.options.matchCase) return;
            snapshot = { ...snapshot, options }; refresh(true);
        },
        step(direction: 1 | -1) {
            if (!totalMatches) return;
            const previousCurrent = current;
            currentIndex = (currentIndex + direction + totalMatches) % totalMatches;
            current = matchAt(currentIndex)!;
            const statusChanged = updateStatus();
            decoratePaths(previousCurrent && previousCurrent.filePath !== current.filePath
                ? [previousCurrent.filePath, current.filePath]
                : [current.filePath]);
            if (statusChanged) publish();
            input?.reveal({ filePath: current.filePath, lineId: current.lineId });
        },
        stop() {},
        close() { snapshot = { ...snapshot, open: false }; parsed.clear(); observe(); refresh(); input?.reveal(null); },
    };
}

export type ChangedFilesReviewFindModel = ReturnType<typeof createChangedFilesReviewFind>;
export function useChangedFilesReviewFind(input?: Input) {
    const [model] = React.useState(createChangedFilesReviewFind);
    React.useEffect(() => input ? model.connect(input) : undefined, [model, input?.paths, input?.binaryPaths, input?.intraLineDiff, input?.diffStateSource, input?.reveal, input?.filePathOf]);
    return model;
}
