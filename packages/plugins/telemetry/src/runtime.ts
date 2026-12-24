import { maskPostgresqlObservationError } from '@happier-dev/databases/postgresql';
import { createCanonicalJsonSigningInput, type DeploymentTelemetryAssignmentV1 } from '@happier-dev/plugin-sdk';
import { createHash } from 'node:crypto';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { createCaptureStore, type CaptureEvent, type CaptureExceptionEvent, type CapturePublish } from './store/capture.js';
import { exceptionFingerprint, exceptionTopFrame } from './exceptions/grouping.js';
import { createCaptureIngest, openCaptureQuotaCoverage } from './store/ingest.js';
import type { StorageTransaction } from '@happier-dev/plugin-sdk/storage';
import { projectNormalizedLogJson, type NormalizeDatabaseStatement, type NormalizedException, type NormalizedResourceIdentity, type NormalizedTelemetryBatch, type OtlpAdmission, type OtlpSignal } from './otlp/types.js';
import type { IncomingMessage } from 'node:http';
import type { WireObservation } from './wire/tracker.js';
import { readSqlCommenterExecutionIdentity, type SqlCommenterExecutionIdentity } from './analysis/executionIdentity.js';
import { databaseEndpointKey } from '@happier-dev/database-protocol';

/** `capabilities` are the Environment's opt-ins, admitted once with the exporter token. */
export type CapturePartition = Readonly<{ partition: string; physicalRootIdentity?: string;
 capabilities?: DeploymentTelemetryAssignmentV1['capabilities']; isAssigned?: () => boolean }>;
const writerUnavailable = { status: 503, message: 'OTLP store write failed' } as const;

function exceptionEvent(input: Readonly<{ id: string; context: CapturePartition; origin: 'span' | 'log';
 resource: NormalizedResourceIdentity; exception: NormalizedException; traceId?: string; spanId?: string }>): CaptureExceptionEvent {
 const { exception, resource } = input;
 const topFrame = exceptionTopFrame(exception.stacktrace);
 return { kind: 'exception', id: input.id, worktree: input.context.partition, origin: input.origin,
  at: Number(BigInt(exception.timeUnixNano) / 1_000_000n),
  ...(exception.applicationOrigin ? { applicationOrigin: exception.applicationOrigin } : {}),
  fingerprint: exceptionFingerprint({ partition: input.context.partition, serviceName: resource.serviceName, exception }),
  serviceName: resource.serviceName, serviceVersion: resource.serviceVersion, type: exception.type, message: exception.message,
  topFrame, traceId: input.traceId, spanId: input.spanId, ...(exception.escaped === undefined ? {} : { escaped: exception.escaped }),
  detail: { exception, ...(resource.serviceName === undefined ? {} : { serviceName: resource.serviceName }),
   ...(resource.serviceVersion === undefined ? {} : { serviceVersion: resource.serviceVersion }) } };
}

/** One runner-owned store/writer, shared by local capture and the production collector. */
export async function createCaptureRuntime(input: {
 database: DaemonDatabase;
 normalizeStatement: NormalizeDatabaseStatement;
 publish: CapturePublish;
 quotaCoverageStorage?: StorageTransaction;
 reportCheckpointFailure?: () => void;
}) {
 const store = createCaptureStore(input.database, input.publish);
 const quotaCoverage = input.quotaCoverageStorage && await openCaptureQuotaCoverage(input.quotaCoverageStorage);
 const ingest = createCaptureIngest(store.write, input.publish, store.readCoverage, quotaCoverage, input.reportCheckpointFailure);
 const normalizeBatch = (batch: NormalizedTelemetryBatch, context: CapturePartition, deployed: boolean): CaptureEvent[] => {
  const fallbackCounts = new Map<string, number>();
  const logIdentities = batch.logs.map(log => {
   if (log.recordUid) {
    return { log, id: `log:${log.recordUid}`, exceptionId: `exception:log:${log.recordUid}` };
   }
   const base = createCanonicalJsonSigningInput(projectNormalizedLogJson(log));
   const occurrence = fallbackCounts.get(base) ?? 0;
   fallbackCounts.set(base, occurrence + 1);
   const digest = createHash('sha256').update(JSON.stringify([base, occurrence])).digest('hex');
   return { log, id: `log:${digest}`, exceptionId: `exception:log:${digest}` };
  });
  return [
   ...(batch.metrics ?? []).map(metric => ({ worktree: context.partition, kind: 'metric' as const, metric })),
   ...batch.spans.map(span => ({
    id: `span:${span.traceId}:${span.spanId}`, worktree: context.partition, kind: span.database ? 'query' as const : 'span' as const, source: 'otlp' as const,
    physicalRootIdentity: context.physicalRootIdentity,
    at: Number(BigInt(span.startTimeUnixNano) / 1_000_000n), traceId: span.traceId, spanId: span.spanId,
    shape: span.database ? span.database.shape : (!deployed && span.requestLine) || span.name, durationMs: span.durationMs, outcome: span.status,
    parentSpanId: span.parentSpanId, spanKind: span.kind, serviceName: span.serviceName, serviceVersion: span.serviceVersion,
    ...(context.capabilities?.appLlmCost === true && span.genAi ? { genAi: span.genAi } : {}),
    endpointMethod: span.endpoint?.method, endpointRoute: span.endpoint?.route, httpStatusCode: span.httpStatusCode,
    statementKind: span.database?.statementKind, parameterIdentity: span.database?.parameterIdentity,
    callsite: span.database?.callsite, executionIdentity: span.database?.executionIdentity ?? (span.database && !deployed ? span.spanId : undefined),
    ...(deployed && span.database?.endpoint && { databaseMemberKey: databaseEndpointKey(span.database.endpoint) }),
    // Stacks are stored once, as exception occurrences, and only when selected.
    detail: { span: (({ exceptions: _exceptions, genAi: _genAi, requestLine: _requestLine, database, ...rest }) => ({
     ...rest, ...(database && { database: (({ endpoint: _endpoint, ...query }) => query)(database) }),
    }))(span) },
   })),
   ...(context.capabilities?.exceptions === true ? batch.spans.flatMap(span => (span.exceptions ?? []).map(({ eventIndex, ...exception }) => exceptionEvent({
    id: `exception:${span.traceId}:${span.spanId}:${eventIndex}`, context, origin: 'span', resource: span, exception,
    traceId: span.traceId, spanId: span.spanId }))) : []),
   ...(context.capabilities?.exceptions === true ? logIdentities.flatMap(({ log, exceptionId }) => log.exception ? [exceptionEvent({
    id: exceptionId, context, origin: 'log', resource: log, exception: log.exception,
    traceId: log.traceId, spanId: log.spanId })] : []) : []),
   ...logIdentities.map(({ log, id }) => ({
    id,
    worktree: context.partition, kind: 'log' as const, source: 'otlp' as const,
    physicalRootIdentity: context.physicalRootIdentity,
    at: Number(BigInt(log.timeUnixNano !== '0' ? log.timeUnixNano : log.observedTimeUnixNano) / 1_000_000n), traceId: log.traceId, spanId: log.spanId,
    serviceName: log.serviceName, severityNumber: log.severityNumber,
    detail: { log: log.exception ? (({ exception: _exception, ...rest }) => rest)(log) : log },
   })),
  ];
 };
 return {
  store, ingest,
  async removeWorktree(physicalRoot: string) {
   // Removal already settled; this identity must never be resolved against the filesystem again.
   await ingest.exclusive(async () => {
    const persistedPartitions = await store.worktreePartitions(physicalRoot);
    const partitions = new Set([...persistedPartitions, ...ingest.pendingWorktreePartitions(physicalRoot)]);
    for (const partition of partitions) {
     const before = (await ingest.readCoverage(partition)).lostObservations;
     await store.clear(partition);
     await ingest.clearCoverage(partition, before);
     await store.forgetWorktree(partition);
     ingest.forgetWorktreeCoverage(partition);
    }
   });
  },
  recordCoverage(partition: string, reason: string, physicalRootIdentity?: string) {
   ingest.recordLoss(partition, reason, 1, physicalRootIdentity);
  },
  observeWire(observations: readonly WireObservation[], { partition, physicalRootIdentity }: CapturePartition, databaseMemberKey?: string) {
   const events = observations.map((observation): CaptureEvent => {
    if (observation.kind === 'transaction') {
     return { id: observation.id, worktree: partition, kind: 'transaction', source: 'wire', connectionId: observation.connectionId,
      physicalRootIdentity, databaseMemberKey,
      at: observation.startedAt, durationMs: observation.durationMs, outcome: observation.outcome,
      detail: { executionIds: observation.executionIds, transactionOutcome: observation.outcome } };
    }
    const parameters = Object.fromEntries(observation.parameters.map(value => [String(value.ordinal), { ...value }]));
    const tagged: { identity?: SqlCommenterExecutionIdentity | null } | undefined =
     observation.rawSql.includes('traceparent') ? {} : undefined;
    const normalized = observation.sqlUnavailable ? { shape: null, fingerprint: null, maskedSql: null, maskedParameters: null, statementKind: 'unknown' as const, parameterIdentity: undefined }
     : input.normalizeStatement(observation.rawSql, parameters, tagged && (comment => {
      const candidate = readSqlCommenterExecutionIdentity(comment);
      if (candidate) tagged.identity = tagged.identity === undefined ? candidate : null;
     }));
    return { id: observation.id, worktree: partition, kind: 'query', source: 'wire', at: observation.startedAt,
     physicalRootIdentity,
     shape: normalized.shape, durationMs: observation.durationMs, outcome: observation.outcome,
     databaseMemberKey,
     statementKind: observation.role === 'control' ? 'control' : normalized.statementKind, parameterIdentity: normalized.parameterIdentity,
     ...(normalized.shape && tagged?.identity), transactionId: observation.transactionId, connectionId: observation.connectionId,
     detail: { sql: normalized.maskedSql, parameters: normalized.maskedParameters ?? null,
      transactionId: observation.transactionId, rowCount: observation.rowCount,
      error: observation.error ? maskPostgresqlObservationError(observation.error) : null },
    };
   });
   ingest.offer(events);
  },
  /** P6 uses the same receiver/parser and supplies its token-hash admission. */
  async acquireReceiver(options: { port: number; host?: '127.0.0.1' | '0.0.0.0'; context: CapturePartition;
   admit?: (request: IncomingMessage, signal: OtlpSignal) => OtlpAdmission<CapturePartition> | Promise<OtlpAdmission<CapturePartition>>;
   writerAvailable?: () => boolean;
   analytics?: import('./otlp/types.js').AnalyticsReceiverOptions;
   /** Affected exception groups after their occurrences committed; the issue writer runs after the response. */
   onExceptionsCommitted?: (context: CapturePartition, fingerprints: readonly string[]) => void;
   onTraceBatchCommitted?: (context: CapturePartition, traceIds: readonly string[]) => void }) {
   const { startOtlpReceiver } = await import('./otlp/receiver.js');
   const checkWriter = (context: CapturePartition) => options.writerAvailable?.() === false || context.isAssigned?.() === false
    ? writerUnavailable : undefined;
   const receiver = await startOtlpReceiver({ ...options, normalizeStatement: input.normalizeStatement,
    async admit(request, signal): Promise<OtlpAdmission<CapturePartition>> {
     const admission = options.admit ? await options.admit(request, signal) : { accepted: true as const, context: options.context };
     if (admission.accepted && signal === 'metrics' && admission.context.capabilities?.metrics !== true) {
      return { accepted: false, status: 403, message: 'Metric capture is disabled' };
     }
     return admission;
    },
    checkWriter: options.admit && checkWriter,
    async onBatch(batch, context) {
     const events = normalizeBatch(batch, context, options.admit !== undefined);
     const result = await ingest.exclusive(async () => {
      const refusal = options.admit && checkWriter(context);
      if (refusal) return { accepted: false as const, retryable: true, ...refusal };
      return ingest.write(events, batch.rejectedRecords ? {
       partition: context.partition, count: batch.rejectedRecords, physicalRootIdentity: context.physicalRootIdentity,
      } : undefined);
     });
     if (result.accepted) {
      if (options.admit) {
       const fingerprints = [...new Set(events.flatMap(event => event.kind === 'exception' ? [event.fingerprint] : []))];
       if (fingerprints.length) options.onExceptionsCommitted?.(context, fingerprints);
      }
      if (result.changedTraceIds.length) options.onTraceBatchCommitted?.(context, result.changedTraceIds);
      return { accepted: true as const };
     }
     if ('status' in result) return result;
     if (options.admit) {
      const full = result.storageFull === true;
      return { accepted: false as const, retryable: !full, ...(full ? { status: 507 as const } : {}),
       message: full ? 'collector storage full' : 'OTLP store write failed' };
     }
     return { accepted: true as const, rejectedRecords: events.length, message: 'Capture coverage lost while storage was unavailable' };
    },
   });
   return { endpoint: receiver.url, release: receiver.close };
  },
  /** Clear shares the admitted writer lifetime; no ingestion or clearing wakes maintenance. */
  clear(partition: string) { return ingest.exclusive(async () => {
   const before = (await ingest.readCoverage(partition)).lostObservations;
   await store.clear(partition);
   await ingest.clearCoverage(partition, before);
  }); },
 };
}
export type CaptureRuntime = Awaited<ReturnType<typeof createCaptureRuntime>>;
