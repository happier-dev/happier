import { BITBUCKET_NATIVE_SORT_FIELDS, type BitbucketFieldSort } from '../sort.js';
import { decodeTriagePagingTokenV1, encodeTriagePagingTokenV1, TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1, TriageSourceScanObservationV1Schema, type TriageScanInputV1, type TriageScanResultV1, type TriageSourceScanObservationV1, } from '@happier-dev/triage-protocol/v1';
import { advanceCursorCycleWalkV1, readCursorCycleProbeV1, type CursorCycleProbeV1 } from '@happier-dev/triage-sources/runtime';
import type { BitbucketTriageApiClient } from '../apiClient.js';
import { matchesBitbucketCollectionRoute, readBitbucketApiUrl } from '../apiUrl.js';
import { decodeBitbucketPullRequestRow } from '../entries.js';
import { createBitbucketFailure, isBitbucketTerminatingScanFailure, type BitbucketTriageFailure } from '../failures.js';
import { readBitbucketBracedUuid } from '../identity.js';
import { BITBUCKET_MAX_PULL_REQUEST_PAGE_LENGTH, decodeBitbucketPageEnvelope, resolveBitbucketNextPageUrl, resolveBitbucketPageGeometry, withBitbucketPageLength } from '../pagination.js';
import { BITBUCKET_TRIAGE_LANE_IDS, buildBitbucketAuthoredLaneUrl, buildBitbucketRepositoryReviewLaneUrl, readBitbucketLaneAvailability } from '../pullRequests.js';
import { createBitbucketRepositoryEnumerator } from '../repositoryFrontier.js';
import { BITBUCKET_WALK_HEALTH_REASONS, type BitbucketWalkHealthReason } from '../scanContinuation.js';
import { toTriageSourceFailure } from './failures.js';
import { toBitbucketPresentObservation } from './observations.js';
const BITBUCKET_SORTED_SCAN_CONCURRENCY = 6;

type Buffered = {
    key: number | null;
    observation: TriageSourceScanObservationV1;
};
type ActiveBuffered = Buffered & {
    tieKey: string;
};
type Lane = {
    repositoryUuid: string | null;
    url: string;
    ended: boolean;
    probe: CursorCycleProbeV1;
    rows: ActiveBuffered[];
    headIndex: number;
};
type Frontier = {
    v: 1;
    scope: string;
    limit: number;
    health: BitbucketWalkHealthReason[];
    lanes: Lane[];
};
function tieKeyOf(observation: TriageSourceScanObservationV1): string {
    return `${observation.localRef.collisionScope}/${observation.localRef.entryId}`;
}
function hasBufferedRows(lane: Lane): boolean {
    return lane.headIndex < lane.rows.length;
}
function headRowOf(lane: Lane): ActiveBuffered {
    return lane.rows[lane.headIndex]!;
}
async function mapBounded<T, R>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const slots = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: slots }, async () => {
        while (nextIndex < items.length) {
            const index = nextIndex++;
            results[index] = await worker(items[index]!);
        }
    }));
    return results;
}
function sortedUrl(seed: string, sort: BitbucketFieldSort, nativePageSize: number): string {
    const url = new URL(withBitbucketPageLength(seed, nativePageSize));
    url.searchParams.set('sort', (sort.direction === 'desc' ? '-' : '') + BITBUCKET_NATIVE_SORT_FIELDS[sort.field]);
    return url.toString();
}
function decode(token: string, scope: string, seed: (repositoryUuid: string | null, limit: number) => string): Frontier | null {
    const raw = decodeTriagePagingTokenV1(token);
    if (raw === null || raw.v !== 1 || raw.scope !== scope || typeof raw.limit !== 'number' || !resolveBitbucketPageGeometry(raw.limit).ok
        || !Array.isArray(raw.health) || !Array.isArray(raw.lanes))
        return null;
    const health: BitbucketWalkHealthReason[] = [];
    for (const value of raw.health) {
        const reason = BITBUCKET_WALK_HEALTH_REASONS.find((candidate) => candidate === value);
        if (reason === undefined)
            return null;
        health.push(reason);
    }
    const lanes: Lane[] = [];
    const seenRepositoryUuids = new Set<string | null>();
    for (const value of raw.lanes) {
        if (typeof value !== 'object' || value === null || typeof value.url !== 'string' || readBitbucketApiUrl(value.url) === null
            || typeof value.ended !== 'boolean' || !Array.isArray(value.rows))
            return null;
        const repositoryUuid = value.repositoryUuid === null ? null : readBitbucketBracedUuid(value.repositoryUuid);
        if ((value.repositoryUuid !== null && repositoryUuid === null) || seenRepositoryUuids.has(repositoryUuid))
            return null;
        seenRepositoryUuids.add(repositoryUuid);
        const probe = readCursorCycleProbeV1(value.probe);
        const expected = seed(repositoryUuid, raw.limit);
        if (probe === null || !matchesBitbucketCollectionRoute(value.url, expected) || readBitbucketApiUrl(probe.cursor) === null || !matchesBitbucketCollectionRoute(probe.cursor, expected))
            return null;
        const rows: ActiveBuffered[] = [];
        for (const entry of value.rows) {
            if (typeof entry !== 'object' || entry === null || (entry.key !== null && (typeof entry.key !== 'number' || !Number.isFinite(entry.key))))
                return null;
            const parsed = TriageSourceScanObservationV1Schema.safeParse(entry.observation);
            if (!parsed.success || parsed.data.kind !== 'present')
                return null;
            rows.push({ key: entry.key, observation: parsed.data, tieKey: tieKeyOf(parsed.data) });
        }
        lanes.push({ repositoryUuid, url: value.url, ended: value.ended, probe, rows, headIndex: 0 });
    }
    if (!seenRepositoryUuids.has(null))
        return null;
    return { v: 1, scope, limit: raw.limit, health, lanes };
}
/** Merge native sorted authored and repository streams, retaining each stream's unshown page in the source continuation. */
export async function scanSortedBitbucketSource(input: Readonly<{
    client: BitbucketTriageApiClient;
    scan: TriageScanInputV1;
    sort: BitbucketFieldSort;
    scope: string;
    workspaceUuid: string;
    accountUuid: string;
    signal?: AbortSignal;
}>): Promise<TriageScanResultV1> {
    const failed = (failure: BitbucketTriageFailure): TriageScanResultV1 => ({ kind: 'failed', failure: toTriageSourceFailure(failure) });
    const invalid = () => failed(createBitbucketFailure('unsupportedContract', 'continuation-not-issued'));
    const { scope } = input;
    const seed = (repositoryUuid: string | null, limit: number) => sortedUrl(repositoryUuid === null
        ? buildBitbucketAuthoredLaneUrl({ workspaceUuid: input.workspaceUuid, accountUuid: input.accountUuid })
        : buildBitbucketRepositoryReviewLaneUrl({ workspaceUuid: input.workspaceUuid, repositoryUuid }), input.sort, Math.min(limit, BITBUCKET_MAX_PULL_REQUEST_PAGE_LENGTH));
    let frontier: Frontier;
    if (input.scan.page.kind === 'initial') {
        const geometry = resolveBitbucketPageGeometry(input.scan.page.limit);
        if (!geometry.ok)
            return failed(geometry.failure);
        frontier = { v: 1, scope, limit: geometry.geometry.scanLimit, health: BITBUCKET_TRIAGE_LANE_IDS.some((laneId) => readBitbucketLaneAvailability(laneId).kind === 'unavailable') ? ['lane-unavailable'] : [], lanes: [] };
        const seenRepositoryUuids = new Set<string | null>();
        const addLane = (repositoryUuid: string | null) => {
            if (seenRepositoryUuids.has(repositoryUuid))
                return;
            seenRepositoryUuids.add(repositoryUuid);
            const url = seed(repositoryUuid, frontier.limit);
            const initialized = advanceCursorCycleWalkV1(null, url);
            if (initialized.kind !== 'advanced')
                throw new Error('an initial cursor cannot be revisited');
            frontier.lanes.push({ repositoryUuid, url, ended: false, probe: initialized.walk.probe, rows: [], headIndex: 0 });
        };
        addLane(null);
        // Repository-scoped review streams must all be discovered before the first global head is knowable.
        const repositories = createBitbucketRepositoryEnumerator({ client: input.client, workspaceUuid: input.workspaceUuid, resumeUrl: null, enteredRepositoryUuid: null, initial: true,
            ...(input.signal === undefined ? {} : { signal: input.signal }) });
        for (;;) {
            const next = await repositories.advance();
            if (next.kind === 'failed')
                return failed(next.failure);
            if (next.kind === 'repository') {
                addLane(next.repositoryUuid);
                continue;
            }
            if (next.kind === 'incomplete')
                frontier.health.push('repository-enumeration-incomplete');
            break;
        }
    }
    else {
        const decoded = decode(input.scan.page.continuation.token, scope, seed);
        if (decoded === null)
            return invalid();
        frontier = decoded;
    }
    const health = new Set(frontier.health);
    let remaining = frontier.limit;
    const queried = new Set<Lane>();
    const nativePageSize = Math.min(frontier.limit, BITBUCKET_MAX_PULL_REQUEST_PAGE_LENGTH);
    const observations: TriageSourceScanObservationV1[] = [];
    const directionSign = input.sort.direction === 'asc' ? 1 : -1;
    // Native APIs expose one ordering field; equal-key rows keep native order within a stream.
    const compare = (left: ActiveBuffered, right: ActiveBuffered): number => {
        const primary = left.key === right.key ? 0 : left.key === null ? 1 : right.key === null ? -1 : (left.key - right.key) * directionSign;
        return primary || (left.tieKey < right.tieKey ? -1 : left.tieKey > right.tieKey ? 1 : 0);
    };
    const heap: Lane[] = [];
    const heapPush = (lane: Lane): void => {
        let index = heap.length;
        heap.push(lane);
        while (index > 0) {
            const parent = (index - 1) >> 1;
            if (compare(headRowOf(heap[index]!), headRowOf(heap[parent]!)) >= 0) break;
            const temp = heap[parent]!;
            heap[parent] = heap[index]!;
            heap[index] = temp;
            index = parent;
        }
    };
    const heapSiftDown = (startIndex: number): void => {
        let index = startIndex;
        const length = heap.length;
        for (;;) {
            const left = index * 2 + 1;
            if (left >= length) break;
            const right = left + 1;
            let smallest = left;
            if (right < length && compare(headRowOf(heap[right]!), headRowOf(heap[left]!)) < 0) {
                smallest = right;
            }
            if (compare(headRowOf(heap[index]!), headRowOf(heap[smallest]!)) <= 0) break;
            const temp = heap[index]!;
            heap[index] = heap[smallest]!;
            heap[smallest] = temp;
            index = smallest;
        }
    };
    const heapPop = (): Lane | null => {
        if (heap.length === 0) return null;
        const top = heap[0]!;
        const last = heap.pop()!;
        if (heap.length > 0) {
            heap[0] = last;
            heapSiftDown(0);
        }
        return top;
    };
    let emptyOpenLanes = 0;
    for (const lane of frontier.lanes) {
        if (hasBufferedRows(lane)) heapPush(lane);
        else if (!lane.ended) emptyOpenLanes += 1;
    }
    while (observations.length < frontier.limit) {
        if (emptyOpenLanes > 0) {
            const maxSlots = Math.floor(remaining / nativePageSize);
            if (maxSlots > 0) {
                const batch: Lane[] = [];
                for (const lane of frontier.lanes) {
                    if (!lane.ended && !hasBufferedRows(lane) && !queried.has(lane)) {
                        batch.push(lane);
                        if (batch.length >= maxSlots) break;
                    }
                }
                if (batch.length > 0) {
                    for (const lane of batch) queried.add(lane);
                    const responses = await mapBounded(batch, BITBUCKET_SORTED_SCAN_CONCURRENCY, (lane) => input.client.requestJson({
                        url: lane.url,
                        ...(input.signal === undefined ? {} : { signal: input.signal }),
                    }));
                    for (let index = 0; index < batch.length; index += 1) {
                        const lane = batch[index]!;
                        const response = responses[index]!;
                        lane.rows = [];
                        lane.headIndex = 0;
                        if (!response.ok) {
                            if (isBitbucketTerminatingScanFailure(response.failure))
                                return failed(response.failure);
                            lane.ended = true;
                            emptyOpenLanes -= 1;
                            health.add('lane-unresolved');
                            continue;
                        }
                        const page = decodeBitbucketPageEnvelope(response.body);
                        if (!page.ok) {
                            lane.ended = true;
                            emptyOpenLanes -= 1;
                            health.add('lane-unresolved');
                            continue;
                        }
                        // Native positions consume the existing scan allowance even when decoding or involvement filters omit them.
                        remaining = Math.max(0, remaining - page.envelope.values.length);
                        for (const raw of page.envelope.values) {
                            const decoded = decodeBitbucketPullRequestRow(raw);
                            if (!decoded.ok) {
                                health.add('undecodable-items');
                                continue;
                            }
                            const entry = decoded.entry;
                            if (lane.repositoryUuid !== null && entry.participants === null)
                                health.add('review-evidence-unprojected');
                            if (lane.repositoryUuid !== null && entry.reviewEvidenceIncomplete)
                                health.add('undecodable-items');
                            const observation = toBitbucketPresentObservation(entry, { viewerAccountUuid: input.accountUuid, ...(lane.repositoryUuid === null ? { laneInvolvement: 'author' as const } : {}) });
                            if (observation.viewer.involvement.length > 0)
                                lane.rows.push({ key: input.sort.field === 'created' ? entry.createdAtMs : entry.updatedAtMs, observation, tieKey: tieKeyOf(observation) });
                            else if (entry.reviewEvidenceIncomplete)
                                health.add('undecodable-items');
                        }
                        if (lane.rows.length > 0) {
                            emptyOpenLanes -= 1;
                            heapPush(lane);
                        }
                        const next = resolveBitbucketNextPageUrl(page.envelope);
                        if (next.kind !== 'next') {
                            if (lane.rows.length === 0) emptyOpenLanes -= 1;
                            lane.ended = true;
                            if (next.kind === 'invalid')
                                health.add('lane-unresolved');
                            continue;
                        }
                        if (!matchesBitbucketCollectionRoute(next.url, seed(lane.repositoryUuid, frontier.limit))) {
                            if (lane.rows.length === 0) emptyOpenLanes -= 1;
                            lane.ended = true;
                            health.add('lane-unresolved');
                            continue;
                        }
                        const advanced = advanceCursorCycleWalkV1({ cursor: lane.url, probe: lane.probe }, next.url);
                        if (advanced.kind !== 'advanced') {
                            if (lane.rows.length === 0) emptyOpenLanes -= 1;
                            lane.ended = true;
                            health.add('lane-unresolved');
                            continue;
                        }
                        lane.url = advanced.walk.cursor;
                        lane.probe = advanced.walk.probe;
                    }
                    // If additional eligible empty lanes can still fit the remaining budget after this batch,
                    // loop to fetch them before attempting to merge heads.
                    if (emptyOpenLanes > 0 && remaining >= nativePageSize
                        && frontier.lanes.some((lane) => !lane.ended && !hasBufferedRows(lane) && !queried.has(lane))) {
                        continue;
                    }
                }
            }
        }
        // A stream without a known head can still precede every buffered row. Keep those rows for the next call.
        if (emptyOpenLanes > 0) break;
        const lane = heapPop();
        if (lane === null)
            break;
        const row = headRowOf(lane);
        lane.headIndex += 1;
        observations.push(row.observation);
        if (hasBufferedRows(lane)) {
            heapPush(lane);
        } else {
            lane.rows = [];
            lane.headIndex = 0;
            if (!lane.ended) emptyOpenLanes += 1;
        }
    }
    const open = frontier.lanes.some((lane) => !lane.ended || hasBufferedRows(lane));
    const serializableFrontier = open ? {
        v: frontier.v,
        scope: frontier.scope,
        limit: frontier.limit,
        health: [...health],
        lanes: frontier.lanes.map((lane) => ({
            repositoryUuid: lane.repositoryUuid,
            url: lane.url,
            ended: lane.ended,
            probe: lane.probe,
            rows: lane.headIndex === 0
                ? lane.rows.map(({ key, observation }): Buffered => ({ key, observation }))
                : lane.rows.slice(lane.headIndex).map(({ key, observation }): Buffered => ({ key, observation })),
        })),
    } : null;
    const token = serializableFrontier !== null ? encodeTriagePagingTokenV1(serializableFrontier) : null;
    if (input.scan.page.kind === 'initial' && observations.length === 0 && open && token === null)
        return failed(createBitbucketFailure('unsupportedContract', TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1));
    const reason = open && token === null ? 'continuation-unavailable' : BITBUCKET_WALK_HEALTH_REASONS.find((candidate) => health.has(candidate));
    const evidence = reason !== undefined ? { kind: 'partial' as const, reason } : open ? { kind: 'partial' as const, reason: 'projection-budget' } : { kind: 'walkFinished' as const };
    return token === null ? { kind: 'complete', observations, evidence } : { kind: 'page', observations, evidence, continuation: { v: 1, token } };
}
