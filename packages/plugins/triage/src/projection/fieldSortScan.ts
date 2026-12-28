import { deriveTriageConfiguredSourceInstanceDigestV1 } from '@happier-dev/triage-sources/runtime';
import {
    isTriageSourceSortFallbackV1,
    type TriageListSortV1,
    type TriageScanContinuationV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';

import type { CorpusQualifiedObservationV1 } from '../corpus/fold/qualify.js';
import type { TriageListLaneV1 } from './listWindow.js';
import type { TriageScanLaneV1, TriageScanPassInputV1, TriageScanPassResultV1, TriageScanPassStopV1 } from './scanPass.js';

type SourcePage = Extract<TriageScanResultV1, { kind: 'page' | 'complete' }>;
type ReadPage = (input: TriageScanPassInputV1, onContractFailure: (sourceInstanceId: string) => void) => Promise<TriageScanPassResultV1>;
type SortedLane = {
    lane: TriageScanLaneV1;
    pageLimit: number;
    queried: boolean;
    page?: SourcePage;
    observations: readonly CorpusQualifiedObservationV1[];
    consumed: number;
    settled: TriageListLaneV1;
    next?: TriageScanContinuationV1;
};

function fieldValue(observation: CorpusQualifiedObservationV1, sort: TriageListSortV1): number | string | undefined {
    if (observation.outcome.kind !== 'present') return undefined;
    const { snapshot, sourceUpdatedAtMs } = observation.outcome;
    switch (sort.field) {
        case 'updated': return sourceUpdatedAtMs;
        case 'created': return snapshot.createdAtMs;
        case 'status': return snapshot.state.nativeLabel;
        case 'repository': return snapshot.scopeLabel;
        case 'due': return snapshot.dueDate;
    }
}

function compareHeads(left: CorpusQualifiedObservationV1, right: CorpusQualifiedObservationV1, sort: TriageListSortV1): number {
    const a = fieldValue(left, sort);
    const b = fieldValue(right, sort);
    // Missing fields stay last in both directions, independently of the id tie.
    if (a === undefined && b !== undefined) return 1;
    if (b === undefined && a !== undefined) return -1;
    if (a !== undefined && b !== undefined && a !== b) return (a < b ? -1 : 1) * (sort.direction === 'asc' ? 1 : -1);
    const leftRef = left.entryRef;
    const rightRef = right.entryRef;
    const leftKey = [leftRef.entryId, leftRef.source.pluginId, leftRef.source.localId, leftRef.kindId, leftRef.collisionScope, left.sourceInstanceId];
    const rightKey = [rightRef.entryId, rightRef.source.pluginId, rightRef.source.localId, rightRef.kindId, rightRef.collisionScope, right.sourceInstanceId];
    for (let index = 0; index < leftKey.length; index += 1) {
        if (leftKey[index] !== rightKey[index]) return leftKey[index]! < rightKey[index]! ? -1 : 1;
    }
    return 0;
}

/**
 * Native pages are already ordered. Merge their heads and retain only the rows
 * not emitted, beside their native cursor in the structured invocation frontier.
 * Qualification, page contracts, invocation errors and cancellation remain in
 * the ordinary scan owner, which reads exactly one page for this caller.
 */
export async function runTriageFieldSortedScanPass(input: TriageScanPassInputV1, sort: TriageListSortV1, readPage: ReadPage): Promise<TriageScanPassResultV1> {
    const pageLimit = Math.max(1, Math.trunc(input.pageLimit));
    const states: SortedLane[] = input.lanes.map(lane => ({
        lane,
        pageLimit: Math.max(1, Math.trunc(lane.pageLimit ?? Math.max(pageLimit, lane.minimumScanPageSize ?? 1))),
        queried: false,
        observations: [],
        consumed: 0,
        settled: { sourceInstanceId: lane.sourceInstanceId, source: lane.source, health: { kind: 'unavailable' }, exhausted: false },
    }));
    const observations: CorpusQualifiedObservationV1[] = [];
    const contractFailed = new Set<string>();
    const aborted = (): boolean => input.signal?.aborted ?? false;

    async function read(state: SortedLane, resume?: TriageScanContinuationV1, retained?: TriageScanResultV1, observedAtMs?: number): Promise<void> {
        const captured: { page?: TriageScanResultV1 } = {};
        const pass = await readPage({
            ...input,
            ...(observedAtMs === undefined ? {} : { nowMs: () => observedAtMs }),
            lanes: [{ ...state.lane, resume, pageLimit: state.pageLimit, scan: async (request, options) => {
                if (retained !== undefined) {
                    captured.page = retained;
                    return retained;
                }
                state.queried = true;
                const page = await state.lane.scan(request, options);
                captured.page = page;
                return page;
            } }],
            pageLimit: state.pageLimit,
            observationBudget: state.pageLimit,
        }, sourceInstanceId => { contractFailed.add(sourceInstanceId); });
        const page = captured.page;
        state.observations = pass.observations;
        state.consumed = 0;
        state.settled = pass.lanes[0]!;
        state.next = pass.stopped[0]?.continuation;
        state.page = page?.kind === 'page' || page?.kind === 'complete' ? page : undefined;
    }

    await Promise.all(states.map(async state => {
        if (aborted() || input.observationBudget <= 0) return;
        const frontier = state.lane.retained;
        if (frontier === undefined) {
            await read(state, state.lane.resume);
            return;
        }
        const sameInstance = frontier.instanceDigest === deriveTriageConfiguredSourceInstanceDigestV1(state.lane.configured);
        const sameSort = frontier.sort.field === sort.field && frontier.sort.direction === sort.direction;
        const observedAtMs = frontier.observedAtMs;
        await read(state, undefined, sameInstance && sameSort ? frontier.page : {
            kind: 'failed', failure: { class: 'unsupportedContract', code: 'triage/invalidSortContinuation' },
        }, observedAtMs);
    }));

    let blocked = false;
    while (!aborted() && observations.length < input.observationBudget) {
        // A retained page can empty before this invocation reads its source.
        // Read at most one native page per source, including sparse pages.
        await Promise.all(states.filter(state => state.consumed === state.observations.length
            && state.next !== undefined && !state.queried).map(state => read(state, state.next)));
        if (aborted()) break;
        // Without an unfinished source's head, no other head is known to be
        // next. A healthy advancing empty page can resume; errors cannot.
        const missing = states.filter(state => state.consumed === state.observations.length
            && !state.settled.exhausted && !isTriageSourceSortFallbackV1(state.settled.health));
        if (missing.some(state => state.next === undefined)) {
            blocked = true;
            break;
        }
        if (missing.length > 0) break;
        let next: SortedLane | undefined;
        for (const state of states) {
            if (isTriageSourceSortFallbackV1(state.settled.health)) continue;
            const head = state.observations[state.consumed];
            if (head !== undefined && (next === undefined || compareHeads(head, next.observations[next.consumed]!, sort) < 0)) next = state;
        }
        if (next === undefined) break;
        observations.push(next.observations[next.consumed]!);
        next.consumed += 1;
    }

    // Keep an ordinary lane's provider order outside the date merge. A missing
    // date-sorted head can hold other date-sorted rows, but never these rows.
    if (!blocked && !aborted()) for (const state of states) {
        if (!isTriageSourceSortFallbackV1(state.settled.health)) continue;
        const end = Math.min(state.observations.length, state.consumed + input.observationBudget - observations.length);
        observations.push(...state.observations.slice(state.consumed, end));
        state.consumed = end;
    }

    // The last emitted row can empty an unfinished lane exactly at the result
    // boundary. It still cannot disappear from a later sorted continuation.
    blocked ||= states.some(state => state.consumed === state.observations.length
        && !state.settled.exhausted && state.next === undefined && !isTriageSourceSortFallbackV1(state.settled.health));
    const stopped: TriageScanPassStopV1[] = [];
    if (!aborted() && !blocked) for (const state of states) {
        const remaining = state.observations.length - state.consumed;
        if (remaining === 0) {
            if (state.next !== undefined) stopped.push({ sourceInstanceId: state.lane.sourceInstanceId, pageLimit: state.pageLimit, continuation: state.next });
            continue;
        }
        // Keep source-private currentness and locator fields exactly as read.
        // The aggregate schema uses the canonical source page grammar;
        // no hand-authored copy of its observation grammar lives here.
        const selected = state.lane.selectedKindIds;
        const page = state.page!;
        const pendingPage = { ...page, observations: page.observations
            .filter(observation => selected === undefined || selected.includes(observation.localRef.kindId))
            .slice(state.consumed) };
        stopped.push({ sourceInstanceId: state.lane.sourceInstanceId, pageLimit: state.pageLimit,
            retained: { instanceDigest: deriveTriageConfiguredSourceInstanceDigestV1(state.lane.configured), sort,
                observedAtMs: state.observations[0]!.observedAtMs, page: pendingPage } });
    }

    return Object.freeze({
        observationBudget: input.observationBudget,
        observations: Object.freeze(observations.filter(observation => !contractFailed.has(observation.sourceInstanceId))),
        lanes: Object.freeze(states.map(state => Object.freeze({ ...state.settled, exhausted: state.settled.exhausted && state.consumed === state.observations.length }))),
        // Omitting one failing lane would silently lose its rows on
        // later pages. Settle the whole sorted walk as visibly incomplete.
        stopped: Object.freeze(aborted() || blocked ? [] : stopped.map(stop => Object.freeze(stop))),
    });
}
