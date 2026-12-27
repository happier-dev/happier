import type { DatabaseCaptureLogCorrelationV1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import type { createCaptureStore, CaptureListInput, CaptureSummary, CaptureEndpointListInput, CaptureEndpointSummary as StoredEndpointSummary } from './store/capture.js';
import { analyzeRequestQueries, captureDatabaseExecutionEvidence, type DatabaseExecutionEvidence, type RequestSpanEvidence } from './analysis/requests.js';
export type { CaptureEndpointCursor } from './store/capture.js';
export type CaptureEndpointSummary = StoredEndpointSummary & Readonly<{ errorRate: number | null }>;

/** A ratio over the observed request window, not a whole-service failure estimate. */
export function observedEndpointErrorRate(input: Pick<StoredEndpointSummary, 'requestCount' | 'errorCount'>): number | null {
    return input.requestCount === 0 ? null : input.errorCount / input.requestCount;
}

function readSpanEvidence(summary: Pick<CaptureSummary, 'traceId' | 'spanId' | 'spanKind' | 'parentSpanId'>): RequestSpanEvidence | undefined {
    if (!summary.traceId || !summary.spanId || summary.spanKind == null) return undefined;
    return { traceId: summary.traceId, spanId: summary.spanId, kind: summary.spanKind,
        ...(summary.parentSpanId ? { parentSpanId: summary.parentSpanId } : {}) };
}

function evidence(summaries: readonly CaptureSummary[]): { spans: RequestSpanEvidence[]; queries: DatabaseExecutionEvidence[] } {
    const spans: RequestSpanEvidence[] = [];
    const queries: DatabaseExecutionEvidence[] = [];
    for (const summary of summaries) {
        const span = readSpanEvidence(summary);
        if (span) spans.push(span);
        const query = captureDatabaseExecutionEvidence(summary);
        if (query) queries.push(query);
    }
    return { spans, queries };
}

export function analyzeCaptureQueryRepetitions(summaries: readonly CaptureSummary[]) {
    const { spans, queries } = evidence(summaries);
    return analyzeRequestQueries(spans, queries);
}

function analyzeWorktreeQueryRepetitions(spans: readonly RequestSpanEvidence[], queries: readonly DatabaseExecutionEvidence[],
    keys: ReadonlyMap<string, string>) {
    const byMember = new Map<string, DatabaseExecutionEvidence[]>();
    for (const query of queries) {
        const key = keys.get(query.observationId);
        if (key === undefined) continue;
        const member = byMember.get(key);
        if (member) member.push(query);
        else byMember.set(key, [query]);
    }
    return [...byMember].flatMap(([key, member]) => {
        const databaseTarget = DatabaseWorktreeTargetV1Schema.parse(JSON.parse(key));
        return analyzeRequestQueries(spans, member).map(repetition => ({ ...repetition, databaseTarget }));
    });
}

export function analyzeCaptureWorktreeRepetitions(summaries: readonly CaptureSummary[], keys: ReadonlyMap<string, string>) {
    const { spans, queries } = evidence(summaries);
    return analyzeWorktreeQueryRepetitions(spans, queries, keys);
}

export function createCaptureReader(store: ReturnType<typeof createCaptureStore>) {
    async function pages(input: Omit<CaptureListInput, 'limit' | 'before'>, pageSize: number, signal?: AbortSignal): Promise<CaptureSummary[]> {
        const result: CaptureSummary[] = [];
        let before: CaptureListInput['before'];
        do {
            signal?.throwIfAborted();
            const page = await store.listPage({ ...input, limit: pageSize, before });
            result.push(...page.items);
            before = page.nextCursor;
        } while (before);
        return result;
    }
    return {
        groupedQueries: store.groupedQueries,
        requests(input: Omit<CaptureListInput, 'kind' | 'spanKind'>): Promise<readonly CaptureSummary[]> {
            return store.list({ ...input, kind: 'span', spanKind: 2 });
        },
        async trace(input: Pick<CaptureListInput, 'worktree' | 'databaseMember' | 'applicationEvidenceOnly'> & {
            traceId: string; pageSize: number; includeWorktreeRepetitions?: boolean;
        }, signal?: AbortSignal) {
            const { worktree, traceId, databaseMember, applicationEvidenceOnly, pageSize } = input;
            const summaries = await pages({ worktree, traceId, applicationEvidenceOnly, ...(databaseMember && { databaseMember, kind: 'query' }) }, pageSize, signal);
            // Database scope restricts visible SQL. Retention belongs to the whole trace in this source partition.
            const retained = summaries.length > 0 || (databaseMember !== undefined && await store.hasRetainedTrace(worktree, traceId));
            const { spans: visibleSpans, queries } = evidence(summaries);
            // Scoped SQL can use the retained request identity and time. Its application fields stay outside the scope.
            const needRequestSpans = Boolean(databaseMember && queries.length);
            const needWireKeys = Boolean(input.includeWorktreeRepetitions && queries.some(query => query.source === 'wire'));
            const [scopedSpans, wireMemberKeys] = await Promise.all([
                needRequestSpans ? store.requestSpans(worktree, traceId, pageSize) : Promise.resolve(undefined),
                needWireKeys ? store.traceDatabaseMemberKeys(worktree, traceId, 'wire') : Promise.resolve(undefined),
            ]);
            const spans = scopedSpans ? scopedSpans.flatMap(summary => readSpanEvidence(summary) ?? []) : visibleSpans;
            const spanObservations = new Map<string, string>();
            const slowChildSpans: CaptureSummary[] = [];
            for (const summary of summaries) {
                if (summary.source !== 'otlp' || (summary.kind !== 'span' && summary.kind !== 'query') || !summary.spanId) continue;
                spanObservations.set(summary.spanId, summary.id);
                // Missing parents can reflect sampled/incomplete telemetry; retain those observed children.
                if (summary.parentSpanId && summary.durationMs !== null && summary.durationMs !== undefined) slowChildSpans.push(summary);
            }
            // Child durations can overlap. Ordering exposes individual slow spans without summing wall time.
            slowChildSpans.sort((left, right) => right.durationMs! - left.durationMs! || left.id.localeCompare(right.id));
            const logCorrelations: DatabaseCaptureLogCorrelationV1[] = summaries.filter(summary => summary.kind === 'log').map(log => ({
                logId: log.id, traceId: input.traceId, spanId: log.spanId ?? null,
                spanObservationId: log.spanId ? spanObservations.get(log.spanId) ?? null : null,
            }));
            const worktreeRepetitions = input.includeWorktreeRepetitions
                ? wireMemberKeys
                    ? analyzeWorktreeQueryRepetitions(spans, queries, wireMemberKeys)
                    : []
                : undefined;
            return { worktree: input.worktree, traceId: input.traceId, retained, summaries, repeatedQueries: analyzeRequestQueries(spans, queries),
                slowChildSpans, logCorrelations, worktreeRepetitions, scopedSpans };
        },
        async endpoints(input: CaptureEndpointListInput & { pageSize: number }): Promise<readonly CaptureEndpointSummary[]> {
            return (await store.endpoints(input)).map(endpoint => ({ ...endpoint, errorRate: observedEndpointErrorRate(endpoint) }));
        },
        detail: store.detail,
    };
}
