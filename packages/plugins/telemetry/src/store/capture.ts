import { DatabaseCaptureCoverageV1Schema } from '@happier-dev/database-protocol';
import type { DaemonDatabase, DaemonDatabaseMigration, DaemonDatabaseRow, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { DatabaseCaptureEndpointsListInputV1, DatabaseCaptureQueryGetResultV1, DatabaseCaptureTracesListInputV1 } from '@happier-dev/database-protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';
import { compactDatabaseFindingsMigration, createProductionFindingStore, databaseFindingMigration, databaseFindingRetention, productionFindingMigration, productionFindingRetention } from './productionFindingStore.js';
import { createMetricStore, metricMigration, metricRetention, writeMetricPoints } from './metrics.js';
import { captureUpsert, writeCaptureRows } from './writeRows.js';
import { captureQueryShapeRefSql, captureSummaryDisplayTextFields, captureSummaryFields as summaryFields, sizedCapturePage } from './capturePage.js';
import { readCaptureQueryPage } from './captureQueries.js';
import { costMigration, createCostStore } from './costs.js';
import { worktreeMigration, createCaptureWorktrees, writeCaptureWorktree } from './worktrees.js';
import type { DatabaseCaptureCostMetadataV1 } from '@happier-dev/database-protocol';
import type { NormalizedMetricPoint } from '../otlp/types.js';
import type { ExceptionApplicationOrigin } from '../exceptions/contracts.js';
import { REQUEST_DATABASE_TIME_SQL_CTES, REQUEST_SPANS_SQL_CTES, REQUEST_ANCESTRY_SQL_CTE } from '../analysis/requests.js';
import type { TELEMETRY_PARTITION_PREFIX } from '../telemetry/assignments.js';

export const captureMigrations: readonly DaemonDatabaseMigration[] = [{ version: 1, id: 'capture', async up(tx) {
 await tx.execute('CREATE TABLE captureSummaries (id TEXT NOT NULL, worktree TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, shape TEXT, traceId TEXT, spanId TEXT, durationMs REAL, outcome TEXT, parentSpanId TEXT, spanKind INTEGER, serviceName TEXT, endpointMethod TEXT, endpointRoute TEXT, httpStatusCode INTEGER, statementKind TEXT, parameterIdentity TEXT, executionIdentity TEXT, callsite TEXT, transactionId TEXT, retryOf TEXT, connectionId TEXT, PRIMARY KEY(worktree,id))');
 await tx.execute('CREATE INDEX captureTime ON captureSummaries(worktree,at,id)');
 await tx.execute('CREATE INDEX captureTrace ON captureSummaries(worktree,traceId)');
 await tx.execute('CREATE INDEX captureShape ON captureSummaries(worktree,shape)');
 await tx.execute('CREATE TABLE captureDetails (id TEXT NOT NULL, worktree TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(worktree,id))');
} }, { version: 2, id: 'log-severity', async up(tx) {
 await tx.execute('ALTER TABLE captureSummaries ADD COLUMN severityNumber INTEGER');
} }, { version: 3, id: 'exceptions', async up(tx) {
 // Raw occurrences stay on this collector; the Account issue record holds no stack.
 await tx.execute('CREATE TABLE captureExceptions (id TEXT NOT NULL, worktree TEXT NOT NULL, at INTEGER NOT NULL, fingerprint TEXT NOT NULL, origin TEXT NOT NULL, serviceName TEXT, serviceVersion TEXT, type TEXT, message TEXT, topFrame TEXT, traceId TEXT, spanId TEXT, escaped INTEGER, PRIMARY KEY(worktree,id))');
 await tx.execute('CREATE INDEX captureExceptionGroup ON captureExceptions(worktree,fingerprint,at)');
} }, metricMigration, costMigration, worktreeMigration, { version: 7, id: 'exception-application-origin', async up(tx) {
 // Earlier retained exceptions have no proven application origin; never infer one from their text.
 await tx.execute('ALTER TABLE captureExceptions ADD COLUMN applicationOrigin TEXT');
} }, { version: 8, id: 'clear-previous-query-capture', async up(tx) {
 // Queries and their transaction links precede the current normalization and masking contract.
 await tx.execute("DELETE FROM captureSummaries WHERE kind IN ('query','transaction')");
 // Summaries and details expire independently. A detail without either surviving owner has no current shape guarantee.
 await tx.execute(`DELETE FROM captureDetails AS detail
  WHERE NOT EXISTS (SELECT 1 FROM captureSummaries AS summary WHERE summary.worktree = detail.worktree AND summary.id = detail.id)
    AND NOT EXISTS (SELECT 1 FROM captureExceptions AS exception WHERE exception.worktree = detail.worktree AND exception.id = detail.id)`);
} }, { version: 9, id: 'worktree-database-member', async up(tx) {
 await tx.execute('ALTER TABLE captureSummaries ADD COLUMN databaseMemberKey TEXT');
} }, productionFindingMigration, { version: 11, id: 'environment-status-time', async up(tx) {
 // The open status reads the latest exception across fingerprints and the latest cost across models.
 await tx.execute('CREATE INDEX captureExceptionTime ON captureExceptions(worktree,at)');
 await tx.execute('CREATE INDEX captureAppLlmTime ON captureSummaries(worktree,at) WHERE genAi IS NOT NULL');
} }, databaseFindingMigration, { version: 13, id: 'capture-retention-and-kind-indexes', async up(tx) {
 await tx.execute('CREATE INDEX metricBucketRetention ON metricBuckets(at)');
 await tx.execute('CREATE INDEX metricPointRetention ON metricPoints(at)');
 await tx.execute('CREATE INDEX captureFindingRepresentativeRetention ON captureFindingRepresentatives(at)');
 await tx.execute('CREATE INDEX captureSummaryRetention ON captureSummaries(at)');
 await tx.execute('CREATE INDEX captureDetailRetention ON captureDetails(at)');
 await tx.execute('CREATE INDEX captureExceptionRetention ON captureExceptions(at)');
 await tx.execute('CREATE INDEX captureKindTime ON captureSummaries(worktree,kind,at,id)');
} }, compactDatabaseFindingsMigration, { version: 15, id: 'capture-member-indexes', async up(tx) {
 // Create shape index before kind/time index so unscoped member group reads
 // prefer the narrower captureMemberKindTime B-tree while shape reads pick captureMemberShapeTime.
 await tx.execute('CREATE INDEX IF NOT EXISTS captureMemberShapeTime ON captureSummaries(worktree,databaseMemberKey,kind,shape,at,id) WHERE databaseMemberKey IS NOT NULL');
 await tx.execute('CREATE INDEX IF NOT EXISTS captureMemberKindTime ON captureSummaries(worktree,databaseMemberKey,kind,at,id) WHERE databaseMemberKey IS NOT NULL');
} }];
const summaryWriteFields = [...summaryFields, 'serviceVersion', 'genAi', 'databaseMemberKey'] as const;
const changingFields = summaryWriteFields.filter(field => field !== 'id' && field !== 'worktree');
// Disabling future numeric capture does not erase an already retained call on an exporter retry.
const summaryUpdateValue = (field: typeof changingFields[number]) => field === 'genAi'
 ? 'COALESCE(excluded.genAi,captureSummaries.genAi)' : `excluded.${field}`;
const summaryUpsert = captureUpsert('captureSummaries', summaryWriteFields,
 `ON CONFLICT(worktree,id) DO UPDATE SET ${changingFields.map(field => `${field}=${summaryUpdateValue(field)}`).join(',')} WHERE ${changingFields.map(field => `${field} IS NOT ${summaryUpdateValue(field)}`).join(' OR ')}`);
const detailUpsert = captureUpsert('captureDetails', ['id', 'worktree', 'at', 'body'],
 'ON CONFLICT(worktree,id) DO UPDATE SET at=excluded.at,body=excluded.body WHERE body IS NOT excluded.body');
const summaryFreeTextFields = [...captureSummaryDisplayTextFields, 'endpointRoute'] as const;
const exceptionFreeTextFields = ['message', 'type', 'topFrame'] as const;
const captureRetentionTables = [
 ...metricRetention,
 productionFindingRetention,
 databaseFindingRetention,
 { table: 'captureSummaries', timeColumn: 'at', changeKeyColumn: 'worktree' },
 { table: 'captureDetails', timeColumn: 'at', changeKeyColumn: 'worktree' },
 { table: 'captureExceptions', timeColumn: 'at', changeKeyColumn: 'worktree' },
] as const;

function fitUtf8Text(value: string, maxBytes: number): string {
 if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
 const suffix = '…';
 const suffixBytes = Buffer.byteLength(suffix, 'utf8');
 if (maxBytes < suffixBytes) return '';
 const points = Array.from(value);
 let low = 0, high = points.length;
 while (low < high) {
  const middle = Math.ceil((low + high) / 2);
  if (Buffer.byteLength(points.slice(0, middle).join(''), 'utf8') + suffixBytes <= maxBytes) low = middle;
  else high = middle - 1;
 }
 return `${points.slice(0, low).join('')}${suffix}`;
}

function fitRowFreeText(
 singleSql: string,
 fields: readonly string[],
 values: readonly (DaemonDatabaseValue | undefined)[],
 freeTextFields: readonly string[],
): DaemonDatabaseValue[] {
 const row = values.map(value => value ?? null);
 let fixedBytes = Buffer.byteLength(singleSql, 'utf8');
 const freeIndices: number[] = [];
 let freeBytes = 0;
 for (let index = 0; index < fields.length; index++) {
  const value = row[index]!;
  const size = value === null ? 1 : typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 8;
  if (typeof value === 'string' && freeTextFields.includes(fields[index]!)) {
   freeIndices.push(index);
   freeBytes += size;
  } else fixedBytes += size;
 }
 let remaining = Math.max(0, limits.maximumInputBytes - fixedBytes);
 if (freeBytes <= remaining) return row;
 // Water-fill shortest free-text fields first so small fields stay intact while oversized ones truncate visibly.
 const ordered = freeIndices
  .map(index => ({ index, text: row[index] as string, bytes: Buffer.byteLength(row[index] as string, 'utf8') }))
  .sort((left, right) => left.bytes - right.bytes);
 for (let pos = 0; pos < ordered.length; pos++) {
  const entry = ordered[pos]!;
  const share = Math.floor(remaining / (ordered.length - pos));
  if (entry.bytes <= share) {
   remaining -= entry.bytes;
  } else {
   const fitted = fitUtf8Text(entry.text, share);
   row[entry.index] = fitted;
   remaining -= Buffer.byteLength(fitted, 'utf8');
  }
 }
 return row;
}

function summaryValues(event: CaptureSummaryEvent) {
 return fitRowFreeText(
  summaryUpsert.single,
  summaryWriteFields,
  summaryWriteFields.map(field => field === 'genAi' ? event.genAi ? JSON.stringify(event.genAi) : null : event[field] ?? null),
  summaryFreeTextFields,
 );
}

const exceptionFields = ['id','worktree','at','fingerprint','origin','serviceName','serviceVersion','type','message','topFrame','traceId','spanId','escaped'] as const;
const exceptionWriteFields = [...exceptionFields, 'applicationOrigin'] as const;
/** An exporter retry repeats the same occurrence identity and changes nothing. */
const exceptionUpsert = captureUpsert('captureExceptions', exceptionWriteFields, 'ON CONFLICT(worktree,id) DO NOTHING');
/** A detail is truncated visibly against the host's statement-input bound, never an invented telemetry cap. */
function detailBody(event: Pick<CaptureSummaryEvent, 'id' | 'worktree' | 'detail'>): string {
 const budget = limits.maximumInputBytes - Buffer.byteLength(detailUpsert.single) - Buffer.byteLength(event.id) - Buffer.byteLength(event.worktree) - 8;
 const original = JSON.stringify(event.detail);
 const fits = (body: string) => Buffer.byteLength(body) <= budget
  && Buffer.byteLength(JSON.stringify([{ body }])) <= limits.maximumResultBytes;
 if (fits(original)) return original;
 const points = Array.from(original);
 let low = 0, high = points.length;
 while (low < high) {
  const middle = Math.ceil((low + high) / 2);
  if (fits(JSON.stringify({ truncated: true, preview: points.slice(0, middle).join('') }))) low = middle;
  else high = middle - 1;
 }
 const result = JSON.stringify({ truncated: true, preview: points.slice(0, low).join('') });
 return result;
}
export type CaptureChangeKind = CaptureEvent['kind'] | 'analytics';
type CapturePartitionChange = {
 kinds: Set<CaptureChangeKind>;
 databaseActivityMembers?: Set<string | undefined>;
 requestEvidenceChanged?: true;
};
export type CapturePublish = (keys: readonly string[], changes?: ReadonlyMap<string, Readonly<CapturePartitionChange>>) => void;

export type CaptureHttpSpanSummary = Readonly<{
 requestCount: number;
 errorRate: number;
 p50Ms: number;
 p95Ms: number;
 serviceNames: readonly (string | null)[];
 routeCount?: number;
}>;

type CaptureHttpSpanSelection = Pick<CaptureListInput, 'worktree' | 'serviceName' | 'serviceVersion' | 'endpoints' | 'excludeServiceNames'>
 & Readonly<{ since: number; until: number }>;
const keyFlowSpanFields = ['id', 'at', 'kind', 'spanKind', 'serviceName', 'durationMs', 'outcome', 'endpointMethod',
 'endpointRoute', 'httpStatusCode'] as const satisfies readonly (keyof CaptureSummary)[];
export type CaptureKeyFlowSpan = Pick<CaptureSummary, typeof keyFlowSpanFields[number]>;

function exceptionRecurrenceStatement(priorVersionCount: number): string {
 const excluded = priorVersionCount
  ? ` AND (serviceVersion IS NULL OR serviceVersion NOT IN (${Array<string>(priorVersionCount).fill('?').join(',')}))`
  : '';
 return 'SELECT at,serviceVersion FROM captureExceptions WHERE worktree = ? AND fingerprint = ? AND at > ?'
  + excluded + ' ORDER BY at,id LIMIT 1';
}

export function createCaptureStore(db: DaemonDatabase, publish: CapturePublish) {
 const metricStore = createMetricStore(queryPage);
 async function queryPage<T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[],
  requested: number) {
  let pageSize = requested;
  while (true) {
   try { return { rows: await db.query<T>(statement, [...params, pageSize]), pageSize }; }
   catch (error) {
    if (error === null || typeof error !== 'object' || !('code' in error) || error.code !== 'daemon_database_result_too_large' || pageSize === 1) throw error;
    pageSize = Math.ceil(pageSize / 2);
   }
  }
 }
 function captureSummarySelection(input: Omit<CaptureListInput, 'limit'>) {
  const predicates = ['worktree = ?'];
  const params: (string | number)[] = [input.worktree];
  if (input.kind && input.kind !== 'databaseActivity') { predicates.push('kind = ?'); params.push(input.kind); }
  if (input.applicationEvidenceOnly) predicates.push("kind IN ('span', 'log')", 'databaseMemberKey IS NULL');
  if (input.databaseMember !== undefined) {
   predicates.push('databaseMemberKey = ?'); params.push(createCanonicalJsonSigningInput(input.databaseMember));
  }
  if (input.traceId) { predicates.push('traceId = ?'); params.push(input.traceId); }
  if (input.spanKind !== undefined) { predicates.push('spanKind = ?'); params.push(input.spanKind); }
  if (input.serviceName !== undefined) { predicates.push('serviceName = ?'); params.push(input.serviceName); }
  if (input.endpoint) {
   predicates.push("COALESCE(serviceName,'') = ? AND endpointMethod = ? AND endpointRoute = ?");
   params.push(input.endpoint.serviceName, input.endpoint.method, input.endpoint.route);
  }
  if (input.serviceVersion !== undefined) { predicates.push('serviceVersion = ?'); params.push(input.serviceVersion); }
  if (input.endpoints !== undefined) {
   predicates.push(`(endpointMethod, endpointRoute) IN (
    SELECT json_extract(value, '$.method'), json_extract(value, '$.route') FROM json_each(?)
   )`);
   params.push(JSON.stringify(input.endpoints));
  }
  if (input.appLlmCalls) {
   predicates.push('genAi IS NOT NULL', "traceId IS NOT NULL AND traceId <> ''");
   for (const field of ['serviceName', 'serviceVersion'] as const) {
    const value = input.appLlmCalls[field];
    if (value !== undefined) { predicates.push(`${field} = ?`); params.push(value); }
   }
  }
  if (input.severityNumber !== undefined) { predicates.push('severityNumber = ?'); params.push(input.severityNumber); }
  if (input.since !== undefined) { predicates.push('at >= ?'); params.push(input.since); }
  if (input.until !== undefined) { predicates.push('at < ?'); params.push(input.until); }
  if (input.before) { predicates.push('(at,id) < (?,?)'); params.push(input.before.at, input.before.id); }
  return { predicates, params };
 }
 const excludedServices = 'NOT EXISTS (SELECT 1 FROM json_each(?) excluded WHERE excluded.value IS captureSummaries.serviceName)';
 async function readSummaryPage<T extends Pick<CaptureSummary, 'id' | 'at'>>(input: CaptureListInput,
  fields: readonly string[], includeLogs: boolean, includeShapeRef = false): Promise<{ items: readonly T[]; nextCursor: CaptureListInput['before'] }> {
  const { predicates, params } = captureSummarySelection(input);
  const requested = Math.min(input.limit, limits.maximumResultRows);
  // Look ahead one summary within this read, without projecting its body.
  const statementFor = (excludeServices: boolean) => {
  const pageLimit = `?${params.length + (excludeServices ? 2 : 1)}`;
  const exclusion = excludeServices
   ? ` AND ${excludedServices}` : '';
  const memberField = includeShapeRef && input.databaseMember !== undefined ? 'databaseMemberKey' : undefined;
  const summaryColumns = memberField ? [...fields, memberField] : fields;
  const scoped = `SELECT ${summaryColumns.join(',')} FROM captureSummaries WHERE ${predicates.join(' AND ')}${exclusion}`;
  const newest = `ORDER BY at DESC,id DESC LIMIT (${pageLimit} + 1)`;
  // Keep the kind index for each stream so recent spans cannot make a database page scan the worktree.
  const candidateName = includeLogs || includeShapeRef ? 'summaryCandidates' : 'candidates';
  let statement = input.kind === 'databaseActivity'
   ? `WITH scoped AS NOT MATERIALIZED (${scoped}), ${candidateName} AS MATERIALIZED (
 SELECT * FROM (SELECT * FROM scoped WHERE kind = 'query' ${newest})
 UNION ALL
 SELECT * FROM (SELECT * FROM scoped WHERE kind = 'transaction' ${newest})
 ${newest}
 )`
   : `WITH ${candidateName} AS MATERIALIZED (${scoped} ${newest})`;
  let summaries = candidateName;
  if (includeLogs) {
   // Project only already-redacted retained bodies within the selected worktree.
   const prefixLength = Math.floor(limits.maximumResultBytes / 6);
   statement += `, logBodies AS MATERIALIZED (
 SELECT summary.*, CASE WHEN summary.kind = 'log' THEN
  (SELECT CAST(json_extract(body,'$.log.body') AS TEXT) FROM captureDetails WHERE worktree = summary.worktree AND id = summary.id)
 END AS logBody FROM summaryCandidates summary
), logPrefixes AS (
 SELECT *, substr(CASE WHEN instr(logBody,char(10)) > 0 THEN substr(logBody,1,instr(logBody,char(10))-1) ELSE logBody END,
  1, ${prefixLength}) AS bodyPrefix FROM logBodies
)`;
   summaries = 'logPrefixes';
  }
  const projections = ['summary.*'];
  const pageFields = [...fields];
  if (includeLogs) {
   projections.push('CASE WHEN length(logBody) > length(bodyPrefix) THEN 1 ELSE 0 END AS bodyPrefixTruncated');
   pageFields.push('bodyPrefix', 'bodyPrefixTruncated');
  }
  if (includeShapeRef) {
   const member = memberField ? `summary.${memberField}` : undefined;
   projections.push(`CASE WHEN summary.kind = 'query' AND summary.shape IS NOT NULL THEN
    ${captureQueryShapeRefSql('summary.shape', 'summary.worktree', member)} END AS shapeRef`);
   pageFields.push('shapeRef');
  }
  if (summaries !== 'candidates') {
   statement += `, candidates AS MATERIALIZED (SELECT ${projections.join(',')} FROM ${summaries} summary)`;
  }
  const displayFields = includeLogs ? [...captureSummaryDisplayTextFields, 'bodyPrefix'] : captureSummaryDisplayTextFields;
  return statement + sizedCapturePage(pageFields, pageLimit, 'at DESC,id DESC', displayFields);
  };
  let statement: string;
  if (input.excludeServiceNames?.size) {
   const encoded = JSON.stringify([...input.excludeServiceNames]);
   const scoped = statementFor(true);
   const boundBytes = params.reduce<number>((bytes, value) => bytes + (typeof value === 'string' ? Buffer.byteLength(value) : 8),
    16); // Page row limit and result byte budget.
   if (Buffer.byteLength(scoped) + Buffer.byteLength(encoded) + boundBytes <= limits.maximumInputBytes) {
    params.push(encoded);
    statement = scoped;
   } else {
    // The analysis also excludes measured producers when the set cannot fit in one host statement.
    statement = statementFor(false);
   }
  } else statement = statementFor(false);
  const page = await db.query(statement, [...params, requested, limits.maximumResultBytes]);
  // The table is produced only by this store; SQLite scalar decoding is the genuine boundary.
  const items = page.map(({ hasOlder: _hasOlder, ...summary }) => summary) as unknown as readonly T[];
  const last = items.at(-1);
  const nextCursor = last && page[0]?.hasOlder === 1 ? { at: last.at, id: last.id } : undefined;
  return { items, nextCursor };
 }
 async function listPage(input: CaptureListInput, includeShapeRef = false): Promise<{
  items: readonly CaptureTraceSummary[]; nextCursor: CaptureListInput['before'];
 }> {
  const includeLogs = (input.kind === undefined || input.kind === 'log') && input.spanKind === undefined;
  const fields = input.appLlmCalls ? [...summaryFields, 'serviceVersion', 'genAi'] : summaryFields;
  const { items: summaries, nextCursor } = await readSummaryPage<CaptureTraceSummary>(input, fields, includeLogs, includeShapeRef);
  if (input.appLlmCalls) {
   const calls = summaries as unknown as readonly (Omit<CaptureSummary, 'genAi'> & { genAi: string })[];
   return { items: calls.map(call => ({ ...call, genAi: JSON.parse(call.genAi) as DatabaseCaptureCostMetadataV1 })), nextCursor };
  }
  const items = includeLogs ? summaries.map(summary => {
   const { bodyPrefix, bodyPrefixTruncated, ...rest } = summary;
   return bodyPrefix === null || bodyPrefix === undefined ? rest
    : { ...rest, bodyPrefix, bodyPrefixTruncated: Boolean(bodyPrefixTruncated) };
  }) : summaries;
  return { items, nextCursor };
 }
 async function traceDatabaseMemberKeys(worktree: string, traceId: string, source: 'wire' | 'otlp'): Promise<ReadonlyMap<string, string>> {
  const keys = new Map<string, string>();
  let after = '';
  for (;;) {
   const { rows, pageSize } = await queryPage<{ id: string; databaseMemberKey: string }>(
    "SELECT id, databaseMemberKey FROM captureSummaries WHERE worktree = ? AND traceId = ? AND kind = 'query' AND source = ? AND databaseMemberKey IS NOT NULL AND id > ? ORDER BY id LIMIT ?",
    [worktree, traceId, source, after], limits.maximumResultRows);
   for (const row of rows) keys.set(row.id, row.databaseMemberKey);
   if (rows.length < pageSize) return keys;
   after = rows[rows.length - 1].id;
  }
 }
 return {
  ...metricStore,
  ...createProductionFindingStore(db, queryPage),
  ...createCaptureWorktrees(db, queryPage),
  ...createCostStore(queryPage),
  async readCoverage(partition: string) {
   const [row] = await db.query<{ physicalRoot: string | null; at: number; body: string }>(`
    SELECT worktree.physicalRoot, summary.at, detail.body
    FROM captureSummaries AS summary
    JOIN captureDetails AS detail ON detail.worktree = summary.worktree AND detail.id = summary.id
    LEFT JOIN captureWorktrees AS worktree ON worktree.worktree = summary.worktree
    WHERE summary.kind = 'coverage' AND summary.id = 'coverage' AND summary.worktree = ?`, [partition]);
   if (row) return { physicalRootIdentity: row.physicalRoot ?? undefined, lastLossAt: row.at,
    coverage: DatabaseCaptureCoverageV1Schema.parse(JSON.parse(row.body)) };
  },
  async environmentStatus(partition: string) {
   // Keep only the newest stored time for each signal. The loss marker is not evidence.
   const [row] = await db.query<{
    summary: number | null; metrics: number | null; appLlmCost: number | null; exceptions: number | null;
   }>(`SELECT
    (SELECT at FROM captureSummaries WHERE worktree = ? AND kind != 'coverage' ORDER BY at DESC LIMIT 1) AS summary,
    (SELECT CAST(at AS INTEGER) FROM metricPoints WHERE worktree = ? ORDER BY metricPoints.at DESC LIMIT 1) AS metrics,
    (SELECT at FROM captureSummaries WHERE worktree = ? AND genAi IS NOT NULL ORDER BY at DESC LIMIT 1) AS appLlmCost,
    (SELECT at FROM captureExceptions WHERE worktree = ? ORDER BY at DESC LIMIT 1) AS exceptions
   `, [partition, partition, partition, partition]);
   const metrics = row?.metrics ?? null;
   const summary = row?.summary ?? null;
   return {
    lastReceivedAt: summary === null ? metrics : Math.max(summary, metrics ?? summary),
    capabilityLastSampleAt: { metrics, appLlmCost: row?.appLlmCost ?? null, exceptions: row?.exceptions ?? null },
   };
  },
  async listPartitions(prefix?: typeof TELEMETRY_PARTITION_PREFIX): Promise<readonly string[]> {
   const partitions: string[] = [];
   // Retention can remove summaries before the matching detail chunk. Include
   // every owned table, restricting each index scan to the requested partition scope.
   const predicate = prefix === undefined ? 'worktree > ?' : 'worktree > ? AND worktree GLOB ?';
   const unionTables = captureRetentionTables.map(({ table }) => `SELECT worktree FROM ${table} WHERE ${predicate}`).join(' UNION ');
   let after = '';
   while (true) {
    const params = captureRetentionTables.flatMap(() => prefix === undefined ? [after] : [after, `${prefix}*`]);
    const { rows: page, pageSize } = await queryPage(`SELECT worktree FROM (${unionTables}) ORDER BY worktree LIMIT ?`, params, limits.maximumResultRows);
    for (const row of page) partitions.push(String(row.worktree));
    if (page.length < pageSize) return partitions;
    after = partitions[partitions.length - 1]!;
   }
  },
  async write(events: readonly CaptureEvent[], coverageChangesAfterCommit?: () => Iterable<string>): Promise<readonly string[]> {
   if (!events.length) return [];
   const changed = new Map<string, CapturePartitionChange>();
   const markChanged = (partition: string, kind: CaptureEvent['kind'], databaseMemberKey?: string) => {
    let change = changed.get(partition);
    if (!change) {
     change = { kinds: new Set() };
     changed.set(partition, change);
    }
    change.kinds.add(kind);
    if (kind === 'query' || kind === 'transaction') (change.databaseActivityMembers ??= new Set()).add(databaseMemberKey);
   };
   let changedTraceIds: Set<string> | undefined;
   await db.transaction(async tx => {
    // Local observations and the lookup used by settled worktree removal commit together.
    const indexedWorktrees = new Set<string>();
    let summaries: CaptureSummaryEvent[] = [];
    async function flushSummaries() {
     const first = summaries[0];
     if (!first) return;
     // An OTLP batch can interleave kinds and traces. Use SQLite's changed row IDs
     // for exact publication while keeping the no-return fast path for uniform wire scopes.
     const changedIds = first.source === 'otlp' && summaries.some(event => event.kind !== 'log')
      ? new Set<string>() : undefined;
     function* summaryRows() {
      for (const event of summaries) yield summaryValues(event);
     }
     function* detailRows() {
      for (const event of summaries) if (event.detail) yield [event.id, event.worktree, event.at, detailBody(event)];
     }
     const summaryChanges = await writeCaptureRows(tx, summaryUpsert, summaryRows(), changedIds);
     const detailChanges = await writeCaptureRows(tx, detailUpsert, detailRows(), changedIds);
     if (changedIds) {
      for (const event of summaries) {
       if (!changedIds.has(event.id)) continue;
       markChanged(event.worktree, event.kind, event.databaseMemberKey);
       // Local OTLP SQL has no member binding but can be an ancestor of a member's wire query.
       if (event.spanKind != null && (event.kind === 'span' || (event.kind === 'query' && event.databaseMemberKey === undefined))) {
        changed.get(event.worktree)!.requestEvidenceChanged = true;
       }
       if ((event.kind === 'query' || event.kind === 'span') && event.traceId) {
        (changedTraceIds ??= new Set()).add(event.traceId);
       }
      }
     } else if (first.kind !== 'coverage' && (summaryChanges || detailChanges)) {
      markChanged(first.worktree, first.kind, first.databaseMemberKey);
     }
     summaries = [];
    }
    const exceptions = new Map<string, CaptureExceptionEvent>();
    async function flushExceptions() {
     if (!exceptions.size) return;
     const inserted = new Set<string>();
     function* rows() {
      for (const event of exceptions.values()) yield fitRowFreeText(
       exceptionUpsert.single,
       exceptionWriteFields,
       exceptionWriteFields.map(field => field === 'escaped'
        ? (event.escaped === undefined ? null : Number(event.escaped)) : event[field] ?? null),
       exceptionFreeTextFields,
      );
     }
     await writeCaptureRows(tx, exceptionUpsert, rows(), inserted);
     function* details() {
      for (const id of inserted) {
       const event = exceptions.get(id)!;
       yield [event.id, event.worktree, event.at, detailBody(event)];
       markChanged(event.worktree, event.kind);
      }
     }
     // Store the original stack once, including when a duplicate appears within the same request.
     await writeCaptureRows(tx, detailUpsert, details());
     exceptions.clear();
    }
    let metricPartition: string | undefined;
    let metrics: NormalizedMetricPoint[] = [];
    async function flushMetrics() {
     if (!metrics.length || metricPartition === undefined) return;
     if (await writeMetricPoints(tx, metricPartition, metrics)) markChanged(metricPartition, 'metric');
     metrics = [];
    }
    let exceptionPartition: string | undefined;
    for (const event of events) {
     if (event.physicalRootIdentity !== undefined && !indexedWorktrees.has(event.worktree)) {
      await writeCaptureWorktree(tx, event.worktree, event.physicalRootIdentity);
      indexedWorktrees.add(event.worktree);
     }
     if (event.kind === 'metric') {
      if (exceptions.size) await flushExceptions();
      if (metricPartition !== event.worktree) {
       await flushMetrics();
       metricPartition = event.worktree;
      }
      metrics.push(event.metric);
      continue;
     }
     if (metrics.length) await flushMetrics();
     if (event.kind === 'exception') {
      await flushSummaries();
      if (exceptionPartition !== event.worktree) {
       await flushExceptions();
       exceptionPartition = event.worktree;
      }
      if (!exceptions.has(event.id)) exceptions.set(event.id, event);
      continue;
     }
     if (exceptions.size) await flushExceptions();
     const first = summaries[0];
     if (first && (first.worktree !== event.worktree || first.source !== event.source ||
      (first.source !== 'otlp' && (first.kind !== event.kind || first.databaseMemberKey !== event.databaseMemberKey)))) {
      await flushSummaries();
     }
     summaries.push(event);
    }
    await flushSummaries();
    await flushExceptions();
    await flushMetrics();
   });
   for (const partition of coverageChangesAfterCommit?.() ?? []) markChanged(partition, 'coverage');
   if (changed.size) publish([...changed.keys()], changed);
   return [...(changedTraceIds ?? [])];
  },
  listPage: (input: CaptureListInput) => listPage(input),
  tracePage: (input: CaptureListInput & { traceId: string }) => listPage(input, true),
  listKeyFlowSpansPage(input: CaptureHttpSpanSelection & Pick<CaptureListInput, 'before'>) {
   return readSummaryPage<CaptureKeyFlowSpan>({ ...input, kind: 'span', spanKind: 2, limit: limits.maximumResultRows },
    keyFlowSpanFields, false);
  },
  async summarizeHttpSpans(input: CaptureHttpSpanSelection): Promise<CaptureHttpSpanSummary | null | undefined> {
   const { predicates, params } = captureSummarySelection({ ...input, kind: 'span', spanKind: 2 });
   predicates.push('durationMs IS NOT NULL');
   if (input.excludeServiceNames?.size) {
    predicates.push(excludedServices);
    params.push(JSON.stringify([...input.excludeServiceNames]));
   }
   const routeFields = input.endpoints === undefined ? '' : ',endpointMethod,endpointRoute';
   const routeCount = input.endpoints === undefined ? '' : ',(SELECT COUNT(*) FROM (SELECT DISTINCT endpointMethod,endpointRoute FROM selected)) AS routeCount';
   const statement = `WITH selected AS MATERIALIZED (
 SELECT id,at,serviceName,durationMs,CASE WHEN outcome = 'error' OR httpStatusCode >= 500 THEN 1 ELSE 0 END AS error${routeFields}
 FROM captureSummaries WHERE ${predicates.join(' AND ')}
), ranked AS (
 SELECT durationMs,error,ROW_NUMBER() OVER (ORDER BY durationMs) AS rank,COUNT(*) OVER () AS total FROM selected
), producerReads AS (
 SELECT serviceName,at,id,ROW_NUMBER() OVER (PARTITION BY serviceName ORDER BY at DESC,id DESC) AS position FROM selected
)
SELECT COUNT(*) AS requestCount,AVG(error) AS errorRate,
 MAX(CASE WHEN rank = (total + 1) / 2 THEN durationMs END) AS p50Ms,
 MAX(CASE WHEN rank = (total * 95 + 99) / 100 THEN durationMs END) AS p95Ms,
 (SELECT json_group_array(serviceName) FROM (
  SELECT serviceName FROM producerReads WHERE position = 1 ORDER BY at DESC,id DESC
 )) AS producers${routeCount}
FROM ranked HAVING COUNT(*) > 0`;
   // Preserve the existing paged read when the combined producer list cannot fit the host database envelope.
   const inputBytes = params.reduce<number>((bytes, value) => bytes + (typeof value === 'string' ? Buffer.byteLength(value) : 8),
    Buffer.byteLength(statement));
   if (inputBytes > limits.maximumInputBytes) return undefined;
   try {
    const [row] = await db.query<Omit<CaptureHttpSpanSummary, 'serviceNames'> & { producers: string }>(statement, params);
    if (!row) return null;
    const { producers, ...stats } = row;
    return { ...stats, serviceNames: JSON.parse(producers) as (string | null)[] };
   } catch (error) {
    if (error === null || typeof error !== 'object' || !('code' in error) || error.code !== 'daemon_database_result_too_large') throw error;
    return undefined;
   }
  },
  groupedQueries: readCaptureQueryPage.bind(undefined, db),
  async list(input: CaptureListInput): Promise<readonly CaptureSummary[]> {
   const rows: CaptureSummary[] = [];
   let before = input.before;
   while (rows.length < input.limit) {
    const page = await listPage({ ...input, before, limit: input.limit - rows.length });
    rows.push(...page.items);
    if (!page.nextCursor) break;
    before = page.nextCursor;
   }
   return rows;
  },
  async hasRetainedTrace(worktree: string, traceId: string): Promise<boolean> {
   const rows = await db.query('SELECT 1 FROM captureSummaries WHERE worktree = ? AND traceId = ? LIMIT 1', [worktree, traceId]);
   return rows.length > 0;
  },
  async endpoints(input: CaptureEndpointListInput): Promise<readonly CaptureEndpointSummary[]> {
   const result: CaptureEndpointSummary[] = [];
   let cursor = input.before;
   let pageBudget: number = limits.maximumResultRows;
   while (result.length < input.limit) {
    const predicates = ['worktree = (SELECT worktree FROM capturePartition)', "kind = 'span'", 'spanKind = 2', "endpointMethod IS NOT NULL AND endpointMethod <> ''", "endpointRoute IS NOT NULL AND endpointRoute <> ''"];
    const params: DaemonDatabaseValue[] = [input.worktree];
    if (input.since !== undefined) { predicates.push('at >= ?'); params.push(input.since); }
    if (input.until !== undefined) { predicates.push('at < ?'); params.push(input.until); }
    const endpoint = input.endpoint;
    // A selected endpoint or route decides its candidates before they are materialized and attributed.
    if (endpoint) { predicates.push("COALESCE(serviceName,'') = ?", 'endpointMethod = ?', 'endpointRoute = ?'); params.push(endpoint.serviceName, endpoint.method, endpoint.route); }
    if (input.route) { predicates.push('endpointMethod = ?', 'endpointRoute = ?'); params.push(input.route.method, input.route.route); }
    const after = cursor ? 'WHERE (serviceName,method,route) > (?,?,?)' : '';
    if (cursor) params.push(cursor.serviceName, cursor.method, cursor.route);
    const order = input.orderBy ? '1.0 * totalDurationMs / requestCount DESC, serviceName,method,route' : 'serviceName,method,route';
    const rankedOffset = input.orderBy && result.length > 0 ? ` OFFSET ${result.length}` : '';
    // Select endpoint keys before attribution. Only traces belonging to this
    // page enter the analysis projection; all history stays at the SQL owner.
    const statement = `WITH RECURSIVE
capturePartition AS (SELECT ? AS worktree),
endpointCandidates AS MATERIALIZED (SELECT id,at,traceId,spanId,COALESCE(serviceName,'') AS serviceName,endpointMethod AS method,endpointRoute AS route,outcome,httpStatusCode,durationMs FROM captureSummaries WHERE ${predicates.join(' AND ')}),
endpointGroups AS (
 SELECT serviceName,method,route,COUNT(*) AS requestCount,
 SUM(CASE WHEN outcome = 'error' OR httpStatusCode >= 500 THEN 1 ELSE 0 END) AS errorCount,
 SUM(COALESCE(durationMs,0)) AS totalDurationMs FROM endpointCandidates GROUP BY serviceName,method,route
),
selectedEndpoints AS MATERIALIZED (SELECT * FROM endpointGroups ${after} ORDER BY ${order} LIMIT ?${rankedOffset}),
endpointRequestVersions AS (
 SELECT request.*,ROW_NUMBER() OVER (PARTITION BY traceId,spanId ORDER BY at,id) AS version
 FROM endpointCandidates request
 WHERE traceId IS NOT NULL AND traceId <> '' AND spanId IS NOT NULL AND spanId <> ''
),
endpointRequests AS MATERIALIZED (SELECT request.* FROM endpointRequestVersions request JOIN selectedEndpoints selected USING(serviceName,method,route) WHERE version = 1),
selectedTraceIds AS MATERIALIZED (SELECT DISTINCT traceId FROM endpointRequests),
captureEvidence AS MATERIALIZED (
 SELECT s.id,s.kind,s.source,s.at,s.traceId,s.spanId,s.parentSpanId,s.spanKind,s.executionIdentity,s.durationMs
 FROM selectedTraceIds t CROSS JOIN captureSummaries s
 WHERE s.worktree = (SELECT worktree FROM capturePartition) AND s.traceId = t.traceId
),
${REQUEST_DATABASE_TIME_SQL_CTES},
endpointDatabaseTimes AS (
 SELECT request.serviceName,request.method,request.route,SUM(timing.databaseTimeMs) AS databaseTimeMs
 FROM endpointRequests request JOIN requestDatabaseTimes timing USING(traceId,spanId) GROUP BY request.serviceName,request.method,request.route
)
SELECT selected.*,COALESCE(timing.databaseTimeMs,0) AS databaseTimeMs FROM selectedEndpoints selected
LEFT JOIN endpointDatabaseTimes timing USING(serviceName,method,route) ORDER BY ${order}`;
    const requested = Math.min(input.limit - result.length, pageBudget);
    const { rows, pageSize } = await queryPage<CaptureEndpointSummary>(statement, params, requested);
    result.push(...rows);
    if (rows.length < pageSize) break;
    if (input.orderBy) pageBudget = pageSize;
    else cursor = rows.at(-1);
   }
   return result;
  },
  /** Affected groups only: a caller names the fingerprints it needs, or reads the newest page. */
  async exceptionGroups(input: CaptureExceptionGroupsInput): Promise<readonly CaptureExceptionGroup[]> {
   function readGroups(fingerprints: readonly string[] | undefined, cursor: CaptureExceptionGroupsInput['after'], limit: number) {
    const scoped = fingerprints === undefined ? '' : ` AND fingerprint IN (${fingerprints.map(() => '?').join(',')})`;
    const params: DaemonDatabaseValue[] = [input.worktree, ...(fingerprints ?? [])];
    const after = cursor ? 'WHERE groups.lastAt < ? OR (groups.lastAt = ? AND groups.fingerprint > ?) ' : '';
    if (cursor) params.push(cursor.lastAt, cursor.lastAt, cursor.fingerprint);
    return queryPage<CaptureExceptionGroup>(`WITH scoped AS (SELECT * FROM captureExceptions WHERE worktree = ?${scoped}),
groups AS (SELECT fingerprint,COUNT(*) AS count,MIN(at) AS firstAt,MAX(at) AS lastAt,MAX(applicationOrigin) AS applicationOrigin FROM scoped GROUP BY fingerprint),
latest AS (SELECT fingerprint,id AS lastId,serviceName,serviceVersion AS lastServiceVersion,type,message,topFrame,ROW_NUMBER() OVER (PARTITION BY fingerprint ORDER BY at DESC,id DESC) AS position FROM scoped)
SELECT groups.fingerprint,groups.count,groups.firstAt,groups.lastAt,groups.applicationOrigin,latest.lastId,latest.serviceName,latest.lastServiceVersion,latest.type,latest.message,latest.topFrame
FROM groups JOIN latest ON latest.fingerprint = groups.fingerprint AND latest.position = 1 ${after}ORDER BY groups.lastAt DESC,groups.fingerprint LIMIT ?`,
    params, Math.min(limit, limits.maximumResultRows));
   }
   if (!input.fingerprints) return (await readGroups(undefined, input.after, input.limit)).rows;
   const result: CaptureExceptionGroup[] = [];
   // Retained fingerprints are fixed-width digests, so a host-row-sized slice fits the bind envelope.
   for (let offset = 0; offset < input.fingerprints.length; offset += limits.maximumResultRows) {
    const fingerprints = input.fingerprints.slice(offset, offset + limits.maximumResultRows);
    let remaining = Math.min(input.limit, fingerprints.length);
    let cursor = input.after;
    while (remaining > 0) {
     const { rows, pageSize } = await readGroups(fingerprints, cursor, remaining);
     result.push(...rows);
     remaining -= rows.length;
     if (rows.length < pageSize) break;
     const last = rows[rows.length - 1]!;
     cursor = { lastAt: last.lastAt, fingerprint: last.fingerprint };
    }
   }
   return result.sort((left, right) => right.lastAt - left.lastAt || left.fingerprint.localeCompare(right.fingerprint)).slice(0, input.limit);
  },
  /** Snapshot the most recently seen releases that fit so their occurrences can expire independently. */
  async exceptionVersions(worktree: string, fingerprint: string, fixedVersion?: string): Promise<readonly string[]> {
   type VersionOccurrence = { serviceVersion: string; lastAt: number };
   const history: VersionOccurrence[] = [];
   let cursor: string | undefined;
   let requested: number = limits.maximumResultRows;
   for (;;) {
    const after = cursor === undefined ? '' : ' AND serviceVersion > ?';
    const { rows, pageSize } = await queryPage<VersionOccurrence>(
     `SELECT serviceVersion,MAX(at) AS lastAt FROM captureExceptions
      WHERE worktree = ? AND fingerprint = ? AND serviceVersion IS NOT NULL${after}
      GROUP BY serviceVersion ORDER BY serviceVersion LIMIT ?`,
     [worktree, fingerprint, ...(cursor === undefined ? [] : [cursor])], requested,
    );
    history.push(...rows);
    if (rows.length < pageSize) break;
    cursor = rows.at(-1)!.serviceVersion;
    requested = pageSize;
   }
   history.sort((left, right) => right.lastAt - left.lastAt);
   const versions: string[] = [];
   const firstBindSqlBytes = Buffer.byteLength(exceptionRecurrenceStatement(1));
   const extraBindSqlBytes = Buffer.byteLength(exceptionRecurrenceStatement(2)) - firstBindSqlBytes;
   // The daemon counts UTF-8 bytes for the SQL and each string bind, plus eight for the timestamp.
   let remainingBytes = limits.maximumInputBytes - firstBindSqlBytes - Buffer.byteLength(worktree) - Buffer.byteLength(fingerprint) - 8;
   for (const { serviceVersion } of history) {
    if (serviceVersion === fixedVersion) continue;
    const bytes = Buffer.byteLength(serviceVersion) + (versions.length === 0 ? 0 : extraBindSqlBytes);
    if (bytes > remainingBytes) break;
    versions.push(serviceVersion);
    remainingBytes -= bytes;
   }
   return versions;
  },
  /** The first occurrence after a resolution from a release not seen before it (unknown release counts). */
  async exceptionRecurrence(worktree: string, fingerprint: string, afterAt: number, priorVersions: readonly string[]): Promise<Readonly<{ at: number; serviceVersion: string | null }> | null> {
   const rows = await db.query(exceptionRecurrenceStatement(priorVersions.length), [worktree, fingerprint, afterAt, ...priorVersions]);
   const row = rows[0];
   return row ? { at: Number(row.at), serviceVersion: typeof row.serviceVersion === 'string' ? row.serviceVersion : null } : null;
  },
  /** One group's counts per authored bucket and the distinct traces it reached, over retained occurrences only. */
  async exceptionTrend(input: Readonly<{ worktree: string; fingerprint: string; since: number; until: number; bucketMs: number }>): Promise<Readonly<{
   buckets: readonly Readonly<{ since: number; until: number; count: number }>[]; requestsAffected: number }>> {
   const where = 'worktree = ? AND fingerprint = ? AND at >= ? AND at < ?';
   const params = [input.worktree, input.fingerprint, input.since, input.until];
   const readCounts = async () => {
    const counts = new Map<number, number>();
    let afterAt = input.since;
    while (true) {
     const { rows, pageSize } = await queryPage(`SELECT CAST((at - ?) / ? AS INTEGER) AS bucket, COUNT(*) AS count FROM captureExceptions WHERE ${where} GROUP BY bucket ORDER BY bucket LIMIT ?`,
      [input.since, input.bucketMs, input.worktree, input.fingerprint, afterAt, input.until], limits.maximumResultRows);
     for (const row of rows) counts.set(Number(row.bucket), Number(row.count));
     if (rows.length < pageSize) return counts;
     // Resume at the next whole bucket, using the existing group/time index.
     afterAt = input.since + (Number(rows.at(-1)!.bucket) + 1) * input.bucketMs;
    }
   };
   const [counts, [affected]] = await Promise.all([
    readCounts(),
    db.query(`SELECT COUNT(DISTINCT traceId) AS requests FROM captureExceptions WHERE ${where} AND traceId IS NOT NULL`, params),
   ]);
   const buckets: { since: number; until: number; count: number }[] = [];
   for (let start = input.since, index = 0; start < input.until; start += input.bucketMs, index++) {
    buckets.push({ since: start, until: Math.min(start + input.bucketMs, input.until), count: counts.get(index) ?? 0 });
   }
   return { buckets, requestsAffected: Number(affected?.requests ?? 0) };
  },
  async exceptionOccurrences(input: CaptureExceptionOccurrencesInput): Promise<{
   items: readonly CaptureExceptionOccurrence[];
   nextCursor?: CaptureExceptionOccurrencesInput['before'];
  }> {
   const predicates = ['worktree = ?', 'fingerprint = ?'];
   const params: DaemonDatabaseValue[] = [input.worktree, input.fingerprint];
   if (input.before) { predicates.push('(at < ? OR (at = ? AND id < ?))'); params.push(input.before.at, input.before.at, input.before.id); }
   const pageLimit = `?${params.length + 2}`;
   // Look ahead inside the same read. Only displayed traces enter request attribution.
   // No detail bodies or per-occurrence RPC/query; retained/missing requests stay nullable.
   const { rows } = await queryPage(`WITH RECURSIVE
capturePartition AS (SELECT ? AS worktree),
candidates AS MATERIALIZED (SELECT ${exceptionFields.join(',')} FROM captureExceptions WHERE ${predicates.join(' AND ')}
 ORDER BY at DESC,id DESC LIMIT (${pageLimit} + 1)),
selected AS MATERIALIZED (SELECT * FROM candidates ORDER BY at DESC,id DESC LIMIT ${pageLimit}),
selectedTraceIds AS MATERIALIZED (SELECT DISTINCT traceId FROM selected WHERE traceId IS NOT NULL AND traceId <> ''),
captureEvidence AS MATERIALIZED (SELECT s.id,s.at,s.traceId,s.spanId,s.parentSpanId,s.spanKind,s.httpStatusCode,s.durationMs
 FROM selectedTraceIds t CROSS JOIN captureSummaries s
 WHERE s.worktree = (SELECT worktree FROM capturePartition) AND s.traceId = t.traceId),
${REQUEST_SPANS_SQL_CTES}
logicalExecutions AS (SELECT id,traceId,spanId,NULL AS knownParentSpanId,0 AS durationMs FROM selected),
${REQUEST_ANCESTRY_SQL_CTE}
requestFacts AS (SELECT ancestry.executionId,evidence.httpStatusCode,evidence.durationMs FROM requestAncestry ancestry
 JOIN captureEvidence evidence ON evidence.id = ancestry.requestEvidenceId)
SELECT selected.*,request.httpStatusCode,request.durationMs,
 EXISTS (SELECT 1 FROM candidates LIMIT 1 OFFSET ${pageLimit}) AS hasOlder
FROM selected LEFT JOIN requestFacts request ON request.executionId = selected.id
ORDER BY selected.at DESC,selected.id DESC`, [input.worktree, ...params], Math.min(input.limit, limits.maximumResultRows));
   // SQLite scalar decoding is the genuine boundary; escaped is stored as 0/1/NULL.
   const items = rows.map(row => {
    const { escaped, hasOlder: _hasOlder, ...rest } = row as unknown as Omit<CaptureExceptionOccurrence, 'escaped'>
     & { escaped: number | null; hasOlder: number };
    return { ...rest, ...(escaped === null ? {} : { escaped: escaped === 1 }) } as CaptureExceptionOccurrence;
   });
   const last = items.at(-1);
   return { items, ...(last && rows[0]?.hasOlder === 1 ? { nextCursor: { at: last.at, id: last.id } } : {}) };
  },
  async requestSpans(worktree: string, traceId: string, limit: number) {
   const spans: Array<Pick<CaptureSummary, 'id' | 'at' | 'traceId' | 'spanId' | 'parentSpanId' | 'spanKind' | 'durationMs' | 'kind'>> = [];
   let after = '';
   for (;;) {
    const { rows, pageSize } = await queryPage<{
     id: string; at: number; spanId: string; parentSpanId: string | null; spanKind: number; durationMs: number | null;
    }>(
     `WITH captureEvidence AS (
       SELECT id,at,traceId,spanId,parentSpanId,spanKind FROM captureSummaries
       WHERE worktree = ? AND traceId = ? AND spanId > ?
      ), ${REQUEST_SPANS_SQL_CTES} selected AS (SELECT * FROM requestSpans ORDER BY spanId LIMIT ?)
      SELECT selected.id,summary.at,selected.spanId,selected.parentSpanId,selected.spanKind,summary.durationMs
      FROM selected JOIN captureSummaries summary ON summary.worktree = ?1 AND summary.id = selected.id
      ORDER BY selected.spanId`,
     [worktree, traceId, after], Math.min(limit, limits.maximumResultRows));
    for (const row of rows) spans.push({ ...row, traceId, kind: 'span' });
    if (rows.length < pageSize) return spans;
    after = rows[rows.length - 1]!.spanId;
   }
  },
  async detail(worktree: string, id: string, selection?: Readonly<{ fingerprint: string } | { databaseMember: DatabaseWorktreeTargetV1 } | { kind: 'log' }>)
  : Promise<Extract<DatabaseCaptureQueryGetResultV1, { ok: true }>['detail']> {
   // Retention can remove the owning summary or occurrence before it removes the body.
   const scope = selection && 'fingerprint' in selection
    ? { table: 'captureExceptions', predicate: 'AND fingerprint = ?', params: [selection.fingerprint] }
    : selection && 'databaseMember' in selection
     ? { table: 'captureSummaries', predicate: "AND kind IN ('query', 'transaction') AND databaseMemberKey = ?", params: [createCanonicalJsonSigningInput(selection.databaseMember)] }
     : { table: 'captureSummaries', predicate: selection ? "AND kind = 'log' AND databaseMemberKey IS NULL" : '', params: [] };
   const rows = await db.query(`SELECT body FROM captureDetails WHERE worktree = ? AND id = ? AND EXISTS (
    SELECT 1 FROM ${scope.table} WHERE worktree = captureDetails.worktree AND id = captureDetails.id ${scope.predicate}
   )`, [worktree, id, ...scope.params]);
   return typeof rows[0]?.body === 'string' ? JSON.parse(rows[0].body) : null;
  },
  async *databaseFindingEvidence(worktree: string, traceIds: readonly string[], querySource: 'otlp' | 'wire' = 'otlp') {
   // Collector trace IDs are normalized 32-digit hex values. This chunk fits
   // the host's input-byte bound with room for SQL and the paging cursor.
   for (let offset = 0; offset < traceIds.length; offset += limits.maximumResultRows) {
    const traceBatch = traceIds.slice(offset, offset + limits.maximumResultRows);
    const traces = new Map<string, { summaries: CaptureSummary[]; endpointKeys: Map<string, string> }>();
    const ids = JSON.stringify(traceBatch);
    let before: CaptureListInput['before'];
    for (;;) {
     const cursor = before ? 'AND (at < ? OR (at = ? AND id < ?))' : '';
     const { rows, pageSize } = await queryPage<DaemonDatabaseRow & {
      at: number; id: string; worktree: string; traceId: string; kind: CaptureSummary['kind'];
      source: CaptureSummary['source']; databaseMemberKey: string | null;
     }>(`
      WITH databaseTraces AS MATERIALIZED (
       SELECT batch.value AS traceId FROM json_each(?) AS batch
       WHERE EXISTS (SELECT 1 FROM captureSummaries AS summary
        WHERE summary.worktree = ? AND summary.traceId = batch.value
         AND summary.kind = 'query' AND summary.source = ? AND summary.databaseMemberKey IS NOT NULL)
      )
      SELECT ${summaryFields.join(',')}, databaseMemberKey FROM captureSummaries
      WHERE worktree = ? AND traceId IN (SELECT traceId FROM databaseTraces)
       AND kind IN ('span','query') ${cursor}
      ORDER BY at DESC,id DESC LIMIT ?`,
     [ids, worktree, querySource, worktree, ...(before ? [before.at, before.at, before.id] : [])], limits.maximumResultRows);
     for (const { databaseMemberKey, ...summary } of rows) {
      let trace = traces.get(summary.traceId);
      if (!trace) {
       trace = { summaries: [], endpointKeys: new Map() };
       traces.set(summary.traceId, trace);
      }
      trace.summaries.push(summary);
      if (summary.kind === 'query' && summary.source === querySource && databaseMemberKey !== null) {
       trace.endpointKeys.set(summary.id, databaseMemberKey);
      }
     }
     if (rows.length < pageSize) break;
     const last = rows[rows.length - 1]!;
     before = { at: last.at, id: last.id };
    }
    for (const traceId of traceBatch) {
     const trace = traces.get(traceId);
     if (trace) yield { traceId, ...trace };
    }
   }
  },
  async failedRequestSpans(worktree: string, traceIds: readonly string[]) {
   const failed: CaptureSummary[] = [];
   for (let offset = 0; offset < traceIds.length; offset += limits.maximumResultRows) {
    const ids = traceIds.slice(offset, offset + limits.maximumResultRows);
    const byTrace = new Map<string, CaptureSummary[]>();
    let before: CaptureListInput['before'];
    let requested: number = limits.maximumResultRows;
    for (;;) {
     const cursor = before ? 'AND (at < ? OR (at = ? AND id < ?))' : '';
     const { rows, pageSize } = await queryPage<
      Pick<CaptureSummary, 'id' | 'worktree' | 'kind' | 'source' | 'at' | 'spanId' | 'spanKind' | 'durationMs' |
       'outcome' | 'serviceName' | 'endpointMethod' | 'endpointRoute' | 'httpStatusCode'> & { traceId: string }
     >(`
      SELECT id,worktree,kind,source,at,traceId,spanId,spanKind,durationMs,outcome,serviceName,endpointMethod,endpointRoute,httpStatusCode
      FROM captureSummaries WHERE worktree = ? AND traceId IN (SELECT value FROM json_each(?))
       AND kind = 'span' AND spanKind = 2 AND (outcome = 'error' OR httpStatusCode >= 500) ${cursor}
      ORDER BY at DESC,id DESC LIMIT ?`,
     [worktree, JSON.stringify(ids), ...(before ? [before.at, before.at, before.id] : [])], requested);
     for (const row of rows) {
      const trace = byTrace.get(row.traceId);
      if (trace) trace.push(row);
      else byTrace.set(row.traceId, [row]);
     }
     if (rows.length < pageSize) break;
     const last = rows[rows.length - 1]!;
     before = { at: last.at, id: last.id };
     requested = pageSize;
    }
    // Keep the first representative for a group in the original trace order.
    for (const id of ids) for (const row of byTrace.get(id) ?? []) failed.push(row);
   }
   return failed;
  },
  traceDatabaseMemberKeys,
  async clear(worktree: string) {
   let changed = 0;
   await db.transaction(async tx => {
    for (const { table } of captureRetentionTables) {
     let count: number;
     do { const result = await tx.execute(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE worktree = ? LIMIT ?)`, [worktree, limits.maximumAffectedRows]); count = result.changes; changed += count; } while (count === limits.maximumAffectedRows);
    }
   });
   if (changed) publish([worktree]);
  },
 };
}
export type CaptureSummary = Readonly<{
 id: string; worktree: string; kind: 'query' | 'transaction' | 'span' | 'log' | 'coverage'; source: 'wire' | 'otlp' | 'capture'; at: number;
 bodyPrefix?: string; bodyPrefixTruncated?: boolean;
 serviceVersion?: string | null; genAi?: DatabaseCaptureCostMetadataV1;
 shape?: string | null; traceId?: string | null; spanId?: string | null; durationMs?: number | null; outcome?: string | null;
 parentSpanId?: string | null; spanKind?: number | null; serviceName?: string | null; severityNumber?: number | null; endpointMethod?: string | null; endpointRoute?: string | null; httpStatusCode?: number | null;
 statementKind?: 'select' | 'control' | 'other' | 'unknown' | null; parameterIdentity?: string | null; executionIdentity?: string | null; callsite?: string | null; transactionId?: string | null; retryOf?: string | null; connectionId?: string | null;
}>;
export type CaptureTraceSummary = CaptureSummary & Readonly<{ shapeRef?: string | null }>;
/** Values here have already passed the canonical dialect's masking boundary. */
export type CaptureSummaryEvent = CaptureSummary & Readonly<{ detail?: Readonly<Record<string, unknown>>; databaseMemberKey?: string;
 serviceVersion?: string }>;
/** One redacted exception occurrence; identity is span/event position or the emitter's log uid. */
export type CaptureExceptionOccurrence = Readonly<{
 id: string; worktree: string; at: number; fingerprint: string; origin: 'span' | 'log';
 applicationOrigin?: ExceptionApplicationOrigin;
 serviceName?: string | null; serviceVersion?: string | null; type?: string | null; message?: string | null; topFrame?: string | null;
 traceId?: string | null; spanId?: string | null; escaped?: boolean;
 /** Facts of the nearest retained server span; null when uncorrelated/expired. */
 httpStatusCode?: number | null; durationMs?: number | null;
}>;
export type CaptureExceptionEvent = CaptureExceptionOccurrence & Readonly<{ kind: 'exception'; detail: Readonly<Record<string, unknown>> }>;
export type CaptureMetricEvent = Readonly<{ worktree: string; kind: 'metric'; metric: NormalizedMetricPoint }>;
export type CaptureEvent = (CaptureSummaryEvent | CaptureExceptionEvent | CaptureMetricEvent) & Readonly<{ physicalRootIdentity?: string }>;
export type CaptureExceptionGroup = Readonly<{
 fingerprint: string; count: number; firstAt: number; lastAt: number; lastId: string;
 applicationOrigin?: ExceptionApplicationOrigin | null;
 serviceName: string | null; lastServiceVersion: string | null; type: string | null; message: string | null; topFrame: string | null;
}>;
export type CaptureExceptionGroupsInput = Readonly<{ worktree: string; limit: number; fingerprints?: readonly string[];
 after?: Readonly<{ lastAt: number; fingerprint: string }> }>;
export type CaptureExceptionOccurrencesInput = Readonly<{ worktree: string; fingerprint: string; limit: number; before?: Readonly<{ at: number; id: string }> }>;
export type CaptureListInput = Readonly<{worktree: string; databaseMember?: DatabaseWorktreeTargetV1; applicationEvidenceOnly?: boolean; appLlmCalls?: DatabaseCaptureTracesListInputV1['appLlmCalls']; kind?: CaptureSummary['kind'] | 'databaseActivity'; traceId?: string; spanKind?: number; serviceName?: string; serviceVersion?: string;
 endpoint?: CaptureEndpointCursor;
 excludeServiceNames?: ReadonlySet<string | undefined>;
 endpoints?: readonly Readonly<{ method: string; route: string }>[];
 severityNumber?: number; since?: number; until?: number; limit: number; before?: Readonly<{at:number; id:string}>}>;
export type CaptureEndpointCursor = Readonly<{ serviceName: string; method: string; route: string }>;
export type CaptureEndpointSummary = CaptureEndpointCursor & Readonly<{ requestCount: number; errorCount: number; totalDurationMs: number; databaseTimeMs: number }>;
export type CaptureEndpointListInput = Readonly<{ worktree: string; limit: number; before?: CaptureEndpointCursor; since?: number; until?: number; endpoint?: CaptureEndpointCursor }>
 & Pick<DatabaseCaptureEndpointsListInputV1, 'route' | 'orderBy'>;

export const captureDatabaseDefinition = {
 migrations: captureMigrations,
 incumbentQueryFixture: { id: 'capture-readable', async run(tx: import('@happier-dev/plugin-sdk/storage').DaemonDatabaseMigrationReadTransaction) {
  await tx.query('SELECT id,worktree,at FROM captureSummaries LIMIT 1');
  await tx.query('SELECT id,worktree,at FROM captureDetails LIMIT 1');
  await tx.query('SELECT id,worktree,at FROM metricPoints LIMIT 1');
  await tx.query('SELECT pointId,worktree,at FROM metricBuckets LIMIT 1');
 } },
 retention: captureRetentionTables,
} as const;
