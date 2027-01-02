import { listWorkflowSuiteTestsV1, readWrappedWorkflowSuiteTestV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowInvocationFilmV1, WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { SNIPPET_LEAD_MS } from '@/components/reviews/tryIt/tryItPlayback';
import type { TryItTrackPart } from '@/components/reviews/tryIt/ReviewTryItPlayer';
import type { TranslationKeyNoParams } from '@/text';

import type { WorkflowInvocationStructureEntry } from './workflowInvocationStructure';

export type WorkflowTestFilm = WorkflowInvocationFilmV1;
type KeptFilm = Extract<WorkflowTestFilm, { status: 'kept' }>;
type Chapter = KeptFilm['chapters'][number];
type FilmSpan = Pick<Chapter, 'startOffsetMs' | 'endOffsetMs'> & Partial<Pick<Chapter, 'chapterId'>>;

/** Where a test's film is kept, and the record everything the film shows happened under. */
export type WorkflowTestFilmPlace = Readonly<{ invocationId: string; scopeId: string }>;

/**
 * The test an open step belongs to. A test Run keeps its film at its root, a suite at the call of each test; what the
 * suite does before and after one test is in that test's film too. Null for a step of no test, or of more than one.
 */
export function readWorkflowTestFilmPlace(input: Readonly<{
    definition: WorkflowDefinitionV1 | null;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    selectedInvocationId: string | null;
}>): WorkflowTestFilmPlace | null {
    const { definition, invocations, selectedInvocationId, structure } = input;
    if (selectedInvocationId === null || (definition?.purpose !== 'test' && definition?.purpose !== 'suite')) return null;
    const byId = new Map(invocations.map((row) => [row.id, row]));
    const chain: WorkflowRunInvocationIndexV1[] = [];
    for (let row = byId.get(selectedInvocationId); row && !chain.includes(row); row = row.parentRecordId === null ? undefined : byId.get(row.parentRecordId)) chain.push(row);
    const top = chain.at(-1);
    if (definition.purpose === 'test') return top?.parentRecordId === null ? { invocationId: top.id, scopeId: top.id } : null;
    const tests = new Set(listWorkflowSuiteTestsV1(definition).map((test) => test.id));
    const wrapped = new Map(walkWorkflowBlocks(definition.blocks).flatMap((block) => {
        const test = block.kind === 'group' ? readWrappedWorkflowSuiteTestV1(block, definition.purpose)?.test.id : undefined;
        return test === undefined ? [] : [[block.id, test] as const];
    }));
    /** The block of the suite itself that a record ran; a test has blocks of its own by the same names. */
    const suiteBlock = (row: WorkflowRunInvocationIndexV1 | undefined) => {
        const entry = row && structure.get(row.id);
        return !entry?.invocationPath || entry.isFrame || entry.invocationPath.scope.some((marker) => marker.kind === 'workflow') ? null : entry.invocationPath.blockId;
    };
    for (const row of chain) {
        const block = suiteBlock(row);
        if (block === null) continue;
        if (tests.has(block)) {
            const parent = row.parentRecordId === null ? undefined : byId.get(row.parentRecordId);
            return { invocationId: row.id, scopeId: parent && wrapped.get(suiteBlock(parent) ?? '') === block ? parent.id : row.id };
        }
        const test = wrapped.get(block);
        if (test === undefined) continue;
        const calls = invocations.filter((item) => item.parentRecordId === row.id && item.lifecycle !== 'superseded' && suiteBlock(item) === test);
        return calls.length === 1 ? { invocationId: calls[0]!.id, scopeId: row.id } : null;
    }
    return null;
}

type FilmedStep = Readonly<{
    row: WorkflowRunInvocationIndexV1;
    actionId: string;
    startMs: number;
    endMs: number;
    hasProgressTiming: boolean;
}>;

/**
 * The part of the film each step of the test stands in. The film doesn't name the steps, so a kind of Action is told
 * apart only when the film shows exactly as many of it as the test carried out, one after the other. A failed
 * step without a chapter can still be placed by its own action timing once a timed step with a positive chapter
 * offset establishes the film clock. The start of a chapter at offset zero may have been clipped.
 */
export function readWorkflowTestFilmSteps(input: Readonly<{
    film: KeptFilm;
    place: WorkflowTestFilmPlace;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
}>): ReadonlyMap<string, FilmSpan> {
    const chapters = groupBy(input.film.chapters, (chapter) => chapter.actionId);
    const steps = groupBy(rowsUnder(input.place.scopeId, input.invocations).flatMap((row): FilmedStep[] => {
        const progress = input.progressById.get(row.id);
        if (progress?.execution?.kind !== 'action') return [];
        // Index dates can order the pairing. They can include waiting outside the action.
        const { timing } = progress;
        const startMs = Date.parse(timing?.startedAt ?? row.createdAt);
        const endMs = Date.parse(timing ? timing.finishedAt ?? timing.startedAt : row.updatedAt);
        return [{ row, actionId: progress.execution.actionId, startMs, endMs, hasProgressTiming: timing !== undefined }];
    }), (step) => step.actionId);
    const spans = new Map<string, FilmSpan>();
    let filmZeroMs: number | undefined;
    for (const [actionId, shown] of chapters) {
        const done = actionId === undefined ? undefined : steps.get(actionId)?.sort((a, b) => a.startMs - b.startMs);
        if (done?.length !== shown.length || done.some((step, index) => index > 0 && step.startMs < done[index - 1]!.endMs)) continue;
        const inOrder = [...shown].sort((a, b) => a.startOffsetMs - b.startOffsetMs);
        done.forEach((step, index) => {
            const chapter = inOrder[index]!;
            spans.set(step.row.id, chapter);
            if (step.hasProgressTiming && chapter.startOffsetMs > 0) filmZeroMs ??= step.startMs - chapter.startOffsetMs;
        });
    }
    if (filmZeroMs === undefined) return spans;
    for (const actions of steps.values()) {
        for (const { row, startMs, endMs, hasProgressTiming } of actions) {
            if (row.lifecycle !== 'failed' || !hasProgressTiming || spans.has(row.id)) continue;
            const startOffsetMs = Math.max(0, startMs - filmZeroMs);
            spans.set(row.id, { startOffsetMs, endOffsetMs: Math.max(startOffsetMs, endMs - filmZeroMs) });
        }
    }
    return spans;
}

/** Where the film stands for an open step: shortly before it began, or before the first failure inside it. */
export function readWorkflowTestFilmMoment(steps: ReadonlyMap<string, FilmSpan>, invocations: readonly WorkflowRunInvocationIndexV1[], invocationId: string): number | null {
    const failed = () => rowsUnder(invocationId, invocations).flatMap((row) => row.lifecycle === 'failed' ? steps.get(row.id) ?? [] : [])
        .sort((a, b) => a.startOffsetMs - b.startOffsetMs)[0];
    const span = steps.get(invocationId) ?? failed();
    return span === undefined ? null : Math.max(0, span.startOffsetMs - SNIPPET_LEAD_MS);
}

/** The film's track: one part for each thing carried out, with the steps that broke marked. */
export function readWorkflowTestFilmParts(film: KeptFilm, steps: ReadonlyMap<string, FilmSpan>, invocations: readonly WorkflowRunInvocationIndexV1[]): readonly TryItTrackPart[] {
    const failed = new Set<string>();
    const inferred: TryItTrackPart[] = [];
    for (const row of invocations) {
        const span = row.lifecycle === 'failed' ? steps.get(row.id) : undefined;
        if (!span) continue;
        if (span.chapterId !== undefined) failed.add(span.chapterId);
        else inferred.push({ key: row.id, startMs: span.startOffsetMs, endMs: span.endOffsetMs, verdict: 'failed', breakMs: span.endOffsetMs });
    }
    return [...film.chapters.map((chapter): TryItTrackPart => {
        const broke = failed.has(chapter.chapterId);
        return { key: chapter.chapterId, startMs: chapter.startOffsetMs, endMs: chapter.endOffsetMs, verdict: broke ? 'failed' : 'passed',
            breakMs: broke ? chapter.endOffsetMs : null };
    }), ...inferred];
}

/** What a test carried out, in the order it happened, without the frames around it. */
export function listWorkflowTestSteps(input: Readonly<{
    place: WorkflowTestFilmPlace;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
}>): readonly WorkflowRunInvocationIndexV1[] {
    return rowsUnder(input.place.scopeId, input.invocations).filter((row) => {
        const entry = input.structure.get(row.id);
        return row.id !== input.place.invocationId && row.lifecycle !== 'superseded' && entry?.coverageKind === 'executable' && !entry.isFrame;
    }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || Number(a.sequence) - Number(b.sequence));
}

/** Why there is nothing to watch, in the words a person can use; null when nothing has to be said. */
export function describeMissingWorkflowTestFilm(film: WorkflowTestFilm): TranslationKeyNoParams | null {
    switch (film.status) {
        case 'kept': case 'dropped': return null;
        case 'saving': return 'workflowSuites.recording.notYet';
        case 'not_kept': switch (film.reason) {
            case 'quota_exceeded': case 'retention_limit': return 'workflowSuites.recording.noStorage';
            case 'capture_failed': case 'unsupported': case 'permission_denied': return 'workflowSuites.recording.couldNotRecord';
            case 'storage_unavailable': case 'media_persistence_failed': return 'workflowSuites.recording.notSaved';
            case 'session_closed': case 'logout': case 'user_stopped': case 'user_canceled': return 'workflowSuites.recording.cutShort';
            // A test without a browser says the same as a browser that couldn't be filmed.
            default: return 'workflowSuites.recording.notRecorded';
        }
    }
}

function rowsUnder(scopeId: string, invocations: readonly WorkflowRunInvocationIndexV1[]): readonly WorkflowRunInvocationIndexV1[] {
    const children = groupBy(invocations, (row) => row.parentRecordId);
    const rows = invocations.filter((row) => row.id === scopeId);
    for (const row of rows) rows.push(...children.get(row.id) ?? []);
    return rows;
}

function groupBy<Item, Key>(items: readonly Item[], keyOf: (item: Item) => Key): Map<Key, Item[]> {
    const groups = new Map<Key, Item[]>();
    for (const item of items) {
        const key = keyOf(item);
        const group = groups.get(key);
        if (group) group.push(item); else groups.set(key, [item]);
    }
    return groups;
}
