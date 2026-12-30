import {
  databaseActionLocalIdV1,
  TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1,
  TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1,
  projectPluginAccountCollectionContractRef,
} from '@happier-dev/plugin-sdk/collections';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/events';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountStorageConsumerContext } from '@happier-dev/plugin-sdk/storage';
import {
  projectTriageDisplayTextV1,
  TriageSourceDescriptorV1Schema,
  TriageSourceFailureV1Schema,
  type TriageConfiguredSourceInstanceV1,
  type TriageGetInputV1,
  type TriageGetResultV1,
  type TriageScanInputV1,
  type TriageScanResultV1,
  type TriageSourceEntryLocalRefV1,
  type TriageSourceFailureV1,
  type TriageSourceInstanceDraftV1,
} from '@happier-dev/triage-protocol/v1';
import { projectTriageSourceInvocationFailureV1 } from '@happier-dev/triage-sources/runtime';
import {
  environmentIssuesResultSchema,
  TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX,
  TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
  type EnvironmentIssueRecord,
  type ExceptionIssueRecord,
} from './issueRecord.js';
import { exceptionOccurrencesReadResultSchema, type ExceptionDetailDataV1 } from './contracts.js';

export const TELEMETRY_EXCEPTION_SOURCE_V1 = { pluginId: 'happier.telemetry', localId: 'exceptions' } as const;
export const TELEMETRY_EXCEPTION_ISSUE_WATCH_V1 = { publication: 'commit' } as const;
export const TELEMETRY_EXCEPTION_KIND_ID_V1 = 'exception';
const LABEL = 'Happier exceptions';
type IssueCollectionContext = PluginAccountStorageConsumerContext & Pick<PluginAccountActionContext, 'accountScope'> & Readonly<{ signal: AbortSignal }>;
type IssueReadContext = IssueCollectionContext & {
  services: Pick<PluginAccountActionContext['services'], 'actions'>;
};
type IssueDetailContext = IssueReadContext & Pick<PluginAccountActionContext, 'invokedAtMs'>;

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
    displayNameKey: 'plugins.telemetry.exceptions.source',
    issueWatch: TELEMETRY_EXCEPTION_ISSUE_WATCH_V1,
    // `scopeUnitId` below is the Environment the exception was observed in.
    scopeUnit: { singularLabel: 'Environment', pluralLabel: 'Environments', pluralLabelKey: 'plugins.telemetry.exceptions.environments', subject: 'deploymentEnvironment' },
    accountDataInstance: { sourceInstanceId: '6d04cf37-0f5b-4ccd-9a4b-370491c8c393', configurationRowId: 'happier-exceptions', draft: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1 },
    // Resolve, Reopen and Ignore are the issue's own header actions, routed to the collector's single writer.
    kinds: [
      {
        id: TELEMETRY_EXCEPTION_KIND_ID_V1,
        workflowSubject: 'errorIssue',
        displayName: 'Exception',
        displayNameKey: 'plugins.telemetry.exceptions.kind.one',
        pluralDisplayName: 'Exceptions',
        pluralDisplayNameKey: 'plugins.telemetry.exceptions.kind.other',
        detailActions: true,
        // The Triage frame draws these tabs (r0.42); Overview carries Triage's own agent step.
        detailTabs: [
          { kind: 'shared', id: 'overview' },
          { kind: 'source', id: 'stack-trace', title: 'Stack trace', titleKey: 'plugins.telemetry.exceptions.tab.stackTrace' },
          { kind: 'source', id: 'occurrences', title: 'Occurrences', titleKey: 'plugins.telemetry.exceptions.tab.occurrences',
            scrollOwner: 'list' },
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

/** Environment refs travel between Accounts. Personal grants retain their issuing Account. */
export function exceptionLocalRefV1(
  rowId: string,
  ownerAccountId?: string,
  environmentId?: string,
): TriageSourceEntryLocalRefV1 {
  const collisionScope = ownerAccountId ? `account:${ownerAccountId}`
    : environmentId ? `environment:${environmentId}` : 'personal';
  return {
    kindId: TELEMETRY_EXCEPTION_KIND_ID_V1,
    collisionScope,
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
  value: EnvironmentIssueRecord;
  ownerAccountId?: string;
}>;

function state(record: EnvironmentIssueRecord) {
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
    localRef: exceptionLocalRefV1(item.rowId, item.ownerAccountId, record.environmentId),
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
      ...(record.environmentId ? { scopeUnitId: record.environmentId } : {}),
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
function detailData(
  record: EnvironmentIssueRecord & Partial<Pick<ExceptionIssueRecord, 'fingerprint' | 'teamGrantFailure'>>,
  shared: boolean,
  revision: number,
): ExceptionDetailDataV1 {
  const failure = shared || record.environmentId ? undefined : record.teamGrantFailure;
  return {
    v: 1 as const,
    environmentId: record.environmentId,
    ...(record.applicationOrigin ? { applicationOrigin: record.applicationOrigin } : {}),
    // A Team-shared read never carries the owner's fingerprint (the collector address of its occurrences).
    ...(shared || record.fingerprint === undefined ? {} : { fingerprint: record.fingerprint }),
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

type EnvironmentCollectorAddress = Readonly<{ serverId: string; environmentId: string; collector: string }>;
type IssueCollectorAccess = EnvironmentCollectorAddress & Readonly<{ canChangeIssueStatus: boolean }>;

function collectorAddressForEnvironment(
  environmentId: string,
  environment: Pick<DeploymentEnvironmentHeaderV1, 'serverId' | 'telemetryMachineId' | 'capabilities'>,
): IssueCollectorAccess | undefined {
  return environment.telemetryMachineId ? {
    serverId: environment.serverId, environmentId, collector: environment.telemetryMachineId,
    canChangeIssueStatus: environment.capabilities?.changeIssueStatus === true,
  } : undefined;
}

async function readFixVerification(
  record: EnvironmentIssueRecord,
  issueId: string,
  { invokedAtMs, services: { actions }, signal }: IssueDetailContext,
  collectorAddress?: EnvironmentCollectorAddress,
): Promise<Pick<ExceptionDetailDataV1, 'fixVerification' | 'fixVerificationCoverage'>> {
  const resolution = record.resolution;
  if (!resolution) return {};
  // Reopened issues retain the writer’s recorded recurrence when the collector is offline.
  if (record.regressed) return { fixVerification: { status: 'recurred' } };
  if (!resolution.version) return {};
  const unavailable = { fixVerification: { status: 'inconclusive', reason: 'history_unavailable' } } as const;
  if (!collectorAddress) return unavailable;
  try {
    const { collector, serverId, environmentId } = collectorAddress;
    const read = await actions.execute({
      pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
      localId: databaseActionLocalIdV1(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
    }, {
      serverId, environmentId, issueId, verifyUntil: invokedAtMs,
    }, { machineId: collector, signal, machineAvailability: 'current' });
    const parsed = exceptionOccurrencesReadResultSchema.safeParse(read);
    if (!parsed.success || parsed.data.status !== 'verification') return unavailable;
    const { status: _status, ...details } = parsed.data;
    return details;
  } catch (error) {
    if (signal.aborted) throw error;
    return unavailable;
  }
}

async function exactReadProjection(record: Parameters<typeof detailData>[0], issueId: string, shared: boolean, revision: number,
  context: IssueDetailContext, collectorAddress?: IssueCollectorAccess) {
  if (!shared && context.accountScope && record.environmentId) {
    try {
      const loaded = await context.services.actions.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
        { serverId: context.accountScope.serverId, environmentId: record.environmentId }, { signal: context.signal });
      if ('ok' in loaded && loaded.ok) collectorAddress = collectorAddressForEnvironment(record.environmentId, loaded.environment);
    } catch (error) {
      if (context.signal.aborted) throw error;
      // The Account's retained issue still opens without Home.
    }
  }
  const verification = await readFixVerification(record, issueId, context, collectorAddress);
  return {
    detailData: { ...detailData(record, shared, revision), ...verification,
      ...(shared && collectorAddress ? { memberCollectorId: collectorAddress.collector } : {}),
      ...(collectorAddress?.canChangeIssueStatus ? { canChangeIssueStatus: true as const } : {}) },
    ...(record.applicationOrigin === 'browser'
      ? { investigationDefaults: { permissionMode: 'default' as const } }
      : {}),
  };
}

export function exceptionIssueCollection(context: IssueCollectionContext) {
  return (
    context.services.storage.account?.collection(
      TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
    ) ?? null
  );
}

type PersonalIssueCollection = NonNullable<ReturnType<typeof exceptionIssueCollection>>;

export async function queryPersonalIssuePage(
  context: IssueCollectionContext,
  issues: PersonalIssueCollection | null,
  query: Parameters<PersonalIssueCollection['query']>[0],
) {
  if (!issues) return { kind: 'unavailable', failure: UNAVAILABLE } as const;
  try {
    return { kind: 'page', page: await issues.query(query, { signal: context.signal }) } as const;
  } catch (error) {
    if (!context.signal.aborted && context.accountScope && isPluginError(error) && error.code === 'collection_unavailable') {
      return { kind: 'unavailable', failure: projectTriageSourceInvocationFailureV1(error, UNAVAILABLE.code) } as const;
    }
    throw error;
  }
}

type ScanPosition = Readonly<{
  scope: 'own' | 'shared' | 'environment';
  cursor?: string;
  envSkip?: number;
  limit: number;
  changeCursor?: number;
  moving?: boolean;
  issueCursor?: string;
  issueChangeCursor?: number;
  failure?: TriageSourceFailureV1;
}>;

const environmentIssuesAction = { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
  localId: databaseActionLocalIdV1(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1) } as const;

export async function readEnvironmentIssues(context: IssueReadContext, environment: EnvironmentCollectorAddress, selection: Readonly<{ selection: 'exact'; issueId: string }
  | { selection: 'page'; limit: number; cursor?: string }>) {
  const { serverId, environmentId, collector } = environment;
  const result = await context.services.actions.execute(environmentIssuesAction,
    { serverId, environmentId, ...selection }, { machineId: collector, signal: context.signal, machineAvailability: 'current' });
  return environmentIssuesResultSchema.parse(result);
}

function readScanPosition(page: TriageScanInputV1['page']): ScanPosition | null {
  if (page.kind === 'initial') return { scope: 'own', limit: page.limit };
  try {
    const value: unknown = JSON.parse(page.continuation.token);
    if (!value || typeof value !== 'object'
      || !('scope' in value) || (value.scope !== 'own' && value.scope !== 'shared' && value.scope !== 'environment')
      || !('limit' in value) || typeof value.limit !== 'number' || !Number.isSafeInteger(value.limit) || value.limit < 1) return null;
    const cursor = 'cursor' in value ? value.cursor : undefined;
    if (cursor !== undefined && typeof cursor !== 'string') return null;
    const envSkip = 'envSkip' in value ? value.envSkip : undefined;
    if (envSkip !== undefined && (typeof envSkip !== 'number' || !Number.isSafeInteger(envSkip) || envSkip < 0)) return null;
    const changeCursor = 'changeCursor' in value ? value.changeCursor : undefined;
    if (changeCursor !== undefined
      && (typeof changeCursor !== 'number' || !Number.isSafeInteger(changeCursor) || changeCursor < 0)) return null;
    const moving = 'moving' in value ? value.moving : undefined;
    const failure = TriageSourceFailureV1Schema.optional().safeParse('failure' in value ? value.failure : undefined);
    const issueCursor = 'issueCursor' in value ? value.issueCursor : undefined;
    const issueChangeCursor = 'issueChangeCursor' in value ? value.issueChangeCursor : undefined;
    if (moving !== undefined && moving !== true || !failure.success
        || issueCursor !== undefined && typeof issueCursor !== 'string'
        || issueChangeCursor !== undefined && (typeof issueChangeCursor !== 'number'
            || !Number.isSafeInteger(issueChangeCursor) || issueChangeCursor < 0)) return null;
    return { scope: value.scope, limit: value.limit, cursor, envSkip, changeCursor, moving, issueCursor, issueChangeCursor,
      failure: failure.data ?? ('incomplete' in value && value.incomplete === true ? UNAVAILABLE : undefined) };
  } catch {
    return null;
  }
}

/** Walk own records, explicitly shared personal records, then the admitted Environment collectors. */
export async function scanTelemetryExceptions(
  input: TriageScanInputV1,
  context: IssueReadContext,
): Promise<TriageScanResultV1> {
  const position = readScanPosition(input.page);
  if (!isTelemetryExceptionInstanceV1(input.instance) || !position) return { kind: 'failed', failure: INVALID };
  let next = position;
  let { changeCursor } = position;
  let moving = position.moving === true || (input.page.kind === 'continuation' && changeCursor === undefined);
  let { failure } = position;
  // A change can put an unvisited row ahead of the keyset. Only a walk with
  // one reader snapshot can claim that an unobserved issue was absent.
  const observeReaderSnapshot = (cursor: number | undefined) => {
    if (cursor === undefined || (changeCursor !== undefined && cursor !== changeCursor)) moving = true;
    changeCursor ??= cursor;
  };
  const items: Item[] = [];
  const completed = (partialFailure = failure): TriageScanResultV1 => ({
    kind: 'complete',
    observations: items.map(item => observation(item, context.accountScope?.accountId)),
    evidence: partialFailure
      ? { kind: 'partial', reason: 'sharedIssuesUnavailable', failure: partialFailure }
      : moving ? { kind: 'moving', reason: 'rowOrderChanged' } : { kind: 'walkFinished' },
  });
  const cancellation = { signal: context.signal };
  try {
    const issues = exceptionIssueCollection(context);
    if (!issues && !context.accountScope) return { kind: 'failed', failure: UNAVAILABLE };
    let ownIssues = issues;
    let environmentPage: Readonly<{
      cursor: string | undefined;
      items: readonly Readonly<{ id: string; serverId: string; telemetryMachineId?: string | null }>[];
      nextCursor: string | null | undefined;
    }> | null = null;
    while (items.length < position.limit) {
      const limit = Math.min(position.limit - items.length, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1);
      const query = { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor: next.cursor, limit } as const;
      if (next.scope === 'own') {
        const personal = await queryPersonalIssuePage(context, ownIssues, query);
        if (personal.kind === 'unavailable') {
          failure ??= personal.failure;
          ownIssues = null;
          next = { scope: 'shared', limit: position.limit };
          continue;
        }
        const own = personal.page;
        observeReaderSnapshot(own.changeCursor);
        items.push(...own.rows);
        next = own.nextCursor
          ? { ...next, cursor: own.nextCursor }
          : { scope: 'shared', limit: position.limit };
        continue;
      }

      if (next.scope === 'shared') {
        if (!issues) {
          failure ??= UNAVAILABLE;
          next = { scope: 'environment', limit: position.limit };
          continue;
        }
        try {
          const shared = await issues.sharing.sharedWithMe({ query }, cancellation);
          observeReaderSnapshot(shared.changeCursor);
          // A legacy automatic grant is not the Environment authorization.
          items.push(...shared.rows.filter(row => !row.value.environmentId));
          next = shared.nextCursor ? { ...next, cursor: shared.nextCursor } : { scope: 'environment', limit: position.limit };
        } catch (error) {
          if (context.signal.aborted) throw error;
          failure ??= projectTriageSourceInvocationFailureV1(error, UNAVAILABLE.code);
          next = { scope: 'environment', limit: position.limit };
        }
        continue;
      }

      if (!context.accountScope) return completed();
      if (!environmentPage || environmentPage.cursor !== next.cursor) {
        const homes = await context.services.actions.execute('deployments.environments.list', {
          serverId: context.accountScope.serverId, ...(next.cursor ? { cursor: next.cursor } : {}),
        }, cancellation);
        if (!('ok' in homes)) return completed(failure ?? UNAVAILABLE);
        if (!homes.ok) return completed(failure ?? { ...UNAVAILABLE, code: homes.error });
        environmentPage = { cursor: next.cursor, items: homes.items, nextCursor: homes.nextCursor };
      }
      const envIndex = next.envSkip ?? 0;
      const selected = environmentPage.items[envIndex];
      if (!selected) {
        if (!environmentPage.nextCursor) return completed();
        next = { scope: 'environment', cursor: environmentPage.nextCursor, limit: position.limit };
        environmentPage = null;
        continue;
      }
      if (selected.telemetryMachineId) {
        try {
          const page = await readEnvironmentIssues(context, { serverId: selected.serverId, environmentId: selected.id,
            collector: selected.telemetryMachineId }, {
            selection: 'page', limit, ...(next.issueCursor ? { cursor: next.issueCursor } : {}),
          });
          if (page.kind === 'page') {
            if (page.items.some(item => item.environmentId !== selected.id)) return completed(failure ?? UNAVAILABLE);
            if (next.issueCursor && (next.issueChangeCursor === undefined || next.issueChangeCursor !== page.changeCursor)) moving = true;
            const own = page.items.length === 0 || !ownIssues ? undefined : await queryPersonalIssuePage(context, ownIssues, {
              index: TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX,
              order: 'asc', prefixes: page.items.map(({ id }) => [selected.id, id]), limit: page.items.length,
            });
            if (own?.kind === 'unavailable') {
              failure ??= own.failure;
              ownIssues = null;
            }
            const ownIds = new Set(own?.kind === 'page' ? own.page.rows.map(row => row.rowId) : undefined);
            items.push(...page.items.filter(item => !ownIds.has(item.id)).map(value =>
              ({ rowId: value.id, value })));
            if (page.nextCursor) {
              next = { ...next, issueCursor: page.nextCursor, issueChangeCursor: page.changeCursor };
              continue;
            }
          } else if (page.kind !== 'disabled') failure ??= UNAVAILABLE;
        } catch (error) {
          if (context.signal.aborted) throw error;
          failure ??= projectTriageSourceInvocationFailureV1(error, UNAVAILABLE.code);
        }
      }
      if (envIndex + 1 < environmentPage.items.length) {
        next = { scope: 'environment', ...(next.cursor ? { cursor: next.cursor } : {}), envSkip: envIndex + 1, limit: position.limit };
      } else if (environmentPage.nextCursor) {
        next = { scope: 'environment', cursor: environmentPage.nextCursor, limit: position.limit };
        environmentPage = null;
      } else {
        return completed();
      }
    }
  } catch (error) {
    if (context.signal.aborted) throw error;
    // Let the Action host obtain the requester's Collection through its existing Ask.
    if (isPluginError(error) && error.code === 'requester_account_material_unavailable') throw error;
    return { kind: 'failed', failure: projectTriageSourceInvocationFailureV1(error, UNAVAILABLE.code) };
  }
  return {
    kind: 'page',
    observations: items.map(item => observation(item, context.accountScope?.accountId)),
    evidence: { kind: 'partial', reason: 'pageLimit' },
    continuation: { v: 1, token: JSON.stringify({ ...next, changeCursor, ...(moving ? { moving: true } : {}), failure }) },
  };
}

async function readMemberIssue(input: TriageGetInputV1, environmentId: string, context: IssueDetailContext): Promise<TriageGetResultV1> {
  const { localRef } = input;
  const unresolved = (code: string): TriageGetResultV1 => ({ kind: 'unresolved', localRef, failure: { ...UNAVAILABLE, code } });
  if (!context.accountScope) return unresolved(UNAVAILABLE.code);
  const loaded = await context.services.actions.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    { serverId: context.accountScope.serverId, environmentId }, { signal: context.signal });
  if (!('ok' in loaded)) return unresolved(UNAVAILABLE.code);
  if (!loaded.ok) return unresolved(loaded.error);
  const collectorAddress = collectorAddressForEnvironment(environmentId, loaded.environment);
  if (!collectorAddress) return unresolved('deployment_target_role_unavailable');
  const result = await readEnvironmentIssues(context, collectorAddress, { selection: 'exact', issueId: localRef.entryId });
  if (result.kind === 'absent') return { kind: 'absent', localRef };
  if (result.kind !== 'present' || result.item.id !== localRef.entryId || result.item.environmentId !== environmentId) return unresolved(UNAVAILABLE.code);
  return { ...observation({ rowId: result.item.id, value: result.item }, context.accountScope.accountId),
    localRef, ...await exactReadProjection(result.item, result.item.id, true, 0, context, collectorAddress) };
}

export async function getTelemetryException(
  input: TriageGetInputV1,
  context: IssueDetailContext,
): Promise<TriageGetResultV1> {
  const owner = ownerOf(input.localRef);
  const environmentId = input.localRef.kindId === TELEMETRY_EXCEPTION_KIND_ID_V1
    && input.localRef.collisionScope.startsWith('environment:') ? input.localRef.collisionScope.slice('environment:'.length) : null;
  if (!isTelemetryExceptionInstanceV1(input.instance) || (owner === null && !environmentId))
    return { kind: 'unresolved', localRef: input.localRef, failure: INVALID };
  try {
    const issues = exceptionIssueCollection(context);
    if (environmentId) {
      // The collector's owning Account can keep using its locally retained issue.
      let own;
      try {
        own = await issues?.get(input.localRef.entryId, { signal: context.signal });
      } catch (error) {
        if (context.signal.aborted || !isPluginError(error) || error.code !== 'collection_unavailable') throw error;
      }
      if (own?.value.environmentId === environmentId) {
        return { ...observation({ rowId: own.rowId, value: own.value }, context.accountScope?.accountId), localRef: input.localRef,
          ...await exactReadProjection(own.value, own.rowId, false, own.revision, context) };
      }
      return await readMemberIssue(input, environmentId, context);
    }
    if (owner === null) return { kind: 'unresolved', localRef: input.localRef, failure: INVALID };
    if (!issues) return { kind: 'unresolved', localRef: input.localRef, failure: UNAVAILABLE };
    if (owner === undefined) {
      const row = await issues.get(input.localRef.entryId, {
        signal: context.signal,
      });
      return row === null
        ? { kind: 'absent', localRef: input.localRef }
        : { ...observation({ rowId: row.rowId, value: row.value }, context.accountScope?.accountId), localRef: input.localRef,
          ...await exactReadProjection(row.value, row.rowId, false, row.revision, context) };
    }
    const row = await issues.sharing.get(
      { ownerAccountId: owner, rowId: input.localRef.entryId },
      { signal: context.signal },
    );
    if (row.value.environmentId) {
      const memberIssue = await readMemberIssue(input, row.value.environmentId, context);
      if (memberIssue.kind === 'present') return memberIssue;
    }
    // A verified personal grant still opens the Account summary when the collector cannot be read.
    return {
      ...observation({ rowId: row.rowId, value: row.value, ownerAccountId: row.ownerAccountId }, context.accountScope?.accountId),
      ...await exactReadProjection(row.value, row.rowId, true, row.revision, context),
    };
  } catch (error) {
    if (context.signal.aborted) throw error;
    // A revoked or missing grant is absence for this viewer; it never discloses the owner's record.
    if (
      !environmentId && isPluginError(error) &&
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
