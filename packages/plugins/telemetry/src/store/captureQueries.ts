import type { DatabaseCaptureQueriesListInputV1, DatabaseCaptureQueriesListResultV1 } from '@happier-dev/database-protocol';
import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { REQUEST_ANCESTRY_SQL_CTE, REQUEST_EXECUTIONS_SQL_CTES, REQUEST_REPETITION_SQL, REQUEST_SPANS_SQL_CTES } from '../analysis/requests.js';
import { captureQueryShapeRefSql, captureSummaryDisplayTextFields, captureSummaryFields, sizedCapturePage } from './capturePage.js';
import type { CaptureListInput, CaptureSummary } from './capture.js';

type QueryPage = Extract<DatabaseCaptureQueriesListResultV1, { ok: true }>;
type QueryView = Extract<DatabaseCaptureQueriesListInputV1, { queryView: unknown }>['queryView'];
type QueryGroup = NonNullable<QueryPage['groups']>[number];
type QueryGroupRow = Omit<QueryGroup, 'likelyNPlusOne' | 'exampleRequest' | 'shapeRef'> & {
 shapeRef: string | null; likelyNPlusOne: number; traceId: string | null; spanId: string | null; method: string | null; route: string | null;
};

const groupFields = ['shape', 'shapeRef', 'calls', 'p95Ms', 'executionsPerRequest', 'likelyNPlusOne', 'callsite', 'traceId', 'spanId', 'method', 'route'] as const;

// A logical row uses the same wire/app merge as request attribution. Its chronology
// for group examples is the newest source occurrence; execution pages expose the wire row.
const queryExecutions = `
${REQUEST_EXECUTIONS_SQL_CTES}
queryExecutions AS NOT MATERIALIZED (
 SELECT ${captureSummaryFields.filter(field => field !== 'shape' && field !== 'callsite').map(field => `observation.${field}`).join(',')},
 COALESCE(observation.shape,app.shape) AS shape,
 COALESCE(app.callsite,observation.callsite) AS callsite,
 COALESCE(NULLIF(observation.statementKind,'unknown'),app.statementKind,observation.statementKind,'unknown') AS queryStatementKind,
 COALESCE(observation.parameterIdentity,app.parameterIdentity) AS queryParameter,
 COALESCE(app.retryOf,observation.retryOf) AS queryRetry,
 COALESCE(observation.durationMs,0) AS queryDuration,
 CASE WHEN (app.at,app.id) > (observation.at,observation.id) THEN app.at ELSE observation.at END AS latestAt,
 CASE WHEN (app.at,app.id) > (observation.at,observation.id) THEN app.id ELSE observation.id END AS latestId
 FROM logicalExecutions execution JOIN executionEvidence observation USING(id)
 LEFT JOIN executionEvidence app ON app.id = execution.pairedAppId
)
`;

const groupQueries = `
, selectedTraces AS MATERIALIZED (
 SELECT DISTINCT traceId FROM executionEvidence WHERE traceId IS NOT NULL AND traceId <> ''
), captureEvidence AS (
 SELECT summary.id,summary.traceId,summary.spanId,summary.parentSpanId,summary.spanKind,summary.at
 FROM selectedTraces trace CROSS JOIN captureSummaries summary
 WHERE summary.worktree = (SELECT worktree FROM captureScope) AND summary.traceId = trace.traceId
), ${REQUEST_SPANS_SQL_CTES}
${REQUEST_ANCESTRY_SQL_CTE}
attributedQueries AS MATERIALIZED (
 SELECT q.shape,q.queryDuration,q.callsite,q.latestAt,q.latestId,q.queryParameter,
 (${REQUEST_REPETITION_SQL.eligible}) AS repeatableSelect,
 ancestry.traceId,ancestry.spanId,request.endpointMethod AS method,request.endpointRoute AS route
 FROM queryExecutions q LEFT JOIN requestAncestry ancestry ON ancestry.executionId = q.id
 LEFT JOIN captureSummaries request ON request.worktree = (SELECT worktree FROM captureScope) AND request.id = ancestry.requestEvidenceId
 WHERE q.queryStatementKind <> 'control'
),
${REQUEST_REPETITION_SQL.countByRequest}
rankedQueries AS (
 SELECT q.*, COALESCE(r.suspectedNPlusOne,0) AS suspectedNPlusOne,
 COUNT(*) OVER (PARTITION BY q.shape) AS calls,
 ROW_NUMBER() OVER (PARTITION BY q.shape ORDER BY queryDuration) AS durationRank,
 ROW_NUMBER() OVER (PARTITION BY q.shape ORDER BY (callsite IS NULL OR callsite = ''),latestAt DESC,latestId DESC) AS callsiteRank,
 ROW_NUMBER() OVER (PARTITION BY q.shape,q.traceId,q.spanId ORDER BY latestAt DESC,latestId DESC) AS requestRank,
 ROW_NUMBER() OVER (PARTITION BY q.shape ORDER BY
   (q.traceId IS NULL), COALESCE(r.suspectedNPlusOne,0) DESC,
   CASE WHEN r.suspectedNPlusOne THEN r.selectCalls END DESC,
   CASE WHEN r.suspectedNPlusOne THEN r.selectDuration END DESC,
   CASE WHEN NOT COALESCE(r.suspectedNPlusOne,0) THEN (q.route IS NULL OR q.route = '') END,
   CASE WHEN r.suspectedNPlusOne THEN NOT q.repeatableSelect END,
   latestAt DESC, latestId DESC) AS exampleRank
 FROM attributedQueries q LEFT JOIN requestRepetitions r USING(shape,traceId,spanId)
), groups AS (
 SELECT shape,MAX(calls) AS calls,
 MAX(queryDuration) FILTER (WHERE durationRank = CAST((calls * 95 + 99) / 100 AS INTEGER)) AS p95Ms,
 1.0 * COUNT(traceId) / COUNT(*) FILTER (WHERE traceId IS NOT NULL AND requestRank = 1) AS executionsPerRequest,
 MAX(suspectedNPlusOne) AS likelyNPlusOne,
 MAX(NULLIF(callsite,'')) FILTER (WHERE callsiteRank = 1) AS callsite,
 MAX(traceId) FILTER (WHERE exampleRank = 1) AS traceId,
 MAX(spanId) FILTER (WHERE exampleRank = 1) AS spanId,
 MAX(method) FILTER (WHERE exampleRank = 1) AS method,
 MAX(route) FILTER (WHERE exampleRank = 1) AS route
 FROM rankedQueries GROUP BY shape
), orderedGroups AS (
 SELECT *, CASE WHEN shape GLOB ('*[' || char(0xE000) || '-' || char(0x10FFFF) || ']*') THEN (
   WITH RECURSIVE sortKey(tail,key) AS (
    SELECT shape,''
    UNION ALL
    SELECT substr(tail,2),key || char(CASE
     WHEN unicode(tail) >= 0x10000 THEN unicode(tail) - 0x10000 + 0xD800
     WHEN unicode(tail) >= 0xE000 THEN unicode(tail) + 0x100000
     ELSE unicode(tail) END)
    FROM sortKey WHERE tail <> ''
   )
   SELECT key FROM sortKey WHERE tail = ''
  ) ELSE shape END AS shapeOrder
 FROM groups
)
`;

/** Retained summaries stay in SQLite. Each demand projects only the selected page and a continuation bit. */
export async function readCaptureQueryPage(db: DaemonDatabase,
 { worktree, databaseMember, limit, before, since, until, traceId }: Pick<CaptureListInput, 'worktree' | 'limit' | 'before' | 'since' | 'until' | 'traceId'> &
  Required<Pick<CaptureListInput, 'databaseMember'>>,
 view: QueryView,
 signal?: AbortSignal,
): Promise<Pick<QueryPage, 'items' | 'groups' | 'nextGroupOffset' | 'nextCursor'>> {
 signal?.throwIfAborted();
 const member = createCanonicalJsonSigningInput(databaseMember);
 const params: (string | number | null)[] = [worktree, member];
 const filters = ["kind = 'query'", "source IN ('wire','otlp')", 'worktree = (SELECT worktree FROM captureScope)',
  'databaseMemberKey = (SELECT member FROM captureScope)'];
 const peerFilters = ["peer.kind = 'query'", "peer.source IN ('wire','otlp')",
  'peer.worktree = (SELECT worktree FROM captureScope)',
  'peer.databaseMemberKey = (SELECT member FROM captureScope)',
  'peer.traceId = identity.traceId', 'peer.spanId = identity.spanId', 'peer.executionIdentity = identity.executionIdentity'];
 if (since !== undefined) {
  const bound = `?${params.length + 1}`;
  filters.push(`at >= ${bound}`);
  peerFilters.push(`peer.at >= ${bound}`);
  params.push(since);
 }
 if (until !== undefined) {
  const bound = `?${params.length + 1}`;
  filters.push(`at < ${bound}`);
  peerFilters.push(`peer.at < ${bound}`);
  params.push(until);
 }
 if (traceId) { filters.push(`traceId = ?${params.length + 1}`); params.push(traceId); }
 const scope = `WITH RECURSIVE captureScope AS (SELECT ? AS worktree, ? AS member),
 scopedQueries AS NOT MATERIALIZED (SELECT ${captureSummaryFields.join(',')} FROM captureSummaries WHERE ${filters.join(' AND ')})`;
 const size = Math.min(limit, limits.maximumResultRows);
 if (view.kind === 'groups') {
  const offset = view.offset ?? 0;
  // Keep the existing JS UTF-16 tie order when paging Unicode identifier shapes.
  const order = 'calls DESC,shape IS NULL,shapeOrder';
  const pageLimit = `?${params.length + 1}`;
  const statement = `${scope}, executionEvidence AS MATERIALIZED (SELECT * FROM scopedQueries),
   ${queryExecutions}${groupQueries}, selectedGroups AS MATERIALIZED (
    SELECT * FROM orderedGroups ORDER BY ${order} LIMIT (${pageLimit} + 1) OFFSET ?
   ), candidates AS MATERIALIZED (
    SELECT selectedGroups.*, ${captureQueryShapeRefSql('selectedGroups.shape', '(SELECT worktree FROM captureScope)',
     '(SELECT member FROM captureScope)')} AS shapeRef FROM selectedGroups
   ) ${sizedCapturePage(groupFields, pageLimit, order, captureSummaryDisplayTextFields)}`;
  const rows = await db.query<QueryGroupRow & { hasOlder: number }>(statement, [...params, size, offset, limits.maximumResultBytes]);
  signal?.throwIfAborted();
  const groups = rows.map(({ hasOlder, shapeRef, likelyNPlusOne, traceId, spanId, method, route, ...group }): QueryGroup => ({
   ...group, ...(shapeRef === null ? {} : { shapeRef }),
   likelyNPlusOne: Boolean(likelyNPlusOne), exampleRequest: traceId && spanId ? { traceId, spanId, method, route } : null,
  }));
  return { items: [], groups, ...(rows[0]?.hasOlder === 1 && { nextGroupOffset: offset + groups.length }) };
 }
 const after = before ? `(at,id) < (?${params.length + 2},?${params.length + 3})` : '1';
 const shapeParameter = `?${params.length + 1}`;
 const shapeIndex = params.length;
 params.push('shapeRef' in view ? view.shapeRef : view.shape);
 if (before) params.push(before.at, before.id);
 const pageLimit = `?${params.length + 1}`;
 const order = 'at DESC,id DESC';
 // Expand only matching shapes to their identity peers before choosing a wire row.
 // A tagged app observation after the cursor can still contribute its shape to an older wire row.
 // Equality against an unresolved reference yields no matches, including for
 // the separate null-shape group. Resolve references within the admitted member.
 const referenceMatch = `shape = (SELECT shape FROM captureSummaries WHERE worktree = (SELECT worktree FROM captureScope)
  AND databaseMemberKey = (SELECT member FROM captureScope) AND kind = 'query' AND id = ${shapeParameter})`;
 const executionStatement = (match: string) => `${scope},
 matching AS MATERIALIZED (
  SELECT * FROM scopedQueries WHERE ${match} AND (${after} OR (source = 'otlp' AND executionIdentity <> ''))
 ),
 executionEvidence AS MATERIALIZED (
  SELECT * FROM matching
  UNION
  SELECT ${captureSummaryFields.map(field => `peer.${field}`).join(',')} FROM (SELECT DISTINCT traceId,spanId,executionIdentity FROM matching
    WHERE traceId <> '' AND spanId <> '' AND executionIdentity <> '') identity
  CROSS JOIN captureSummaries peer INDEXED BY captureTrace
  WHERE ${peerFilters.join(' AND ')}
 ), ${queryExecutions}, candidates AS MATERIALIZED (
  SELECT ${captureSummaryFields.join(',')} FROM queryExecutions
   WHERE ${match} AND queryStatementKind <> 'control' AND ${after}
   ORDER BY ${order} LIMIT (${pageLimit} + 1))
 ${sizedCapturePage(captureSummaryFields, pageLimit, order, captureSummaryDisplayTextFields)}`;
 const bindings = [...params, size, limits.maximumResultBytes];
 const statement = executionStatement('shapeRef' in view ? referenceMatch : `shape IS ${shapeParameter}`);
 const queryBytes = bindings.reduce<number>((total, value) => total
  + (typeof value === 'string' ? Buffer.byteLength(value) : value === null ? 1 : 8), Buffer.byteLength(statement));
 type ExecutionRow = Pick<CaptureSummary, typeof captureSummaryFields[number]> & { hasOlder: number };
 const rows = queryBytes <= limits.maximumInputBytes
  ? await db.query<ExecutionRow>(statement, bindings)
  : 'shapeRef' in view ? [] : await db.transaction(async tx => {
    // A stored shape may fit its INSERT but exceed the same input limit alongside
    // the CTE text. Resolve it by indexed identity in the page's transaction.
    const lookup = `SELECT id FROM captureSummaries WHERE worktree = ? AND databaseMemberKey = ?
     AND kind = 'query' AND shape = ? LIMIT 1`;
    const lookupBytes = Buffer.byteLength(lookup) + Buffer.byteLength(worktree) + Buffer.byteLength(member)
     + (view.shape === null ? 1 : Buffer.byteLength(view.shape));
    // Inserting that shape requires these same values plus more bytes than the lookup.
    if (lookupBytes > limits.maximumInputBytes) return [];
    const [match] = await tx.query<{ id: string }>(lookup, [worktree, member, view.shape]);
    if (!match) return [];
    bindings[shapeIndex] = match.id;
    return tx.query<ExecutionRow>(executionStatement(referenceMatch), bindings);
   }, { signal });
 signal?.throwIfAborted();
 const items = rows.map(({ hasOlder, ...item }) => item);
 const last = items.at(-1);
 return { items, ...(last && rows[0]?.hasOlder === 1 && { nextCursor: { id: last.id, at: last.at } }) };
}
