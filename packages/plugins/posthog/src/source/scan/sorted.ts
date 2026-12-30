import { decodeTriagePagingTokenV1, encodeTriagePagingTokenV1 } from '@happier-dev/triage-protocol/v1';
import type { PosthogApiClient } from '../../api/client.js';
import type { PosthogFailure } from '../../api/errors.js';
import { parsePosthogIssueRow, type PosthogIssueRow } from '../../api/types/issues.js';
import type { PosthogApiOrigin } from '../../connect/origin.js';
import { buildPosthogEntryLocator } from '../identity.js';
import type { PosthogConfiguredEnvironment } from '../instance.js';
import { scanPosthogIssuePage, type PosthogIssueObservation } from './scan.js';
import { resolvePosthogNativeLimit, type PosthogResolvedWindow, type PosthogFieldSort } from './request.js';
type Lane = {
    teamUuid: string;
    offset: number;
    ended: boolean;
    rows: PosthogIssueRow[];
    head: number;
};
type Frontier = {
    v: 1;
    scope: string;
    limit: number;
    window: PosthogResolvedWindow;
    malformed: boolean;
    nonAdvancing: boolean;
    lanes: Lane[];
};
// Retain only the provider row fields consumed by the canonical parser/projector.
function wireRow(row: PosthogIssueRow) {
    return { id: row.id, name: row.name, description: row.description, status: row.nativeStatus,
        ...(row.firstSeenMs === undefined ? {} : { first_seen: new Date(row.firstSeenMs).toISOString() }),
        ...(row.lastSeenMs === undefined ? {} : { last_seen: new Date(row.lastSeenMs).toISOString() }),
        library: row.library, source: row.source, assignee: row.assignee, aggregations: row.aggregations };
}
function decode(token: string, scope: string, environments: readonly PosthogConfiguredEnvironment[]): Frontier | null {
    const raw = decodeTriagePagingTokenV1(token);
    if (raw === null || raw.v !== 1 || raw.scope !== scope || typeof raw.limit !== 'number' || !Number.isSafeInteger(raw.limit) || raw.limit <= 0
        || typeof raw.malformed !== 'boolean' || typeof raw.nonAdvancing !== 'boolean'
        || typeof raw.window !== 'object' || raw.window === null || !('from' in raw.window) || typeof raw.window.from !== 'string'
        || !('to' in raw.window) || (raw.window.to !== null && typeof raw.window.to !== 'string') || !Array.isArray(raw.lanes))
        return null;
    const environmentIds = new Set(environments.map((environment) => environment.teamUuid));
    const seenLaneIds = new Set<string>();
    const lanes: Lane[] = [];
    for (const value of raw.lanes) {
        if (typeof value !== 'object' || value === null || typeof value.teamUuid !== 'string'
            || !environmentIds.has(value.teamUuid)
            || seenLaneIds.has(value.teamUuid)
            || typeof value.offset !== 'number' || !Number.isSafeInteger(value.offset) || value.offset < 0
            || typeof value.ended !== 'boolean' || !Array.isArray(value.rows))
            return null;
        seenLaneIds.add(value.teamUuid);
        const rows: PosthogIssueRow[] = [];
        for (const row of value.rows) {
            const parsed = parsePosthogIssueRow(row);
            if (parsed === null)
                return null;
            rows.push(parsed);
        }
        lanes.push({ teamUuid: value.teamUuid, offset: value.offset, ended: value.ended, rows, head: 0 });
    }
    if (lanes.length !== environments.length)
        return null;
    return { v: 1, scope, limit: raw.limit, window: { from: raw.window.from, to: raw.window.to }, malformed: raw.malformed, nonAdvancing: raw.nonAdvancing, lanes };
}
/** Native ordered streams are merged before the source returns a page. Only unshown rows travel in the existing continuation. */
export async function scanSortedPosthogPage(input: Readonly<{
    client: PosthogApiClient;
    origin: PosthogApiOrigin;
    environments: readonly PosthogConfiguredEnvironment[];
    scope: string;
    sort: PosthogFieldSort;
    page: Readonly<{
        kind: 'initial';
        limit: number;
    }> | Readonly<{
        kind: 'continuation';
        continuation: Readonly<{
            token: string;
        }>;
    }>;
    window: PosthogResolvedWindow;
    incomplete: boolean;
    signal: AbortSignal;
}>): Promise<Readonly<{
    ok: false;
    failure?: PosthogFailure;
}> | Readonly<{
    ok: true;
    overflow: Readonly<{ window: PosthogResolvedWindow; nativeLimit: number }>;
}> | Readonly<{
    ok: true;
    overflow?: never;
    observations: readonly Readonly<{
        observation: PosthogIssueObservation;
        environment: PosthogConfiguredEnvironment;
    }>[];
    token: string | null;
    open: boolean;
    malformed: boolean;
    nonAdvancing: boolean;
}>> {
    const environmentsByTeamUuid = new Map(input.environments.map((entry) => [entry.teamUuid, entry]));
    const { scope } = input;
    const frontier = input.page.kind === 'initial'
        ? { v: 1 as const, scope, limit: input.page.limit, window: input.window, malformed: input.incomplete, nonAdvancing: false,
            lanes: input.environments.map((environment) => ({ teamUuid: environment.teamUuid, offset: 0, ended: false, rows: [] as PosthogIssueRow[], head: 0 })) }
        : decode(input.page.continuation.token, scope, input.environments);
    if (frontier === null)
        return { ok: false };
    frontier.malformed ||= input.incomplete;
    const output: {
        observation: PosthogIssueObservation;
        environment: PosthogConfiguredEnvironment;
    }[] = [];
    const nativeLimit = resolvePosthogNativeLimit(frontier.limit);
    let remaining = frontier.limit;
    const queried = new Set<Lane>();
    const key = (row: PosthogIssueRow) => (input.sort.field === 'created' ? row.firstSeenMs : row.lastSeenMs);
    // Native APIs expose one ordering field; equal-key rows keep native order within a stream.
    const compare = (left: Lane, right: Lane) => {
        const a = key(left.rows[left.head]!);
        const b = key(right.rows[right.head]!);
        const primary = a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : (a - b) * (input.sort.direction === 'asc' ? 1 : -1);
        const leftId = left.teamUuid + '/' + left.rows[left.head]!.id;
        const rightId = right.teamUuid + '/' + right.rows[right.head]!.id;
        return primary || (leftId < rightId ? -1 : leftId > rightId ? 1 : 0);
    };
    while (output.length < frontier.limit) {
        // Establish every open stream's head before selecting one. A hidden environment can contain the next global row.
        const eligible = frontier.lanes.filter((lane) => !lane.ended && lane.head >= lane.rows.length && !queried.has(lane));
        const maxSlots = Math.floor(remaining / nativeLimit);
        const batch = maxSlots > 0 ? eligible.slice(0, maxSlots) : [];
        if (batch.length > 0) {
            for (const lane of batch) queried.add(lane);
            const pages = await Promise.all(batch.map((lane) => {
                const environment = environmentsByTeamUuid.get(lane.teamUuid)!;
                return scanPosthogIssuePage(input.client, { origin: input.origin, environment: { teamRouteId: environment.teamPathId, teamUuid: environment.teamUuid }, window: frontier.window, nativeLimit, offset: lane.offset, sort: input.sort }, { signal: input.signal });
            }));
            for (let index = 0; index < batch.length; index += 1) {
                const lane = batch[index]!;
                const page = pages[index]!;
                if (!page.ok)
                    return { ok: false, failure: page.failure };
                remaining = Math.max(0, remaining - page.rawRowCount);
                frontier.malformed ||= page.malformedRowCount > 0;
                for (let obsIndex = 0; obsIndex < page.observations.length; obsIndex += 1) {
                    lane.rows.push(page.observations[obsIndex]!.row);
                }
                const advances = page.nextOffsetCandidate !== null && Number.isSafeInteger(page.nextOffsetCandidate) && page.nextOffsetCandidate > lane.offset;
                frontier.nonAdvancing ||= page.hasMore && !advances;
                lane.ended = !page.hasMore || !advances;
                if (advances)
                    lane.offset = page.nextOffsetCandidate!;
            }
            if (frontier.lanes.some((lane) => !lane.ended && lane.head >= lane.rows.length && !queried.has(lane)) && remaining >= nativeLimit) {
                continue;
            }
        }
        // Unknown native heads must be established by a later page before any lower buffered row is returned.
        if (frontier.lanes.some((lane) => !lane.ended && lane.head >= lane.rows.length)) break;
        let lane: Lane | null = null;
        for (let index = 0; index < frontier.lanes.length; index += 1) {
            const entry = frontier.lanes[index]!;
            if (entry.head >= entry.rows.length) continue;
            if (lane === null || compare(entry, lane) < 0) lane = entry;
        }
        if (lane === null)
            break;
        const row = lane.rows[lane.head]!;
        lane.head += 1;
        const locator = buildPosthogEntryLocator(input.origin, lane.teamUuid, row.id);
        if (!locator.ok)
            return { ok: false };
        output.push({ observation: { locator: locator.value, row }, environment: environmentsByTeamUuid.get(lane.teamUuid)! });
    }
    const open = frontier.lanes.some((lane) => !lane.ended || lane.head < lane.rows.length);
    const token = open ? encodeTriagePagingTokenV1({
        ...frontier,
        lanes: frontier.lanes.map(({ head, rows, ...rest }) => ({
            ...rest,
            rows: (head === 0 ? rows : rows.slice(head)).map(wireRow),
        })),
    }) : null;
    if (open && token === null) return { ok: true, overflow: { window: frontier.window, nativeLimit } };
    return { ok: true, observations: output, token, open, malformed: frontier.malformed, nonAdvancing: frontier.nonAdvancing };
}
