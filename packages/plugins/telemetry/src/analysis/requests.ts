import type { DatabaseCaptureSummaryV1 } from '@happier-dev/database-protocol';

export interface RequestSpanEvidence {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    kind: number;
    method?: string;
    route?: string;
}

export function readSpanEvidence(summary: Pick<DatabaseCaptureSummaryV1, 'traceId' | 'spanId' | 'spanKind' | 'parentSpanId'>): RequestSpanEvidence | undefined {
    if (!summary.traceId || !summary.spanId || summary.spanKind == null) return undefined;
    return { traceId: summary.traceId, spanId: summary.spanId, kind: summary.spanKind,
        ...(summary.parentSpanId ? { parentSpanId: summary.parentSpanId } : {}) };
}

export interface DatabaseExecutionEvidence {
    observationId: string;
    source: 'wire' | 'otlp';
    traceId?: string;
    spanId?: string;
    parentSpanId?: string;
    /** Supplied producer identity for one execution, never shape or time. */
    executionIdentity?: string;
    retryOf?: string;
    shape: string | null;
    shapeRef?: string;
    statementKind: 'select' | 'control' | 'other' | 'unknown';
    parameterIdentity?: string;
    durationMs: number;
    callsite?: string;
}

export interface RepeatedQueryEvidence {
    traceId: string;
    requestSpanId: string;
    shape: string;
    shapeRef?: string;
    kind: 'suspected_n_plus_one' | 'duplicate_work';
    repetitionCount: number;
    totalDatabaseTimeMs: number;
    observationIds: readonly string[];
    callsites: readonly string[];
    explanation: string;
}

export interface LogicalDatabaseExecution {
    evidence: DatabaseExecutionEvidence;
    observationIds: string[];
}

export interface AttributedDatabaseExecution extends LogicalDatabaseExecution {
    request: RequestSpanEvidence | undefined;
}

export function captureDatabaseExecutionEvidence(summary: DatabaseCaptureSummaryV1, shapeRef?: string): DatabaseExecutionEvidence | undefined {
    if (summary.kind !== 'query' || summary.source === 'capture') return undefined;
    return { observationId: summary.id, source: summary.source,
        traceId: summary.traceId ?? undefined, spanId: summary.spanId ?? undefined,
        parentSpanId: summary.parentSpanId ?? undefined, executionIdentity: summary.executionIdentity ?? undefined,
        retryOf: summary.retryOf ?? undefined, shape: summary.shape ?? null, shapeRef, statementKind: summary.statementKind ?? 'unknown',
        parameterIdentity: summary.parameterIdentity ?? undefined, durationMs: summary.durationMs ?? 0, callsite: summary.callsite ?? undefined,
    };
}

export function countCapturedQueryExecutions(summaries: readonly DatabaseCaptureSummaryV1[]): number {
    const queries: DatabaseExecutionEvidence[] = [];
    for (const summary of summaries) {
        const query = captureDatabaseExecutionEvidence(summary);
        if (query) queries.push(query);
    }
    return correlateDatabaseExecutions(queries).length;
}

/** Only explicit trace/span plus execution identity can combine independent source observations. */
export function correlateDatabaseExecutions(executions: readonly DatabaseExecutionEvidence[]): readonly LogicalDatabaseExecution[] {
    const tagged = new Map<string, LogicalDatabaseExecution[]>();
    const observations = executions.map(evidence => {
        const logical = { evidence, observationIds: [evidence.observationId] };
        const identity = evidence.executionIdentity && evidence.traceId && evidence.spanId
            ? JSON.stringify([evidence.traceId, evidence.spanId, evidence.executionIdentity]) : undefined;
        if (identity) {
            const group = tagged.get(identity);
            if (group) group.push(logical);
            else tagged.set(identity, [logical]);
        }
        return logical;
    });
    const paired = new Set<LogicalDatabaseExecution>();
    for (const group of tagged.values()) {
        // A cached statement or reused tag can name several executions. It does not prove a pair.
        const [first, second] = group;
        if (group.length !== 2 || !first || !second || first.evidence.source === second.evidence.source) continue;
        const [wire, app] = first.evidence.source === 'wire' ? [first.evidence, second.evidence] : [second.evidence, first.evidence];
        first.observationIds.push(second.evidence.observationId);
        first.evidence = {
            ...app, ...wire,
            shape: wire.shape ?? app.shape,
            shapeRef: wire.shape === null ? app.shapeRef : wire.shapeRef,
            statementKind: wire.statementKind === 'unknown' ? app.statementKind : wire.statementKind,
            parameterIdentity: wire.parameterIdentity ?? app.parameterIdentity,
            callsite: app.callsite ?? wire.callsite,
            parentSpanId: app.parentSpanId ?? wire.parentSpanId,
            retryOf: app.retryOf ?? wire.retryOf,
        };
        paired.add(second);
    }
    return observations.filter(observation => !paired.has(observation));
}

function requestResolver<Span extends RequestSpanEvidence>(spans: readonly Span[]) {
    const byTrace = new Map<string, Map<string, Span>>();
    for (const span of spans) {
        let trace = byTrace.get(span.traceId);
        if (!trace) { trace = new Map(); byTrace.set(span.traceId, trace); }
        trace.set(span.spanId, span);
    }
    const resolved = new Map<Span, Span | undefined>();
    return (execution: Pick<DatabaseExecutionEvidence, 'traceId' | 'spanId' | 'parentSpanId'>): Span | undefined => {
        if (!execution.traceId) return undefined;
        const trace = byTrace.get(execution.traceId);
        if (!trace) return undefined;
        let current = (execution.spanId ? trace.get(execution.spanId) : undefined)
            ?? (execution.parentSpanId ? trace.get(execution.parentSpanId) : undefined);
        const path: Span[] = [];
        const seen = new Set<Span>();
        let root: Span | undefined;
        while (current && !seen.has(current)) {
            if (resolved.has(current)) { root = resolved.get(current); break; }
            seen.add(current);
            path.push(current);
            if (current.kind === 2) { root = current; break; }
            current = current.parentSpanId ? trace.get(current.parentSpanId) : undefined;
        }
        for (const item of path) resolved.set(item, root);
        return root;
    };
}

/** A log identifies a request through its span ancestry. A trace can hold several requests. */
export function resolveCapturedLogRequest(log: DatabaseCaptureSummaryV1, summaries: readonly DatabaseCaptureSummaryV1[]): DatabaseCaptureSummaryV1 | undefined {
    if (!log.traceId || !log.spanId) return undefined;
    const spans = summaries.flatMap(summary => {
        const span = summary.kind === 'log' ? undefined : readSpanEvidence(summary);
        return span ? [{ ...span, summary }] : [];
    });
    const request = requestResolver(spans)({ traceId: log.traceId, spanId: log.spanId })?.summary;
    return request?.endpointMethod && request.endpointRoute ? request : undefined;
}

/** Shared request attribution for repeated-query evidence and endpoint database contribution. */
export function attributeDatabaseExecutions(spans: readonly RequestSpanEvidence[], executions: readonly DatabaseExecutionEvidence[]): readonly AttributedDatabaseExecution[] {
    const resolve = requestResolver(spans);
    return correlateDatabaseExecutions(executions).map(logical => ({ ...logical, request: resolve(logical.evidence) }));
}

/** SQLite boundary projection of the same attribution rules. captureEvidence is
 * summary metadata in the selected requests' traces. Like the in-memory reader,
 * one wire/OTLP pair uses wire timing and the application parent. Ambiguous tags
 * retain every source observation. UNION terminates ancestry cycles just as requestResolver's seen set.
 * Materialize spans, top-down span->request ancestry, and executions once so
 * joining executions cannot rescan window functions or walk O(Q*D) chains bottom-up.
 * The store supplies captureEvidence; this projection never reads detail bodies. */
export const REQUEST_SPANS_SQL_CTES = `
requestSpanVersions AS (
 SELECT id,traceId,spanId,parentSpanId,spanKind,
 ROW_NUMBER() OVER (PARTITION BY traceId,spanId ORDER BY at,id) AS version
 FROM captureEvidence WHERE traceId IS NOT NULL AND traceId <> '' AND spanId IS NOT NULL AND spanId <> '' AND spanKind IS NOT NULL
),
requestSpans AS MATERIALIZED (SELECT id,traceId,spanId,parentSpanId,spanKind FROM requestSpanVersions WHERE version = 1),
`;

/** Nearest server span for each logical execution; shared by queries, costs, and exception occurrences. */
export const REQUEST_ANCESTRY_SQL_CTE = `spanToRequest(traceId,spanId,requestSpanId,requestEvidenceId) AS (
 SELECT traceId,spanId,spanId,id FROM requestSpans WHERE spanKind = 2
 UNION
 SELECT child.traceId,child.spanId,ancestry.requestSpanId,ancestry.requestEvidenceId
 FROM spanToRequest ancestry
 JOIN requestSpans child ON child.traceId = ancestry.traceId AND child.parentSpanId = ancestry.spanId
 WHERE child.spanKind <> 2
),
resolvedSpanRequests AS MATERIALIZED (SELECT traceId,spanId,requestSpanId,requestEvidenceId FROM spanToRequest),
requestAncestry(executionId,durationMs,traceId,spanId,requestEvidenceId,spanKind) AS (
 SELECT execution.id,execution.durationMs,resolved.traceId,resolved.requestSpanId,resolved.requestEvidenceId,2
 FROM logicalExecutions execution
 LEFT JOIN requestSpans own ON own.traceId = execution.traceId AND own.spanId = execution.spanId
 JOIN resolvedSpanRequests resolved ON resolved.traceId = execution.traceId
  AND resolved.spanId = CASE WHEN own.spanId IS NOT NULL THEN execution.spanId ELSE execution.knownParentSpanId END
),
`;

/** The caller supplies executionEvidence from the admitted query scope. */
export const REQUEST_EXECUTIONS_SQL_CTES = `
linkedExecutions AS (
 SELECT id,traceId,spanId,parentSpanId,source,durationMs,executionIdentity,
 COUNT(*) OVER executionGroup AS candidateCount,
 COUNT(*) FILTER (WHERE source = 'wire') OVER executionGroup AS wireCount,
 MAX(id) FILTER (WHERE source = 'otlp') OVER executionGroup AS pairedAppId,
 ROW_NUMBER() OVER (
  executionGroup ORDER BY source DESC
 ) AS timingOrder,
 FIRST_VALUE(parentSpanId) OVER (
  executionGroup ORDER BY parentSpanId IS NULL,source
 ) AS pairedParentSpanId
 FROM executionEvidence
 WHERE kind = 'query' AND source IN ('wire','otlp')
  AND traceId IS NOT NULL AND traceId <> '' AND spanId IS NOT NULL AND spanId <> '' AND executionIdentity IS NOT NULL AND executionIdentity <> ''
 WINDOW executionGroup AS (PARTITION BY traceId,spanId,executionIdentity)
),
logicalExecutions AS MATERIALIZED (
 SELECT id,traceId,spanId,CASE WHEN candidateCount = 2 AND wireCount = 1 THEN pairedParentSpanId ELSE parentSpanId END AS knownParentSpanId,
 COALESCE(durationMs,0) AS durationMs, CASE WHEN candidateCount = 2 AND wireCount = 1 THEN pairedAppId END AS pairedAppId
 FROM linkedExecutions WHERE timingOrder = 1 OR candidateCount <> 2 OR wireCount <> 1
 UNION ALL
 SELECT id,traceId,spanId,parentSpanId AS knownParentSpanId,COALESCE(durationMs,0) AS durationMs,NULL
 FROM executionEvidence
 WHERE kind = 'query' AND source IN ('wire','otlp')
  AND (traceId IS NULL OR traceId = '' OR spanId IS NULL OR spanId = '' OR executionIdentity IS NULL OR executionIdentity = '')
),`;

export const REQUEST_DATABASE_TIME_SQL_CTES = `
${REQUEST_SPANS_SQL_CTES}
executionEvidence AS (SELECT * FROM captureEvidence),
${REQUEST_EXECUTIONS_SQL_CTES}
${REQUEST_ANCESTRY_SQL_CTE}
requestDatabaseTimes AS (
 SELECT traceId,spanId,SUM(durationMs) AS databaseTimeMs FROM requestAncestry WHERE spanKind = 2 GROUP BY traceId,spanId
)`;

export function analyzeRequestQueries(
    spans: readonly RequestSpanEvidence[],
    executions: readonly DatabaseExecutionEvidence[],
): readonly RepeatedQueryEvidence[] {
    return analyzeAttributedRequestQueries(attributeDatabaseExecutions(spans, executions));
}

const repeatedSelect = { statementKind: 'select', retryIdentity: '' } as const;
const distinctParametersForSuspectedNPlusOne = 2;

/** The indexed query page uses the same SELECT, retry, and parameter evidence policy as the trace. */
export const REQUEST_REPETITION_SQL = {
    eligible: `queryStatementKind = '${repeatedSelect.statementKind}' AND COALESCE(queryRetry,'') = '${repeatedSelect.retryIdentity}'`,
    countByRequest: `
requestRepetitions AS (
 SELECT shape, traceId, spanId,
 COUNT(*) AS selectCalls, SUM(queryDuration) AS selectDuration,
 (COUNT(DISTINCT queryParameter) >= ${distinctParametersForSuspectedNPlusOne} OR COUNT(*) > 1 AND COUNT(queryParameter) < COUNT(*)) AS suspectedNPlusOne
 FROM attributedQueries WHERE traceId IS NOT NULL AND shape <> '' AND repeatableSelect
 GROUP BY shape,traceId,spanId
),`,
} as const;

/** Classify the same logical executions used by the grouped query read. */
export function analyzeAttributedRequestQueries(executions: readonly AttributedDatabaseExecution[]): readonly RepeatedQueryEvidence[] {
    const grouped = new Map<string, { request: RequestSpanEvidence; shape: string; shapeRef?: string; executions: LogicalDatabaseExecution[] }>();
    for (const logical of executions) {
        const execution = logical.evidence;
        if (execution.statementKind !== repeatedSelect.statementKind || !execution.shape
            || (execution.retryOf ?? '') !== repeatedSelect.retryIdentity) continue;
        const request = logical.request;
        if (!request) continue;
        const { shape, shapeRef } = execution;
        const key = JSON.stringify([request.traceId, request.spanId, shapeRef ?? null, shapeRef === undefined ? shape : null]);
        let group = grouped.get(key);
        if (!group) { group = { request, shape, shapeRef, executions: [] }; grouped.set(key, group); }
        group.executions.push(logical);
    }
    const result: RepeatedQueryEvidence[] = [];
    for (const { request, shape, shapeRef, executions: group } of grouped.values()) {
        if (group.length < 2) continue;
        const parameterIdentities = new Set(group.map(item => item.evidence.parameterIdentity).filter(value => value !== undefined));
        const allParametersKnown = group.every(item => item.evidence.parameterIdentity !== undefined);
        // Most instrumentations send a statement without its bound values. Only known equal values rule the suspicion out.
        const kind = allParametersKnown && parameterIdentities.size < distinctParametersForSuspectedNPlusOne
            ? 'duplicate_work' : 'suspected_n_plus_one';
        result.push({
            traceId: request.traceId, requestSpanId: request.spanId, shape, kind, ...(shapeRef === undefined ? {} : { shapeRef }),
            repetitionCount: group.length,
            totalDatabaseTimeMs: group.reduce((sum, item) => sum + item.evidence.durationMs, 0),
            observationIds: group.flatMap(item => item.observationIds),
            callsites: [...new Set(group.flatMap(item => item.evidence.callsite ? [item.evidence.callsite] : []))],
            explanation: kind === 'duplicate_work'
                ? 'Repeated SELECT shape within one request with identical parameter evidence.'
                : parameterIdentities.size >= distinctParametersForSuspectedNPlusOne
                    ? 'Repeated SELECT shape within one request with distinct parameter evidence; ORM association behavior is unproven.'
                    : 'Repeated SELECT shape within one request; the application did not send its parameter values, so they may be equal.',
        });
    }
    // Severity and automation admission remain with the finding owner; this is supporting evidence only.
    return result.sort((left, right) => right.repetitionCount - left.repetitionCount
        || right.totalDatabaseTimeMs - left.totalDatabaseTimeMs);
}
