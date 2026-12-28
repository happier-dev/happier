import { describe, expect, it } from 'vitest';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabaseRow, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { analyzeMetricWindow } from '../analysis/metrics.js';
import type { NormalizedMetricPoint } from '../otlp/types.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { captureDatabaseDefinition, captureMigrations, createCaptureStore, type CaptureEvent } from './capture.js';

async function fixture() {
 const sqlite=createCaptureSqliteFixture();
 for(const migration of captureMigrations)await migration.up(sqlite.db);
 const publications:string[][]=[];
 const store=createCaptureStore(sqlite.db,keys=>publications.push([...keys]));
 return {...sqlite,store,publications};
}
function event(worktree:string,metric:NormalizedMetricPoint):CaptureEvent {
 return { worktree, kind: 'metric', metric };
}
describe('metric retained storage contracts',()=> {
 it('includes the retained sample at the exact metric window end in analysis', async () => {
  const f = await fixture();
  try {
   const until = 1_797_459_960_000;
   const window = { worktree: 'environment', since: until - 1000, until };
   const boundary: NormalizedMetricPoint = {
    metricType: 'gauge', name: 'queue.depth', unit: '1', dimensions: {},
    timeUnixNano: '1797459960000000123', value: 7,
   };
   const later = { ...boundary, timeUnixNano: '1797459960001000000', value: 9 };
   await f.store.write([event(window.worktree, boundary), event(window.worktree, later)]);
   const retained = await f.store.metricPoints(window);
   expect(retained).toEqual([boundary]);
   expect(analyzeMetricWindow(retained, window)).toMatchObject({
    status: 'complete', value: 7, reasons: [],
   });
  } finally { f.close(); }
 });
 it.each([1_797_435_880_266, 1_797_435_880_270])('keeps exact metric interval exposure at %i', async since => {
  const f = await fixture();
  try {
   const window = { worktree: 'environment', since, until: since + 1001 };
   const histogram: NormalizedMetricPoint = {
    metricType: 'histogram', name: 'http.server.request.duration', unit: 's', temporality: 'delta', dimensions: {},
    startTimeUnixNano: String(BigInt(window.since) * 1_000_000n), timeUnixNano: String(BigInt(window.until) * 1_000_000n),
    count: '4', bucketCounts: ['4', '0'], explicitBounds: [1],
   };
   await f.store.write([event(window.worktree, histogram)]);
   expect(analyzeMetricWindow(await f.store.metricPoints(window), { ...window, statistic: 'count' })).toMatchObject({
    status: 'complete', count: 4, intervalDurationMs: 1001, reasons: [], window: { since, until: window.until },
   });
  } finally { f.close(); }
 });
 it('negotiates the host byte envelope once across a multi-page window', async () => {
  const f = await fixture();
  try {
   const points: NormalizedMetricPoint[] = Array.from({ length: 160 }, (_, index) => ({
    metricType: 'gauge', name: 'queue.depth', unit: '1', dimensions: { queue: 'a'.repeat(360) },
    timeUnixNano: String((index + 2) * 1e6), value: String(index),
   }));
   await f.store.write(points.map(point => event('environment', point)));
   let refused = 0;
   const store = createCaptureStore({ ...f.db, async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
    const rows = await f.db.query<T>(statement, params);
    if (Buffer.byteLength(JSON.stringify(rows)) > limits.maximumResultBytes) {
     refused += 1;
     throw Object.assign(new Error('Host result envelope exceeded'), { code: 'daemon_database_result_too_large' });
    }
    return rows;
   } }, () => {});
   expect(await store.metricPoints({ worktree: 'environment', since: 1, until: 161 })).toEqual(points);
   expect(refused).toBe(2);
  } finally { f.close(); }
 });
 it('seeks across full predecessor pages without materializing the active predecessor groups again', async () => {
  const f = await fixture();
  try {
   const metric = (series: number, at: number): NormalizedMetricPoint => ({
    metricType: 'gauge', name: 'queue.depth', unit: '1',
    dimensions: { queue: `${series}-${'x'.repeat(360)}` },
    timeUnixNano: String(at * 1e6), value: String(at),
   });
   const series = Array.from({ length: 72 }, (_, index) => index);
   const older = series.map(index => metric(index, index + 1));
   const predecessors = series.map(index => metric(index, index + 101));
   const window = series.map(index => metric(index, index + 201));
   await f.store.write([...older, ...predecessors, ...window, metric(999, 150)].map(point => event('environment', point)));
   let predecessorMaterializations = 0;
   let acceptedPages = 0;
   const store = createCaptureStore({ ...f.db, async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
    const plan = await f.db.query<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement}`, params);
    const rows = await f.db.query<T>(statement, params);
    if (Buffer.byteLength(JSON.stringify(rows)) > limits.maximumResultBytes) {
     throw Object.assign(new Error('Host result envelope exceeded'), { code: 'daemon_database_result_too_large' });
    }
    if (plan.some(row => row.detail === 'MATERIALIZE prior')) predecessorMaterializations += 1;
    acceptedPages += 1;
    return rows;
   } }, () => {});
   expect(await store.metricPoints({ worktree: 'environment', since: 175, until: 272 })).toEqual([...predecessors, ...window]);
   expect(acceptedPages).toBeGreaterThan(3);
   expect(predecessorMaterializations).toBe(1);
  } finally { f.close(); }
 });
 it.each([1_797_459_960_006, 1_797_459_960_007])('keeps every cumulative baseline across pages at %i', async since => {
  const f = await fixture();
  try {
   const window = { worktree: 'environment', since, until: since + 1000 };
   const seriesCount = 2 * limits.maximumResultRows + 1;
   const point = (index: number, at: number, value: number): NormalizedMetricPoint => ({
    metricType: 'sum', name: 'jobs.completed', unit: '1', temporality: 'cumulative', isMonotonic: true,
    serviceInstanceId: `worker-${index}`, dimensions: {}, value,
    startTimeUnixNano: String(BigInt(since - 1000) * 1_000_000n),
    timeUnixNano: String(BigInt(at) * 1_000_000n),
   });
   await f.store.write(Array.from({ length: seriesCount }, (_, index) => [
    event(window.worktree, point(index, since, 7)),
    event(window.worktree, point(index, window.until, 8)),
   ]).flat());
   const points = await f.store.metricPoints(window);
   expect(analyzeMetricWindow(points, { ...window, statistic: 'sum' })).toMatchObject({
    status: 'complete', value: seriesCount, reasons: [],
   });
  } finally { f.close(); }
 });
 it('reads a page of histograms without a bucket query per point',async()=> {
  const f=await fixture();
  try {
   const points: NormalizedMetricPoint[] = Array.from({length:24}, (_,index)=>({
    metricType:'histogram',name:'duration',unit:'s',temporality:'delta',dimensions:{},
    startTimeUnixNano:'1000000',timeUnixNano:String((index+2)*1e6),count:'2',
    explicitBounds:[0.1],bucketCounts:[String(index%2),String(2-index%2)],
   }));
   const writeStart=f.statements.length;
   await f.store.write(points.map(point=>event('environment',point)));
   expect.soft(f.statements.length-writeStart).toBe(2);
   const before=f.statements.length;
   expect(await f.store.metricPoints({worktree:'environment',since:1,until:25})).toEqual(points);
   expect(f.statements.length-before).toBe(2);
   const replayStart=f.statements.length;
   await f.store.write(points.map(point=>event('environment',point)));
   expect(f.statements.length-replayStart).toBe(4);
   expect(f.publications).toEqual([['environment']]);
   const first=points[0]!;
   if (first.metricType !== 'histogram') throw new Error('Expected histogram fixture');
   const corrected={...first,explicitBounds:[],bucketCounts:['2']};
   await f.store.write([event('environment',corrected)]);
   expect(await f.store.metricPoints({worktree:'environment',since:1,until:25})).toEqual([corrected,...points.slice(1)]);
   expect(f.publications).toEqual([['environment'],['environment']]);
  } finally {f.close();}
 });
 it('can find expired rows through a leading time index on every retained table',async()=> {
  const f=await fixture();
  try {
   for (const {table,timeColumn} of captureDatabaseDefinition.retention) {
    const plan=await f.db.query<{detail:string}>(`EXPLAIN QUERY PLAN SELECT rowid FROM ${table} WHERE ${timeColumn} <= ? LIMIT ?`,[1000,100]);
    expect(plan.map(row=>row.detail).join('\n'),table).toMatch(/SEARCH .* USING COVERING INDEX/);
   }
  } finally {f.close();}
 });
 it('marks an incomplete retained bucket chunk instead of calculating plausible false percentiles',async()=> {
  const f=await fixture();
  try {
   const metric:NormalizedMetricPoint={metricType:'histogram',name:'http.server.request.duration',unit:'s',temporality:'delta',dimensions:{},
    startTimeUnixNano:'1000000000',timeUnixNano:'2000000000',count:'100',explicitBounds:[0.1,0.5],bucketCounts:['90','10','0']};
   await f.store.write([event('environment',metric)]);
   expect(f.statements.filter(statement=>statement.startsWith('INSERT INTO metricBuckets'))).toHaveLength(1); // one host-sized bucket write, not one worker call per bucket
   expect(analyzeMetricWindow(await f.store.metricPoints({worktree:'environment',since:1000,until:2000}),{since:1000,until:2000})).toMatchObject({status:'complete',count:100});
   // The real host retention owner deletes table chunks independently. A point
   // may remain readable between its bucket deletion and the point deletion.
   await f.db.execute('DELETE FROM metricBuckets WHERE worktree=? AND ordinal=0',['environment']);
   const observed=analyzeMetricWindow(await f.store.metricPoints({worktree:'environment',since:1000,until:2000}),{since:1000,until:2000});
   expect(observed).toMatchObject({status:'inconclusive',reasons:['missing_histogram_buckets']});
   expect(observed.value).toBeUndefined();
  } finally {f.close();}
 });
 it('reads selected series through one scoped projection among 100 Environments and 1000 emitter series, and publishes zero on replay',async()=> {
  const f=await fixture();
  try {
   let replay:CaptureEvent[]=[];
   for(let environment=0;environment<100;environment++) {
    const worktree=`environment-${environment}`;
    const events:CaptureEvent[]=[];
    for(let instance=0;instance<10;instance++)for(const at of [500,1000,2000,3000]) {
     const point:NormalizedMetricPoint={metricType:'sum',name:'request_count',unit:'{request}',temporality:'cumulative',isMonotonic:true,
      serviceName:instance<5?'api':'worker',serviceInstanceId:`instance-${environment}-${instance}`,dimensions:{},
      startTimeUnixNano:'100000000',timeUnixNano:String(at*1e6),value:String(at/100)};
     events.push(event(worktree,point));
    }
    await f.store.write(events);
    if(environment===42)replay=events;
   }
   const publications=f.publications.length;
   await f.store.write(replay);
   expect(f.publications).toHaveLength(publications);
   const statementsBefore=f.statements.length,rowsBefore=f.queryRows.length;
   const points=await f.store.metricPoints({worktree:'environment-42',name:'request_count',serviceName:'api',since:1000,until:3000});
   expect(points).toHaveLength(15); // five selected series, two samples + one boundary predecessor each
   expect([...new Set(points.map(point=>point.serviceInstanceId))]).toHaveLength(5);
   expect(f.queryRows.slice(rowsBefore)).toEqual([15]);
   expect(f.statements.length-statementsBefore).toBe(1); // one window projection, no Environment/series read fan-out
   expect(analyzeMetricWindow(points,{since:1000,until:3000,statistic:'sum'})).toMatchObject({status:'complete',value:100});
   console.info('metric selected-read shape',{environments:100,series:1000,storedPoints:4000,selectedSeries:5,projectedRows:15,statements:1,replayPublications:f.publications.length-publications});
  } finally {f.close();}
 });
});
