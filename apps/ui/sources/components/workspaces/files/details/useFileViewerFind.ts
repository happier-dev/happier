import * as React from 'react';
import { reconcileCodeLineFindRanges } from '@/components/ui/code/model/reconcileCodeLineFindRanges';
import { matchFindText, type FindController, type FindOptions, type FindStatus, type FindTextRange } from '@happier-dev/plugin-ui/presentation';
import type { FileFindSeed } from '@/components/appShell/panes/fileFindSeedHandoff';
import { buildCodeLinesFromFile } from '@/components/ui/code/model/buildCodeLinesFromFile';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { projectMarkdownFindText, type FindDisplayText } from '@/components/markdown/rendering/markdownFindProjection';
import type { WorkspaceFileDetailsFileContent } from './workspaceFileDetails/refreshWorkspaceFileDetails';

/** What a file's Find keeps when its page is rebuilt (a resize between the desktop pane and the phone page). */
/**
 * What a file page's Find leaves behind when its surface steps away: the query and whether the bar was
 * open (kept for the page), plus the options and the current match's line as they stood (handed to Edit).
 */
export type FileViewerFindMemory = Readonly<{ query: string; open: boolean; options?: FindOptions; line?: number | null }>;

export type FileViewerFindContent = Readonly<{
    path: string;
    mode: 'file' | 'diff' | 'markdown';
    text: string | null;
    partial?: Pick<NonNullable<WorkspaceFileDetailsFileContent['partial']>, 'slice' | 'length'> | null;
}>;

type FileViewerFindMatch = Readonly<{ lineId: string | null; line: number; ranges: readonly FindTextRange[] }>;
export type FileViewerFindSnapshot = Readonly<{
    open: boolean;
    query: string;
    options: FindOptions;
    status: FindStatus;
    lineTarget: string | null;
    markdownLineTarget: number | null;
    lineRanges: ReadonlyMap<string, readonly FindTextRange[]>;
    markdownRanges: readonly FindTextRange[];
    revealRevision: number;
}>;

function sourceRanges(projection: FindDisplayText, start: number, end: number): readonly FindTextRange[] {
    const ranges: FindTextRange[] = [];
    for (let offset = start; offset < end; offset++) {
        const sourceStart = projection.sourceOffsets[offset];
        const sourceEnd = projection.sourceEnds[offset];
        if (sourceStart === undefined || sourceEnd === undefined) continue;
        const previous = ranges[ranges.length - 1];
        if (previous && previous.end === sourceStart) ranges[ranges.length - 1] = { ...previous, end: sourceEnd };
        else ranges.push({ start: sourceStart, end: sourceEnd, current: false });
    }
    return ranges;
}

/** One ephemeral mounted file owner; closed refreshes never project or match its content. */
export function createFileViewerFindModel(read: () => FileViewerFindContent, initial: FileViewerFindMemory = { query: '', open: false }) {
    let snapshot: FileViewerFindSnapshot = { open: initial.open, query: initial.query, options: { matchCase: false, regex: false },
        status: { kind: 'idle' }, lineTarget: null, markdownLineTarget: null,
        lineRanges: new Map(), markdownRanges: [], revealRevision: 0 };
    let matches: readonly FileViewerFindMatch[] = [];
    let matchIndicesByLineId = new Map<string, number[]>();
    let baseLineRanges: ReadonlyMap<string, readonly FindTextRange[]> = new Map();
    let current = -1;
    // A page rebuilt with Find open keeps the reader's place: no match is current until they step or edit.
    let settled = !initial.open;
    let content: FileViewerFindContent | null = null;
    let lines: ReturnType<typeof buildCodeLinesFromFile> = [];
    let markdown: FindDisplayText | null = null;
    let markdownLineStarts: number[] = [];
    const listeners = new Set<() => void>();
    const publish = (update: Partial<FileViewerFindSnapshot>) => {
        snapshot = { ...snapshot, ...update };
        for (const listener of listeners) listener();
    };
    const buildLineRangesForLineId = (lineId: string): FindTextRange[] => {
        const indices = matchIndicesByLineId.get(lineId);
        if (!indices) return [];
        const out: FindTextRange[] = [];
        for (let i = 0; i < indices.length; i += 1) {
            const matchIndex = indices[i]!;
            const isCurrent = matchIndex === current;
            const matchRanges = matches[matchIndex]!.ranges;
            for (let r = 0; r < matchRanges.length; r += 1) {
                const range = matchRanges[r]!;
                out.push({ start: range.start, end: range.end, current: isCurrent });
            }
        }
        return out;
    };
    const createOverlayLineRanges = (
        base: ReadonlyMap<string, readonly FindTextRange[]>,
        overrideKey: string | null,
        overrideVal: readonly FindTextRange[] | undefined,
    ): ReadonlyMap<string, readonly FindTextRange[]> => {
        if (overrideKey === null || overrideVal === undefined) return base;
        const resolve = (key: string): readonly FindTextRange[] | undefined => (
            key === overrideKey ? overrideVal : base.get(key)
        );
        function* entries(): MapIterator<[string, readonly FindTextRange[]]> {
            for (const [key, value] of base) {
                yield key === overrideKey ? [key, overrideVal!] : [key, value];
            }
        }
        function* values(): MapIterator<readonly FindTextRange[]> {
            for (const [key, value] of base) {
                yield key === overrideKey ? overrideVal! : value;
            }
        }
        return {
            get size() { return base.size; },
            get: resolve,
            has: (key: string) => base.has(key),
            keys: () => base.keys(),
            values,
            entries,
            [Symbol.iterator]: entries,
            forEach(callbackfn, thisArg) {
                for (const [key, value] of entries()) callbackfn.call(thisArg, value, key, this);
            },
        };
    };
    const decorate = (status: FindStatus) => {
        const lineRanges = new Map<string, FindTextRange[]>();
        const markdownRanges: FindTextRange[] = [];
        for (let index = 0; index < matches.length; index += 1) {
            const match = matches[index]!;
            if (match.lineId) {
                let bucket = lineRanges.get(match.lineId);
                if (!bucket) {
                    bucket = [];
                    lineRanges.set(match.lineId, bucket);
                }
                for (let r = 0; r < match.ranges.length; r += 1) {
                    const range = match.ranges[r]!;
                    bucket.push({ start: range.start, end: range.end, current: false });
                }
            } else {
                const isCurrent = index === current;
                for (let r = 0; r < match.ranges.length; r += 1) {
                    const range = match.ranges[r]!;
                    markdownRanges.push({ start: range.start, end: range.end, current: isCurrent });
                }
            }
        }
        const target = matches[current];
        const nextBase = reconcileCodeLineFindRanges(baseLineRanges, lineRanges);
        baseLineRanges = nextBase;
        const activeLineId = target?.lineId ?? null;
        const nextLineRanges = activeLineId
            ? createOverlayLineRanges(nextBase, activeLineId, buildLineRangesForLineId(activeLineId))
            : nextBase;
        publish({ status, lineRanges: nextLineRanges, markdownRanges, lineTarget: activeLineId,
            markdownLineTarget: target && !target.lineId ? target.line : null,
            revealRevision: snapshot.revealRevision + 1 });
    };
    const resultStatus = (): FindStatus => ({
        kind: 'results', current: current < 0 ? null : current + 1, total: matches.length,
        coverage: markdown?.incomplete ? 'partialErrors' : read().partial ? 'loaded' : 'complete',
    });
    const results = () => decorate(resultStatus());
    const stepLineRanges = () => {
        const nextLineId = current >= 0 ? matches[current]?.lineId ?? null : null;
        const nextMap = nextLineId
            ? createOverlayLineRanges(baseLineRanges, nextLineId, buildLineRangesForLineId(nextLineId))
            : baseLineRanges;
        publish({
            status: resultStatus(),
            lineRanges: nextMap,
            markdownRanges: snapshot.markdownRanges,
            lineTarget: nextLineId,
            markdownLineTarget: null,
            revealRevision: snapshot.revealRevision + 1,
        });
    };
    const refresh = (targetLine?: number, reset = false) => {
        if (!snapshot.open) return;
        const next = read();
        const previous = matches[current];
        if (!content || content.path !== next.path || content.mode !== next.mode || content.text !== next.text) {
            content = next;
            lines = next.text === null || next.mode === 'markdown' ? [] : next.mode === 'diff'
                ? buildCodeLinesFromUnifiedDiff({ unifiedDiff: next.text, hideFilePrelude: true })
                : buildCodeLinesFromFile({ text: next.text });
            markdown = next.mode === 'markdown' && next.text !== null ? projectMarkdownFindText(next.text) : null;
            markdownLineStarts = [0];
            if (markdown && next.text !== null) {
                for (let offset = 0; offset < next.text.length; offset++) {
                    if (next.text[offset] === '\n') markdownLineStarts.push(offset + 1);
                }
            }
        }
        matches = []; matchIndicesByLineId = new Map(); current = -1;
        if (next.text === null) { decorate({ kind: 'unavailable', reason: 'unsupportedEngine' }); return; }
        if (!snapshot.query) { decorate({ kind: 'idle' }); return; }
        const validation = matchFindText('', snapshot.query, snapshot.options);
        if ('invalidPattern' in validation) { decorate({ kind: 'invalidPattern' }); return; }
        if (markdown) {
            const result = matchFindText(markdown.text, snapshot.query, snapshot.options);
            if ('ranges' in result) matches = result.ranges.map(([start, end]) => {
                const source = markdown!.sourceOffsets[start] ?? next.text!.length;
                // Map offsets without rescanning the document for every match.
                let low = 0;
                let high = markdownLineStarts.length;
                while (low < high) {
                    const middle = Math.floor((low + high) / 2);
                    if (markdownLineStarts[middle]! <= source) low = middle + 1;
                    else high = middle;
                }
                return { lineId: null, line: low,
                    ranges: sourceRanges(markdown!, start, end) };
            });
        } else {
            const nextMatches: FileViewerFindMatch[] = [];
            for (let l = 0; l < lines.length; l += 1) {
                const line = lines[l]!;
                if (line.renderIsHeaderLine) continue;
                const result = matchFindText(line.renderCodeText, snapshot.query, snapshot.options);
                if (!('ranges' in result) || result.ranges.length === 0) continue;
                const lineNum = line.newLine ?? line.oldLine ?? 1;
                const bucket: number[] = [];
                for (let r = 0; r < result.ranges.length; r += 1) {
                    const [start, end] = result.ranges[r]!;
                    bucket.push(nextMatches.length);
                    nextMatches.push({ lineId: line.id, line: lineNum, ranges: [{ start, end, current: false }] });
                }
                matchIndicesByLineId.set(line.id, bucket);
            }
            matches = nextMatches;
        }
        if (targetLine !== undefined) current = matches.findIndex((match) => match.line >= targetLine);
        else if (!reset && previous) current = matches.findIndex((match) => match.lineId === previous.lineId
            && match.line === previous.line && match.ranges[0]?.start === previous.ranges[0]?.start);
        if (current < 0 && matches.length > 0 && settled) current = 0;
        results();
    };
    const model: FindController & {
        getSnapshot(): FileViewerFindSnapshot; subscribe(listener: () => void): () => void;
        open(): void; refresh(): void; applySeed(seed: FileFindSeed): boolean;
        /** The file line of the current match, or null when none is current. */
        currentLine(): number | null;
    } = {
        get query() { return snapshot.query; }, get options() { return snapshot.options; },
        get status() { return snapshot.status; }, capabilities: { regex: true, stop: false },
        setQuery(query) { settled = true; publish({ query }); refresh(undefined, true); },
        setOptions(options) { settled = true; publish({ options }); refresh(undefined, true); },
        step(direction) {
            if (!snapshot.open || !matches.length) return;
            settled = true;
            current = current < 0 ? (direction > 0 ? 0 : matches.length - 1) : (current + direction + matches.length) % matches.length;
            if (!markdown) stepLineRanges();
            else results();
        },
        stop() {},
        close() { matches = []; matchIndicesByLineId = new Map(); baseLineRanges = new Map(); current = -1; publish({ open: false, status: { kind: 'idle' },
            lineRanges: new Map(), markdownRanges: [], lineTarget: null, markdownLineTarget: null }); },
        open() { if (!snapshot.open) { publish({ open: true }); refresh(); } },
        refresh,
        getSnapshot: () => snapshot,
        currentLine: () => matches[current]?.line ?? null,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        applySeed(seed) { settled = true; const destination = read();
            if (seed.target.path !== destination.path || destination.text === null) return false;
            publish({ open: true, query: seed.query, options: seed.options });
            const anchor = seed.target.anchor;
            refresh(anchor?.kind === 'line' ? anchor.line : anchor?.startLine, true); return true; },
    };
    return model;
}

export type FileViewerFindModel = ReturnType<typeof createFileViewerFindModel>;

export function useFileViewerFind(content: FileViewerFindContent, active = true, initial?: FileViewerFindMemory): FileViewerFindModel {
    const latest = React.useRef(content);
    latest.current = content;
    const model = React.useMemo(() => createFileViewerFindModel(() => latest.current, initial), [content.path]);
    React.useEffect(() => { if (active) model.refresh(); }, [model, active, content.mode, content.text, content.partial]);
    return model;
}
