import type { DatabaseCaptureLogCorrelationV1, DatabaseCaptureQueriesListInputV1, DatabaseCaptureQueriesListResultV1 } from '@happier-dev/database-protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import type { createCaptureStore, CaptureListInput, CaptureSummary, CaptureEndpointListInput, CaptureEndpointSummary as StoredEndpointSummary } from './store/capture.js';
import { analyzeAttributedRequestQueries, analyzeRequestQueries, attributeDatabaseExecutions, captureDatabaseExecutionEvidence, type AttributedDatabaseExecution, type DatabaseExecutionEvidence, type RequestSpanEvidence } from './analysis/requests.js';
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

type QueryListResult = Extract<DatabaseCaptureQueriesListResultV1, { ok: true }>;
type QueryView = Extract<DatabaseCaptureQueriesListInputV1, { queryView: unknown }>['queryView'];
type QueryGroup = NonNullable<QueryListResult['groups']>[number];

function queryResultPage<T>(items: readonly T[], limit: number): T[] {
    const page: T[] = [];
    let bytes = 0;
    for (const item of items) {
        const size = Buffer.byteLength(JSON.stringify(item)) + (page.length ? 1 : 0);
        if (page.length >= Math.min(limit, limits.maximumResultRows)
            || (page.length > 0 && bytes + size > limits.maximumResultBytes)) break;
        page.push(item);
        bytes += size;
    }
    return page;
}

const requestKey = (traceId: string, spanId: string) => JSON.stringify([traceId, spanId]);

function summarizeQueryGroups(executions: readonly AttributedDatabaseExecution[]): QueryGroup[] {
    const byShape = new Map<string | null, AttributedDatabaseExecution[]>();
    const suspected = new Map<string, { traceId: string; requestSpanId: string }>();
    for (const finding of analyzeAttributedRequestQueries(executions)) {
        if (finding.kind === 'suspected_n_plus_one' && !suspected.has(finding.shape)) suspected.set(finding.shape, finding);
    }
    for (const execution of executions) {
        const shape = execution.evidence.shape;
        const group = byShape.get(shape);
        if (group) group.push(execution);
        else byShape.set(shape, [execution]);
    }
    const groups: QueryGroup[] = [];
    for (const [shape, group] of byShape) {
        const durations = group.map(row => row.evidence.durationMs).sort((a, b) => a - b);
        const finding = shape === null ? undefined : suspected.get(shape);
        const requests = new Map<string, RequestSpanEvidence>();
        let attributedCalls = 0;
        let example: RequestSpanEvidence | undefined;
        for (const { request } of group) {
            if (!request) continue;
            const key = requestKey(request.traceId, request.spanId);
            requests.set(key, request);
            attributedCalls++;
            if (!example || (!example.route && request.route)) example = request;
        }
        if (finding) example = requests.get(requestKey(finding.traceId, finding.requestSpanId));
        groups.push({
            shape, calls: group.length, p95Ms: durations[Math.ceil(durations.length * 0.95) - 1]!,
            executionsPerRequest: requests.size ? attributedCalls / requests.size : null,
            likelyNPlusOne: finding !== undefined,
            callsite: group.find(row => row.evidence.callsite)?.evidence.callsite ?? null,
            exampleRequest: example ? { traceId: example.traceId, spanId: example.spanId,
                method: example.method ?? null, route: example.route ?? null } : null,
        });
    }
    // Sort by volume, then by exact shape for a deterministic continuation.
    return groups.sort((a, b) => b.calls - a.calls
        || (a.shape === null ? 1 : b.shape === null ? -1 : a.shape < b.shape ? -1 : 1));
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
        async groupedQueries(
            { limit, before, ...scope }: CaptureListInput & Required<Pick<CaptureListInput, 'databaseMember'>>,
            view: QueryView, signal?: AbortSignal,
        ): Promise<Pick<QueryListResult, 'items' | 'groups' | 'nextGroupOffset' | 'nextCursor'>> {
            const summaries = await pages({ ...scope, kind: 'query' }, limits.maximumResultRows, signal);
            const queries = summaries.flatMap(summary => captureDatabaseExecutionEvidence(summary) ?? []);
            const spans: RequestSpanEvidence[] = [];
            if (view.kind === 'groups') {
                const traces = [...new Set(queries.flatMap(query => query.traceId ?? []))];
                // Normalized capture trace IDs are 32 hex digits, as in the finding store's batched reads.
                for (let offset = 0; offset < traces.length; offset += limits.maximumResultRows) {
                    const traceRows = await pages({ worktree: scope.worktree,
                        requestEvidenceTraceIds: traces.slice(offset, offset + limits.maximumResultRows) }, limits.maximumResultRows, signal);
                    for (const summary of traceRows) {
                        const span = readSpanEvidence(summary);
                        if (span) spans.push({ ...span, method: summary.endpointMethod ?? undefined, route: summary.endpointRoute ?? undefined });
                    }
                }
            }
            const executions = attributeDatabaseExecutions(spans, queries)
                .filter(row => row.evidence.statementKind !== 'control');
            if (view.kind === 'groups') {
                const groups = summarizeQueryGroups(executions);
                const offset = view.offset ?? 0;
                const page = queryResultPage(groups.slice(offset), limit);
                const next = offset + page.length;
                return { items: [], groups: page, ...(next < groups.length && { nextGroupOffset: next }) };
            }
            const byId = new Map(summaries.map(summary => [summary.id, summary]));
            const matching = executions.flatMap(({ evidence: execution }) => {
                if (execution.shape !== view.shape) return [];
                const row = byId.get(execution.observationId)!;
                return [{ ...row, shape: execution.shape, callsite: execution.callsite ?? null }];
            });
            matching.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
            const remaining = before ? matching.filter(row => row.at < before.at || (row.at === before.at && row.id < before.id)) : matching;
            const items = queryResultPage(remaining, limit);
            const last = items.at(-1);
            return { items, ...(last && items.length < remaining.length && { nextCursor: { at: last.at, id: last.id } }) };
        },
        requests(input: Omit<CaptureListInput, 'kind' | 'spanKind'>): Promise<readonly CaptureSummary[]> {
            return store.list({ ...input, kind: 'span', spanKind: 2 });
        },
        async trace(input: Pick<CaptureListInput, 'worktree' | 'databaseMember' | 'applicationEvidenceOnly'> & {
            traceId: string; pageSize: number; includeWorktreeRepetitions?: boolean;
        }) {
            const { worktree, traceId, databaseMember, applicationEvidenceOnly, pageSize } = input;
            const summaries = await pages({ worktree, traceId, applicationEvidenceOnly, ...(databaseMember && { databaseMember, kind: 'query' }) }, pageSize);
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
