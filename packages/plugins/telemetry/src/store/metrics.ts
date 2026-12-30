import { createHash } from 'node:crypto';
import type { DaemonDatabaseTransaction, DaemonDatabaseMigration, DaemonDatabaseRow, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';
import { httpMetricRouteDimensions, type NormalizedMetricPoint } from '../otlp/types.js';
import { metricSeriesKey } from '../otlp/metricSeriesKey.js';
import { metricTimestampMs, metricWindowBoundMs } from '../otlp/metricTime.js';
import { captureUpsert, writeCaptureRows } from './writeRows.js';

function metricPointId(series: string, point: NormalizedMetricPoint): string {
 return createHash('sha256').update(JSON.stringify([series,point.startTimeUnixNano,point.timeUnixNano])).digest('hex');
}
export const metricMigration: DaemonDatabaseMigration = { version: 4, id: 'metric-points', async up(tx) {
 await tx.execute('CREATE TABLE metricPoints (worktree TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,series TEXT NOT NULL,name TEXT NOT NULL,serviceName TEXT,serviceVersion TEXT,body TEXT NOT NULL,PRIMARY KEY(worktree,id))');
 await tx.execute('CREATE INDEX metricPartitionWindow ON metricPoints(worktree,at,id)');
 await tx.execute('CREATE INDEX metricWindow ON metricPoints(worktree,name,serviceName,at,id)');
 await tx.execute('CREATE INDEX metricSeriesWindow ON metricPoints(worktree,series,at,id)');
 await tx.execute('CREATE TABLE metricBuckets (worktree TEXT NOT NULL,pointId TEXT NOT NULL,at INTEGER NOT NULL,ordinal INTEGER NOT NULL,bucketCount TEXT NOT NULL,bound REAL,PRIMARY KEY(worktree,pointId,ordinal))');
} };
export const metricRetention = [
 { table: 'metricBuckets', timeColumn: 'at', changeKeyColumn: 'worktree' },
 { table: 'metricPoints', timeColumn: 'at', changeKeyColumn: 'worktree' },
] as const;
export type MetricPointsInput = Readonly<{worktree:string;since:number;until:number;name?:string | readonly string[];serviceName?:string;serviceVersion?:string}>;

const pointFields = ['id','worktree','at','series','name','serviceName','serviceVersion','body'];
const freshPoint = captureUpsert('metricPoints', pointFields, 'ON CONFLICT(worktree,id) DO NOTHING');
const correctedPoint = captureUpsert('metricPoints', pointFields,
 'ON CONFLICT(worktree,id) DO UPDATE SET body=excluded.body WHERE body IS NOT excluded.body');
const metricBucket = captureUpsert('metricBuckets', ['worktree','pointId','at','ordinal','bucketCount','bound'],
 'ON CONFLICT(worktree,pointId,ordinal) DO UPDATE SET bucketCount=excluded.bucketCount,bound=excluded.bound WHERE bucketCount IS NOT excluded.bucketCount OR bound IS NOT excluded.bound');
const deleteExtraBuckets = `DELETE FROM metricBuckets WHERE rowid IN(
 SELECT bucket.rowid FROM json_each(?) AS correction JOIN metricBuckets AS bucket
 ON bucket.worktree = ? AND bucket.pointId = json_extract(correction.value,'$[0]')
 AND bucket.ordinal >= json_extract(correction.value,'$[1]') LIMIT ?)`;

/** Batch writes by the same host envelopes as capture summaries and details. */
export async function writeMetricPoints(tx: DaemonDatabaseTransaction, worktree: string, points: readonly NormalizedMetricPoint[]): Promise<boolean> {
 const batch = new Map<string, { point: NormalizedMetricPoint; row: readonly DaemonDatabaseValue[] }>();
 let changed = false;
 async function flush() {
  const inserted = new Set<string>();
  await writeCaptureRows(tx, freshPoint, Array.from(batch.values(), entry => entry.row), inserted);
  changed ||= inserted.size > 0;
  const conflicts = [...batch].filter(([id]) => !inserted.has(id));
  if (conflicts.length) {
   const updated = await writeCaptureRows(tx, correctedPoint, conflicts.map(([, entry]) => entry.row));
   changed ||= updated > 0;
   const corrections = conflicts.flatMap(([id, { point }]) => point.metricType === 'histogram'
    ? [JSON.stringify([id, point.bucketCounts.length])] : []);
   if (corrections.length) {
    // All IDs are fixed-width SHA-256. Bound both the JSON binds and
    // the number of bucket rows affected when replacing a histogram.
    const encodedRowBytes = corrections.reduce((size, row) => Math.max(size, Buffer.byteLength(row) + 1), 0);
    const availableBytes = limits.maximumInputBytes - Buffer.byteLength(deleteExtraBuckets) - Buffer.byteLength(worktree) - 10;
    const correctionsPerStatement = Math.max(1, Math.floor(availableBytes / encodedRowBytes));
    for (let offset = 0; offset < corrections.length; offset += correctionsPerStatement) {
     const identities = `[${corrections.slice(offset, offset + correctionsPerStatement).join(',')}]`;
     let removed: number;
     do {
      ({ changes: removed } = await tx.execute(deleteExtraBuckets, [identities, worktree, limits.maximumAffectedRows]));
      changed ||= removed > 0;
     } while (removed === limits.maximumAffectedRows);
    }
   }
  }
  function* buckets() {
   for (const [id, { point, row }] of batch) {
    if (point.metricType !== 'histogram') continue;
    for (let ordinal = 0; ordinal < point.bucketCounts.length; ordinal++) {
     yield [worktree,id,row[2]!,ordinal,point.bucketCounts[ordinal]!,point.explicitBounds[ordinal] ?? null];
    }
   }
  }
  const bucketChanges = await writeCaptureRows(tx, metricBucket, buckets());
  changed ||= bucketChanges > 0;
  batch.clear();
 }
 for (const point of points) {
  const series = metricSeriesKey(point);
  const id = metricPointId(series, point);
  const at = metricTimestampMs(point.timeUnixNano);
  const body = point.metricType === 'histogram' ? JSON.stringify({...point,bucketCounts:undefined,explicitBounds:undefined}) : JSON.stringify(point);
  // Preserve ordered corrections (including an exporter repeating a point inside one request).
  if (batch.has(id)) await flush();
  batch.set(id, { point, row: [id,worktree,at,series,point.name,point.serviceName ?? null,point.serviceVersion ?? null,body] });
 }
 if (batch.size) await flush();
 return changed;
}

type MetricServiceWindow = Pick<MetricPointsInput, 'worktree' | 'since' | 'until'>;
type MetricProducerSelection = MetricServiceWindow & Readonly<{
 name?: string;
 serviceVersion?: string;
 metricType?: NormalizedMetricPoint['metricType'];
 routes?: readonly Readonly<{ method: string; route: string }>[];
}>;

function metricProducerQuery({ worktree, since, until, name, serviceVersion, metricType, routes }: MetricProducerSelection) {
 const predicates = ["worktree=? AND at>? AND at<=? AND serviceName<>''"];
 const params: DaemonDatabaseValue[] = [worktree, metricWindowBoundMs(since), metricWindowBoundMs(until)];
 if (name !== undefined) { predicates.push('name=?'); params.push(name); }
 if (serviceVersion !== undefined) { predicates.push('serviceVersion=?'); params.push(serviceVersion); }
 if (metricType !== undefined) { predicates.push("json_extract(body,'$.metricType')=?"); params.push(metricType); }
 if (routes !== undefined) {
  const { method, legacyMethod, route } = httpMetricRouteDimensions;
  predicates.push(`(coalesce(json_extract(body,'$.dimensions."${method}"'),json_extract(body,'$.dimensions."${legacyMethod}"')),
    json_extract(body,'$.dimensions."${route}"')) IN (
      SELECT json_extract(value,'$.method'),json_extract(value,'$.route') FROM json_each(?)
    )`);
  params.push(JSON.stringify(routes));
 }
 const statement = `SELECT serviceName,coalesce(serviceVersion,'') AS version FROM metricPoints
      WHERE ${predicates.join(' AND ')}`;
 return { statement, params };
}

export function createMetricStore(queryPage: <T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[], requested: number) => Promise<{ rows: readonly T[]; pageSize: number }>) {
 type Bucket = { point: number; ordinal: number; bucketCount: string; bound: number | null };
 async function readBuckets(worktree: string, ids: readonly string[]) {
  const bucketsByPoint = new Map<number, Bucket[]>();
  if (!ids.length) return bucketsByPoint;
  // Point IDs are fixed-width SHA-256 and the parent page has at most maximumResultRows IDs.
  const encodedIds = JSON.stringify(ids);
  let afterPoint = -1, afterOrdinal = -1, requested: number = limits.maximumResultRows;
  while (true) {
   const page = await queryPage<Bucket>(`SELECT ids.key AS point, buckets.ordinal, buckets.bucketCount, buckets.bound
    FROM json_each(?) ids JOIN metricBuckets buckets ON buckets.pointId = ids.value AND buckets.worktree = ?
    WHERE (ids.key, buckets.ordinal) > (?,?) ORDER BY ids.key,buckets.ordinal LIMIT ?`,
   [encodedIds,worktree,afterPoint,afterOrdinal],requested);
   for (const bucket of page.rows) {
    const pointBuckets = bucketsByPoint.get(bucket.point);
    if (pointBuckets) pointBuckets.push(bucket);
    else bucketsByPoint.set(bucket.point, [bucket]);
   }
   if (page.rows.length < page.pageSize) return bucketsByPoint;
   const last = page.rows[page.rows.length-1]!;
   afterPoint = last.point;
   afterOrdinal = last.ordinal;
   requested = page.pageSize;
  }
 }
 return {
  async firstMetricService(input: MetricProducerSelection & Readonly<{ name: string }>) {
   const { statement, params } = metricProducerQuery(input);
   const { rows } = await queryPage<{ serviceName: string }>(`${statement} ORDER BY serviceName LIMIT ?`, params, 1);
   return rows[0]?.serviceName;
  },
  async metricServices(input: MetricServiceWindow) {
   const { worktree, since, until } = input;
   const { statement, params } = metricProducerQuery(input);
   const services = new Map<string, string[]>();
   let afterService = '', afterVersion = '';
   while (true) {
    // The overview also lists services that only emitted spans.
    const page = await queryPage(`WITH producers AS (
      ${statement}
      UNION ALL
      SELECT serviceName,'' AS version FROM captureSummaries
      WHERE worktree=? AND at>=? AND at<? AND kind='span' AND spanKind=2 AND serviceName<>''
    ) SELECT DISTINCT serviceName,version FROM producers WHERE (serviceName,version)>(?,?) ORDER BY serviceName,version LIMIT ?`,
    [...params, worktree, since, until, afterService, afterVersion], limits.maximumResultRows);
    for (const row of page.rows) {
     afterService = String(row.serviceName);
     afterVersion = String(row.version);
     const versions = services.get(afterService) ?? [];
     if (afterVersion) versions.push(afterVersion);
     services.set(afterService, versions);
    }
    if (page.rows.length < page.pageSize) break;
   }
   return [...services].map(([serviceName, versions]) => ({ serviceName, versions }));
  },
  /** Includes each selected series' last pre-window sample for cumulative differencing. */
  async metricPoints(input:MetricPointsInput):Promise<readonly NormalizedMetricPoint[]> {
   const dimensions:string[]=[];
   const dimensionValues:DaemonDatabaseValue[]=[];
   if (typeof input.name === 'string') {
    dimensions.push('name=?');dimensionValues.push(input.name);
   } else if (input.name !== undefined) {
    dimensions.push('name IN (SELECT value FROM json_each(?))');dimensionValues.push(JSON.stringify(input.name));
   }
   for(const [column,value] of [['serviceName',input.serviceName],['serviceVersion',input.serviceVersion]] as const) {
    if(value!==undefined){dimensions.push(`${column}=?`);dimensionValues.push(value);}
   }
   const dimensionFilter = dimensions.length ? `AND ${dimensions.join(' AND ')}` : '';
   const windowFilter = `worktree=? AND at<=? AND at>? ${dimensionFilter}`;
   const since = metricWindowBoundMs(input.since), until = metricWindowBoundMs(input.until);
   const windowParams = [input.worktree,until,since,...dimensionValues];
   const result:NormalizedMetricPoint[]=[];
   let cursor:{at:number;id:string}|undefined;
   let readingWindow = false;
   let requested: number = limits.maximumResultRows;
   while(true) {
    const after=cursor?[cursor.at,cursor.id]:[];
    const continuingPrior = cursor !== undefined && !readingWindow;
    // The first page may hold the complete result. If it fills with
    // predecessors, seek the remaining predecessors in time order. Series
    // identity already includes name, serviceName and serviceVersion.
    const selected: Awaited<ReturnType<typeof queryPage>> = readingWindow
     ? await queryPage(`SELECT id,at,body FROM metricPoints WHERE ${windowFilter} AND (at,id)>(?,?) ORDER BY at,id LIMIT ?`,
      [...windowParams,...after],requested)
     : continuingPrior
     ? await queryPage(`SELECT id,at,body FROM metricPoints candidate
WHERE worktree=? AND at<=? AND (at,id)>(?,?) ${dimensionFilter}
AND NOT EXISTS (
 SELECT 1 FROM metricPoints newer WHERE newer.worktree=candidate.worktree AND newer.series=candidate.series
 AND newer.at<=? AND (newer.at,newer.id)>(candidate.at,candidate.id)
)
AND EXISTS (
 SELECT 1 FROM metricPoints active WHERE active.worktree=candidate.worktree AND active.series=candidate.series
 AND active.at>? AND active.at<=?
)
ORDER BY at,id LIMIT ?`,[input.worktree,since,...after,...dimensionValues,since,since,until],requested)
     : await queryPage(`WITH current AS (SELECT * FROM metricPoints WHERE ${windowFilter}),
prior AS (SELECT (SELECT previous.id FROM metricPoints previous WHERE previous.worktree=current.worktree AND previous.series=current.series AND previous.at<=? ORDER BY previous.at DESC,previous.id DESC LIMIT 1) AS id FROM current GROUP BY series),
selected AS (SELECT id,at,body FROM current UNION ALL SELECT id,at,body FROM metricPoints WHERE worktree=(SELECT worktree FROM current LIMIT 1) AND id IN(SELECT id FROM prior))
SELECT id,at,body FROM selected ORDER BY at,id LIMIT ?`,[...windowParams,since],requested);
    requested=selected.pageSize;
    // These rows have one producer; JSON and SQLite are the persistence boundary.
    const points = selected.rows.map(row => JSON.parse(String(row.body)) as NormalizedMetricPoint);
    const bucketsByPoint = await readBuckets(input.worktree, points.flatMap((point,index) =>
     point.metricType === 'histogram' ? [String(selected.rows[index]!.id)] : []));
    let histogramIndex = 0;
    for(const point of points) {
     if(point.metricType==='histogram') {
      const buckets=bucketsByPoint.get(histogramIndex++) ?? [];
      const bucketCounts=buckets.map(bucket=>String(bucket.bucketCount));
      // The retention owner removes host-sized table chunks independently. A
      // surviving point must not reinterpret a partial bucket chunk as a smaller histogram.
      const complete=buckets.length>0&&buckets.every((bucket,index)=>Number(bucket.ordinal)===index)
       &&buckets.at(-1)!.bound===null&&bucketCounts.reduce((count,value)=>count+BigInt(value),0n)===BigInt(point.count);
      result.push({...point,...(complete?{}:{incompleteBuckets:true as const}),bucketCounts,
       explicitBounds:buckets.filter(bucket=>bucket.bound!==null).map(bucket=>Number(bucket.bound))});
     } else result.push(point);
    }
    if(selected.rows.length<selected.pageSize) {
     if (!continuingPrior) break;
     readingWindow = true;
    }
    const last=selected.rows.at(-1);
    if (last) {
     cursor={at:Number(last.at),id:String(last.id)};
     readingWindow ||= cursor.at > since;
    }
   }
   return result;
  },
 };
}
