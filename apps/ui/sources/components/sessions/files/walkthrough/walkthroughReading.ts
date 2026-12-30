import type { ScmReviewedMarksRecord } from '@happier-dev/protocol/scm/reviewedMarks';
import { createScmReviewedSelections, type ScmReviewedMarksRecordSource } from '@/sync/domains/scm/diffSummary/reviewedMarks';
import type { ScmComparison, ScmComparisonFile, ScmChangeOccurrence } from '@happier-dev/protocol/scm/comparison';
import type { ScmDiffSummaryAnalysisCoverage, ScmDiffSummaryOutputState, ScmDiffSummaryWalkthrough } from '@happier-dev/protocol/scm/diffSummary';
import type { ScmDiffSummaryResult } from '@happier-dev/protocol/scm/diffSummaryResult';
import { parsePatch } from 'diff';

import { isMetadataOccurrence, locateComparisonFileOccurrences, type LocatedOccurrence } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { compareScmPaths } from '@/scm/scmStatusFiles';
import type { WalkthroughReviewedSource } from './walkthroughReviewedProjection';

/**
 * The reading projection of one walkthrough over its exact comparison (Walkthrough lab WT1-A, WT2, WT8-F2).
 * Prose comes from the saved result; code comes only from the captured comparison, by exact occurrence
 * reference. Source coverage, the model's reading and the person's marks stay three separate counts.
 */
export type WalkthroughReadingInput = Readonly<{
    comparison: ScmComparison;
    /** The walkthrough output's progress; null when no walkthrough was requested for this comparison. */
    walkthrough: Readonly<{ state: ScmDiffSummaryOutputState; value?: ScmDiffSummaryWalkthrough; reason?: string }> | null;
    analysis: ScmDiffSummaryAnalysisCoverage | null;
    reviewed: ScmReviewedMarksRecord | null;
    reviewedRecordSource?: ScmReviewedMarksRecordSource;
    provenance?: ScmDiffSummaryResult['walkthroughProvenance'];
}>;

/** none: nothing requested · inventory: every file, no prose yet · arriving: stops land in order. */
export type WalkthroughPhase = 'none' | 'inventory' | 'arriving' | 'complete' | 'partial' | 'failed' | 'cancelled';

export type WalkthroughStopFile = Readonly<{
    path: string;
    previousPath: string | null;
    changeKind: string;
    /** Only this stop's hunks of the file, as a unified diff. Empty when the evidence is unavailable. */
    unifiedDiff: string;
    rangeLabel: string | null;
    reservedRows?: number;
    added: number;
    removed: number;
    unavailableReason: string | null;
    deferred?: boolean;
}>;

export type WalkthroughLineCaption = Readonly<
    NonNullable<ScmDiffSummaryWalkthrough['stops'][number]['captions']>[number] & { path: string; hunkIndex: number }
>;

/**
 * A caption as Files' Explain draws it (lab ideas-1118-reviews scene 3): lettered A, B, C… per file in file
 * order (hunk, then line), so its marker in the code and its line under the stop note carry one letter.
 */
export type WalkthroughLetteredCaption = WalkthroughLineCaption & Readonly<{
    key: string;
    letter: string;
    stopId: string;
    stopNumber: number;
    stopTitle: string;
}>;

export type WalkthroughStop = Readonly<{
    id: string;
    number: number;
    title: string;
    explanationMarkdown: string;
    captions: readonly WalkthroughLineCaption[];
    suggestedQuestions?: ScmDiffSummaryWalkthrough['stops'][number]['suggestedQuestions'];
    /** Saved explanation blocks remain distinct from the narrator's prose. */
    reviewExplanations?: ScmDiffSummaryWalkthrough['stops'][number]['reviewExplanations'];
    importance: 'low' | 'medium' | 'high' | null;
    changeRefs: readonly string[];
    files: readonly WalkthroughStopFile[];
    /** The file names under the stop's title in the contents ("SettingsModal.tsx · useModalLayout.ts"). */
    fileCue: string;
    /** Only the person's explicit mark on every exact change of this stop. */
    reviewed: boolean;
    provenance?: NonNullable<ScmDiffSummaryResult['walkthroughProvenance']>['stops'][number];
}>;

export type WalkthroughOtherChange = Readonly<{
    path: string;
    changeKind: string;
    added: number;
    removed: number;
    lockfile: boolean;
    generated: boolean;
    binary: boolean | null;
    unavailableReason: string | null;
    deferred?: boolean;
    reservedRows?: number;
    /** The file's hunks this walkthrough leaves outside its stops, as a unified diff; empty when unavailable. */
    unifiedDiff: string;
}>;

export type WalkthroughInventoryRow = Readonly<{
    path: string;
    changeKind: string;
    added: number;
    removed: number;
    lockfile: boolean;
    generated: boolean;
    reading: 'read' | 'reading' | 'unavailable';
}>;

/** One miniature of the optional overview strip: a sampled silhouette of a file's changed lines. */
export type WalkthroughCodeMapFile = Readonly<{
    path: string;
    label: string;
    generated: boolean;
    lines: readonly Readonly<{ kind: 'added' | 'removed' | 'context'; widthPct: number }>[];
    stopIds: readonly string[];
}>;

export type WalkthroughExplainNote = Readonly<{
    key: string;
    stop: WalkthroughStop | null;
    secondary: boolean;
}>;

export type WalkthroughReading = Readonly<{
    /** Mounted personal facts have keyed subscriptions independent of captured reading structure. */
    reviewedSource?: WalkthroughReviewedSource;
    /** Captured code has an immutable lifetime independent of personal reviewed facts. */
    code: Readonly<{ stops: readonly Pick<WalkthroughStop, 'id' | 'files'>[]; others: readonly WalkthroughOtherChange[] }>;
    phase: WalkthroughPhase;
    title: string | null;
    titleEdited?: boolean;
    intro: string | null;
    readingHint: string | null;
    source: Readonly<{
        fileCount: number;
        changeCount: number;
        added: number;
        removed: number;
        linesKnown: boolean;
        unavailableCount: number;
        inventoryState: ScmComparison['inventory']['state'];
    }>;
    analysis: Readonly<{ analysed: number; total: number; parts?: ScmDiffSummaryAnalysisCoverage['parts'] }> | null;
    stops: readonly WalkthroughStop[];
    reviewedCount: number;
    others: readonly WalkthroughOtherChange[];
    inventory: readonly WalkthroughInventoryRow[];
    /** Files: the stop numbers explaining each file, in stop order. */
    stopNumbersByPath: ReadonlyMap<string, readonly number[]>;
    /** Files Explain: for each file, per hunk (file order), the stops explaining that hunk. */
    stopIdsByHunk: ReadonlyMap<string, readonly (readonly string[])[]>;
    /** Files Explain: each stop appears at its first hunk in each file; unassigned hunks retain a note. */
    explainNotesByHunk: ReadonlyMap<string, readonly (readonly WalkthroughExplainNote[])[]>;
    /** Files Explain: each file's line captions, lettered in file order. A file without captions has no entry. */
    captionsByPath: ReadonlyMap<string, readonly WalkthroughLetteredCaption[]>;
    /** The overview strip's miniatures; above {@link CODE_MAP_FOLDER_THRESHOLD} files they group by folder. */
    codeMap: readonly WalkthroughCodeMapFile[];
}>;

export type WalkthroughReadingProgress = Readonly<{
    phase: WalkthroughPhase;
    title: string | null;
    stops: readonly Pick<WalkthroughStop, 'id' | 'title' | 'changeRefs' | 'reviewed'>[];
    reviewedCount: number;
}>;

/** Past this many files a miniature per file stops being readable (lab WT1-A3: group by folder). */
export const CODE_MAP_FOLDER_THRESHOLD = 40;
const CODE_MAP_ROWS = 14;

function sampleSilhouette(hunks: readonly string[]): WalkthroughCodeMapFile['lines'] {
    const body = hunks.flatMap((hunk) => hunk.split('\n').slice(1));
    const step = Math.max(1, Math.ceil(body.length / CODE_MAP_ROWS));
    const lines: { kind: 'added' | 'removed' | 'context'; widthPct: number }[] = [];
    for (let index = 0; index < body.length && lines.length < CODE_MAP_ROWS; index += step) {
        const line = body[index]!;
        const kind = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'context';
        lines.push({ kind, widthPct: Math.min(100, 28 + Math.round(line.trim().length * 1.4)) });
    }
    return lines;
}

function folderOf(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash >= 0 ? path.slice(0, slash) : '';
}

function fileName(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash >= 0 ? path.slice(slash + 1) : path;
}

function rangeLabel(occurrences: readonly ScmChangeOccurrence[]): string | null {
    const spans = occurrences
        .filter((occurrence) => !isMetadataOccurrence(occurrence))
        .map((occurrence) => (occurrence.after.lineCount > 0 ? occurrence.after : occurrence.before))
        .filter((span) => span.lineCount > 0);
    if (spans.length === 0) return null;
    const start = Math.min(...spans.map((span) => span.startLine));
    const end = Math.max(...spans.map((span) => span.startLine + span.lineCount - 1));
    return start === end ? `L${start}` : `L${start}–${end}`;
}

function fileDiffHeader(file: ScmComparisonFile): string {
    const before = file.previousPath ?? file.path;
    return [
        `diff --git a/${before} b/${file.path}`,
        file.changeKind === 'added' ? '--- /dev/null' : `--- a/${before}`,
        file.changeKind === 'deleted' ? '+++ /dev/null' : `+++ b/${file.path}`,
    ].join('\n');
}

/** The same complete-patch boundary for a whole file and a still-usable subset of its hunks. */
function completeFilePatch(file: ScmComparisonFile, hunks: readonly string[]): string | null {
    const patch = [fileDiffHeader(file), ...hunks].join('\n') + '\n';
    try {
        const parsed = parsePatch(patch);
        return parsed.length === 1 && parsed[0]!.hunks.length === hunks.length ? patch : null;
    } catch {
        return null;
    }
}

function resolvePhase(walkthrough: WalkthroughReadingInput['walkthrough']): WalkthroughPhase {
    if (!walkthrough) return 'none';
    switch (walkthrough.state) {
        case 'pending': return 'inventory';
        case 'writing': return walkthrough.value ? 'arriving' : 'inventory';
        case 'complete': return 'complete';
        case 'partial': return 'partial';
        case 'failed': return 'failed';
        case 'cancelled': return 'cancelled';
    }
}

/** Shared reading progress; Board consumes it without parsing captured code or building reading-view detail. */
export function buildWalkthroughReadingProgress(input: Readonly<{
    comparison: ScmComparison;
    walkthrough: WalkthroughReadingInput['walkthrough'];
    reviewed: WalkthroughReadingInput['reviewed'];
}>): WalkthroughReadingProgress {
    const value = input.walkthrough?.value ?? null;
    const selections = projectReviewedStops(input);
    const stops = (value?.stops ?? []).map((stop, index) => ({
        id: stop.id,
        title: stop.title,
        changeRefs: stop.changeRefs,
        reviewed: selections?.isReviewed(index) ?? false,
    }));
    return {
        phase: resolvePhase(input.walkthrough),
        title: value?.title ?? null,
        stops,
        reviewedCount: selections?.getReviewedCount() ?? 0,
    };
}

function projectReviewedStops(input: Pick<WalkthroughReadingInput, 'comparison' | 'walkthrough' | 'reviewed'>) {
    if (!input.reviewed) return null;
    const selections = createScmReviewedSelections(input.comparison, input.walkthrough?.value?.stops ?? []);
    selections.apply(input.reviewed);
    return selections;
}

type WalkthroughInventorySummary = Pick<WalkthroughReading['source'], 'fileCount' | 'changeCount' | 'unavailableCount'>;

export type WalkthroughReadingSummary = Pick<WalkthroughReading, 'phase' | 'title' | 'analysis' | 'reviewedCount'>
    & Readonly<{ source: WalkthroughInventorySummary; stopCount: number }>;

/** Files chrome reads the captured inventory's declared coverage without opening its patches. */
export function summarizeWalkthroughInventory(comparison: ScmComparison): WalkthroughInventorySummary {
    let changeCount = 0;
    let unavailableCount = 0;
    for (const file of comparison.inventory.files) {
        changeCount += file.occurrences.length;
        if (file.evidence.state === 'unavailable') unavailableCount++;
    }
    return { fileCount: comparison.inventory.files.length, changeCount, unavailableCount };
}

function readingAnalysis(analysis: WalkthroughReadingInput['analysis'], changeCount: number): WalkthroughReading['analysis'] {
    return analysis ? { analysed: analysis.analysedChangeRefs.length, total: changeCount,
        ...(analysis.parts ? { parts: analysis.parts } : {}) } : null;
}

export function buildWalkthroughReadingSummary(input: WalkthroughReadingInput, source: WalkthroughInventorySummary): WalkthroughReadingSummary {
    const walkthrough = input.walkthrough?.value;
    return {
        source,
        phase: resolvePhase(input.walkthrough),
        title: walkthrough?.title ?? null,
        analysis: readingAnalysis(input.analysis, source.changeCount),
        stopCount: walkthrough?.stops.length ?? 0,
        reviewedCount: projectReviewedStops(input)?.getReviewedCount() ?? 0,
    };
}

type HunkLineFacts = Readonly<{ added: number; removed: number; reservedRows: number }>;

function sumLineFacts(hunks: readonly HunkLineFacts[]): HunkLineFacts {
    let added = 0;
    let removed = 0;
    let reservedRows = 0;
    for (const hunk of hunks) {
        added += hunk.added;
        removed += hunk.removed;
        reservedRows += hunk.reservedRows;
    }
    return { added, removed, reservedRows };
}

function buildWalkthroughFileEvidence(file: ScmComparisonFile) {
    const { occurrences, hunks, parsedHunks } = locateComparisonFileOccurrences(file);
    const evidence = file.evidence;
    const state = evidence.state;
    const unavailableReason = state === 'unavailable' ? evidence.reason : null;
    const declaredAvailable = state === 'available';
    const textualCount = file.occurrences.filter(occurrence => !isMetadataOccurrence(occurrence)).length;
    const fullReason = declaredAvailable && (textualCount > hunks.length
        || (hunks.length > 0 && completeFilePatch(file, hunks) === null)) ? 'invalid_diff' : unavailableReason;
    const hunkFacts = parsedHunks.map(hunk => {
        let added = 0;
        let removed = 0;
        for (const line of hunk.lines) {
            if (line.kind === 'add') added++;
            if (line.kind === 'remove') removed++;
        }
        // Code rows omit EOF markers. A hunk beyond line one draws one separator.
        const reservedRows = hunk.lines.length + Number(hunk.oldStart > 1 || hunk.newStart > 1);
        return { added, removed, reservedRows };
    });
    const { added, removed } = sumLineFacts(hunkFacts);
    const deferred = state === 'deferred';
    return { file, occurrences, hunks, declaredAvailable, deferred,
        unavailableReason: fullReason, hunkFacts,
        added: declaredAvailable ? added : file.linesAdded ?? added,
        removed: declaredAvailable ? removed : file.linesRemoved ?? removed,
        linesKnown: fullReason === null && (!deferred || (file.linesAdded !== undefined && file.linesRemoved !== undefined)),
        silhouette: sampleSilhouette(hunks) };
}

type WalkthroughFileEvidence = ReturnType<typeof buildWalkthroughFileEvidence>;

/** Hydrating a patch preserves the untouched file objects in the captured comparison. */
export function buildWalkthroughComparisonEvidence(
    comparison: ScmComparison,
    previous?: ReadonlyMap<string, WalkthroughFileEvidence>,
) {
    const located = new Map<string, LocatedOccurrence>();
    const evidenceByPath = new Map<string, WalkthroughFileEvidence>();
    let added = 0;
    let removed = 0;
    let unavailableCount = 0;
    let linesKnown = comparison.inventory.state === 'complete';
    for (const file of comparison.inventory.files) {
        const prior = previous?.get(file.path);
        const evidence = prior?.file === file ? prior : buildWalkthroughFileEvidence(file);
        evidenceByPath.set(file.path, evidence);
        for (const entry of evidence.occurrences) located.set(entry.occurrence.id, entry);
        added += evidence.added;
        removed += evidence.removed;
        if (evidence.unavailableReason !== null) unavailableCount++;
        linesKnown &&= evidence.linesKnown;
    }
    return { located, evidenceByPath, added, removed, linesKnown, unavailableCount };
}

export function buildWalkthroughReading(input: WalkthroughReadingInput, evidence = buildWalkthroughComparisonEvidence(input.comparison)): WalkthroughReading {
    const { comparison } = input;
    const progress = buildWalkthroughReadingProgress(input);
    const { located, evidenceByPath, added, removed, linesKnown, unavailableCount } = evidence;
    const changeCount = located.size;

    /** A selection's exact hunks as one patch: the same boundary for a stop's code and the hunks left outside stops. */
    const selectedPatch = (file: ScmComparisonFile, entries: readonly LocatedOccurrence[], selected: readonly string[]) => {
        const evidence = evidenceByPath.get(file.path)!;
        if (evidence.declaredAvailable && selected.length > 0) {
            // Fully valid files need no repeated parsing per selection. If another hunk is
            // malformed, retain this complete selected subset rather than hide useful code.
            const patch = evidence.unavailableReason === null
                ? [fileDiffHeader(file), ...selected].join('\n') + '\n'
                : completeFilePatch(file, selected);
            return patch !== null ? { unifiedDiff: patch, unavailableReason: null } : { unifiedDiff: '', unavailableReason: 'invalid_diff' };
        }
        if (evidence.declaredAvailable && entries.some((entry) => !isMetadataOccurrence(entry.occurrence))) {
            return { unifiedDiff: '', unavailableReason: 'invalid_diff' };
        }
        return { unifiedDiff: '', unavailableReason: evidence.unavailableReason };
    };
    const selectHunks = (file: ScmComparisonFile, entries: readonly LocatedOccurrence[]) => {
        const indexes = [...new Set(entries.flatMap(entry => entry.hunkIndex === null ? [] : [entry.hunkIndex]))]
            .sort((left, right) => left - right);
        const { hunks, hunkFacts } = evidenceByPath.get(file.path)!;
        const patch = selectedPatch(file, entries, indexes.map(index => hunks[index]!));
        const facts = sumLineFacts(indexes.map(index => hunkFacts[index]!));
        return { ...patch, ...facts };
    };

    const value = input.walkthrough?.value ?? null;
    const provenanceById = new Map(input.provenance?.stops.map((stop) => [stop.stopId, stop] as const));
    const stopIdsByHunk = new Map<string, string[][]>(
        comparison.inventory.files.map((file) => [file.path, evidenceByPath.get(file.path)!.hunks.map(() => [])]),
    );
    const stopNumbersByPath = new Map<string, number[]>();
    const stops: WalkthroughStop[] = (value?.stops ?? []).map((stop, index) => {
        const number = index + 1;
        const byPath = new Map<string, LocatedOccurrence[]>();
        const stopEntries = new Set<LocatedOccurrence>();
        for (const ref of stop.changeRefs) {
            const entry = located.get(ref);
            if (!entry) continue;
            stopEntries.add(entry);
            const group = byPath.get(entry.file.path);
            if (group) group.push(entry);
            else byPath.set(entry.file.path, [entry]);
            if (entry.hunkIndex !== null) stopIdsByHunk.get(entry.file.path)?.[entry.hunkIndex]?.push(stop.id);
        }
        const files = [...byPath.values()].map((entries): WalkthroughStopFile => {
            const file = entries[0]!.file;
            const numbers = stopNumbersByPath.get(file.path);
            if (!numbers) stopNumbersByPath.set(file.path, [number]);
            else if (numbers[numbers.length - 1] !== number) numbers.push(number);
            const { unifiedDiff, unavailableReason, added, removed, reservedRows } = selectHunks(file, entries);
            return {
                path: file.path,
                previousPath: file.previousPath ?? null,
                changeKind: file.changeKind,
                unifiedDiff,
                rangeLabel: rangeLabel(entries.map((entry) => entry.occurrence)),
                added,
                removed,
                reservedRows,
                unavailableReason,
                ...(evidenceByPath.get(file.path)!.deferred ? { deferred: true } : {}),
            };
        });
        const captions = (stop.captions ?? []).flatMap(caption => {
            const entry = located.get(caption.changeRef);
            return entry && entry.hunkIndex !== null && stopEntries.has(entry)
                ? [{ ...caption, path: entry.file.path, hunkIndex: entry.hunkIndex }] : [];
        });
        return {
            ...progress.stops[index]!,
            number,
            explanationMarkdown: stop.explanationMarkdown,
            captions,
            suggestedQuestions: stop.suggestedQuestions,
            reviewExplanations: stop.reviewExplanations,
            importance: stop.importance ?? null,
            files,
            fileCue: files.map((file) => fileName(file.path)).join(' · '),
            ...(provenanceById.has(stop.id) ? { provenance: provenanceById.get(stop.id) } : {}),
        };
    });

    const stopsById = new Map(stops.map((stop) => [stop.id, stop]));
    const explainNotesByHunk = new Map<string, WalkthroughExplainNote[][]>();
    // One full note per stop, at its first hunk in Files' order; the stop's later files carry its title only.
    const explained = new Set<string>();
    for (const path of [...stopIdsByHunk.keys()].sort(compareScmPaths)) {
        const seen = new Set<string>();
        explainNotesByHunk.set(path, stopIdsByHunk.get(path)!.map((stopIds, hunkIndex) => {
            if (stopIds.length === 0) return [{ key: `none:${hunkIndex}`, stop: null, secondary: false }];
            const notes: WalkthroughExplainNote[] = [];
            stopIds.forEach((stopId, order) => {
                const stop = stopsById.get(stopId);
                if (!stop || seen.has(stopId)) return;
                seen.add(stopId);
                notes.push({ key: stopId, stop, secondary: order > 0 || explained.has(stopId) });
                explained.add(stopId);
            });
            return notes;
        }));
    }

    const otherEntriesByPath = new Map<string, LocatedOccurrence[]>();
    for (const ref of value?.otherChangeRefs ?? []) {
        const entry = located.get(ref);
        if (!entry) continue;
        const group = otherEntriesByPath.get(entry.file.path);
        if (group) group.push(entry);
        else otherEntriesByPath.set(entry.file.path, [entry]);
    }
    const otherPaths = [...otherEntriesByPath.keys()];
    const others: WalkthroughOtherChange[] = otherPaths.map((path) => {
        const { file, added, removed, unavailableReason, deferred } = evidenceByPath.get(path)!;
        const { unifiedDiff, reservedRows } = selectHunks(file, otherEntriesByPath.get(path)!);
        return {
            path,
            changeKind: file.changeKind,
            added,
            removed,
            reservedRows,
            lockfile: file.lockfile,
            generated: file.generated,
            binary: file.binary,
            unavailableReason,
            ...(deferred ? { deferred: true } : {}),
            unifiedDiff,
        };
    });

    const analysed = new Set(input.analysis?.analysedChangeRefs ?? []);
    const inventory: WalkthroughInventoryRow[] = comparison.inventory.files.map((file) => ({
        path: file.path,
        changeKind: file.changeKind,
        added: evidenceByPath.get(file.path)!.added,
        removed: evidenceByPath.get(file.path)!.removed,
        lockfile: file.lockfile,
        generated: file.generated,
        reading: evidenceByPath.get(file.path)!.unavailableReason !== null
            ? 'unavailable'
            : file.occurrences.every((occurrence) => analysed.has(occurrence.id)) ? 'read' : 'reading',
    }));

    const stopIdsByPath = new Map<string, string[]>();
    for (const [path, perHunk] of stopIdsByHunk) {
        stopIdsByPath.set(path, [...new Set(perHunk.flat())]);
    }
    const perFile: WalkthroughCodeMapFile[] = comparison.inventory.files.map((file) => ({
        path: file.path,
        label: fileName(file.path),
        generated: file.generated || file.lockfile,
        lines: evidenceByPath.get(file.path)!.silhouette,
        stopIds: stopIdsByPath.get(file.path) ?? [],
    }));
    let codeMap: WalkthroughCodeMapFile[];
    if (perFile.length <= CODE_MAP_FOLDER_THRESHOLD) {
        codeMap = perFile;
    } else {
        const groups = new Map<string, {
            path: string;
            label: string;
            generated: boolean;
            lines: { kind: 'added' | 'removed' | 'context'; widthPct: number }[];
            stopIdSet: Set<string>;
        }>();
        for (const file of perFile) {
            const folder = folderOf(file.path);
            const group = groups.get(folder);
            if (!group) {
                groups.set(folder, {
                    path: folder,
                    label: fileName(folder) || folder,
                    generated: file.generated,
                    lines: file.lines.slice(0, CODE_MAP_ROWS),
                    stopIdSet: new Set(file.stopIds),
                });
            } else {
                group.generated = group.generated && file.generated;
                if (group.lines.length < CODE_MAP_ROWS) {
                    const remaining = CODE_MAP_ROWS - group.lines.length;
                    for (let i = 0; i < file.lines.length && i < remaining; i += 1) {
                        group.lines.push(file.lines[i]!);
                    }
                }
                for (const id of file.stopIds) group.stopIdSet.add(id);
            }
        }
        codeMap = [...groups.values()].map(({ stopIdSet, ...group }) => ({
            ...group,
            stopIds: [...stopIdSet],
        }));
    }
    // The map follows the walk: files the first stop explains lead, and the rest keep a natural path order
    // (group-2 before group-10), so the outline a stop draws reads left to right with the stream.
    const stopOrder = new Map(stops.map((stop, index) => [stop.id, index]));
    const firstStopByItem = new Map<WalkthroughCodeMapFile, number>();
    for (const item of codeMap) {
        let earliest = Infinity;
        for (const id of item.stopIds) {
            const order = stopOrder.get(id);
            if (order !== undefined && order < earliest) earliest = order;
        }
        firstStopByItem.set(item, earliest);
    }
    codeMap.sort((left, right) => (firstStopByItem.get(left)! - firstStopByItem.get(right)!)
        || compareScmPaths(left.path, right.path));

    return {
        code: { stops, others },
        codeMap,
        phase: progress.phase,
        title: progress.title,
        ...(input.provenance ? { titleEdited: input.provenance.titleEdited } : {}),
        intro: value?.intro && value.intro.trim().length > 0 ? value.intro : null,
        readingHint: value?.readingHint ?? null,
        source: {
            fileCount: comparison.inventory.files.length,
            changeCount,
            added,
            removed,
            linesKnown,
            unavailableCount,
            inventoryState: comparison.inventory.state,
        },
        analysis: readingAnalysis(input.analysis, changeCount),
        stops,
        reviewedCount: progress.reviewedCount,
        others,
        inventory,
        stopNumbersByPath,
        stopIdsByHunk,
        explainNotesByHunk,
        captionsByPath: letterCaptionsByPath(stops),
    };
}

/** Spreadsheet letters: A…Z, then AA, AB… */
function captionLetter(index: number): string {
    let letter = '';
    for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) letter = String.fromCharCode(65 + ((rest - 1) % 26)) + letter;
    return letter;
}

function letterCaptionsByPath(stops: readonly WalkthroughStop[]): ReadonlyMap<string, readonly WalkthroughLetteredCaption[]> {
    const byPath = new Map<string, Omit<WalkthroughLetteredCaption, 'letter'>[]>();
    for (const stop of stops) {
        stop.captions.forEach((caption, index) => {
            const entry = { ...caption, key: `${stop.id}:${index}`, stopId: stop.id, stopNumber: stop.number, stopTitle: stop.title };
            const group = byPath.get(caption.path);
            if (group) group.push(entry);
            else byPath.set(caption.path, [entry]);
        });
    }
    const lettered = new Map<string, readonly WalkthroughLetteredCaption[]>();
    for (const [path, captions] of byPath) {
        const ordered = [...captions].sort((a, b) => a.hunkIndex - b.hunkIndex || a.startLine - b.startLine || a.stopNumber - b.stopNumber);
        lettered.set(path, ordered.map((caption, index) => ({ ...caption, letter: captionLetter(index) })));
    }
    return lettered;
}

/** No walkthrough of this comparison exists yet: the view invites one and points at Files. */
export const EMPTY_WALKTHROUGH_READING: WalkthroughReading = {
    code: { stops: [], others: [] },
    phase: 'none',
    title: null,
    intro: null,
    readingHint: null,
    source: { fileCount: 0, changeCount: 0, added: 0, removed: 0, linesKnown: true, unavailableCount: 0, inventoryState: 'complete' },
    analysis: null,
    stops: [],
    reviewedCount: 0,
    others: [],
    inventory: [],
    stopNumbersByPath: new Map(),
    stopIdsByHunk: new Map(),
    explainNotesByHunk: new Map(),
    captionsByPath: new Map(),
    codeMap: [],
};

/** One stop as a question's context names it (lab WT3-D1 "Stop 3 · SettingsSheet.tsx L9–14"), from its saved revision. */
export type WalkthroughStopContext = Readonly<{ number: number; fileName: string | null; rangeLabel: string | null }>;

export function readWalkthroughStopContext(saved: ScmDiffSummaryResult, stopId: string): WalkthroughStopContext | null {
    const output = saved.output.success ? saved.output : null;
    const walkthrough = output?.outputs?.walkthrough;
    const stops = walkthrough?.value?.stops;
    const index = stops?.findIndex((stop) => stop.id === stopId) ?? -1;
    if (!output || !walkthrough || !stops || index < 0) return null;
    const stop = stops[index]!;
    const comparison = output.comparison;
    if (!comparison || stop.changeRefs.length === 0) {
        return { number: index + 1, fileName: null, rangeLabel: null };
    }
    const wantedRefs = new Set(stop.changeRefs);
    const matched = new Map<string, Readonly<{ file: ScmComparisonFile; occurrence: ScmChangeOccurrence }>>();
    for (const file of comparison.inventory.files) {
        for (const occurrence of file.occurrences) {
            if (wantedRefs.has(occurrence.id)) {
                matched.set(occurrence.id, { file, occurrence });
                if (matched.size === wantedRefs.size) break;
            }
        }
        if (matched.size === wantedRefs.size) break;
    }
    let firstFile: ScmComparisonFile | null = null;
    const firstFileOccurrences: ScmChangeOccurrence[] = [];
    for (const ref of stop.changeRefs) {
        const entry = matched.get(ref);
        if (!entry) continue;
        if (firstFile === null) firstFile = entry.file;
        if (entry.file.path === firstFile.path) firstFileOccurrences.push(entry.occurrence);
    }
    return {
        number: index + 1,
        fileName: firstFile ? fileName(firstFile.path) : null,
        rangeLabel: firstFile ? rangeLabel(firstFileOccurrences) : null,
    };
}
