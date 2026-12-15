import {
  databaseActionLocalIdV1,
  TELEMETRY_METRICS_READ_ACTION_ID_V1,
  TelemetryMetricsReadResultV1Schema,
} from '@happier-dev/database-protocol';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1,
  projectPluginAccountCollectionContractRef,
} from '@happier-dev/plugin-sdk/collections';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/events';
import type { PluginAccountStorageConsumerContext } from '@happier-dev/plugin-sdk/storage';
import {
  projectTriageDisplayTextV1,
  TriageSourceDescriptorV1Schema,
  type TriageConfiguredSourceInstanceV1,
  type TriageGetInputV1,
  type TriageGetResultV1,
  type TriageScanInputV1,
  type TriageScanResultV1,
  type TriageSourceEntryLocalRefV1,
  type TriageSourceInstanceDraftV1,
} from '@happier-dev/triage-protocol/v1';
import {
  TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
  type ExceptionIssueRecord,
} from './issueRecord.js';
import type { ExceptionDetailDataV1 } from './contracts.js';

export const TELEMETRY_EXCEPTION_SOURCE_V1 = { pluginId: 'happier.telemetry', localId: 'exceptions' } as const;
export const TELEMETRY_EXCEPTION_ISSUE_WATCH_V1 = { publication: 'commit' } as const;
export const TELEMETRY_EXCEPTION_KIND_ID_V1 = 'exception';
const LABEL = 'Happier exceptions';
type IssueReadContext = PluginAccountStorageConsumerContext & Pick<PluginAccountActionContext, 'accountScope'> & Readonly<{ signal: AbortSignal }>;
type IssueDetailContext = IssueReadContext & Pick<PluginAccountActionContext, 'invokedAtMs'> & {
  services: Pick<PluginAccountActionContext['services'], 'actions'>;
};

/** The built-in, credentialless Account-data source (D30): one per Account, no connection row. */
export const TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1 = {
  v: 1,
  binding: { purpose: 'exceptions', source: 'accountData' },
  localInstanceKey: 'happier-exceptions',
  keyStability: 'stable',
  configuration: { v: 1, token: 'happier-exceptions-v1' },
  locator: { v: 1, displayLabel: LABEL },
} as const satisfies TriageSourceInstanceDraftV1;

export const TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1 =
  TriageSourceDescriptorV1Schema.parse({
    v: 1,
    purpose: 'exceptions',
    displayName: LABEL,
    issueWatch: TELEMETRY_EXCEPTION_ISSUE_WATCH_V1,
    // `scopeUnitId` below is the Environment the exception was observed in.
    scopeUnit: { singularLabel: 'Environment', pluralLabel: 'Environments', subject: 'deploymentEnvironment' },
    accountDataInstance: { sourceInstanceId: '6d04cf37-0f5b-4ccd-9a4b-370491c8c393', configurationRowId: 'happier-exceptions', draft: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1 },
    // Resolve, Reopen and Ignore are the issue's own header actions, routed to the collector's single writer.
    kinds: [
      {
        id: TELEMETRY_EXCEPTION_KIND_ID_V1,
        workflowSubject: 'errorIssue',
        displayName: 'Exception',
        pluralDisplayName: 'Exceptions',
        detailActions: true,
        // The Triage frame draws these tabs (r0.42); Overview carries Triage's own agent step.
        detailTabs: [
          { kind: 'shared', id: 'overview' },
          { kind: 'source', id: 'stack-trace', title: 'Stack trace', titleKey: 'plugins.telemetry.exceptions.tab.stackTrace' },
          { kind: 'source', id: 'occurrences', title: 'Occurrences', titleKey: 'plugins.telemetry.exceptions.tab.occurrences',
            summaryFact: 'events', scrollOwner: 'list' },
        ],
      },
    ],
  });

export function isTelemetryExceptionInstanceV1(
  instance: TriageConfiguredSourceInstanceV1,
): boolean {
  return (
    instance.instance.source.pluginId ===
      TELEMETRY_EXCEPTION_SOURCE_V1.pluginId &&
    instance.instance.source.localId ===
      TELEMETRY_EXCEPTION_SOURCE_V1.localId &&
    'source' in instance.binding &&
    instance.binding.source === 'accountData' &&
    instance.localInstanceKey ===
      TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey
  );
}

/** Own records are `personal`; a Team-shared record keeps its owner, like shared Happier tasks. */
export function exceptionLocalRefV1(
  rowId: string,
  ownerAccountId?: string,
): TriageSourceEntryLocalRefV1 {
  return {
    kindId: TELEMETRY_EXCEPTION_KIND_ID_V1,
    collisionScope:
      ownerAccountId === undefined ? 'personal' : `account:${ownerAccountId}`,
    entryId: rowId,
  };
}
function ownerOf(ref: TriageSourceEntryLocalRefV1): string | undefined | null {
  if (ref.kindId !== TELEMETRY_EXCEPTION_KIND_ID_V1) return null;
  if (ref.collisionScope === 'personal') return undefined;
  return ref.collisionScope.startsWith('account:') &&
    ref.collisionScope.length > 8
    ? ref.collisionScope.slice(8)
    : null;
}

const UNAVAILABLE = {
  class: 'transient',
  code: 'exceptionIssuesUnavailable',
} as const;
const INVALID = {
  class: 'unsupportedContract',
  code: 'invalidExceptionAddress',
} as const;

type Item = Readonly<{
  rowId: string;
  value: ExceptionIssueRecord;
  ownerAccountId?: string;
}>;

function state(record: ExceptionIssueRecord) {
  return record.status === 'open'
    ? {
        presentation: 'active' as const,
        // A regressed issue is open; its regression is the "regressed" status fact below, said once.
        nativeLabel: 'Open',
      }
    : record.status === 'resolved'
      ? {
          presentation: 'resolved' as const,
          nativeLabel: 'Resolved',
          completionReason: 'completed' as const,
        }
      : {
          presentation: 'closed' as const,
          nativeLabel: 'Ignored',
          completionReason: 'canceled' as const,
        };
}

/** Only Account issue metadata; occurrences and stacks are read on demand from the collector. */
function observation(
  item: Item,
  viewerAccountId: string | undefined,
): Extract<TriageGetResultV1, { kind: 'present' }> {
  const record = item.value;
  const title = projectTriageDisplayTextV1(record.title);
  const displayTitle = title.value || 'Exception';
  return {
    kind: 'present',
    localRef: exceptionLocalRefV1(item.rowId, item.ownerAccountId),
    locator: {
      v: 1,
      displayPath: displayTitle,
      routingToken: item.rowId,
    },
    snapshot: {
      v: 1,
      title: displayTitle,
      scopeLabel: LABEL,
      scopeDisplayName: record.serviceName ?? LABEL,
      scopeUnitId: record.environmentId,
      state: state(record),
      createdAtMs: record.createdAtMs,
      ...(record.status === 'resolved' && record.resolution
        ? { completedAtMs: record.resolution.atMs }
        : {}),
      // Counts cover the collector's retained window, so they are approximate totals.
      facts: [
        // A failure that came back after it was resolved: the row's Signal and the detail's lead, in the failure tone.
        ...(record.regressed ? [{ id: 'regressed', importance: 'primary' as const,
          value: { kind: 'status' as const, value: 'Regressed', tone: 'danger' as const } }] : []),
        ...(record.topFrame ? [{ id: 'culprit', importance: 'primary' as const, value: { kind: 'text' as const, value: record.topFrame } }] : []),
        { id: 'events', importance: 'secondary' as const,
          value: { kind: 'number' as const, value: record.count, format: 'compact' as const, approximate: true as const } },
        { id: 'last-seen', importance: 'secondary' as const,
          value: { kind: 'timestamp' as const, atMs: record.lastSeenAtMs, format: 'relative' as const } },
        ...(record.lastServiceVersion ? [{ id: 'release', importance: 'secondary' as const,
          value: { kind: 'text' as const, value: record.lastServiceVersion } }] : []),
        { id: 'first-seen', importance: 'supplementary' as const,
          value: { kind: 'timestamp' as const, atMs: record.firstSeenAtMs, format: 'relative' as const } },
      ],
      ...(title.truncated ? { projectionTruncated: true } : {}),
    },
    viewer: {
      involvement: viewerAccountId !== undefined && record.assigneeIds?.includes(viewerAccountId) ? ['assignee'] : [],
      sourceAttention: { level: 'none' },
    },
    sourceUpdatedAtMs: record.updatedAtMs,
  };
}

/**
 * Source-owned presentation for the detail surface, on the exact read only: what its occurrence and stack reads
 * address (the Environment and fingerprint) and the lifecycle facts its overview states. Never retained.
 */
function detailData(record: Item['value'], shared: boolean, revision: number): ExceptionDetailDataV1 {
  const failure = shared ? undefined : record.teamGrantFailure;
  return {
    v: 1 as const,
    environmentId: record.environmentId,
    ...(record.applicationOrigin ? { applicationOrigin: record.applicationOrigin } : {}),
    // A Team-shared read never carries the owner's fingerprint (the collector address of its occurrences).
    ...(shared ? {} : { fingerprint: record.fingerprint }),
    status: record.status,
    ...(record.regressed ? { regressed: true as const } : {}),
    count: record.count,
    firstSeenAtMs: record.firstSeenAtMs,
    lastSeenAtMs: record.lastSeenAtMs,
    asOfMs: record.asOfMs,
    ...(record.serviceName ? { serviceName: record.serviceName } : {}),
    ...(record.type ? { type: record.type } : {}),
    ...(record.topFrame ? { topFrame: record.topFrame } : {}),
    ...(record.lastServiceVersion ? { lastServiceVersion: record.lastServiceVersion } : {}),
    ...(record.assigneeIds === undefined ? {} : { assigneeIds: record.assigneeIds }),
    ...(record.trackerLink === undefined ? {} : { trackerLink: record.trackerLink }),
    ...(record.resolution ? { resolution: record.resolution } : {}),
    ...(failure === undefined ? {} : {
      teamGrantFailure: { ...failure, revision, collectionRef: grantCollectionRef() },
    }),
  };
}

function grantCollectionRef() {
  return projectPluginAccountCollectionContractRef(
    TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
    TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
  );
}

async function readFixVerification(
  record: ExceptionIssueRecord,
  shared: boolean,
  { accountScope, invokedAtMs, services: { actions }, signal }: IssueDetailContext,
): Promise<ExceptionDetailDataV1['fixVerification']> {
  const resolution = record.resolution;
  if (!resolution) return undefined;
  // The writer already determines qualifying recurrence and reopens the issue. Keep that result even offline.
  if (record.regressed) return { status: 'recurred' };
  if (!resolution.version) return undefined;
  const unavailable = { status: 'inconclusive', reason: 'history_unavailable' } as const;
  // Sharing the Account issue does not authorize a collector read.
  if (shared || !accountScope || !record.serviceName) return unavailable;
  const since = resolution.atMs;
  const until = invokedAtMs;
  const noTraffic = { status: 'inconclusive', reason: 'no_traffic' } as const;
  if (until <= since) return noTraffic;
  const address = { serverId: accountScope.serverId, environmentId: record.environmentId };
  try {
    const loaded = await actions.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address, { signal });
    if (!('ok' in loaded) || !loaded.ok || !loaded.environment.telemetryMachineId) return unavailable;
    const read = await actions.execute({
      pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
      localId: databaseActionLocalIdV1(TELEMETRY_METRICS_READ_ACTION_ID_V1),
    }, {
      ...address, since, until, serviceName: record.serviceName, serviceVersion: resolution.version,
      measure: { kind: 'http', statistic: 'requests' },
    }, { machineId: loaded.environment.telemetryMachineId, signal, machineAvailability: 'current' });
    const parsed = TelemetryMetricsReadResultV1Schema.safeParse(read);
    const result = parsed.success ? parsed.data.result : undefined;
    const measurements = result?.measurements;
    if (measurements && measurements.completeness !== 'unknown') {
      if (measurements.requestCount === 0) return noTraffic;
      if (measurements.requestCount !== undefined && measurements.requestCount > 0) {
        return { status: 'verified', requestCount: measurements.requestCount, window: measurements.window };
      }
    }
    return result?.cause?.reason === 'no_traffic' ? noTraffic : unavailable;
  } catch (error) {
    if (signal.aborted) throw error;
    return unavailable;
  }
}

async function exactReadProjection(record: Item['value'], shared: boolean, revision: number, context: IssueDetailContext) {
  const fixVerification = await readFixVerification(record, shared, context);
  return {
    detailData: { ...detailData(record, shared, revision), ...(fixVerification === undefined ? {} : { fixVerification }) },
    ...(record.applicationOrigin === 'browser'
      ? { investigationDefaults: { permissionMode: 'default' as const } }
      : {}),
  };
}

function collection(context: IssueReadContext) {
  return (
    context.services.storage.account?.collection(
      TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
    ) ?? null
  );
}

type ScanPosition = Readonly<{
  scope: 'own' | 'shared';
  cursor?: string;
  limit: number;
  changeCursor?: number;
  moving?: boolean;
}>;

function readScanPosition(page: TriageScanInputV1['page']): ScanPosition | null {
  if (page.kind === 'initial') return { scope: 'own', limit: page.limit };
  try {
    const value: unknown = JSON.parse(page.continuation.token);
    if (!value || typeof value !== 'object'
      || !('scope' in value) || (value.scope !== 'own' && value.scope !== 'shared')
      || !('limit' in value) || typeof value.limit !== 'number' || !Number.isSafeInteger(value.limit) || value.limit < 1) return null;
    const cursor = 'cursor' in value ? value.cursor : undefined;
    if (cursor !== undefined && typeof cursor !== 'string') return null;
    const changeCursor = 'changeCursor' in value ? value.changeCursor : undefined;
    if (changeCursor !== undefined
      && (typeof changeCursor !== 'number' || !Number.isSafeInteger(changeCursor) || changeCursor < 0)) return null;
    const moving = 'moving' in value ? value.moving : undefined;
    if (moving !== undefined && typeof moving !== 'boolean') return null;
    return { scope: value.scope, limit: value.limit, cursor, changeCursor, moving };
  } catch {
    return null;
  }
}

/** Own records first, then Team-shared records. Each group uses the Home's row write order. */
export async function scanTelemetryExceptions(
  input: TriageScanInputV1,
  context: IssueReadContext,
): Promise<TriageScanResultV1> {
  const position = readScanPosition(input.page);
  if (!isTelemetryExceptionInstanceV1(input.instance) || !position) return { kind: 'failed', failure: INVALID };
  let next = position;
  let { changeCursor } = position;
  let moving = position.moving === true || (input.page.kind === 'continuation' && changeCursor === undefined);
  // A change can put an unvisited row ahead of the keyset. Only a walk with
  // one reader snapshot can claim that an unobserved issue was absent.
  const observeReaderSnapshot = (cursor: number | undefined) => {
    if (cursor === undefined || (changeCursor !== undefined && cursor !== changeCursor)) moving = true;
    changeCursor ??= cursor;
  };
  const items: Item[] = [];
  const completed = (sharedUnavailable: boolean): TriageScanResultV1 => ({
    kind: 'complete',
    observations: items.map(item => observation(item, context.accountScope?.accountId)),
    evidence: sharedUnavailable
      ? { kind: 'partial', reason: 'sharedIssuesUnavailable' }
      : moving ? { kind: 'moving', reason: 'rowOrderChanged' } : { kind: 'walkFinished' },
  });
  const cancellation = { signal: context.signal };
  try {
    const issues = collection(context);
    if (!issues) return { kind: 'failed', failure: UNAVAILABLE };
    while (items.length < position.limit) {
      const query = {
        index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc',
        cursor: next.cursor, limit: Math.min(position.limit - items.length, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1),
      } as const;
      if (next.scope === 'own') {
        const own = await issues.query(query, cancellation);
        observeReaderSnapshot(own.changeCursor);
        items.push(...own.rows);
        next = own.nextCursor
          ? { ...next, cursor: own.nextCursor }
          : { scope: 'shared', limit: position.limit };
        continue;
      }
      try {
        const shared = await issues.sharing.sharedWithMe({ query }, cancellation);
        observeReaderSnapshot(shared.changeCursor);
        items.push(...shared.rows);
        if (!shared.nextCursor) return completed(false);
        next = { ...next, cursor: shared.nextCursor };
      } catch (error) {
        if (context.signal.aborted) throw error;
        return completed(true);
      }
    }
  } catch (error) {
    if (context.signal.aborted) throw error;
    return { kind: 'failed', failure: { ...UNAVAILABLE, ...(isPluginError(error) ? { code: error.code } : {}) } };
  }
  return {
    kind: 'page',
    observations: items.map(item => observation(item, context.accountScope?.accountId)),
    evidence: { kind: 'partial', reason: 'pageLimit' },
    continuation: { v: 1, token: JSON.stringify({ ...next, changeCursor, ...(moving ? { moving: true } : {}) }) },
  };
}

export async function getTelemetryException(
  input: TriageGetInputV1,
  context: IssueDetailContext,
): Promise<TriageGetResultV1> {
  const owner = ownerOf(input.localRef);
  if (!isTelemetryExceptionInstanceV1(input.instance) || owner === null)
    return { kind: 'unresolved', localRef: input.localRef, failure: INVALID };
  const issues = collection(context);
  if (!issues)
    return {
      kind: 'unresolved',
      localRef: input.localRef,
      failure: UNAVAILABLE,
    };
  try {
    if (owner === undefined) {
      const row = await issues.get(input.localRef.entryId, {
        signal: context.signal,
      });
      return row === null
        ? { kind: 'absent', localRef: input.localRef }
        : { ...observation({ rowId: row.rowId, value: row.value }, context.accountScope?.accountId), ...await exactReadProjection(row.value, false, row.revision, context) };
    }
    const row = await issues.sharing.get(
      { ownerAccountId: owner, rowId: input.localRef.entryId },
      { signal: context.signal },
    );
    return {
      ...observation({ rowId: row.rowId, value: row.value, ownerAccountId: row.ownerAccountId }, context.accountScope?.accountId),
      ...await exactReadProjection(row.value, true, row.revision, context),
    };
  } catch (error) {
    if (context.signal.aborted) throw error;
    // A revoked or missing grant is absence for this viewer; it never discloses the owner's record.
    if (
      isPluginError(error) &&
      (error.code === 'collection_access_forbidden' ||
        error.code === 'collection_subject_not_found' ||
        (owner !== undefined && error.code === 'collection_unavailable'))
    ) {
      return { kind: 'absent', localRef: input.localRef };
    }
    return {
      kind: 'unresolved',
      localRef: input.localRef,
      failure: {
        ...UNAVAILABLE,
        ...(isPluginError(error) ? { code: error.code } : {}),
      },
    };
  }
}
