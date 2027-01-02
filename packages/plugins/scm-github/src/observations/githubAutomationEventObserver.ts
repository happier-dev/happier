import { createHash } from 'node:crypto';
import { isPluginError, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import {
  processCheckpointedPluginEventAttemptV1,
  runCheckpointedPluginEventObserverV1,
  type BackgroundServiceContext,
  type PluginCheckpointedEventSourceAdapterV1,
} from '@happier-dev/plugin-sdk/background-services';
import { sameQualifiedConnectedAccountRef, type ConnectedAccountActionFormSelectionV1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { createProtocolStoredReadSchema, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import {
  automationEventFilterExplicitlySelectsPullRequestMergeV1,
  type PluginEventAutomationHistoryGapResetActionResultV1,
  type PluginEventObservationV1,
} from '@happier-dev/plugin-sdk/events';
import {
  PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1,
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  requirePluginCollectionBatchWrites,
  type PluginCollectionRow,
  type PluginAccountCollectionForDefinition,
} from '@happier-dev/plugin-sdk/collections';
import { readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';

import {
  isGithubAutomationEventLocalId,
  GITHUB_AUTOMATION_EVENT_LOCAL_IDS,
  normalizeGithubAutomationEvent,
  type GithubAutomationEventLocalIdV1,
  type GithubAutomationEventPayloadV1,
  type GithubAutomationEventRefV1,
} from '../githubAutomationEvents.js';
import { readValidatedGithubFollowUpPage } from '../triage/scan/link.js';
import {
  GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION,
  GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD,
  GITHUB_AUTOMATION_EVENT_CHECKPOINT_INDEX_ID,
  createGithubAutomationEventCheckpointRowId,
  createGithubAutomationEventCheckpointRowV1,
  isGithubAutomationEventCheckpointRowV1,
  queryGithubAutomationEventCheckpointGroup,
  type GithubAutomationEventCheckpointRowV1,
  type StoredGithubAutomationEventCheckpointRowV1 as StoredCheckpointRowV1,
} from './githubAutomationEventCheckpoint.js';
import {
  createGithubApiClient,
  createGithubWatcherApiClient,
  decodeGithubJsonResponse,
  GITHUB_RATE_LIMIT_FALLBACK_MS,
  type GithubApiResponseV1,
} from './githubApiClient.js';
import {
  classifyGithubResponseFailure,
  isGithubInaccessibleResourceFailure,
  type GithubResponseFailureV1,
} from './githubResponseFailure.js';
import {
  GITHUB_API_ORIGIN,
  GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID,
  GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID,
  GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION,
  GITHUB_PLUGIN_ID,
  GITHUB_CONNECTED_ACCOUNT_SERVICE,
  readGithubCredentialRef,
  parseGithubRepositorySourceConfig,
  readGithubPositiveDecimal,
  type GithubAutomationRepositoryEventSourceConfigV1,
  type GithubRepositorySourceConfigV1,
} from './githubProviderContracts.js';
import {
  GITHUB_REPOSITORY_EVENTS_PAGE_SIZE,
  GithubRepositoryEventsHistoryGapError,
  pollGithubRepositoryEvents,
  type GithubRepositoryEventsPollResultV1,
} from './githubRepositoryEventsPolling.js';
import {
  classifyGithubRepositoryEvents,
  createGithubRepositoryEventsBaseline,
  parseGithubRepositoryEventsCursor,
  reuseGithubRepositoryEventsCheckpointOnNotModified,
  withGithubRepositoryEventsPreviewSyncIds,
  type GithubRepositoryEventsCursorV1,
} from './githubRepositoryEventsCursor.js';
import { requireGithubAccountStorage } from '../requiredAccountStorage.js';
import { projectGithubChecksEventObservation, projectGithubChecksSourceEvents, githubChecksSourceInstanceId, isGithubChecksEvent, parseGithubChecksSource } from './githubChecksSource.js';
import { readGithubPullRequestChecks } from '../triage/checks.js';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { parseGithubDeploymentMonitoringSourceConfig } from './githubProviderContracts.js';
import { publishGithubDeploymentReviewNoticesV1 } from '../actions/deploymentNotices.js';
import { GithubDeploymentMonitorCursorV1Schema, type GithubDeploymentMonitorCursorV1 } from '../actions/deploymentReviewProtocol.js';
import { readGithubDeploymentReviewCandidateV1, projectGithubDeploymentReviewCandidateV1, type GithubDeploymentReviewCandidateV1 } from './githubDeploymentMonitor.js';
import {
  createGithubOpenPreviewPullRequestReader,
  readGithubPreviewHeadUpdates,
  readGithubPullRequest,
  readGithubSingleOpenPreviewPullRequest,
  type GithubOpenPreviewPullRequestCacheBoxV1,
} from './githubPreviewHeadUpdates.js';
import { GithubCiReadError } from '../actions/reads.js';
import { githubPullRequestHeadOccurrenceId, isGithubPullRequestHeadOccurrenceId } from './githubWebhookNormalization.js';
import type { GithubDeploymentWebhookWakeV1 } from '../webhookAction.js';
import {
  readGithubRepositoryEventTimeline,
  projectGithubRepositoryEventObservations,
  readGithubCompactMerge,
  type GithubRepositoryEventFactsV1,
} from './githubRepositoryEventNormalization.js';
export { normalizeGithubRepositoryEventForAutomation } from './githubRepositoryEventNormalization.js';

const REPOSITORY_EVENTS_ENDPOINT_KIND = 'repositoryEvents' as const;
const storedRepositoryEventsContinuitySchema = createProtocolStoredReadSchema(defineProtocolObject({
  v: defineProtocolLiteral(1),
  endpointKind: defineProtocolLiteral(REPOSITORY_EVENTS_ENDPOINT_KIND),
  repositoryId: defineProtocolString(),
  historyGap: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' }));
const DEFAULT_SOURCE_POLL_INTERVAL_MS = 60_000;
const DEFAULT_RECONCILIATION_INTERVAL_MS = 60_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;
type JsonRecord = Readonly<Record<string, unknown>>;
type AutomationEventSourcesListResultV1 = PluginActionResultById['automation.event.sources.list'];
export type GithubAutomationEventSourceDefinitionV1 = Extract<
  AutomationEventSourcesListResultV1,
  Readonly<{ kind: 'page' }>
>['definitions'][number];
type AutomationEventSourceStatusReportV1 = PluginActionInputById['automation.event.source.status.report'];
type AutomationEventSourceStatusInputV1 = Extract<
  AutomationEventSourceStatusReportV1,
  Readonly<{ kind: 'source' }>
>;
type AutomationEventSourceStatusStateV1 = AutomationEventSourceStatusInputV1['state'];
type AutomationEventSourceStatusCodeV1 = AutomationEventSourceStatusInputV1['code'];
type AutomationEventCheckpointRetirementCandidateV1 = NonNullable<
  PluginActionInputById['automation.event.sources.list']['checkpointRetirementCandidates']
>[number];

type GithubAutomationObservedSourceV1 = Readonly<{
  definition: GithubObservedSourceDefinitionV1;
  credentialRef: ConnectedAccountActionFormSelectionV1 | null;
  repository: GithubRepositorySourceConfigV1;
  previewTemplate?: GithubAutomationEventSourceDefinitionV1['deploymentPreview'];
  checks?: NonNullable<GithubAutomationRepositoryEventSourceConfigV1['checks']>;
  deploymentReview?: NonNullable<GithubAutomationRepositoryEventSourceConfigV1['deploymentReview']>;
  /** The existing watcher or endpoint target is the single monitoring placement. */
  materializationRef: NonNullable<GithubCheckpointedPullSourceDefinitionV1['observationTransport']['watcherMaterializationRef']>;
  daemonMaterializationRef: string;
}>;

type LoadedCheckpointV1 = Readonly<{
  row: PluginCollectionRow<GithubAutomationEventCheckpointRowV1>;
  cursor: GithubRepositoryEventsCursorV1;
  historyGap: boolean;
  baseline: GithubAutomationEventCheckpointRowV1['payload']['baseline'];
  lastContiguousOccurrenceId: string | null;
}>;

type GithubAutomationObservedSourceCandidateV1 =
  | Readonly<{ kind: 'source'; source: GithubAutomationObservedSourceV1 }>
  | Readonly<{ kind: 'incompatible'; definition: GithubAutomationEventSourceDefinitionV1 }>;

type GithubCheckpointedPullSourceDefinitionV1 = GithubAutomationEventSourceDefinitionV1 & Readonly<{
  eventRef: GithubAutomationEventRefV1;
  observationTransport: Extract<
    GithubAutomationEventSourceDefinitionV1['observationTransport'],
    Readonly<{ kind: 'checkpointedPull' }>
  >;
}>;

type GithubObservedSourceDefinitionV1 = GithubCheckpointedPullSourceDefinitionV1 | (GithubAutomationEventSourceDefinitionV1 & Readonly<{
  eventRef: GithubAutomationEventRefV1;
  observationTransport: Extract<GithubAutomationEventSourceDefinitionV1['observationTransport'], Readonly<{ kind: 'durablePush' }>>;
}>);

type SourceFailureStatusV1 = Readonly<{
  state: AutomationEventSourceStatusStateV1;
  code: AutomationEventSourceStatusCodeV1;
  nextRetryAt: number | null;
}>;

type GithubCheckpointRetirementCatalogV1 = Readonly<{
  revision: string;
  knownCurrentCheckpointsByRowId: ReadonlyMap<string, GithubAutomationKnownCurrentCheckpointV1 | null>;
}>;

type GithubAutomationKnownCurrentCheckpointV1 = Readonly<{
  sourceInstanceId: string;
  sourceContractVersion: number;
}>;

type GithubAutomationSourceCycleResultV1 = Readonly<{
  sourceKey: string;
  nextEligibleAt: number | null;
}>;

export type GithubAutomationEventCheckpointedPullObserver = Readonly<{
  /** Runs the source-complete provider loop until the generation is aborted. */
  run(context: BackgroundServiceContext): Promise<void>;
  /** One caller-current source scan; preserved for focused owner tests. */
  runCycle(context: BackgroundServiceContext): Promise<void>;
  /** Host target-Action handler for one exact source credential attempt. */
  runSourceAttempt(input: unknown, context: PluginInvocationContext): Promise<JsonValue>;
  /** A verified ingress wake joins this same background observer's work loop. */
  receiveDeploymentWebhook(wake: GithubDeploymentWebhookWakeV1, signal: AbortSignal): Promise<'accepted' | 'ignored'>;
}>;

export type GithubAutomationEventCheckpointedPullObserverOptions = Readonly<{
  manifest?: Pick<PluginManifest, 'contributes'>;
  now?: () => number;
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  reconciliationIntervalMs?: number;
  retryDelayMs?: number;
}>;

class GithubRepositoryEventsResponseError extends Error {
  constructor(readonly response: GithubApiResponseV1) {
    super(`GitHub repository Events API returned ${response.status}`);
  }
}

class GithubRepositoryEventsSourceContractError extends Error {
  constructor(message: string) {
    super(message);
  }
}

class GithubRepositoryEventsAdmissionError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readGithubPollIntervalMs(headers: Readonly<Record<string, string>>): number | null {
  const raw = readTriageResponseHeaderV1(headers, 'x-poll-interval');
  if (raw === null || !/^[1-9][0-9]*$/u.test(raw)) return null;
  const seconds = Number(raw);
  if (!Number.isSafeInteger(seconds)) return null;
  const intervalMs = seconds * 1_000;
  return Number.isSafeInteger(intervalMs) ? intervalMs : null;
}

function createRepositoryEventsUrl(repository: GithubRepositorySourceConfigV1): string {
  const url = new URL(
    `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/events`,
    GITHUB_API_ORIGIN,
  );
  url.searchParams.set('per_page', String(GITHUB_REPOSITORY_EVENTS_PAGE_SIZE));
  return url.toString();
}

function materializationRequestKey(value: Readonly<{
  pluginId: string;
  machineId: string;
  materializationId: string;
}>): string {
  return JSON.stringify([value.pluginId, value.machineId, value.materializationId]);
}

function repositoryEventsContinuity(repositoryId: string, historyGap = false): JsonValue {
  return Object.freeze({
    v: 1,
    endpointKind: REPOSITORY_EVENTS_ENDPOINT_KIND,
    repositoryId,
    ...(historyGap ? { historyGap: true } : {}),
  }) satisfies JsonValue;
}

function parseRepositoryEventsContinuity(
  value: unknown,
  repositoryId: string,
): Readonly<{ historyGap: boolean }> | null {
  const parsed = storedRepositoryEventsContinuitySchema.safeParse(value);
  if (!parsed.success || parsed.data.repositoryId !== repositoryId) return null;
  return Object.freeze({ historyGap: parsed.data.historyGap === true });
}

export function parseGithubAutomationRepositoryEventSourceConfig(
  value: unknown,
): GithubAutomationRepositoryEventSourceConfigV1 {
  if (!isRecord(value) || value.v !== 1) {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation source configuration is incompatible');
  }
  try {
    if (value.deploymentReview !== undefined) return parseGithubDeploymentMonitoringSourceConfig(value);
    const credentialRef = readGithubCredentialRef(value.credentialRef);
    if (credentialRef === undefined) throw new RangeError('GitHub credential reference is invalid');
    return Object.freeze({
      v: 1,
      credentialRef,
      repository: parseGithubRepositorySourceConfig(value.repository),
      ...(value.checks === undefined ? {} : { checks: parseGithubChecksSource(value.checks) }),
    });
  } catch {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation repository source configuration is incompatible');
  }
}

function parseObservedSource(
  definition: GithubAutomationEventSourceDefinitionV1,
): GithubAutomationObservedSourceV1 | null {
  return isGithubObservedDefinition(definition) ? parseGithubAutomationSource(definition) : null;
}

function parseGithubAutomationSource(definition: GithubObservedSourceDefinitionV1): GithubAutomationObservedSourceV1 | null {
  if (definition.sourceContractVersion !== GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION) {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation source contract version is incompatible');
  }
  const sourceConfig = parseGithubAutomationRepositoryEventSourceConfig(definition.sourceConfig);
  const materializationRef = definition.observationTransport.kind === 'checkpointedPull'
    ? definition.observationTransport.watcherMaterializationRef
    : definition.observationTransport.endpointMaterializationRef;
  if (materializationRef === null) return null;
  const checksEvent = isGithubChecksEvent(definition.eventRef.localId);
  if (checksEvent !== (sourceConfig.checks !== undefined)) {
    throw new GithubRepositoryEventsSourceContractError('GitHub checks configuration must match its Event');
  }
  const deploymentEvent = definition.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.deploymentReview;
  if (deploymentEvent !== (sourceConfig.deploymentReview !== undefined)
    || (deploymentEvent && sourceConfig.deploymentReview?.monitoringMachineId !== materializationRef.machineId)) {
    throw new GithubRepositoryEventsSourceContractError('Deployment monitoring must match its Event and selected Machine');
  }
  const expectedInstance = sourceConfig.checks
    ? githubChecksSourceInstanceId(sourceConfig.repository.repositoryId, sourceConfig.checks)
    : `github:repository:${sourceConfig.repository.repositoryId}${deploymentEvent ? ':deployment-review' : ''}`;
  if (definition.sourceInstanceId !== expectedInstance) {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation source instance does not match its repository');
  }
  return Object.freeze({
    definition,
    credentialRef: sourceConfig.credentialRef,
    repository: sourceConfig.repository,
    ...(sourceConfig.checks ? { checks: sourceConfig.checks } : {}),
    ...(definition.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle && definition.deploymentPreview
      ? { previewTemplate: definition.deploymentPreview } : {}),
    ...(sourceConfig.deploymentReview ? { deploymentReview: sourceConfig.deploymentReview } : {}),
    materializationRef,
    daemonMaterializationRef: materializationRequestKey(materializationRef),
  });
}

/** Prepare a single PR read from the exact enrollment opened by the Source host. */
export function prepareGithubPreviewSourceRead(definition: GithubAutomationEventSourceDefinitionV1) {
  if (!isGithubSourceDefinition(definition)
    || definition.eventRef.localId !== GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle
    || !definition.deploymentPreview) {
    throw new PluginError({ code: 'definition_content_unavailable' });
  }
  let source: GithubAutomationObservedSourceV1 | null;
  try {
    source = parseGithubAutomationSource(definition);
  } catch (error) {
    if (error instanceof GithubRepositoryEventsSourceContractError) {
      throw new PluginError({ code: 'definition_content_unavailable' });
    }
    throw error;
  }
  if (!source) throw new PluginError({ code: 'definition_content_unavailable' });
  if (!source.credentialRef) throw new PluginError({ code: 'github_credential_unavailable' });
  return {
    credentialRef: source.credentialRef,
    async read(context: Parameters<typeof createGithubWatcherApiClient>[0], pullRequest: Readonly<{ id: string; number: number }>) {
      try {
        const client = await createGithubWatcherApiClient(context, source.credentialRef);
        return await readGithubSingleOpenPreviewPullRequest(client, source.repository, pullRequest.number, pullRequest.id);
      } catch (error) {
        if (error instanceof GithubCiReadError) throw new PluginError({ code: error.failure.code });
        throw error;
      }
    },
  };
}

async function pollRepositoryEvents(input: Readonly<{
  context: PluginInvocationContext;
  source: GithubAutomationObservedSourceV1;
  cursor: GithubRepositoryEventsCursorV1 | null;
  client?: Awaited<ReturnType<typeof createGithubApiClient>>;
}>): Promise<GithubRepositoryEventsPollResultV1<GithubRepositoryEventFactsV1>> {
  const client = input.client ?? await createGithubApiClient(input.context, input.source.credentialRef);
  const initialUrl = createRepositoryEventsUrl(input.source.repository);
  return await pollGithubRepositoryEvents({
    initialUrl,
    etag: input.cursor?.etag ?? null,
    getPage: async ({ url, ifNoneMatch }) => {
      input.context.signal.throwIfAborted();
      const response = await client.request({
        url,
        ...(ifNoneMatch === null ? {} : { headers: { 'If-None-Match': ifNoneMatch } }),
      });
      input.context.signal.throwIfAborted();
      if (response.status === 304) {
        if (ifNoneMatch === null) {
          throw new GithubRepositoryEventsHistoryGapError('GitHub repository Events returned an unvalidated 304');
        }
        return Object.freeze({
          kind: 'notModified' as const,
          pollIntervalMs: readGithubPollIntervalMs(response.headers),
        });
      }
      if (response.status !== 200) throw new GithubRepositoryEventsResponseError(response);
      const payload = decodeGithubJsonResponse(response);
      if (!Array.isArray(payload)) {
        throw new GithubRepositoryEventsHistoryGapError('GitHub repository Events response is not an array');
      }
      // GitHub can spell the same stream by its immutable repository ID in a Link.
      const next = readValidatedGithubFollowUpPage(response.headers, url, input.source.repository.repositoryId);
      const page = next.kind === 'next' ? new URL(next.url).searchParams.getAll('page') : [];
      if (next.kind === 'invalid' || (next.kind === 'next' && (page.length !== 1 || !/^[1-9][0-9]*$/u.test(page[0]!)))) {
        throw new GithubRepositoryEventsHistoryGapError('GitHub repository Events returned an invalid next page');
      }
      return Object.freeze({
        kind: 'page' as const,
        etag: readTriageResponseHeaderV1(response.headers, 'etag'),
        nextUrl: next.kind === 'next' ? next.url : null,
        events: Object.freeze(payload.map((event) => readGithubRepositoryEventTimeline(event, input.source.repository))),
        pollIntervalMs: readGithubPollIntervalMs(response.headers),
      });
    },
  });
}

function checkpointRowId(source: GithubAutomationObservedSourceV1): string {
  return createGithubAutomationEventCheckpointRowId({
    automationId: source.definition.automationId,
    triggerId: source.definition.triggerId,
    eventRef: source.definition.eventRef,
    sourceSelectorId: source.definition.sourceSelectorId,
  });
}

function loadCheckpoint(input: Readonly<{
  row: StoredCheckpointRowV1;
  source: GithubAutomationObservedSourceV1;
}>): LoadedCheckpointV1 {
  const { row, source } = input;
  const checkpoint = row.value;
  if (row.rowId !== checkpointRowId(source) || !isGithubAutomationEventCheckpointRowV1(checkpoint)) {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation checkpoint is incompatible');
  }
  const payload = checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.payload];
  const continuity = parseRepositoryEventsContinuity(payload.continuity, source.repository.repositoryId);
  if (
    payload.sourceInstanceId !== source.definition.sourceInstanceId
    || payload.sourceContractVersion !== source.definition.sourceContractVersion
    || continuity === null
  ) {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation checkpoint is incompatible');
  }
  try {
    const previous = parseGithubRepositoryEventsCursor(payload.cursor);
    const transport = source.definition.observationTransport;
    const enabledAt = transport.kind === 'checkpointedPull' ? transport.observationStartsAt : undefined;
    const reenabled = enabledAt !== undefined && enabledAt > previous.observationStartsAtMs;
    return Object.freeze({
      row: Object.freeze({ rowId: row.rowId, revision: row.revision, value: checkpoint }),
      cursor: reenabled ? createGithubRepositoryEventsBaseline({
        observationStartsAtMs: enabledAt, observedAtMs: enabledAt, events: [], etag: null,
      }) : previous,
      historyGap: !reenabled && continuity.historyGap,
      baseline: reenabled ? { kind: 'currentHead' as const, establishedAt: enabledAt } : payload.baseline,
      lastContiguousOccurrenceId: reenabled ? null : payload.lastContiguousOccurrenceId,
    });
  } catch {
    throw new GithubRepositoryEventsSourceContractError('GitHub Automation checkpoint cursor is incompatible');
  }
}

function createCheckpointRow(input: Readonly<{
  source: GithubAutomationObservedSourceV1;
  cursor: GithubRepositoryEventsCursorV1;
  lastContiguousOccurrenceId: string | null;
  baseline: GithubAutomationEventCheckpointRowV1['payload']['baseline'];
  historyGap?: boolean;
}>): GithubAutomationEventCheckpointRowV1 {
  return createGithubAutomationEventCheckpointRowV1({
    checkpointRowId: checkpointRowId(input.source),
    automationId: input.source.definition.automationId,
    triggerId: input.source.definition.triggerId,
    eventRef: input.source.definition.eventRef,
    sourceSelectorId: input.source.definition.sourceSelectorId,
    sourceInstanceId: input.source.definition.sourceInstanceId,
    sourceContractVersion: input.source.definition.sourceContractVersion,
    cursor: input.cursor,
    lastContiguousOccurrenceId: input.lastContiguousOccurrenceId,
    baseline: input.baseline,
    lastEvaluatedTriggerRevision: input.source.definition.triggerRevision,
    continuity: repositoryEventsContinuity(input.source.repository.repositoryId, input.historyGap),
  });
}

export type GithubAutomationEventHistoryGapBaselineResultV1 = PluginEventAutomationHistoryGapResetActionResultV1;

function isCollectionCurrentnessConflict(error: unknown): boolean {
  return isPluginError(error) && error.code === 'plugin_collection_conflict';
}

/**
 * Saves one checkpoint row. A deleted row keeps its revision and refuses an
 * `absent` write, so a source that comes back is written once against exactly
 * that deleted revision; a live row still wins as an ordinary conflict.
 */
async function putCheckpointRow(
  collection: PluginAccountCollectionForDefinition<typeof GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION>,
  value: GithubAutomationEventCheckpointRowV1,
  options: Readonly<{ expectedRevision: number | 'absent'; signal: AbortSignal }>,
) {
  try {
    return await collection.put(value, options);
  } catch (error) {
    options.signal.throwIfAborted();
    if (options.expectedRevision !== 'absent' || !isCollectionCurrentnessConflict(error) || typeof collection.batch !== 'function') throw error;
    const refused = await collection.batch([{ kind: 'put', value, expectedRevision: 'absent' }], { signal: options.signal });
    const deleted = refused.status === 'conflict' ? refused.conflicts[0] : undefined;
    if (deleted?.deleted !== true || deleted.revision === null) throw error;
    return await collection.put(value, { expectedRevision: deleted.revision, signal: options.signal });
  }
}

function readCheckpointRetirementCandidate(
  row: StoredCheckpointRowV1,
): Readonly<{
  candidate: AutomationEventCheckpointRetirementCandidateV1;
  sourceInstanceId: string;
  sourceContractVersion: number;
}> | null {
  const checkpoint = row.value;
  if (!isGithubAutomationEventCheckpointRowV1(checkpoint)) return null;
  const payload = checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.payload];
  return Object.freeze({
    candidate: Object.freeze({
      automationId: checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.automationId],
      triggerId: checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.triggerId],
      triggerRevision: payload.lastEvaluatedTriggerRevision,
      eventRef: Object.freeze({
        pluginId: checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.eventPluginId],
        localId: checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.eventLocalId],
      }),
      sourceSelectorId: checkpoint[GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD.sourceSelectorId],
      sourceContractVersion: payload.sourceContractVersion,
    }),
    sourceInstanceId: payload.sourceInstanceId,
    sourceContractVersion: payload.sourceContractVersion,
  });
}

function checkpointRetirementCandidateForServerClassification(input: Readonly<{
  row: StoredCheckpointRowV1;
  knownCurrentCheckpointsByRowId: ReadonlyMap<string, GithubAutomationKnownCurrentCheckpointV1 | null>;
}>): AutomationEventCheckpointRetirementCandidateV1 | null {
  const checkpoint = readCheckpointRetirementCandidate(input.row);
  if (checkpoint === null) return null;
  const knownCurrent = input.knownCurrentCheckpointsByRowId.get(input.row.rowId);
  // This is only an inquiry reduction: an exact current source has no stale
  // identity to ask the catalog about. Every absence, ambiguity, source change,
  // or contract change is still classified by the server before any CAS.
  if (
    knownCurrent !== undefined
    && knownCurrent !== null
    && checkpoint.sourceInstanceId === knownCurrent.sourceInstanceId
    && checkpoint.sourceContractVersion === knownCurrent.sourceContractVersion
  ) return null;
  return checkpoint.candidate;
}

function checkpointRetirementCandidateKey(candidate: AutomationEventCheckpointRetirementCandidateV1): string {
  return JSON.stringify([
    candidate.automationId,
    candidate.triggerId,
    candidate.triggerRevision,
    candidate.eventRef.pluginId,
    candidate.eventRef.localId,
    candidate.sourceSelectorId,
    candidate.sourceContractVersion,
  ]);
}

/**
 * Once an exact catalog revision is fully adopted, the server classifies each
 * bounded checkpoint page under that same revision. This observer never infers
 * retirement from its caller-scoped projection; it consumes only the returned
 * server subset and keeps the existing Account Collection CAS as deletion owner.
 */
async function reconcileCheckpointRows(input: Readonly<{
  context: BackgroundServiceContext;
  catalog: GithubCheckpointRetirementCatalogV1;
  isCurrent(): Promise<boolean>;
}>): Promise<Readonly<{ complete: boolean }>> {
  const collection = requireGithubAccountStorage(input.context).collection(
    GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION,
  );
  const limit = typeof collection.batch === 'function'
    ? Math.min(PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1, (await collection.limits({ signal: input.context.signal })).maxBatchRows)
    : PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1;
  let cursor: string | undefined;
  let complete = true;
  while (true) {
    input.context.signal.throwIfAborted();
    if (!(await input.isCurrent())) return { complete: false };
    const page = await collection.query({
      index: GITHUB_AUTOMATION_EVENT_CHECKPOINT_INDEX_ID.byAutomationEventSource,
      order: 'asc',
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: input.context.signal });
    input.context.signal.throwIfAborted();
    const candidatesByKey = new Map<string, Readonly<{
      row: StoredCheckpointRowV1;
      candidate: AutomationEventCheckpointRetirementCandidateV1;
    }>>();
    for (const row of page.rows) {
      const candidate = checkpointRetirementCandidateForServerClassification({
        row,
        knownCurrentCheckpointsByRowId: input.catalog.knownCurrentCheckpointsByRowId,
      });
      if (candidate !== null) {
        candidatesByKey.set(checkpointRetirementCandidateKey(candidate), Object.freeze({ row, candidate }));
      }
    }
    if (candidatesByKey.size > 0) {
      const result = await input.context.services.actions.execute('automation.event.sources.list', {
        transport: { kind: 'checkpointedPull' },
        knownRevision: input.catalog.revision,
        checkpointRetirementCandidates: [...candidatesByKey.values()].map(({ candidate }) => candidate),
      }, { signal: input.context.signal });
      input.context.signal.throwIfAborted();
      if (
        result.kind !== 'unchanged'
        || result.revision !== input.catalog.revision
        || result.checkpointRetirements === undefined
      ) return Object.freeze({ complete: false });
      const retirementKeys = result.checkpointRetirements.map(checkpointRetirementCandidateKey);
      if (retirementKeys.some((key) => !candidatesByKey.has(key))) {
        return Object.freeze({ complete: false });
      }
      if (retirementKeys.length > 0) {
        input.context.signal.throwIfAborted();
        if (!(await input.isCurrent())) return { complete: false };
        const targets: Array<NonNullable<ReturnType<typeof candidatesByKey.get>>> = [];
        for (const key of retirementKeys) {
          const candidate = candidatesByKey.get(key);
          if (candidate === undefined) return Object.freeze({ complete: false });
          targets.push(candidate);
        }
        if (targets.length > 1 && typeof collection.batch === 'function') {
          const operations = targets.map(({ row }) => ({
            kind: 'delete' as const, rowId: row.rowId, expectedRevision: row.revision,
          }));
          const result = await collection.batch(operations, { signal: input.context.signal });
          input.context.signal.throwIfAborted();
          requirePluginCollectionBatchWrites(result, operations.map(({ rowId }) => ({ rowId, deleted: true })));
        } else {
          const deleteOutcomes = await Promise.allSettled(targets.map(async (candidate) => {
            input.context.signal.throwIfAborted();
            try {
              await collection.delete(candidate.row.rowId, {
                expectedRevision: candidate.row.revision,
                signal: input.context.signal,
              });
              return 'deleted' as const;
            } catch (error) {
              input.context.signal.throwIfAborted();
              // A source attempt or another observer may have won this row. Its
              // next ordinary source scan will decide whether any successor remains
              // stale; this path never turns CAS loss into deletion authority.
              if (isCollectionCurrentnessConflict(error)) {
                return 'conflict' as const;
              }
              throw error;
            }
          }));
          input.context.signal.throwIfAborted();
          for (const outcome of deleteOutcomes) {
            if (outcome.status === 'rejected') throw outcome.reason;
            if (outcome.value === 'conflict') complete = false;
          }
        }
      }
    }
    if (page.nextCursor === undefined) return Object.freeze({ complete });
    cursor = page.nextCursor;
  }
}

/**
 * Replaces only a persisted pull history-gap marker after the Action boundary
 * has re-established the source's current host authorization. This is not an
 * observer recovery path: the observer remains blocked until an explicit
 * authenticated Action calls this owner.
 */
export async function replaceGithubAutomationEventHistoryGapWithBaseline(input: Readonly<{
  context: PluginInvocationContext;
  definition: GithubAutomationEventSourceDefinitionV1;
  /**
   * The Action's source-catalog owner captured this exact revision before
   * provider I/O. It must remain current before this owner can mutate the
   * checkpoint row.
   */
  isDefinitionCurrent: () => Promise<boolean>;
  now?: () => number;
}>): Promise<GithubAutomationEventHistoryGapBaselineResultV1> {
  if (input.context.plugin.id !== GITHUB_PLUGIN_ID) {
    throw new GithubRepositoryEventsSourceContractError('GitHub baseline Action ran under a different plugin identity');
  }
  input.context.signal.throwIfAborted();
  let source: GithubAutomationObservedSourceV1 | null;
  try {
    source = parseObservedSource(input.definition);
  } catch {
    return Object.freeze({ kind: 'stale' });
  }
  if (source === null) {
    return Object.freeze({ kind: 'stale' });
  }
  // Checks sources recover current state, not repository occurrence history.
  // The required credential-bound recovery Action therefore has no gap to reset.
  if (source.checks || source.deploymentReview) return Object.freeze({ kind: 'noHistoryGap' });
  const collection = requireGithubAccountStorage(input.context).collection(
    GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION,
  );
  const row = await collection.get(checkpointRowId(source), { signal: input.context.signal });
  input.context.signal.throwIfAborted();
  const checkpoint = row === null ? null : loadCheckpoint({ row, source });
  if (checkpoint && !checkpoint.historyGap) {
    return Object.freeze({ kind: 'noHistoryGap' });
  }
  input.context.signal.throwIfAborted();
  if (!(await input.isDefinitionCurrent())) {
    input.context.signal.throwIfAborted();
    return Object.freeze({ kind: 'stale' });
  }
  input.context.signal.throwIfAborted();

  // A null cursor deliberately omits If-None-Match and establishes a new
  // current-head baseline, including when the checkpoint is absent but the
  // host still reports a history gap. The old cursor is never resumed or deleted.
  const polled = await pollRepositoryEvents({
    context: input.context,
    source,
    cursor: null,
  });
  input.context.signal.throwIfAborted();
  if (polled.kind !== 'events') {
    throw new GithubRepositoryEventsHistoryGapError('GitHub repository Events baseline was unexpectedly not modified');
  }
  const observedAtMs = readObserverNow(input.now ?? Date.now);
  const baseline = createGithubRepositoryEventsBaseline({
    observationStartsAtMs: observedAtMs,
    observedAtMs,
    events: polled.events,
    etag: polled.etag,
  });
  input.context.signal.throwIfAborted();
  if (!(await input.isDefinitionCurrent())) {
    input.context.signal.throwIfAborted();
    return Object.freeze({ kind: 'stale' });
  }
  input.context.signal.throwIfAborted();
  try {
    await putCheckpointRow(collection, createCheckpointRow({
      source,
      cursor: baseline,
      lastContiguousOccurrenceId: null,
      baseline: { kind: 'currentHead', establishedAt: observedAtMs },
    }), { expectedRevision: checkpoint?.row.revision ?? 'absent', signal: input.context.signal });
  } catch (error) {
    input.context.signal.throwIfAborted();
    if (isCollectionCurrentnessConflict(error)) return Object.freeze({ kind: 'stale' });
    throw error;
  }
  input.context.signal.throwIfAborted();
  await reportSourceStatus({
    context: input.context,
    source,
    state: 'baselined',
    code: 'none',
    lastObservedAt: observedAtMs,
    lastDispositionAt: observedAtMs,
  });
  return Object.freeze({ kind: 'baselined' });
}

function readObserverNow(now: () => number): number {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('GitHub Automation observer requires a nonnegative safe clock');
  }
  return value;
}

function addDelay(now: number, delayMs: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, now + Math.max(0, delayMs));
}

function sourceStatus(input: Readonly<{
  definition: GithubObservedSourceDefinitionV1;
  state: AutomationEventSourceStatusStateV1;
  code: AutomationEventSourceStatusCodeV1;
  lastObservedAt?: number | null;
  lastDispositionAt?: number | null;
  nextRetryAt?: number | null;
  observedDelta?: number;
  admittedDelta?: number;
  skippedDelta?: number;
}>): AutomationEventSourceStatusInputV1 {
  return {
    kind: 'source',
    automationId: input.definition.automationId,
    triggerId: input.definition.triggerId,
    triggerRevision: input.definition.triggerRevision,
    eventRef: input.definition.eventRef,
    sourceSelectorId: input.definition.sourceSelectorId,
    state: input.state,
    code: input.code,
    lastObservedAt: input.lastObservedAt ?? null,
    lastDispositionAt: input.lastDispositionAt ?? null,
    nextRetryAt: input.nextRetryAt ?? null,
    observedDelta: input.observedDelta ?? 0,
    admittedDelta: input.admittedDelta ?? 0,
    skippedDelta: input.skippedDelta ?? 0,
  };
}

async function reportSourceStatus(input: Readonly<{
  context: BackgroundServiceContext | PluginInvocationContext;
  source: GithubAutomationObservedSourceV1;
  state: AutomationEventSourceStatusStateV1;
  code: AutomationEventSourceStatusCodeV1;
  lastObservedAt?: number | null;
  lastDispositionAt?: number | null;
  nextRetryAt?: number | null;
  observedDelta?: number;
  admittedDelta?: number;
  skippedDelta?: number;
}>): Promise<void> {
  input.context.signal.throwIfAborted();
  await input.context.services.actions.execute(
    'automation.event.source.status.report',
    sourceStatus({ ...input, definition: input.source.definition }),
    { signal: input.context.signal },
  );
  input.context.signal.throwIfAborted();
}


function sourceCandidates(
  definitions: readonly GithubAutomationEventSourceDefinitionV1[],
): readonly GithubAutomationObservedSourceCandidateV1[] {
  const candidates: GithubAutomationObservedSourceCandidateV1[] = [];
  for (const definition of definitions) {
    try {
      const source = parseObservedSource(definition);
      if (source !== null) candidates.push(Object.freeze({ kind: 'source', source }));
    } catch {
      // A same-event incompatible definition still needs a host-visible status,
      // while foreign Event contributions remain owned by their own provider.
      if (isGithubObservedDefinition(definition)) {
        candidates.push(Object.freeze({ kind: 'incompatible', definition }));
      }
    }
  }
  return Object.freeze(candidates);
}

function isGithubObservedDefinition(
  definition: GithubAutomationEventSourceDefinitionV1,
): definition is GithubObservedSourceDefinitionV1 {
  return isGithubSourceDefinition(definition)
    && (definition.observationTransport.kind === 'checkpointedPull'
      || definition.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.deploymentReview);
}

function isGithubSourceDefinition(
  definition: GithubAutomationEventSourceDefinitionV1,
): definition is GithubObservedSourceDefinitionV1 {
  return definition.eventRef.pluginId === GITHUB_PLUGIN_ID
    && isGithubAutomationEventLocalId(definition.eventRef.localId)
    && (definition.observationTransport.kind === 'checkpointedPull'
      || definition.observationTransport.kind === 'durablePush');
}

function knownCurrentCheckpointsByRowId(
  definitions: readonly GithubAutomationEventSourceDefinitionV1[],
): ReadonlyMap<string, GithubAutomationKnownCurrentCheckpointV1 | null> {
  const current = new Map<string, GithubAutomationKnownCurrentCheckpointV1 | null>();
  for (const definition of definitions) {
    let source: GithubAutomationObservedSourceV1 | null;
    try {
      source = parseObservedSource(definition);
    } catch {
      continue;
    }
    if (source === null) continue;
    const rowId = checkpointRowId(source);
    const next = Object.freeze({
      sourceInstanceId: definition.sourceInstanceId,
      sourceContractVersion: definition.sourceContractVersion,
    });
    const existing = current.get(rowId);
    if (existing === undefined) {
      current.set(rowId, next);
    } else if (
      existing !== null
      && (
        existing.sourceInstanceId !== next.sourceInstanceId
        || existing.sourceContractVersion !== next.sourceContractVersion
      )
    ) {
      // A duplicated source identity is not definite retention evidence, so
      // defer it to the catalog's server-side classifier.
      current.set(rowId, null);
    }
  }
  return current;
}


/**
 * The shared GitHub classifier answers what the provider said; this names that
 * answer in the Automation source-status vocabulary. A credential GitHub
 * rejected, a permission it withheld, and a resource it cannot reach are three
 * different repairs for the owner, and only the throttle arm carries a retry
 * instruction. Statuses GitHub did not decide return `null` so the caller keeps
 * its bounded transient backoff.
 */
function githubResponseSourceStatus(
  response: GithubApiResponseV1,
  now: number,
): SourceFailureStatusV1 | null {
  return githubFailureSourceStatus(classifyGithubResponseFailure(response, now), now);
}

function githubFailureSourceStatus(failure: GithubResponseFailureV1, now: number): SourceFailureStatusV1 | null {
  if (failure.class === 'rateLimit') {
    return Object.freeze({
      state: 'backingOff',
      code: 'rateLimited',
      // Preserve GitHub's absolute retry instant; the shared scheduler owns
      // segmenting waits beyond the JavaScript timer range.
      nextRetryAt: addDelay(
        now,
        failure.retryNotBeforeMs === undefined ? GITHUB_RATE_LIMIT_FALLBACK_MS : failure.retryNotBeforeMs - now,
      ),
    });
  }
  if (failure.class === 'authentication') {
    return Object.freeze({ state: 'attention', code: 'credentialRevoked', nextRetryAt: null });
  }
  if (failure.class === 'permission') {
    return Object.freeze({ state: 'attention', code: 'credentialMissing', nextRetryAt: null });
  }
  // A deleted, renamed, or unreadable repository and a rejected request shape
  // are both answers about the configured source, not about the credential.
  if (isGithubInaccessibleResourceFailure(failure) || failure.class === 'unsupportedContract') {
    return Object.freeze({ state: 'attention', code: 'sourceContractIncompatible', nextRetryAt: null });
  }
  return null;
}

function failureStatus(error: unknown, now: number): SourceFailureStatusV1 {
  if (error instanceof GithubRepositoryEventsSourceContractError) {
    return Object.freeze({ state: 'attention', code: 'sourceContractIncompatible', nextRetryAt: null });
  }
  if (error instanceof GithubRepositoryEventsHistoryGapError) {
    return Object.freeze({ state: 'attention', code: 'historyGap', nextRetryAt: null });
  }
  if (error instanceof GithubCiReadError) {
    const status = githubFailureSourceStatus(error.failure, now);
    if (status !== null) return status;
  }
  if (error instanceof GithubRepositoryEventsResponseError) {
    const status = githubResponseSourceStatus(error.response, now);
    if (status !== null) return status;
  }
  if (isPluginError(error) && error.code !== 'none' && /^[a-z][a-z0-9_.:-]*$/iu.test(error.code)) {
    // Neither missing access nor a removed GitHub account comes back until somebody repairs it.
    const state = error.code === 'deployment_access_denied'
      || error.code === 'plugin_action_form_connected_account_options_unavailable' ? 'attention' : 'backingOff';
    return Object.freeze({ state, code: error.code, nextRetryAt: null });
  }
  return Object.freeze({ state: 'backingOff', code: 'admissionUnavailable', nextRetryAt: null });
}

/**
 * When the source may next be observed. A provider retry instruction wins; an
 * `attention` status is a repairable answer about the credential, permission,
 * repository, or configuration, so the source re-drives at the bounded
 * reconciliation cadence — an owner who repairs the cause is observed on the
 * next pass, and a definition-revision change still wakes it immediately
 * through its schedule key; everything else keeps the bounded transient retry
 * delay. No extra watcher or persisted attention state participates.
 */
function nextEligibleAfterStatus(input: Readonly<{
  status: SourceFailureStatusV1;
  statusAt: number;
  retryDelayMs: number;
  reconciliationIntervalMs: number;
}>): number {
  if (input.status.nextRetryAt !== null) return input.status.nextRetryAt;
  return addDelay(
    input.statusAt,
    input.status.state === 'attention' ? input.reconciliationIntervalMs : input.retryDelayMs,
  );
}


/** Exact per-trigger row/revision witness for the Account-bound target Action. */
function sourceAttemptKey(candidate: GithubAutomationObservedSourceCandidateV1): string {
  if (candidate.kind === 'source') {
    return `${checkpointRowId(candidate.source)}:${candidate.source.definition.triggerRevision}`;
  }
  return JSON.stringify([
    'incompatible',
    candidate.definition.automationId,
    candidate.definition.triggerId,
    candidate.definition.triggerRevision,
    candidate.definition.eventRef.pluginId,
    candidate.definition.eventRef.localId,
    candidate.definition.sourceSelectorId,
  ]);
}

function sourceCycleResult(sourceKey: string, nextEligibleAt: number | null): GithubAutomationSourceCycleResultV1 {
  return Object.freeze({ sourceKey, nextEligibleAt });
}

/** Endpoint readiness belongs to the Home, never to a retained plugin flag. */
async function hasVerifiedDeploymentWebhookRoute(source: GithubAutomationObservedSourceV1, context: PluginInvocationContext): Promise<boolean> {
  const webhookEndpointId = source.definition.observationTransport.kind === 'durablePush'
    ? source.definition.observationTransport.webhookEndpointId : undefined;
  if (webhookEndpointId === undefined) return false;
  try {
    const endpoint = await context.services.actions.execute('plugin.webhook.endpoint.checkCorrespondence', {
      webhookEndpointId,
      webhookContribution: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-events' },
      targetMaterialization: source.materializationRef,
      sourceInstanceId: source.definition.sourceInstanceId,
      setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
    }, { signal: context.signal });
    context.signal.throwIfAborted();
    if (isPluginActionApprovalRequestCreated(endpoint)) return false;
    if (endpoint.kind !== 'ready') return false;
    // Preserve every exact binding check on the observed nonsecret facts.
    // Older correspondence results have no such observations and stay
    // unverified, so Automatic continues its existing polling path.
    const contribution = 'contribution' in endpoint && isRecord(endpoint.contribution) ? endpoint.contribution : null;
    const target = 'targetMaterialization' in endpoint && isRecord(endpoint.targetMaterialization) ? endpoint.targetMaterialization : null;
    return endpoint.webhookEndpointId === webhookEndpointId
      && 'readiness' in endpoint && endpoint.readiness === 'ready'
      && (!('revokedAt' in endpoint) || endpoint.revokedAt === undefined)
      && contribution !== null && contribution.pluginId === GITHUB_PLUGIN_ID && contribution.localId === 'github-events'
      && 'sourceInstanceId' in endpoint && endpoint.sourceInstanceId === source.definition.sourceInstanceId
      && target !== null && target.pluginId === source.materializationRef.pluginId
      && target.machineId === source.materializationRef.machineId
      && target.materializationId === source.materializationRef.materializationId;
  } catch (error) {
    context.signal.throwIfAborted();
    return false;
  }
}

function readDeploymentCheckpoint(source: GithubAutomationObservedSourceV1, row: StoredCheckpointRowV1 | null) {
  if (row && (row.rowId !== checkpointRowId(source) || !isGithubAutomationEventCheckpointRowV1(row.value)
    || row.value.payload.sourceInstanceId !== source.definition.sourceInstanceId
    || row.value.payload.sourceContractVersion !== source.definition.sourceContractVersion)) {
    throw new GithubRepositoryEventsSourceContractError('GitHub deployment checkpoint identity is incompatible');
  }
  const retained = row && isGithubAutomationEventCheckpointRowV1(row.value) ? row.value : null;
  const stored = retained ? GithubDeploymentMonitorCursorV1Schema.safeParse(retained.payload.cursor) : null;
  if (stored && !stored.success) throw new GithubRepositoryEventsSourceContractError('Deployment checkpoint cursor is incompatible');
  const priorCursor = stored?.success ? stored.data : null;
  const monitorCursor: GithubDeploymentMonitorCursorV1 | null = retained?.payload.lastEvaluatedTriggerRevision === source.definition.triggerRevision
    ? priorCursor : priorCursor === null ? null : { kind: 'deploymentReview', v: 1, pending: priorCursor.pending };
  return { retained, priorCursor, monitorCursor };
}

function readChecksCheckpoint(source: GithubAutomationObservedSourceV1, row: StoredCheckpointRowV1 | null) {
  if (row === null) return null;
  if (row.rowId !== checkpointRowId(source) || !isGithubAutomationEventCheckpointRowV1(row.value)
    || row.value.payload.sourceInstanceId !== source.definition.sourceInstanceId
    || row.value.payload.sourceContractVersion !== source.definition.sourceContractVersion) {
    throw new GithubRepositoryEventsSourceContractError('GitHub checks checkpoint identity is incompatible');
  }
  const { payload } = row.value;
  const { cursor } = payload;
  if (!isRecord(cursor) || cursor.kind !== 'pullRequestChecks' || cursor.v !== 1) {
    throw new GithubRepositoryEventsSourceContractError('GitHub checks checkpoint cursor is incompatible');
  }
  return { payload, cursor };
}

type GithubGroupCheckpointReadV1 = Readonly<{
  source: GithubAutomationObservedSourceV1;
  checkpoint: Promise<StoredCheckpointRowV1 | null>;
}>;
type GithubGroupProviderCandidateV1 =
  | Readonly<{ kind: 'repository'; polled: GithubRepositoryEventsPollResultV1<GithubRepositoryEventFactsV1>;
    previewHeads: PromiseSettledResult<Awaited<ReturnType<typeof readGithubPreviewHeadUpdates>>> | null;
    readPullRequest(number: number): Promise<unknown>;
    readOpenPreviewPullRequest: ReturnType<typeof createGithubOpenPreviewPullRequestReader> }>
  | Readonly<{ kind: 'checks'; surface: Awaited<ReturnType<typeof readGithubPullRequestChecks>>; observationReceivedAt: number }>
  | Readonly<{ kind: 'deployment'; candidate: GithubDeploymentReviewCandidateV1 }>;

/** Raw native facts for one finite Account-bound group, never a row's cursor decision. */
async function readGroupProviderCandidate(input: Readonly<{
  context: PluginInvocationContext;
  members: readonly GithubGroupCheckpointReadV1[];
  isCurrent(): Promise<boolean>;
  now: () => number;
  deliveredRunId?: string;
  openPreviewPullRequestCache?: GithubOpenPreviewPullRequestCacheBoxV1;
}>): Promise<GithubGroupProviderCandidateV1 | null> {
  const loaded = await Promise.allSettled(input.members.map(async member => ({
    source: member.source, row: await member.checkpoint,
  })));
  const eligible = loaded.flatMap(result => {
    if (result.status === 'rejected') return [];
    const member = result.value;
    try {
      if (member.source.deploymentReview) readDeploymentCheckpoint(member.source, member.row);
      else if (member.source.checks) readChecksCheckpoint(member.source, member.row);
      else if (member.row && loadCheckpoint({ source: member.source, row: member.row }).historyGap) return [];
      return [member];
    } catch {
      // Each row's normal path reports its own invalid retained checkpoint;
      // it cannot authorize a read or suppress an entitled sibling's read.
      return [];
    }
  });
  const first = eligible[0];
  if (!first) return null;
  input.context.signal.throwIfAborted();
  if (!(await input.isCurrent())) throw new GithubRepositoryEventsSourceContractError('GitHub source group is no longer current');
  const source = first.source;
  const client = await createGithubWatcherApiClient(input.context, source.credentialRef);
  if (source.deploymentReview) return { kind: 'deployment', candidate: await readGithubDeploymentReviewCandidateV1({
    source: { v: 1, credentialRef: source.credentialRef, repository: source.repository, deploymentReview: source.deploymentReview },
    client,
    previousCursors: eligible.map(member => readDeploymentCheckpoint(member.source, member.row).monitorCursor),
    ...(input.deliveredRunId === undefined ? {} : { deliveredRunId: input.deliveredRunId }),
  }, input.context) };
  if (source.checks) {
    const surface = await readGithubPullRequestChecks({ route: source.repository, headSha: source.checks.headSha,
      observation: { pullRequestNumber: source.checks.pullRequestNumber, selection: source.checks.selection },
    }, { client, now: input.now, signal: input.context.signal });
    return { kind: 'checks', surface, observationReceivedAt: readObserverNow(input.now) };
  }
  const cursors = eligible.map(member => member.row ? loadCheckpoint({ source: member.source, row: member.row }).cursor : null);
  const cursor = cursors[0] ?? null;
  const agreed = cursor?.etag !== null && cursor?.etag !== undefined && cursors.every(value => value?.etag === cursor.etag);
  const polled = await pollRepositoryEvents({ context: input.context, source, cursor: agreed ? cursor : null, client });
  const templates = eligible.flatMap(member => member.row && member.source.previewTemplate ? [member.source.previewTemplate] : []);
  const pullRequests = new Map<number, Promise<unknown>>();
  const readPullRequest = (number: number) => {
    // An account that may not read the pull request loses its merge commit, never the source's later events.
    const read = pullRequests.get(number) ?? readGithubPullRequest(client, source.repository, number).catch(error => {
      if (error instanceof GithubCiReadError && (error.failure.class === 'permission'
        || (error.failure.class !== 'rateLimit' && isGithubInaccessibleResourceFailure(error.failure)))) return null;
      throw error;
    });
    pullRequests.set(number, read);
    return read;
  };
  const readOpenPreviewPullRequest = createGithubOpenPreviewPullRequestReader(
    client,
    source.repository,
    input.openPreviewPullRequestCache ? { cache: input.openPreviewPullRequestCache } : undefined,
  );
  const [previewHeads] = templates.length === 0
    ? [null]
    : await Promise.allSettled([readGithubPreviewHeadUpdates({
      context: input.context, readOpenPullRequest: readOpenPreviewPullRequest, repository: source.repository,
      templates,
    })] as const);
  return { kind: 'repository', polled, previewHeads, readPullRequest, readOpenPreviewPullRequest };
}

function observesPullRequestHeads(source: GithubAutomationObservedSourceV1): boolean {
  const { eventRef, observationTransport } = source.definition;
  return !source.previewTemplate && observationTransport.kind === 'checkpointedPull'
    && eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle
    && acceptsPullRequestAction(source, 'synchronize');
}

// Only an action clause can rule out every event of this action before reading
// the PR. Admission still evaluates the complete saved filter.
function acceptsPullRequestAction(source: GithubAutomationObservedSourceV1, action: string): boolean {
  return source.definition.filter?.all.every(clause => clause.field !== '/pullRequest/action'
    || (clause.op === 'eq' && clause.value === action)
    || (clause.op === 'in' && clause.values.includes(action))) ?? true;
}

function readTimelinePullRequestOpening(payload: JsonValue): Readonly<{
  action: 'opened' | 'reopened'; id: string; number: number; headSha: string;
}> | null {
  if (!isRecord(payload) || !isRecord(payload.pullRequest)) return null;
  const { action, id, number, headSha } = payload.pullRequest;
  if ((action !== 'opened' && action !== 'reopened') || typeof id !== 'string'
    || typeof number !== 'number' || typeof headSha !== 'string') return null;
  return { action, id, number, headSha };
}

type GithubOpenPullRequestsV1 = Awaited<ReturnType<ReturnType<typeof createGithubOpenPreviewPullRequestReader>['readAll']>>;

function projectOpenPullRequestHeads(input: Readonly<{
  source: GithubAutomationObservedSourceV1;
  openPullRequests: PromiseSettledResult<GithubOpenPullRequestsV1> | undefined;
  previous: GithubRepositoryEventsCursorV1 | undefined;
  timeline: readonly PluginEventObservationV1[];
  observedAtMs: number;
}>): Readonly<{
  heads: GithubRepositoryEventsCursorV1['openPullRequestHeads'];
  observations: readonly PluginEventObservationV1[];
  coveringOpenings?: ReadonlyMap<string, string>;
  failure?: PromiseRejectedResult;
}> {
  if (input.openPullRequests === undefined) return { heads: undefined, observations: [] };
  if (input.openPullRequests.status === 'rejected') {
    return { heads: input.previous?.openPullRequestHeads, observations: [], failure: input.openPullRequests };
  }
  const observations: PluginEventObservationV1[] = [];
  const heads: NonNullable<GithubRepositoryEventsCursorV1['openPullRequestHeads']>[number][] = [];
  const prior = new Map(input.previous?.openPullRequestHeads?.map(pr => [pr.id, pr.headSha]));
  const timelineOpens = new Map<string, { headSha: string; occurrenceId: string }>();
  const coveringOpenings = new Map<string, string>();
  const timelineHeads = new Map<string, Set<string>>();
  for (const { payload, occurrenceId } of input.timeline) {
    if (!isRecord(payload) || !isRecord(payload.pullRequest)) continue;
    const { id, action, headSha } = payload.pullRequest;
    if (typeof id !== 'string' || typeof headSha !== 'string') continue;
    if (action === 'opened' || action === 'reopened') timelineOpens.set(id, { headSha, occurrenceId });
    if (action !== 'synchronize') continue;
    const covered = timelineHeads.get(id) ?? new Set<string>();
    covered.add(headSha);
    timelineHeads.set(id, covered);
  }
  const { repositoryId, nameWithOwner } = input.source.repository;
  const { pullRequests, unreadableIds } = input.openPullRequests.value;
  let unreadable = unreadableIds.size > 0;
  for (const { pullRequest, updatedAtMs } of pullRequests.values()) {
    const { id, headSha } = pullRequest;
    const previousHeadSha = prior.get(id);
    if (updatedAtMs === null) {
      unreadable = true;
      if (previousHeadSha !== undefined) heads.push({ id, headSha: previousHeadSha });
      prior.delete(id);
      continue;
    }
    heads.push({ id, headSha });
    prior.delete(id);
    if (previousHeadSha === undefined || previousHeadSha === headSha || timelineHeads.get(id)?.has(headSha)) continue;
    const occurrenceId = githubPullRequestHeadOccurrenceId(repositoryId, pullRequest, previousHeadSha);
    const opening = timelineOpens.get(id);
    if (opening?.headSha === headSha) coveringOpenings.set(occurrenceId, opening.occurrenceId);
    const event = normalizeGithubAutomationEvent({ kind: 'pullRequestLifecycle',
      repository: { repositoryId, nameWithOwner }, pullRequest });
    observations.push({
      eventRef: event.eventRef,
      sourceInstanceId: input.source.definition.sourceInstanceId,
      sourceContractVersion: input.source.definition.sourceContractVersion,
      occurrenceId,
      occurredAt: updatedAtMs,
      observationReceivedAt: input.observedAtMs,
      observedDelta: 1,
      payload: event.payload,
    });
  }
  for (const [id, headSha] of prior) {
    if (unreadableIds.has(id) || unreadableIds.has(null)) heads.push({ id, headSha });
  }
  return {
    heads, observations,
    ...(coveringOpenings.size > 0 ? { coveringOpenings } : {}),
    ...(unreadable ? { failure: { status: 'rejected', reason: new PluginError({ code: 'github_api_response_invalid' }) } } : {}),
  };
}

// A comment, repository rename or refreshed opening can change the evidence
// after Home recorded an occurrence. Keep Home's result and checkpoint the provider identity.
function checkpointOnPullRequestHeadConflict(
  observation: PluginEventObservationV1,
  refreshTimelineOpenings = false,
): true | undefined {
  return isGithubPullRequestHeadOccurrenceId(observation.occurrenceId)
    || (refreshTimelineOpenings && readTimelinePullRequestOpening(observation.payload) !== null)
    ? true : undefined;
}

function withOpenPullRequestHeads(
  cursor: GithubRepositoryEventsCursorV1,
  heads: GithubRepositoryEventsCursorV1['openPullRequestHeads'],
): GithubRepositoryEventsCursorV1 {
  const { openPullRequestHeads: _previous, ...rest } = cursor;
  return heads === undefined ? rest : { ...rest, openPullRequestHeads: heads };
}

function projectPreviewHeadObservations(input: Readonly<{
  source: GithubAutomationObservedSourceV1;
  previewHeads: PromiseSettledResult<Awaited<ReturnType<typeof readGithubPreviewHeadUpdates>>> | null;
  observedAtMs: number;
  priorSeenPreviewSyncIds: ReadonlySet<string>;
}>): Readonly<{
  observations: readonly PluginEventObservationV1[];
  activeOccurrenceIds: readonly string[];
}> {
  const template = input.source.previewTemplate;
  // Keep the previous checkpoint if the Preview read fails so the next attempt retries it.
  if (template && input.previewHeads?.status === 'rejected') throw input.previewHeads.reason;
  if (!template || input.previewHeads?.status !== 'fulfilled') {
    return { observations: [], activeOccurrenceIds: [] };
  }
  const updates = input.previewHeads.value.get(JSON.stringify([template.serverId, template.environmentId])) ?? [];
  const activeOccurrenceIds = updates.map(update => update.occurrenceId);
  const observations = updates
    .filter(update => !input.priorSeenPreviewSyncIds.has(update.occurrenceId))
    .map((update): PluginEventObservationV1 => {
      const observation = normalizeGithubAutomationEvent({
        kind: 'pullRequestLifecycle',
        repository: input.source.repository,
        pullRequest: update.pullRequest,
      });
      return {
        ...observation,
        sourceInstanceId: input.source.definition.sourceInstanceId,
        sourceContractVersion: input.source.definition.sourceContractVersion,
        occurrenceId: update.occurrenceId,
        occurredAt: input.observedAtMs,
        observationReceivedAt: input.observedAtMs,
        observedDelta: 1,
      };
    });
  return { observations, activeOccurrenceIds };
}

async function runObservedSource(input: Readonly<{
  // Source work runs only through the host target-Action attempt, which is
  // where its operation-scoped Account binding is active.
  context: PluginInvocationContext;
  source: GithubAutomationObservedSourceV1;
  sourceKey: string;
  now: () => number;
  defaultPollIntervalMs: number;
  retryDelayMs: number;
  reconciliationIntervalMs: number;
  manifest?: Pick<PluginManifest, 'contributes'>;
  isDefinitionCurrent: () => Promise<boolean>;
  deliveredRunId?: string;
  checkpoint: Promise<StoredCheckpointRowV1 | null>;
  readCandidate(): Promise<GithubGroupProviderCandidateV1 | null>;
}>): Promise<GithubAutomationSourceCycleResultV1> {
  const collection = requireGithubAccountStorage(input.context).collection(
    GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION,
  );
  const rowId = checkpointRowId(input.source);
  let existing: LoadedCheckpointV1 | null = null;
  const persistHistoryGap = async (cursor: GithubRepositoryEventsCursorV1, retained?: LoadedCheckpointV1): Promise<void> => {
    if (!(await input.isDefinitionCurrent())) return;
    await putCheckpointRow(collection, createCheckpointRow({
      source: input.source,
      cursor,
      lastContiguousOccurrenceId: retained?.lastContiguousOccurrenceId ?? null,
      baseline: retained?.baseline ?? { kind: 'currentHead', establishedAt: cursor.observationStartsAtMs },
      historyGap: true,
    }), { expectedRevision: retained?.row.revision ?? 'absent', signal: input.context.signal });
    input.context.signal.throwIfAborted();
  };
  try {
    const row = await input.checkpoint;
    input.context.signal.throwIfAborted();
    if (!(await input.isDefinitionCurrent())) return sourceCycleResult(input.sourceKey, addDelay(readObserverNow(input.now), input.retryDelayMs));
    if (input.source.deploymentReview) {
      const source = input.source;
      const { retained, priorCursor, monitorCursor } = readDeploymentCheckpoint(source, row);
      if (!input.manifest) throw new GithubRepositoryEventsSourceContractError('Deployment review page is unavailable');
      let checkpointRevision: number | 'absent' = row?.revision ?? 'absent';
      let observationId = `${rowId}:${checkpointRevision}:${source.definition.triggerRevision}`;
      const pageAvailable = await publishGithubDeploymentReviewNoticesV1({ current: [], previous: [], manifest: input.manifest, observationId, isCurrent: input.isDefinitionCurrent }, input.context);
      if (pageAvailable.kind !== 'published') throw new GithubRepositoryEventsSourceContractError(pageAvailable.code);
      const previous = priorCursor?.pending ?? [];
      if (!(await input.isDefinitionCurrent())) return sourceCycleResult(input.sourceKey, addDelay(readObserverNow(input.now), input.retryDelayMs));
      const candidate = await input.readCandidate();
      if (candidate?.kind !== 'deployment') throw new GithubRepositoryEventsSourceContractError('Deployment candidate is unavailable');
      const observation = projectGithubDeploymentReviewCandidateV1({ previous: monitorCursor, candidate: candidate.candidate });
      const current = observation.cursor.pending;
      const observedAtMs = readObserverNow(input.now);
      let occurredAtMs = observedAtMs;
      let lastOccurrence = retained?.payload.lastContiguousOccurrenceId ?? null;
      const checkpointBase = {
        checkpointRowId: rowId, automationId: source.definition.automationId, triggerId: source.definition.triggerId,
        eventRef: source.definition.eventRef, sourceSelectorId: source.definition.sourceSelectorId,
        sourceInstanceId: source.definition.sourceInstanceId, sourceContractVersion: source.definition.sourceContractVersion,
        baseline: retained?.payload.baseline ?? { kind: 'currentHead' as const, establishedAt: observedAtMs },
        lastEvaluatedTriggerRevision: source.definition.triggerRevision,
        continuity: { kind: 'deploymentReview', v: 1, repositoryId: source.repository.repositoryId },
      };
      const priorObservation = priorCursor?.observation;
      const observations: PluginEventObservationV1[] = [];
      if (current !== previous) {
        const factsKey = createHash('sha256').update(JSON.stringify([
          source.definition.triggerRevision, current.map(value => JSON.stringify(value)).sort(),
        ])).digest('hex');
        if (priorObservation?.factsKey === factsKey) {
          observationId = priorObservation.id;
          occurredAtMs = priorObservation.occurredAtMs;
        } else {
          if (!(await input.isDefinitionCurrent())) return sourceCycleResult(input.sourceKey, addDelay(observedAtMs, input.retryDelayMs));
          // Persist only retry evidence, not a new pending-state authority. The
          // settled facts stay in `pending`; every retry still reads GitHub.
          const prepared = await putCheckpointRow(collection, createGithubAutomationEventCheckpointRowV1({ ...checkpointBase,
            cursor: { ...priorCursor, kind: 'deploymentReview', v: 1, pending: previous,
              observation: { id: observationId, factsKey, occurredAtMs } }, lastContiguousOccurrenceId: lastOccurrence,
          }), { expectedRevision: checkpointRevision, signal: input.context.signal });
          checkpointRevision = prepared.revision;
        }
        const currentKeys = new Set(current.map(value => `${value.runId}/${value.attempt}/${value.environmentId}`));
        const changes = [
          ...current.filter(value => !previous.includes(value)).map(value => ({ ...value, resolved: false })),
          ...previous.filter(value => !currentKeys.has(`${value.runId}/${value.attempt}/${value.environmentId}`)).map(value => ({ ...value, resolved: true })),
        ];
        for (const deploymentReview of changes) {
          if (!(await input.isDefinitionCurrent())) return sourceCycleResult(input.sourceKey, addDelay(observedAtMs, input.retryDelayMs));
          // Observation-only enrollment has no execution occurrence or recipe.
          // Its consumed effect is this same notice publication below.
          if (source.definition.observationOnly !== undefined) continue;
          const occurrenceId = `github:deployment-review:${createHash('sha256').update(JSON.stringify([observationId, deploymentReview])).digest('hex')}`;
          const event = normalizeGithubAutomationEvent({ kind: 'deploymentReview', repository: { repositoryId: source.repository.repositoryId, nameWithOwner: source.repository.nameWithOwner }, deploymentReview });
          observations.push({ eventRef: source.definition.eventRef,
            sourceInstanceId: source.definition.sourceInstanceId, sourceContractVersion: source.definition.sourceContractVersion,
            occurrenceId, occurredAt: occurredAtMs, observationReceivedAt: observedAtMs, observedDelta: 1, payload: event.payload });
          lastOccurrence = occurrenceId;
        }
      }
      const manifest = input.manifest;
      const disposition = await processCheckpointedPluginEventAttemptV1({
        context: input.context, definitions: [input.source.definition], observations, complete: true, isCurrent: input.isDefinitionCurrent,
        save: async () => {
          const published = await publishGithubDeploymentReviewNoticesV1({ current, previous, manifest, observationId, isCurrent: input.isDefinitionCurrent }, input.context);
          if (published.kind !== 'published') throw new GithubRepositoryEventsAdmissionError(published.code);
          if (!(await input.isDefinitionCurrent())) throw new GithubRepositoryEventsAdmissionError('Deployment source changed before checkpoint');
          if (!retained || current !== previous || priorObservation !== undefined
            || observation.cursor.waitingPages !== priorCursor?.waitingPages
            || retained.payload.lastEvaluatedTriggerRevision !== source.definition.triggerRevision) {
            await putCheckpointRow(collection, createGithubAutomationEventCheckpointRowV1({ ...checkpointBase,
              cursor: observation.cursor, lastContiguousOccurrenceId: lastOccurrence,
            }), { expectedRevision: checkpointRevision, signal: input.context.signal });
          }
        },
      });
      if (disposition.kind !== 'checkpointSafe') throw new GithubRepositoryEventsAdmissionError('Deployment event admission is unsettled');
      await reportSourceStatus({ context: input.context, source, state: 'observing', code: 'none', lastObservedAt: observedAtMs });
      return sourceCycleResult(input.sourceKey, input.deliveredRunId === undefined || source.definition.observationTransport.kind === 'checkpointedPull' ? addDelay(observedAtMs,
        Math.max(source.deploymentReview?.pollingIntervalMs ?? readGithubPollIntervalMs(observation.responseHeaders) ?? input.defaultPollIntervalMs,
          readGithubPollIntervalMs(observation.responseHeaders) ?? 0)) : null);
    }
    if (input.source.checks) {
      const source = input.source;
      const previous = readChecksCheckpoint(source, row);
      const candidate = await input.readCandidate();
      if (candidate?.kind !== 'checks') throw new GithubRepositoryEventsSourceContractError('Checks candidate is unavailable');
      const surface = candidate.surface;
      const { snapshot, evidenceKey, events } = projectGithubChecksSourceEvents({
        repositoryId: source.repository.repositoryId, nameWithOwner: source.repository.nameWithOwner,
      }, surface);
      const observedAtMs = readObserverNow(input.now);
      const changed = previous?.cursor.evidenceKey !== evidenceKey;
      const event = events.find((entry) => entry.eventRef.localId === source.definition.eventRef.localId);
      const observations: PluginEventObservationV1[] = row && changed && event ? [projectGithubChecksEventObservation(event, {
        sourceInstanceId: source.definition.sourceInstanceId,
        sourceContractVersion: source.definition.sourceContractVersion,
      }, candidate.observationReceivedAt)] : [];
      const disposition = await processCheckpointedPluginEventAttemptV1({
        context: input.context, definitions: [input.source.definition], observations, complete: true, isCurrent: input.isDefinitionCurrent,
        save: async () => {
          if (!changed && previous?.payload.lastEvaluatedTriggerRevision === source.definition.triggerRevision) return;
          await putCheckpointRow(collection, createGithubAutomationEventCheckpointRowV1({
            checkpointRowId: rowId, automationId: source.definition.automationId, triggerId: source.definition.triggerId,
            eventRef: source.definition.eventRef, sourceSelectorId: source.definition.sourceSelectorId,
            sourceInstanceId: source.definition.sourceInstanceId, sourceContractVersion: source.definition.sourceContractVersion,
            cursor: { v: 1, kind: 'pullRequestChecks', snapshot, evidenceKey, observedAtMs },
            lastContiguousOccurrenceId: observations[0]?.occurrenceId ?? previous?.payload.lastContiguousOccurrenceId ?? null,
            baseline: previous?.payload.baseline ?? { kind: 'currentHead', establishedAt: observedAtMs },
            lastEvaluatedTriggerRevision: source.definition.triggerRevision,
            continuity: { v: 1, endpointKind: 'pullRequestChecks', repositoryId: source.repository.repositoryId },
          }), { expectedRevision: row?.revision ?? 'absent', signal: input.context.signal });
        },
      });
      if (disposition.kind !== 'checkpointSafe') return sourceCycleResult(input.sourceKey, addDelay(observedAtMs, input.retryDelayMs));
      input.context.signal.throwIfAborted();
      const failure = surface.checkRunsFailure ?? surface.commitStatusFailure;
      const status = failure ? githubFailureSourceStatus(failure, observedAtMs)
        ?? Object.freeze({ state: 'backingOff' as const, code: 'admissionUnavailable' as const, nextRetryAt: null }) : null;
      await reportSourceStatus({ context: input.context, source,
        state: snapshot.state === 'superseded' ? 'attention' : status?.state ?? (row ? 'observing' : 'baselined'),
        code: snapshot.state === 'superseded' ? 'sourceContractIncompatible' : status?.code ?? 'none',
        nextRetryAt: status?.nextRetryAt ?? null,
        lastObservedAt: observedAtMs, lastDispositionAt: observedAtMs,
      });
      return sourceCycleResult(input.sourceKey, status ? nextEligibleAfterStatus({ status, statusAt: observedAtMs,
        retryDelayMs: input.retryDelayMs, reconciliationIntervalMs: input.reconciliationIntervalMs,
      }) : addDelay(observedAtMs, input.defaultPollIntervalMs));
    }
    if (row !== null) existing = loadCheckpoint({ row, source: input.source });

    if (existing?.historyGap === true) {
      await reportSourceStatus({
        context: input.context,
        source: input.source,
        state: 'attention',
        code: 'historyGap',
      });
      return sourceCycleResult(
        input.sourceKey,
        addDelay(readObserverNow(input.now), input.defaultPollIntervalMs),
      );
    }

    const candidate = await input.readCandidate();
    if (candidate?.kind !== 'repository') throw new GithubRepositoryEventsSourceContractError('Repository candidate is unavailable');
    const polled = candidate.polled;
    const watchHeads = observesPullRequestHeads(input.source);
    const readOpenPullRequests = async (needed = watchHeads) => needed
      ? (await Promise.allSettled([candidate.readOpenPreviewPullRequest.readAll()]))[0] : undefined;
    input.context.signal.throwIfAborted();
    // The response completion is the provider receipt fact. Do not reuse the
    // cycle-start time when persisting a timeline continuity horizon.
    const observedAtMs = readObserverNow(input.now);
    const nextEligibleAt = addDelay(observedAtMs, polled.pollIntervalMs ?? input.defaultPollIntervalMs);
    const reportRepositoryStatus = (
      headFailure: PromiseRejectedResult | undefined,
      state: 'observing' | 'baselined',
      lastDispositionAt?: number,
    ) => reportSourceStatus({
      context: input.context,
      source: input.source,
      state,
      code: 'none',
      lastObservedAt: observedAtMs,
      ...(lastDispositionAt === undefined ? {} : { lastDispositionAt }),
      ...(headFailure === undefined ? {} : failureStatus(headFailure.reason, observedAtMs)),
    });

    const transport = input.source.definition.observationTransport;
    const enabledAt = transport.kind === 'checkpointedPull' ? transport.observationStartsAt : undefined;
    if (enabledAt !== undefined && enabledAt > observedAtMs) {
      return sourceCycleResult(input.sourceKey, nextEligibleAt);
    }
    if (existing === null && enabledAt === undefined) {
      if (polled.kind !== 'events') {
        throw new GithubRepositoryEventsHistoryGapError('GitHub repository Events baseline was unexpectedly not modified');
      }
      const heads = projectOpenPullRequestHeads({
        source: input.source, openPullRequests: await readOpenPullRequests(), previous: undefined, timeline: [], observedAtMs,
      });
      const baseline = withOpenPullRequestHeads(createGithubRepositoryEventsBaseline({
        observationStartsAtMs: observedAtMs,
        observedAtMs,
        events: polled.events,
        etag: polled.etag,
      }), heads.heads);
      const disposition = await processCheckpointedPluginEventAttemptV1({
        context: input.context, definitions: [input.source.definition], observations: [], complete: true, isCurrent: input.isDefinitionCurrent,
        save: async () => { await putCheckpointRow(collection, createCheckpointRow({
          source: input.source, cursor: baseline, lastContiguousOccurrenceId: null,
          baseline: { kind: 'currentHead', establishedAt: observedAtMs },
        }), { expectedRevision: 'absent', signal: input.context.signal }); },
      });
      if (disposition.kind !== 'checkpointSafe') return sourceCycleResult(input.sourceKey, addDelay(observedAtMs, input.retryDelayMs));
      input.context.signal.throwIfAborted();
      await reportRepositoryStatus(heads.failure, 'baselined', observedAtMs);
      return sourceCycleResult(input.sourceKey, nextEligibleAt);
    }

    if (polled.kind === 'notModified') {
      if (existing === null) throw new GithubRepositoryEventsHistoryGapError('GitHub returned 304 without a checkpoint');
      const preview = projectPreviewHeadObservations({
        source: input.source,
        previewHeads: candidate.previewHeads,
        observedAtMs,
        priorSeenPreviewSyncIds: new Set(existing.cursor.seenPreviewSyncIds ?? []),
      });
      const heads = projectOpenPullRequestHeads({
        source: input.source, openPullRequests: await readOpenPullRequests(), previous: existing.cursor, timeline: [], observedAtMs,
      });
      const checkpoint = withOpenPullRequestHeads(withGithubRepositoryEventsPreviewSyncIds(
        reuseGithubRepositoryEventsCheckpointOnNotModified(existing.cursor, observedAtMs),
        preview.activeOccurrenceIds,
      ), heads.heads);
      const observations = [...preview.observations, ...heads.observations];
      // A 304 is still a completed observation. Its new continuity horizon
      // must be CAS-persisted even when no template field changed.
      const retained = existing;
      const disposition = await processCheckpointedPluginEventAttemptV1({
        context: input.context, definitions: [input.source.definition], observations, complete: true, isCurrent: input.isDefinitionCurrent,
        checkpointOnOccurrenceConflict: checkpointOnPullRequestHeadConflict,
        save: async () => { await collection.put(createCheckpointRow({
          source: input.source, cursor: checkpoint,
          lastContiguousOccurrenceId: heads.observations.at(-1)?.occurrenceId ?? retained.lastContiguousOccurrenceId,
          baseline: retained.baseline,
        }), { expectedRevision: retained.row.revision, signal: input.context.signal }); },
      });
      if (disposition.kind !== 'checkpointSafe') return sourceCycleResult(input.sourceKey, addDelay(observedAtMs, input.retryDelayMs));
      input.context.signal.throwIfAborted();
      await reportRepositoryStatus(heads.failure, 'observing', observations.length > 0 ? observedAtMs : undefined);
      return sourceCycleResult(input.sourceKey, nextEligibleAt);
    }

    const eventLocalId = input.source.definition.eventRef.localId;
    const project = (facts: GithubRepositoryEventFactsV1) => projectGithubRepositoryEventObservations(
      facts, input.source.repository, [input.source.definition.eventRef.localId],
    );
    const start = enabledAt ?? observedAtMs;
    const previous = existing?.cursor;
    const cursor = previous ?? createGithubRepositoryEventsBaseline({
      observationStartsAtMs: start, observedAtMs: start, events: [], etag: null,
    });
    const hydrateMerge = input.source.definition.filterPolicy !== 'activePullRequest'
      || automationEventFilterExplicitlySelectsPullRequestMergeV1(input.source.definition.filter);
    const classified = classifyGithubRepositoryEvents({
      cursor,
      observedAtMs,
      etag: polled.etag,
      maxEntries: PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1,
      events: polled.events,
      projectObservation: facts => (hydrateMerge ? readGithubCompactMerge(facts, eventLocalId) : null) ?? project(facts),
    });
    if (classified.kind === 'historyGap') {
      await persistHistoryGap(cursor, existing ?? undefined);
      await reportSourceStatus({
        context: input.context,
        source: input.source,
        state: 'attention',
        code: 'historyGap',
        lastObservedAt: observedAtMs,
      });
      return sourceCycleResult(input.sourceKey, nextEligibleAt);
    }

    const template = input.source.previewTemplate;
    // Received events don't wait for the Preview read: its failure is reported after they are passed on, and the next poll reads it again.
    const failedPreviewRead = template && candidate.previewHeads?.status === 'rejected' ? candidate.previewHeads : null;
    const preview = failedPreviewRead ? { observations: [], activeOccurrenceIds: cursor.seenPreviewSyncIds ?? [] } : projectPreviewHeadObservations({
      source: input.source,
      previewHeads: candidate.previewHeads,
      observedAtMs,
      priorSeenPreviewSyncIds: new Set(cursor.seenPreviewSyncIds ?? []),
    });
    const observations: PluginEventObservationV1[] = [];
    const projected: NonNullable<ReturnType<typeof project>>[number][] = [];
    for (const entry of classified.observations) {
      input.context.signal.throwIfAborted();
      projected.push(...('complete' in entry ? project(entry.complete(await candidate.readPullRequest(entry.number))) ?? [] : entry));
    }
    const matchingObservations = projected.filter((observation) => observation.eventRef.localId === eventLocalId);
    const openPreviewCache = new Map<string, boolean>();
    // A close doesn't need the open pull request list. What does need it stays unread, and the checkpoint with it.
    const failedOpenReads: unknown[] = [];
    if (template) {
      const previewChecks = new Map<string, readonly [number, string]>();
      for (const observation of matchingObservations) {
        if ('pullRequest' in observation.payload && 'action' in observation.payload.pullRequest) {
          const { action, id, number } = observation.payload.pullRequest;
          if (action === 'opened' || action === 'reopened' || action === 'synchronize') {
            const key = `${number}:${id}`;
            if (!previewChecks.has(key)) previewChecks.set(key, [number, id] as const);
          }
        }
      }
      if (previewChecks.size > 0) {
        const entries = [...previewChecks.entries()];
        const MAX_PREVIEW_CONCURRENCY = 8;
        let nextIndex = 0;
        await Promise.all(Array.from({ length: Math.min(MAX_PREVIEW_CONCURRENCY, entries.length) }, async () => {
          while (nextIndex < entries.length && failedOpenReads.length === 0) {
            input.context.signal.throwIfAborted();
            const [key, [number, id]] = entries[nextIndex++]!;
            try {
              openPreviewCache.set(key, Boolean(await candidate.readOpenPreviewPullRequest(number, id)));
            } catch (error) {
              input.context.signal.throwIfAborted();
              failedOpenReads.push(error);
            }
          }
        }));
      }
    }
    const refreshTimelineOpenings = !template && transport.kind === 'checkpointedPull'
      && (eventLocalId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle
        || eventLocalId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened);
    const openPullRequests = await readOpenPullRequests(watchHeads || (refreshTimelineOpenings
      && matchingObservations.some(({ payload }) => {
        const opening = readTimelinePullRequestOpening(payload);
        return opening !== null && acceptsPullRequestAction(input.source, opening.action);
      })));
    const listedPullRequests = openPullRequests?.status === 'fulfilled' ? openPullRequests.value.pullRequests : undefined;
    const { filter, maximumObservationAgeMs } = input.source.definition;
    // Both native IDs stay in the cursor. For action-only matching, retain
    // the synchronize until Home confirms that the refreshed opening covers it.
    const actionOnly = maximumObservationAgeMs === null
      && (filter === null || filter.all.every(clause => clause.field === '/pullRequest/action'));
    const openingHeads = new Map<string, { headSha: string; occurrenceId: string }>();
    const coveringOpenings = new Map<string, string>();
    for (const observation of matchingObservations) {
      if (template && 'pullRequest' in observation.payload
        && 'action' in observation.payload.pullRequest) {
        const { action, id, number } = observation.payload.pullRequest;
        // The timeline records past activity. Only a still-open PR can start Preview work.
        if ((action === 'opened' || action === 'reopened' || action === 'synchronize')
          && !openPreviewCache.get(`${number}:${id}`)) continue;
      }
      let payload: GithubAutomationEventPayloadV1 = observation.payload;
      if (watchHeads && actionOnly && 'pullRequest' in payload && 'action' in payload.pullRequest
        && payload.pullRequest.action === 'synchronize') {
        const earlier = openingHeads.get(payload.pullRequest.id);
        if (earlier?.headSha === payload.pullRequest.headSha) coveringOpenings.set(observation.occurrenceId, earlier.occurrenceId);
      }
      const opening = refreshTimelineOpenings && listedPullRequests ? readTimelinePullRequestOpening(payload) : null;
      const listed = opening ? listedPullRequests?.get(opening.number)?.pullRequest : undefined;
      if (opening && listed?.id === opening.id && listed.headSha !== opening.headSha) {
        payload = normalizeGithubAutomationEvent({
          kind: eventLocalId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened ? 'pullRequestOpened' : 'pullRequestLifecycle',
          repository: payload.repository,
          pullRequest: { ...listed, action: opening.action },
        }).payload;
        if (watchHeads && actionOnly && acceptsPullRequestAction(input.source, opening.action)) {
          openingHeads.set(opening.id, { headSha: listed.headSha, occurrenceId: observation.occurrenceId });
        }
      }
      observations.push({
        eventRef: observation.eventRef, sourceInstanceId: input.source.definition.sourceInstanceId,
        sourceContractVersion: input.source.definition.sourceContractVersion,
        occurrenceId: observation.occurrenceId, occurredAt: observation.occurredAtMs,
        observationReceivedAt: observedAtMs, observedDelta: 1, payload,
      });
    }
    const heads = projectOpenPullRequestHeads({
      source: input.source, openPullRequests: watchHeads ? openPullRequests : undefined, previous, timeline: observations, observedAtMs,
    });
    observations.push(...preview.observations, ...heads.observations);
    const retained = existing;
    const disposition = await processCheckpointedPluginEventAttemptV1({
      context: input.context, definitions: [input.source.definition], observations, complete: failedOpenReads.length === 0, isCurrent: input.isDefinitionCurrent,
      checkpointOnOccurrenceConflict: observation => checkpointOnPullRequestHeadConflict(observation, refreshTimelineOpenings),
      isCovered: coveringOpenings.size === 0 && !heads.coveringOpenings ? undefined : (observation, admissions) => {
        const openingId = coveringOpenings.get(observation.occurrenceId) ?? heads.coveringOpenings?.get(observation.occurrenceId);
        return openingId !== undefined && admissions.some(({ observation: earlier, result }) =>
          earlier.occurrenceId === openingId && (result.kind === 'admitted' || result.kind === 'rejoined'));
      },
      save: async ({ admissions }) => {
        const lastId = admissions?.at(-1)?.observation.occurrenceId;
        const lastHeadId = lastId && isGithubPullRequestHeadOccurrenceId(lastId) ? lastId : undefined;
        await putCheckpointRow(collection, createCheckpointRow({
          source: input.source,
          cursor: withOpenPullRequestHeads(withGithubRepositoryEventsPreviewSyncIds(classified.checkpoint, preview.activeOccurrenceIds), heads.heads),
          lastContiguousOccurrenceId: lastHeadId ?? projected.at(-1)?.occurrenceId ?? retained?.lastContiguousOccurrenceId ?? null,
          baseline: retained?.baseline ?? { kind: 'currentHead', establishedAt: start },
        }), { expectedRevision: retained?.row.revision ?? 'absent', signal: input.context.signal });
      },
    });
    if (failedOpenReads.length > 0) throw failedOpenReads[0];
    if (disposition.kind !== 'checkpointSafe') return sourceCycleResult(input.sourceKey, addDelay(observedAtMs, input.retryDelayMs));
    if (failedPreviewRead) throw failedPreviewRead.reason;
    await reportRepositoryStatus(heads.failure, 'observing', observedAtMs);
    return sourceCycleResult(input.sourceKey, nextEligibleAt);
  } catch (error) {
    if (input.context.signal.aborted) throw error;
    // The durable webhook owner retries a failed exact-run read/publication;
    // do not settle it just because a polling attempt would back off.
    if (input.deliveredRunId !== undefined) throw error;
    let failure = error;
    if (input.source.deploymentReview && error instanceof RangeError) {
      failure = new GithubRepositoryEventsSourceContractError(error.message);
    }
    if (failure instanceof GithubRepositoryEventsHistoryGapError && existing !== null) {
      try {
        await persistHistoryGap(existing.cursor, existing);
      } catch (persistError) {
        if (input.context.signal.aborted) throw persistError;
        failure = persistError;
      }
    }
    const statusAt = readObserverNow(input.now);
    const status = failureStatus(failure, statusAt);
    await reportSourceStatus({
      context: input.context,
      source: input.source,
      state: status.state,
      code: status.code,
      nextRetryAt: status.nextRetryAt,
    });
    return sourceCycleResult(input.sourceKey, nextEligibleAfterStatus({
      status,
      statusAt,
      retryDelayMs: input.retryDelayMs,
      reconciliationIntervalMs: input.reconciliationIntervalMs,
    }));
  }
}

async function runIncompatibleSource(input: Readonly<{
  context: BackgroundServiceContext;
  definition: GithubAutomationEventSourceDefinitionV1;
  sourceKey: string;
  now: () => number;
  retryDelayMs: number;
  reconciliationIntervalMs: number;
}>): Promise<GithubAutomationSourceCycleResultV1> {
  input.context.signal.throwIfAborted();
  await input.context.services.actions.execute('automation.event.source.status.report', {
    kind: 'source',
    automationId: input.definition.automationId,
    triggerId: input.definition.triggerId,
    triggerRevision: input.definition.triggerRevision,
    eventRef: input.definition.eventRef,
    sourceSelectorId: input.definition.sourceSelectorId,
    state: 'attention',
    code: 'sourceContractIncompatible',
    lastObservedAt: null,
    lastDispositionAt: null,
    nextRetryAt: null,
    observedDelta: 0,
    admittedDelta: 0,
    skippedDelta: 0,
  } satisfies AutomationEventSourceStatusInputV1, { signal: input.context.signal });
  input.context.signal.throwIfAborted();
  return sourceCycleResult(input.sourceKey, nextEligibleAfterStatus({
    status: { state: 'attention', code: 'sourceContractIncompatible', nextRetryAt: null },
    statusAt: readObserverNow(input.now),
    retryDelayMs: input.retryDelayMs,
    reconciliationIntervalMs: input.reconciliationIntervalMs,
  }));
}


function readGithubAutomationSourceCycleResult(
  value: unknown,
  expectedSourceKey: string,
): GithubAutomationSourceCycleResultV1 | null {
  if (!isRecord(value)
    || value.sourceKey !== expectedSourceKey
    || (value.nextEligibleAt !== null && (typeof value.nextEligibleAt !== 'number'
      || !Number.isSafeInteger(value.nextEligibleAt) || value.nextEligibleAt < 0))
  ) return null;
  return Object.freeze({
    sourceKey: expectedSourceKey,
    nextEligibleAt: value.nextEligibleAt,
  });
}

async function runGithubAutomationSourceAttempt(input: Readonly<{
  context: BackgroundServiceContext;
  sources: readonly GithubAutomationObservedSourceV1[];
  sourceKey: string;
  deliveredRunId?: string;
}>): Promise<GithubAutomationSourceCycleResultV1> {
  const source = input.sources[0];
  if (!source) throw new GithubRepositoryEventsSourceContractError('GitHub source group is empty');
  const result = await input.context.services.actions.execute(
    {
      pluginId: input.context.plugin.id,
      localId: GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID,
    },
    {
      definitions: input.sources.map(member => member.definition),
      ...(source.credentialRef === null ? { nativeService: GITHUB_CONNECTED_ACCOUNT_SERVICE }
        : { credentialRef: source.credentialRef }),
      ...(input.deliveredRunId === undefined ? {} : { deliveredRunId: input.deliveredRunId }),
    },
    { signal: input.context.signal },
  );
  const parsed = readGithubAutomationSourceCycleResult(result, input.sourceKey);
  if (!parsed) {
    throw new GithubRepositoryEventsSourceContractError(
      'GitHub Automation source attempt did not return its current source result',
    );
  }
  return parsed;
}


/**
 * GitHub supplies finite provider and cursor operations. The SDK owns the one
 * source-catalog, host-assignment, eligibility, cancellation and wake lifecycle.
 */
export function createGithubAutomationEventCheckpointedPullObserver(
  options: GithubAutomationEventCheckpointedPullObserverOptions = {},
): GithubAutomationEventCheckpointedPullObserver {
  const now = options.now ?? Date.now;
  const deploymentEvent = options.manifest?.contributes?.events?.find(event => event.id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.deploymentReview);
  const deploymentAutomation = isRecord(deploymentEvent?.automation) ? deploymentEvent.automation : null;
  const deploymentSource = deploymentAutomation && isRecord(deploymentAutomation.source) ? deploymentAutomation.source : null;
  const transportKinds = Array.isArray(deploymentSource?.supportedObservationTransports)
    && deploymentSource.supportedObservationTransports.includes('durablePush')
    ? ['checkpointedPull', 'durablePush'] as const : ['checkpointedPull'] as const;
  const reconciliationIntervalMs = options.reconciliationIntervalMs ?? DEFAULT_RECONCILIATION_INTERVAL_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  type ActiveAttempt = Readonly<{
    sources: readonly GithubAutomationObservedSourceV1[];
    signal: AbortSignal;
    isCurrent(): Promise<boolean>;
  }>;
  const activeAttempts = new Map<string, ActiveAttempt>();
  const openPreviewPullRequestCaches = new Map<string, GithubOpenPreviewPullRequestCacheBoxV1>();
  type PendingDelivery = {
    wake: GithubDeploymentWebhookWakeV1;
    signal: AbortSignal;
    matched: boolean;
    failure?: Readonly<{ error: unknown }>;
  };
  // These are the authenticated ingress handler's live promises, not durable
  // delivery state. Ingress retains retry/settlement custody across retirement.
  const deliveries = new Set<PendingDelivery>();
  let wakeForDelivery: ((sourceInstanceId?: string) => Promise<void>) | undefined;

  const matchesDelivery = (source: GithubAutomationObservedSourceV1, wake: GithubDeploymentWebhookWakeV1): boolean =>
    source.definition.observationTransport.kind === 'durablePush'
    && source.deploymentReview !== undefined && source.deploymentReview.deliveryMode !== 'polling'
    && source.repository.repositoryId === wake.repositoryId
    && source.repository.nameWithOwner.toLowerCase() === wake.repositoryNameWithOwner.toLowerCase()
    && (wake.sourceInstanceId === source.definition.sourceInstanceId
      || wake.sourceInstanceId === `github:repository:${wake.repositoryId}`);

  const sourceAdapter: PluginCheckpointedEventSourceAdapterV1<GithubAutomationObservedSourceCandidateV1, never> = {
    decode(definition) { return sourceCandidates([definition])[0] ?? null; },
    async observe(input) {
      let nextEligibleAt: number | null = null;
      const candidates = sourceCandidates(input.definitions);
      const sources = candidates.flatMap(candidate => candidate.kind === 'source' ? [candidate.source] : []);
      const runGroup = async () => {
        const pending = [...deliveries].filter(delivery => !delivery.matched && !delivery.failure
          && sources.some(source => matchesDelivery(source, delivery.wake)));
        const run = async (delivery?: PendingDelivery) => {
          const members = sources;
          const sourceKey = sourceAttemptKey({ kind: 'source', source: members[0]! });
          const signal = delivery ? AbortSignal.any([input.context.signal, delivery.signal]) : input.context.signal;
          const attempt: ActiveAttempt = { sources: members, signal, isCurrent: input.isCurrent };
          for (const source of members) activeAttempts.set(sourceAttemptKey({ kind: 'source', source }), attempt);
          try {
            const result = await runGithubAutomationSourceAttempt({
              context: { ...input.context, signal }, sources: members, sourceKey,
              ...(delivery ? { deliveredRunId: delivery.wake.runId } : {}),
            });
            if (delivery) delivery.matched = true;
            return result;
          } catch (error) {
            if (delivery) delivery.failure = { error };
            throw error;
          } finally {
            for (const source of members) {
              const key = sourceAttemptKey({ kind: 'source', source });
              if (activeAttempts.get(key) === attempt) activeAttempts.delete(key);
            }
          }
        };
        if (pending.length === 0) return await run();
        let latest: PromiseSettledResult<GithubAutomationSourceCycleResultV1> | undefined;
        for (const delivery of pending) {
          try { latest = { status: 'fulfilled', value: await run(delivery) }; }
          catch (error) { input.context.signal.throwIfAborted(); latest = { status: 'rejected', reason: error }; }
        }
        // Every ingress promise keeps its own outcome. Scheduling follows the
        // latest actual observation; the native Account client retains hard
        // provider retry deadlines independently of this normal eligibility.
        if (latest?.status === 'rejected') throw latest.reason;
        return latest?.value ?? null;
      };
      const attempts = await Promise.allSettled([
        ...candidates.flatMap(candidate => candidate.kind !== 'incompatible' ? [] : [runIncompatibleSource({
          context: input.context, definition: candidate.definition, sourceKey: sourceAttemptKey(candidate), now, retryDelayMs, reconciliationIntervalMs,
        })]),
        ...(sources.length === 0 ? [] : [runGroup()]),
      ]);
      for (const attempt of attempts) {
        if (attempt.status === 'rejected') throw attempt.reason;
        const result = attempt.value;
        if (result?.nextEligibleAt !== null && result?.nextEligibleAt !== undefined) {
          nextEligibleAt = nextEligibleAt === null ? result.nextEligibleAt : Math.min(nextEligibleAt, result.nextEligibleAt);
        }
      }
      // Admission and CAS run through the same finite SDK processor inside the
      // target Action, where the host's Account binding remains in scope.
      return { observations: [], complete: false, nextEligibleAt };
    },
    async save() {
      throw new GithubRepositoryEventsSourceContractError('GitHub checkpoints require their Account-bound target Action');
    },
    async retire(input) {
      if (!(await input.isCurrent())) return { complete: false };
      return await reconcileCheckpointRows({ context: input.context, isCurrent: input.isCurrent, catalog: {
        revision: input.revision,
        knownCurrentCheckpointsByRowId: knownCurrentCheckpointsByRowId(input.definitions),
      } });
    },
    retryAt({ error, now: statusAt }) {
      const status = failureStatus(error, statusAt);
      return nextEligibleAfterStatus({ status, statusAt, retryDelayMs, reconciliationIntervalMs });
    },
    subscribeWake(wake) {
      wakeForDelivery = wake;
      return { dispose() { wakeForDelivery = undefined; } };
    },
  };

  const runSourceAttempt = async (input: unknown, context: PluginInvocationContext): Promise<JsonValue> => {
    if (context.plugin.id !== GITHUB_PLUGIN_ID || !isRecord(input)) {
      throw new GithubRepositoryEventsSourceContractError('GitHub source attempt input is incompatible');
    }
    context.signal.throwIfAborted();
    if (!Array.isArray(input.definitions) || input.definitions.length === 0) {
      throw new GithubRepositoryEventsSourceContractError('GitHub source group is empty');
    }
    const definitions: readonly unknown[] = input.definitions;
    // The catalog decoder already validated these typed witnesses. Raw Action
    // input gains no source authority until every member matches that same
    // active group exactly; never assert untrusted input into the source type.
    const firstDefinitionJson = JSON.stringify(definitions[0]);
    const attempt = [...activeAttempts.values()].find(current => current.sources.some(member =>
      JSON.stringify(member.definition) === firstDefinitionJson));
    if (!attempt) throw new GithubRepositoryEventsSourceContractError('GitHub source group is not active');
    const attemptSourcesByJson = new Map<string, GithubAutomationObservedSourceV1>();
    for (const current of attempt.sources) {
      attemptSourcesByJson.set(JSON.stringify(current.definition), current);
    }
    const members = definitions.map(value => {
      const member = attemptSourcesByJson.get(JSON.stringify(value));
      if (!member) throw new GithubRepositoryEventsSourceContractError('GitHub source group member is not active');
      return member;
    });
    const source = members[0]!;
    const credentialRef = input.nativeService === undefined ? readGithubCredentialRef(input.credentialRef)
      : input.credentialRef === undefined && isRecord(input.nativeService)
        && input.nativeService.pluginId === GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId
        && input.nativeService.localId === GITHUB_CONNECTED_ACCOUNT_SERVICE.localId ? null : undefined;
    if (credentialRef === undefined || members.some(member => member.credentialRef === null || credentialRef === null
      ? member.credentialRef !== credentialRef : !sameQualifiedConnectedAccountRef(member.credentialRef, credentialRef))) {
      throw new GithubRepositoryEventsSourceContractError('GitHub source attempt credential does not match its definition');
    }
    const caller = context.caller;
    if (caller?.kind !== 'plugin' || caller.pluginId !== GITHUB_PLUGIN_ID
      || caller.contribution.id !== GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID
      || caller.contribution.qualifiedId !== `${GITHUB_PLUGIN_ID}/backgroundServices/${GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID}`
      || caller.originSurface !== 'background' || !caller.materialization
      || members.some(member => materializationRequestKey(caller.materialization!) !== member.daemonMaterializationRef)) {
      throw new GithubRepositoryEventsSourceContractError('GitHub source attempt did not come from its current observer materialization');
    }
    const sourceKey = sourceAttemptKey({ kind: 'source', source });
    const providerKey = (member: GithubAutomationObservedSourceV1) => JSON.stringify([
      member.definition.sourceInstanceId, member.definition.sourceContractVersion,
      member.repository, member.checks ?? null, member.deploymentReview ?? null,
    ]);
    const expectedProviderKey = providerKey(source);
    if (members.length !== attempt.sources.length
      || new Set(members.map(member => sourceAttemptKey({ kind: 'source', source: member }))).size !== members.length
      || members.some(member => providerKey(member) !== expectedProviderKey
        || activeAttempts.get(sourceAttemptKey({ kind: 'source', source: member })) !== attempt)
      || !(await attempt.isCurrent())) {
      throw new GithubRepositoryEventsSourceContractError('GitHub source attempt is not part of the current observer cycle');
    }
    const actionContext = { ...context, signal: AbortSignal.any([context.signal, attempt.signal]) };
    const deliveredRunId = input.deliveredRunId === undefined ? undefined : readGithubPositiveDecimal(input.deliveredRunId, 'run ID');
    if (deliveredRunId !== undefined) {
      for (const member of members) {
        if (!member.deploymentReview || member.deploymentReview.deliveryMode === 'polling') {
          throw new GithubRepositoryEventsSourceContractError('Deployment webhook route is unavailable');
        }
      }
      actionContext.signal.throwIfAborted();
      const wakeChecks = await Promise.allSettled(members.map(member =>
        member.definition.observationTransport.kind === 'durablePush'
          ? hasVerifiedDeploymentWebhookRoute(member, actionContext)
          : Promise.resolve(false)));
      actionContext.signal.throwIfAborted();
      let verifiedWake = false;
      for (const check of wakeChecks) {
        if (check.status === 'rejected') throw check.reason;
        if (check.value) verifiedWake = true;
      }
      if (!verifiedWake) throw new GithubRepositoryEventsSourceContractError('Deployment webhook route is unavailable');
    }
    const memberOutcomes = await Promise.allSettled(members.map(async member => {
      actionContext.signal.throwIfAborted();
      if (deliveredRunId === undefined && member.deploymentReview) {
        const mode = member.deploymentReview.deliveryMode ?? 'automatic';
        const webhookReady = mode !== 'polling' && await hasVerifiedDeploymentWebhookRoute(member, actionContext);
        if (webhookReady || mode === 'webhook') {
          await reportSourceStatus({ context: actionContext, source: member, state: webhookReady ? 'observing' : 'attention',
            code: webhookReady ? 'none' : 'sourceContractIncompatible', lastObservedAt: null });
          return null;
        }
      }
      return member;
    }));
    actionContext.signal.throwIfAborted();
    const observing: GithubAutomationObservedSourceV1[] = [];
    for (const outcome of memberOutcomes) {
      if (outcome.status === 'rejected') throw outcome.reason;
      if (outcome.value !== null) observing.push(outcome.value);
    }
    actionContext.signal.throwIfAborted();
    if (!(await attempt.isCurrent())) throw new GithubRepositoryEventsSourceContractError('GitHub source group is no longer current');
    if (observing.length === 0) return { sourceKey, nextEligibleAt: null };
    // All selectors, revisions, assignment and the common credential principal
    // were admitted above. One operation binding remains alive through every
    // native read, per-row processor and CAS; no sibling borrows retired services.
    const collection = requireGithubAccountStorage(actionContext).collection(GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION);
    const signal = actionContext.signal;
    const groupRows = observing.length > 1 && observing.length <= PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1
      ? queryGithubAutomationEventCheckpointGroup(collection, observing.map(member => member.definition), signal)
      : undefined;
    const checkpointReads: GithubGroupCheckpointReadV1[] = observing.map(member => {
      const rowId = checkpointRowId(member);
      return {
        source: member,
        checkpoint: groupRows === undefined ? collection.get(rowId, { signal }) : groupRows.then(rows => rows.get(rowId) ?? null),
      };
    });
    let candidate: Promise<GithubGroupProviderCandidateV1 | null> | undefined;
    const openPreviewCacheKey = JSON.stringify([source.repository.repositoryId, source.repository.nameWithOwner, source.credentialRef]);
    let openPreviewPullRequestCache = openPreviewPullRequestCaches.get(openPreviewCacheKey);
    if (!openPreviewPullRequestCache) {
      openPreviewPullRequestCache = { current: null };
      openPreviewPullRequestCaches.set(openPreviewCacheKey, openPreviewPullRequestCache);
    }
    const readCandidate = () => candidate ??= readGroupProviderCandidate({ context: actionContext, members: checkpointReads,
      now, isCurrent: attempt.isCurrent, openPreviewPullRequestCache,
      ...(deliveredRunId === undefined ? {} : { deliveredRunId }),
    });
    const results = await Promise.allSettled(checkpointReads.map(member => runObservedSource({
      context: actionContext, source: member.source, sourceKey: sourceAttemptKey({ kind: 'source', source: member.source }), now,
      defaultPollIntervalMs: DEFAULT_SOURCE_POLL_INTERVAL_MS, retryDelayMs, reconciliationIntervalMs,
      manifest: options.manifest, ...(deliveredRunId === undefined ? {} : { deliveredRunId }),
      isDefinitionCurrent: attempt.isCurrent, checkpoint: member.checkpoint, readCandidate,
    })));
    let nextEligibleAt: number | null = null;
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      const next = result.value.nextEligibleAt;
      if (next !== null) nextEligibleAt = nextEligibleAt === null ? next : Math.min(nextEligibleAt, next);
    }
    actionContext.signal.throwIfAborted();
    return { sourceKey, nextEligibleAt };
  };

  const run = async (context: BackgroundServiceContext, mode: 'once' | 'continuous'): Promise<void> => {
    if (context.plugin.id !== GITHUB_PLUGIN_ID) throw new GithubRepositoryEventsSourceContractError('GitHub observer ran under a different plugin identity');
    await runCheckpointedPluginEventObserverV1({ context, source: sourceAdapter, mode, now,
      transportKinds,
      ...(options.sleep ? { sleep: options.sleep } : {}) });
  };
  return Object.freeze({
    async receiveDeploymentWebhook(wake: GithubDeploymentWebhookWakeV1, signal: AbortSignal): Promise<'accepted' | 'ignored'> {
      signal.throwIfAborted();
      const notify = wakeForDelivery;
      if (!notify) throw new GithubRepositoryEventsSourceContractError('Deployment observer is unavailable');
      const delivery: PendingDelivery = { wake, signal, matched: false };
      deliveries.add(delivery);
      try {
        await notify(`github:repository:${wake.repositoryId}:deployment-review`);
        signal.throwIfAborted();
        if (delivery.failure) throw delivery.failure.error;
        return delivery.matched ? 'accepted' : 'ignored';
      } finally {
        deliveries.delete(delivery);
      }
    },
    async run(context: BackgroundServiceContext): Promise<void> { await run(context, 'continuous'); },
    async runCycle(context: BackgroundServiceContext): Promise<void> { await run(context, 'once'); },
    runSourceAttempt,
  });
}
