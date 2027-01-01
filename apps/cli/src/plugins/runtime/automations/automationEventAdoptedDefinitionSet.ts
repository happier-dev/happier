import { createHash } from 'node:crypto';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { projectPluginAutomationSubjectsV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { automationSubjectMatchesV1, projectAdmittedEventWorkflowSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';

import { AutomationEventAdmitHttpRequestV1Schema, AutomationEventStoredDefinitionsReadResultV1Schema, evaluateAutomationEventFilterResultV1, isAutomationEventObservationFreshV1, isSameAutomationEventDeclarationReleaseV1 } from '@happier-dev/protocol/automations/event';
import { AutomationEventAdmitInputV1Schema, AutomationEventSourceDefinitionV1Schema, AutomationEventSourcesListInputV1Schema, AutomationEventSourcesListResultV1Schema, MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE, isAutomationEventSourcesListPageProgressingV1, normalizeAutomationEventSourcesListSourceInstanceIdsV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { PluginEventAutomationHistoryGapResetActionInputV1Schema } from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1, sealAutomationMissedIssueEvidenceEnvelopeV1, sealAutomationOccurrenceTriggerEvidenceEnvelopeV1, sealAutomationRunTriggerEvidenceEnvelopeV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { readAdmittedAutomationMissedIssueEvidenceV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { AutomationEventSourceDefinitionV1, AutomationEventActionHttpCallerV1, AutomationEventAdmitEncryptedDefinitionEvidenceV1, AutomationEventAdmitHttpRequestV1, AutomationEventAdmitInputV1, AutomationAccountCurrentnessWitnessV1, AutomationEventDeclarationReleaseV1, AutomationEventStoredDefinitionProjectionV1, AutomationEventStoredDefinitionsReadResultV1, AutomationEventCheckpointRetirementCandidateV1, AutomationEventSourcesListInputV1, AutomationEventSourcesListResultV1, AutomationEventSourcesListTransportV1, PluginJsonSchemaValidator, PluginMachineMaterializationRefV1, PluginEventAutomationHistoryGapResetActionInputV1, PluginWebhookInvocationReferenceV1 } from '@happier-dev/protocol';

import { logger } from '@/ui/logger';

import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  type AdmittedAutomationAccountEncryptionV1,
} from './automationAccountCurrentness';
import { readCurrentPluginWebhookInvocationReferenceV1 } from '../webhooks/pluginWebhookInvocationReference';
import type { createAutomationTriggerInstallationEvidenceWriter } from './automationTriggerInstallationEvidence';

const automationEventStoredDefinitionsAnswer = answerReader(AutomationEventStoredDefinitionsReadResultV1Schema);

export function safeReadAutomationEventStoredDefinitionsV1(
  value: unknown,
): ReturnType<typeof AutomationEventStoredDefinitionsReadResultV1Schema.safeParse> {
  return automationEventStoredDefinitionsAnswer.safeParse(value);
}

/** HTTP transport marks the parsed object without extending the strict JSON result. */
export const automationEventWorkflowSubjectIndexSupport = Symbol('automationEventWorkflowSubjectIndexSupport');
export const automationEventMissedIssueEvidenceSupport = Symbol('automationEventMissedIssueEvidenceSupport');

export type AutomationEventAdoptedDefinitionSetRefreshResultV1 =
  | Readonly<{ kind: 'adopted'; revision: string }>
  | Readonly<{ kind: 'unchanged'; revision: string }>
  | Readonly<{
      kind: 'discarded';
      reason: 'cursorStale' | 'invalidPage' | 'notCurrent' | 'unavailable';
    }>
  | Readonly<{
      kind: 'discarded';
      reason: 'conflict';
      conflictCode: string;
    }>;

/**
 * Host-only extension of the unchanged public source definition. The generic
 * endpoint-routing source is private routing evidence, never Action output.
 */
export type AutomationEventAdoptedDefinitionV1 = AutomationEventSourceDefinitionV1 & Readonly<{
  webhookRoutingSourceInstanceId?: string;
}>;

/**
 * The private companion atomically adopted with a public Event source
 * definition. It never reaches plugin Action output; only its bounded release
 * witness accompanies encrypted host evidence so the server can reject a
 * validator prepared from a superseded Event declaration.
 */
export type AutomationEventAdoptedDefinitionForAdmissionV1 = Readonly<{
  definition: AutomationEventAdoptedDefinitionV1;
  payloadValidator: PluginJsonSchemaValidator;
  subjectDeclaration?: Pick<AutomationEventStoredDefinitionProjectionV1, 'subjectServerId' | 'subjectProjections' | 'subjectKinds'>;
  /** Immutable release that supplied this compiled Event payload validator. */
  eventDeclarationRelease: AutomationEventDeclarationReleaseV1;
}>;

type AutomationEventAdoptedDefinitionSnapshotRecordV1 = Readonly<{
  definition: AutomationEventAdoptedDefinitionV1;
  payloadValidator: PluginJsonSchemaValidator | null;
  subjectDeclaration?: AutomationEventAdoptedDefinitionForAdmissionV1['subjectDeclaration'];
  eventDeclarationRelease: AutomationEventDeclarationReleaseV1 | null;
}>;

function isDefinitionPreparedForAdmission(
  value: AutomationEventAdoptedDefinitionV1 | AutomationEventAdoptedDefinitionForAdmissionV1,
): value is AutomationEventAdoptedDefinitionForAdmissionV1 {
  return 'definition' in value;
}

export type AutomationEventAdoptedDefinitionPublicProjectionResultV1 =
  | AutomationEventSourcesListResultV1
  | Readonly<{ kind: 'unavailable'; retryable?: false; conflictCode?: string }>;

export class AutomationEventStoredDefinitionsConflictError extends Error {
  readonly status = 409 as const;
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'AutomationEventStoredDefinitionsConflictError';
    this.code = code;
  }
}

export function isCallerScopedStoredDefinitionsConflictCode(conflictCode: string): boolean {
  return conflictCode === 'caller_materialization_not_current'
    || conflictCode === 'event_contribution_not_current';
}

export function extractStoredDefinitionsConflictCode(data: unknown): string {
  const rawError = data && typeof data === 'object' && !Array.isArray(data) && 'error' in data
    ? (data as Readonly<{ error?: unknown }>).error
    : undefined;
  return typeof rawError === 'string' && rawError.trim().length > 0
    ? rawError.trim()
    : 'stored_definitions_conflict';
}

function readStoredDefinitionsConflictCode(error: unknown): string | null {
  if (error instanceof AutomationEventStoredDefinitionsConflictError) {
    return error.code;
  }
  if (!error || typeof error !== 'object') return null;
  const record = error as Readonly<{
    status?: unknown;
    code?: unknown;
    response?: Readonly<{ status?: unknown; data?: unknown }>;
  }>;
  if (record.response?.status === 409) {
    return extractStoredDefinitionsConflictCode(record.response.data);
  }
  if (record.status === 409) {
    return typeof record.code === 'string' && record.code.trim().length > 0
      ? record.code.trim()
      : 'stored_definitions_conflict';
  }
  return null;
}

/** Pre-schema request shape; the canonical Action/HTTP schema owns the page-size default. */
/** One private E3-to-E2 sequence of complete bounded admission requests. */
export type AutomationEventAdmitPreparedRequestSequenceV1 = AsyncIterableIterator<
  AutomationEventAdmitHttpRequestV1,
  void,
  void
>;

export type AutomationEventAdoptedDefinitionSetInvalidateOptionsV1 = Readonly<{
  preserveCallerConflict?: boolean;
}>;

export type AutomationEventAdoptedDefinitionSetV1 = Readonly<{
  invalidate?(options?: AutomationEventAdoptedDefinitionSetInvalidateOptionsV1): void;
  refresh(signal?: AbortSignal): Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1>;
  readCheckpointedSourceAutomation?(
    source: ExactSourceSelection,
    signal: AbortSignal,
  ): boolean | undefined;
  readPublicProjection(request?: Readonly<{
    definitions: readonly AutomationEventAdmitInputV1['definitions'][number][];
  }>):
    | Readonly<{ kind: 'initializing' }>
    | Readonly<{
        kind: 'available';
        revision: string;
        definitions: readonly AutomationEventSourceDefinitionV1[];
      }>;
  listPublicProjection(params: Readonly<{
    accountId: string;
    input: AutomationEventSourcesListInputV1;
    /** Host-only claimed delivery context; never originates in Action input. */
    webhookInvocationReference?: PluginWebhookInvocationReferenceV1;
    signal?: AbortSignal;
  }>): Promise<AutomationEventAdoptedDefinitionPublicProjectionResultV1>;
  /**
   * Sole E3 host-private admission preparation path. It consumes one immutable
   * adopted snapshot and freezes one Account witness/material set before E2
   * consumes the ordered one-shot sequence of complete server request bodies.
   */
  prepareAdmission(params: Readonly<{
    accountId: string;
    caller: AutomationEventActionHttpCallerV1;
    input: unknown;
    randomBytes: (length: number) => Uint8Array;
    signal?: AbortSignal;
  }>): Promise<AutomationEventAdmitPreparedRequestSequenceV1 | null>;
}>;

/** Host credential recovery binding uses the same exact reader as the source-list Action. */
export type AutomationEventAdoptedDefinitionSetHistoryGapRecoveryV1 = Readonly<{
  readCurrentCheckpointedPullSource(params: Readonly<{
    reset: unknown;
    signal?: AbortSignal;
  }>): Promise<AutomationEventSourceDefinitionV1 | null>;
}>;

export type AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1 =
  AutomationEventAdoptedDefinitionSetV1 & AutomationEventAdoptedDefinitionSetHistoryGapRecoveryV1 & Readonly<{
    invalidate(options?: AutomationEventAdoptedDefinitionSetInvalidateOptionsV1): void;
    reconcileCatalog(signal?: AbortSignal): Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1>;
  }>;

type AdoptedSnapshot = Readonly<{
  revision: string;
  supportsWorkflowSubjectIndex: boolean;
  supportsMissedIssueEvidence: boolean;
  storedDefinitionScope: string | undefined;
  eventDeclarationRelease: AutomationEventDeclarationReleaseV1;
  /**
   * The one Account crypto/currentness witness every definition in this
   * snapshot was opened under. Admission requires the Account content identity
   * it names before sealing new evidence against these definitions.
   */
  accountCurrentness: AutomationAccountCurrentnessWitnessV1;
  definitions: readonly AutomationEventAdoptedDefinitionV1[];
  definitionsByAdmissionKey: ReadonlyMap<string, AutomationEventAdoptedDefinitionSnapshotRecordV1>;
  definitionsBySource: ReadonlyMap<string, readonly AutomationEventAdoptedDefinitionV1[]>;
}>;

type PublicProjectionCursor = Readonly<{
  v: 1;
  scope: string;
  revision: string;
  lastDefinitionKeyDigest: string;
}>;

type AdoptedSnapshotRefresh = {
  controller: AbortController;
  promise: Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1>;
  waiters: number;
  expedite(): void;
};

function createEmptySignal(): AbortSignal {
  return new AbortController().signal;
}

function cloneDefinition(definition: AutomationEventAdoptedDefinitionV1): AutomationEventAdoptedDefinitionV1 {
  return structuredClone(definition);
}

function projectPublicDefinition(
  definition: AutomationEventAdoptedDefinitionV1,
): AutomationEventSourceDefinitionV1 {
  const { webhookRoutingSourceInstanceId: _webhookRoutingSourceInstanceId, ...publicDefinition } = definition;
  return structuredClone(publicDefinition);
}

function isCanonicalUnsignedRevision(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return value === BigInt(value).toString();
  } catch {
    return false;
  }
}

function compareCanonicalUnsignedRevisions(left: string, right: string): number {
  const leftRevision = BigInt(left);
  const rightRevision = BigInt(right);
  if (leftRevision < rightRevision) return -1;
  if (leftRevision > rightRevision) return 1;
  return 0;
}

function definitionStableKey(definition: Readonly<{
  triggerId: string;
}>): string {
  // The server cursor owns database ordering by the globally unique trigger
  // ID. The daemon must not apply a second lexical comparator over a locally
  // encoded Automation-first composite: that can reject a valid server page.
  return definition.triggerId;
}

function checkpointRetirementCandidateKey(
  candidate: AutomationEventCheckpointRetirementCandidateV1,
): string {
  return createCanonicalJsonSigningInput(candidate);
}

function createPublicProjectionScopeFingerprint(params: Readonly<{
  accountId: string;
  caller: PluginMachineMaterializationRefV1;
  transport: AutomationEventSourcesListTransportV1;
  storedDefinitionScope?: string;
  source?: AutomationEventSourcesListInputV1['source'];
  webhookInvocationScope?: Readonly<{
    webhookEndpointId: string;
    endpointRevision: number;
    sourceInstanceId: string;
  }>;
}>): string {
  return createHash('sha256')
    .update(createCanonicalJsonSigningInput(params), 'utf8')
    .digest('base64url');
}

function publicProjectionDefinitionKeyDigest(
  definition: AutomationEventAdoptedDefinitionV1,
): string {
  return createHash('sha256')
    .update(definitionStableKey(definition), 'utf8')
    .digest('base64url');
}

function observationSourceKey(source: Readonly<{
  eventRef: Readonly<{ pluginId: string; localId: string }>;
  sourceInstanceId: string;
  sourceContractVersion: number;
}>): string {
  return JSON.stringify([source.eventRef.pluginId, source.eventRef.localId,
    source.sourceInstanceId, source.sourceContractVersion]);
}

type ExactSourceSelection = Omit<NonNullable<AutomationEventSourcesListInputV1['source']>, 'sourceInstanceIds'> & Readonly<{
  sourceInstanceIds?: readonly string[];
}>;

function selectSourceDefinitions(
  snapshot: AdoptedSnapshot,
  source: ExactSourceSelection,
): readonly AutomationEventAdoptedDefinitionV1[] {
  const sourceInstanceIds = normalizeAutomationEventSourcesListSourceInstanceIdsV1(source);
  if (sourceInstanceIds.length === 0) return [];
  if (sourceInstanceIds.length === 1) {
    return snapshot.definitionsBySource.get(observationSourceKey({
      eventRef: source.eventRef,
      sourceInstanceId: sourceInstanceIds[0]!,
      sourceContractVersion: source.sourceContractVersion,
    })) ?? [];
  }
  const selected: AutomationEventAdoptedDefinitionV1[] = [];
  const seenStableKeys = new Set<string>();
  for (const sourceInstanceId of sourceInstanceIds) {
    const definitions = snapshot.definitionsBySource.get(observationSourceKey({
      eventRef: source.eventRef,
      sourceInstanceId,
      sourceContractVersion: source.sourceContractVersion,
    }));
    if (definitions === undefined) continue;
    for (const definition of definitions) {
      const stableKey = definitionStableKey(definition);
      if (seenStableKeys.has(stableKey)) continue;
      seenStableKeys.add(stableKey);
      selected.push(definition);
    }
  }
  return selected;
}

const PUBLIC_PROJECTION_CURSOR_ENCODER = new TextEncoder();
const PUBLIC_PROJECTION_CURSOR_DECODER = new TextDecoder();

function encodePublicProjectionCursor(cursor: PublicProjectionCursor): string {
  return encodeBase64(PUBLIC_PROJECTION_CURSOR_ENCODER.encode(JSON.stringify(cursor)), 'base64url');
}

function decodePublicProjectionCursor(cursor: string): PublicProjectionCursor | null {
  try {
    const bytes = decodeBase64(cursor, 'base64url');
    if (encodeBase64(bytes, 'base64url') !== cursor) return null;
    const value: unknown = JSON.parse(PUBLIC_PROJECTION_CURSOR_DECODER.decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Readonly<Record<string, unknown>>;
    if (
      Object.keys(record).length !== 4
      || record.v !== 1
      || typeof record.scope !== 'string'
      || !isCanonicalUnsignedRevision(record.revision)
      || typeof record.lastDefinitionKeyDigest !== 'string'
      || !/^[A-Za-z0-9_-]{43}$/u.test(record.lastDefinitionKeyDigest)
    ) return null;
    const parsed: PublicProjectionCursor = {
      v: 1,
      scope: record.scope,
      revision: record.revision,
      lastDefinitionKeyDigest: record.lastDefinitionKeyDigest,
    };
    return encodePublicProjectionCursor(parsed) === cursor ? parsed : null;
  } catch {
    return null;
  }
}

function sameTransport(
  left: AutomationEventSourcesListTransportV1,
  right: AutomationEventSourcesListTransportV1,
): boolean {
  try {
    return createCanonicalJsonSigningInput(left) === createCanonicalJsonSigningInput(right);
  } catch {
    return false;
  }
}

/**
 * The canonical identity of one admission selector. Every host owner that has
 * to decide whether two selectors are the same definition uses this exact
 * encoding, so a repeated selector groups identically wherever it is read.
 */
export function admissionKey(params: Readonly<{
  automationId: string;
  triggerId: string;
  triggerRevision: number;
  sourceSelectorId: string;
}>): string {
  return [
    params.automationId,
    params.triggerId,
    String(params.triggerRevision),
    params.sourceSelectorId,
  ].map((part) => `${part.length}:${part}`).join('|');
}

function sameMaterialization(
  left: PluginMachineMaterializationRefV1,
  right: PluginMachineMaterializationRefV1,
): boolean {
  return left.pluginId === right.pluginId
    && left.machineId === right.machineId
    && left.materializationId === right.materializationId;
}

function matchesDurableWebhookInvocation(params: Readonly<{
  definition: AutomationEventAdoptedDefinitionV1;
  reference: PluginWebhookInvocationReferenceV1;
  caller: PluginMachineMaterializationRefV1;
}>): boolean {
  const transport = params.definition.observationTransport;
  return transport.kind === 'durablePush'
    && transport.webhookEndpointId === params.reference.endpoint.webhookEndpointId
    && sameMaterialization(transport.endpointMaterializationRef, params.caller)
    && params.definition.webhookRoutingSourceInstanceId
      === params.reference.endpoint.sourceInstanceId;
}

function sameEventRef(
  left: Readonly<{ pluginId: string; localId: string }>,
  right: Readonly<{ pluginId: string; localId: string }>,
): boolean {
  return left.pluginId === right.pluginId && left.localId === right.localId;
}

function isExactAdoptedDefinitionForPreparation(params: Readonly<{
  definition: AutomationEventAdoptedDefinitionV1;
  selector: AutomationEventAdmitInputV1['definitions'][number];
  eventRef: AutomationEventAdmitInputV1['eventRef'];
  caller: PluginMachineMaterializationRefV1;
  transport: AutomationEventSourcesListTransportV1;
}>): boolean {
  const { definition } = params;
  if (
    definition.automationId !== params.selector.automationId
    || definition.triggerId !== params.selector.triggerId
    || definition.triggerRevision !== params.selector.triggerRevision
    || definition.sourceSelectorId !== params.selector.sourceSelectorId
    || !sameEventRef(definition.eventRef, params.eventRef)
    || definition.eventRef.pluginId !== params.caller.pluginId
    || definition.observationTransport.kind !== params.transport.kind
  ) return false;

  // Checkpointed-pull and session-socket definitions both place observation
  // on one exact assigned watcher materialization; only durable push derives
  // its target from the endpoint.
  return (definition.observationTransport.kind === 'checkpointedPull'
    || definition.observationTransport.kind === 'socket')
    ? sameMaterialization(
      definition.observationTransport.watcherMaterializationRef,
      params.caller,
    )
    : sameMaterialization(
      definition.observationTransport.endpointMaterializationRef,
      params.caller,
    );
}

function readExactDurablePushInvocationReference(params: Readonly<{
  selectedDefinitions: readonly AutomationEventAdoptedDefinitionSnapshotRecordV1[];
  caller: PluginMachineMaterializationRefV1;
}>): PluginWebhookInvocationReferenceV1 | null {
  const reference = readCurrentPluginWebhookInvocationReferenceV1();
  if (!reference) return null;
  const matchesEveryDefinition = params.selectedDefinitions.every(({ definition }) => (
    matchesDurableWebhookInvocation({ definition, reference, caller: params.caller })
    && reference.endpoint.webhookContribution.pluginId === params.caller.pluginId
    && sameMaterialization(reference.target.materialization, params.caller)
  ));
  return matchesEveryDefinition ? reference : null;
}

function projectionMatchesStoredDefinition(
  storedDefinition: AutomationEventStoredDefinitionProjectionV1,
  definition: AutomationEventSourceDefinitionV1,
): boolean {
  if (
    definition.automationId !== storedDefinition.automationId
    || definition.triggerId !== storedDefinition.triggerId
    || definition.triggerRevision !== storedDefinition.triggerRevision
    || definition.eventRef.pluginId !== storedDefinition.eventRef.pluginId
    || definition.eventRef.localId !== storedDefinition.eventRef.localId
    || definition.sourceSelectorId !== storedDefinition.sourceSelectorId
    || definition.sourceContractVersion !== storedDefinition.sourceContractVersion
    || definition.observationOnly?.kind !== storedDefinition.observationOnly?.kind
    // The opener leaves out a preview Environment the sealed definition does not name.
    || (definition.deploymentPreview !== undefined
      && (definition.deploymentPreview.serverId !== storedDefinition.deploymentPreview?.serverId
        || definition.deploymentPreview.environmentId !== storedDefinition.deploymentPreview.environmentId))
  ) {
    return false;
  }
  try {
    return createCanonicalJsonSigningInput(definition.observationTransport)
      === createCanonicalJsonSigningInput(storedDefinition.observationTransport);
  } catch {
    return false;
  }
}

/**
 * Fills one complete admission request with the longest ordered run of items
 * the server transport owner still accepts in a single body. Both Account
 * modes partition here, so the count of positions a request carries is decided
 * once, by the transport owner, and never by an Automation-local ceiling.
 */
async function collectBoundedRequestItems<TItem>(params: Readonly<{
  /** The exact body this run will be sent in, with its item array still empty. */
  bodyWithoutItems: unknown;
  /** Supplies the next ordered item, or `null` once the snapshot is exhausted. */
  readNextItem: () => TItem | null | Promise<TItem | null>;
}>): Promise<Readonly<{ items: readonly TItem[]; carried: TItem | null }>> {
  const budget = createServerHttpRequestBodyItemBudgetV1(params.bodyWithoutItems);
  const items: TItem[] = [];
  for (;;) {
    const item = await params.readNextItem();
    if (item === null) return { items, carried: null };
    if (!budget.tryAdmit(item)) return { items, carried: item };
    items.push(item);
  }
}

/**
 * Owns one occurrence-local, complete source-definition set. It does not
 * schedule scans, retain data across occurrences, or expose stored envelopes
 * to provider code. The caller supplies the already-authoritative server read,
 * Account-crypto projection, and lifecycle/currentness owners.
 */
export function createAutomationEventAdoptedDefinitionSetV1(params: Readonly<{
  caller: PluginMachineMaterializationRefV1;
  transport: AutomationEventSourcesListTransportV1;
  pageSize?: number;
  occurrenceSignal: AbortSignal;
  isOccurrenceCurrent(): boolean;
  onAdopted?(): void;
  revalidateCallerMaterialization(
    caller: PluginMachineMaterializationRefV1,
    signal?: AbortSignal,
  ): Promise<boolean>;
  /**
   * The one Account crypto/currentness owner for this set. A refresh attempt
   * resolves it once and reuses that immutable snapshot; every other path
   * resolves a fresh one at its own boundary.
   */
  resolveAccountEncryption(
    signal?: AbortSignal,
  ): Promise<AdmittedAutomationAccountEncryptionV1 | null>;
  isObservedAccountContentCurrent?(witness: AutomationAccountCurrentnessWitnessV1): boolean;
  /**
   * Event admission uses the Account content identity fenced by the server.
   * Sending plaintext requires a fresh pre-send check in the host.
   * Defaults to `resolveAccountEncryption`.
   */
  resolveAdmissionAccountEncryption?(
    mode: AutomationAccountCurrentnessWitnessV1['mode'],
    signal?: AbortSignal,
  ): Promise<AdmittedAutomationAccountEncryptionV1 | null>;
  writeInstallationEvidence?: ReturnType<typeof createAutomationTriggerInstallationEvidenceWriter>;
  readStoredDefinitions(params: Readonly<{
    caller: PluginMachineMaterializationRefV1;
    input: AutomationEventSourcesListInputV1;
    webhookInvocationReference?: PluginWebhookInvocationReferenceV1;
    signal?: AbortSignal;
  }>): Promise<unknown>;
  projectStoredDefinition(params: Readonly<{
    storedDefinition: AutomationEventStoredDefinitionProjectionV1;
    eventDeclarationRelease: AutomationEventDeclarationReleaseV1;
    accountEncryption: AdmittedAutomationAccountEncryptionV1;
    signal?: AbortSignal;
  }>): Promise<
    AutomationEventAdoptedDefinitionV1 | AutomationEventAdoptedDefinitionForAdmissionV1 | null
  >;
}>): AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1 {
  const pageSize = params.pageSize ?? MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE;
  let adopted: AdoptedSnapshot | null = null;
  // Joins only same-cycle currentness reads; `adopted` remains the one
  // retained definition snapshot.
  let adoptedSnapshotRefresh: AdoptedSnapshotRefresh | null = null;
  let catalogInvalidated = true;
  let catalogRefreshFailed = false;
  let catalogRefreshConflictCode: string | null = null;
  let consumedCatalogRetryAt: number | undefined;

  function isOccurrenceCurrent(signal: AbortSignal): boolean {
    return !signal.aborted && !params.occurrenceSignal.aborted && params.isOccurrenceCurrent();
  }

  /**
   * Generation and caller-materialization currentness only. Both are local
   * comparisons against the host's current admitted occurrence, so they carry
   * no remote cost and stay on every per-definition step.
   */
  async function isCallerCurrent(signal: AbortSignal): Promise<boolean> {
    if (!isOccurrenceCurrent(signal)) return false;
    try {
      if (!await params.revalidateCallerMaterialization(params.caller, signal)) return false;
    } catch {
      return false;
    }
    return isOccurrenceCurrent(signal);
  }

  /**
   * Caller currentness plus one fresh Account crypto/currentness reading. When
   * `expected` is supplied, the reading must still name the same Account
   * content identity — the mode and key the caller already opened content
   * under. The Account change version advances for unrelated Account writes,
   * so it is deliberately not part of that comparison.
   */
  async function isCurrent(
    signal: AbortSignal,
    expected?: AutomationAccountCurrentnessWitnessV1,
  ): Promise<boolean> {
    return await readCurrentAccountEncryption(signal, expected) !== null;
  }

  async function readCurrentAccountEncryption(
    signal: AbortSignal,
    expected?: AutomationAccountCurrentnessWitnessV1,
    resolve: (signal?: AbortSignal) => Promise<AdmittedAutomationAccountEncryptionV1 | null> = params.resolveAccountEncryption,
  ): Promise<AdmittedAutomationAccountEncryptionV1 | null> {
    if (!await isCallerCurrent(signal)) return null;
    let encryption: AdmittedAutomationAccountEncryptionV1 | null;
    try {
      encryption = await resolve(signal);
    } catch (cause) {
      // Admission preparation can distinguish a failed fresh read before dispatch.
      if (resolve !== params.resolveAccountEncryption) throw cause;
      return null;
    }
    if (encryption === null || !isOccurrenceCurrent(signal)) return null;
    return expected === undefined
      || sameAutomationAccountContentIdentityV1(encryption.witness, expected)
      ? encryption
      : null;
  }

  function listInput(paramsForPage: Readonly<{
    definition?: AutomationEventSourcesListInputV1['definition'];
    cursor?: string;
    knownRevision?: string;
    checkpointRetirementCandidates?: readonly AutomationEventCheckpointRetirementCandidateV1[];
  }>): AutomationEventSourcesListInputV1 {
    return AutomationEventSourcesListInputV1Schema.parse({
      transport: params.transport,
      ...(paramsForPage.definition === undefined ? {} : { definition: paramsForPage.definition }),
      pageSize,
      ...(paramsForPage.cursor === undefined ? {} : { cursor: paramsForPage.cursor }),
      ...(paramsForPage.knownRevision === undefined ? {} : { knownRevision: paramsForPage.knownRevision }),
      ...(paramsForPage.checkpointRetirementCandidates === undefined
        ? {}
        : { checkpointRetirementCandidates: paramsForPage.checkpointRetirementCandidates }),
    });
  }

  function buildSnapshot(
    revision: string,
    storedDefinitionScope: string | undefined,
    supportsWorkflowSubjectIndex: boolean,
    supportsMissedIssueEvidence: boolean,
    eventDeclarationRelease: AutomationEventDeclarationReleaseV1,
    accountCurrentness: AutomationAccountCurrentnessWitnessV1,
    definitions: readonly (
      AutomationEventAdoptedDefinitionV1 | AutomationEventAdoptedDefinitionForAdmissionV1
    )[],
  ): AdoptedSnapshot | null {
    if (params.transport.kind === 'durablePush' && storedDefinitionScope === undefined) return null;
    const definitionsByAdmissionKey = new Map<string, AutomationEventAdoptedDefinitionSnapshotRecordV1>();
    const definitionsBySource = new Map<string, AutomationEventAdoptedDefinitionV1[]>();
    const immutableDefinitions = definitions.map((candidate) => cloneDefinition(
      isDefinitionPreparedForAdmission(candidate) ? candidate.definition : candidate,
    ));
    for (let index = 0; index < immutableDefinitions.length; index += 1) {
      const definition = immutableDefinitions[index]!;
      const privateDefinition = definitions[index]!;
      const key = admissionKey(definition);
      if (definitionsByAdmissionKey.has(key)) return null;
      const declarationRelease = isDefinitionPreparedForAdmission(privateDefinition)
        ? privateDefinition.eventDeclarationRelease
        : null;
      if (
        declarationRelease !== null
        && !isSameAutomationEventDeclarationReleaseV1(eventDeclarationRelease, declarationRelease)
      ) return null;
      definitionsByAdmissionKey.set(key, {
        definition,
        payloadValidator: isDefinitionPreparedForAdmission(privateDefinition)
          ? privateDefinition.payloadValidator
          : null,
        ...(isDefinitionPreparedForAdmission(privateDefinition) ? { subjectDeclaration: privateDefinition.subjectDeclaration } : {}),
        eventDeclarationRelease: declarationRelease,
      });
      const sourceKey = observationSourceKey(definition);
      const sourceDefinitions = definitionsBySource.get(sourceKey);
      if (sourceDefinitions === undefined) definitionsBySource.set(sourceKey, [definition]);
      else sourceDefinitions.push(definition);
    }
    return {
      revision,
      storedDefinitionScope,
      supportsWorkflowSubjectIndex,
      supportsMissedIssueEvidence,
      eventDeclarationRelease,
      accountCurrentness,
      definitions: immutableDefinitions,
      definitionsByAdmissionKey,
      definitionsBySource,
    };
  }

  async function readSnapshot(
    callerSignal = createEmptySignal(),
    definition?: NonNullable<AutomationEventSourcesListInputV1['definition']>,
  ): Promise<
    | Exclude<AutomationEventAdoptedDefinitionSetRefreshResultV1, Readonly<{ kind: 'adopted'; revision: string }>>
    | Readonly<{ kind: 'snapshot'; snapshot: AdoptedSnapshot }>
  > {
    const signal = AbortSignal.any([params.occurrenceSignal, callerSignal]);
    if (!await isCallerCurrent(signal)) return { kind: 'discarded', reason: 'notCurrent' };
    // Consume the pending push at read admission. A push during the read stays
    // dirty for the next consumer instead of being erased by its completion.
    if (definition === undefined) {
      catalogInvalidated = false;
      catalogRefreshConflictCode = null;
    }
    // Exact reads share the canonical opener and validator, but neither consume
    // invalidations nor replace the occurrence's complete adopted catalog.
    // Resolve material only when changed rows need opening. One immutable
    // snapshot covers every page; nothing becomes observable before the final
    // fresh Account check admits the complete candidate.
    let attemptAccountEncryption: AdmittedAutomationAccountEncryptionV1 | null = null;

    let cursor: string | undefined;
    let expectedRevision: string | undefined;
    let expectedEventDeclarationRelease: AutomationEventDeclarationReleaseV1 | undefined;
    let expectedStoredDefinitionScope: string | undefined;
    let expectedWorkflowSubjectSupport: boolean | undefined;
    let expectedMissedIssueEvidenceSupport: boolean | undefined;
    let hasExpectedStoredDefinitionScope = false;
    let firstPage = true;
    const seenCursors = new Set<string>();
    const seenStableKeys = new Set<string>();
    const candidate: Array<
      AutomationEventAdoptedDefinitionV1 | AutomationEventAdoptedDefinitionForAdmissionV1
    > = [];

    let useAuthoritativeRead = false;
    while (true) {
      let result: AutomationEventStoredDefinitionsReadResultV1;
      let supportsWorkflowSubjectIndex: boolean;
      let supportsMissedIssueEvidence: boolean;
      try {
        const raw = await params.readStoredDefinitions({
          caller: params.caller,
          input: listInput({
            ...(definition === undefined ? {} : { definition }),
            ...(cursor === undefined && definition === undefined && adopted !== null && !useAuthoritativeRead
              ? { knownRevision: adopted.revision }
              : {}),
            ...(cursor === undefined ? {} : { cursor }),
          }),
          signal,
        });
        supportsWorkflowSubjectIndex = typeof raw === 'object' && raw !== null
          && automationEventWorkflowSubjectIndexSupport in raw;
        supportsMissedIssueEvidence = typeof raw === 'object' && raw !== null
          && automationEventMissedIssueEvidenceSupport in raw;
        const parsed = safeReadAutomationEventStoredDefinitionsV1(raw);
        if (!parsed.success) return { kind: 'discarded', reason: 'invalidPage' };
        result = parsed.data;
      } catch (error) {
        if (signal.aborted) return { kind: 'discarded', reason: 'notCurrent' };
        const conflictCode = readStoredDefinitionsConflictCode(error);
        if (conflictCode !== null) {
          if (definition === undefined && !catalogInvalidated) {
            if (catalogRefreshConflictCode === null) {
              logger.warnLocalFile('Automation Event stored definitions read conflict; parking until invalidation', {
                conflictCode,
              });
            }
            catalogRefreshConflictCode = conflictCode;
          }
          return { kind: 'discarded', reason: 'conflict', conflictCode };
        }
        return { kind: 'discarded', reason: 'unavailable' };
      }
      if (!await isCallerCurrent(signal)) {
        return { kind: 'discarded', reason: 'notCurrent' };
      }

      if (result.kind === 'cursorStale') {
        return isCanonicalUnsignedRevision(result.currentRevision)
          ? { kind: 'discarded', reason: 'cursorStale' }
          : { kind: 'discarded', reason: 'invalidPage' };
      }
      if (result.kind === 'unchanged') {
        if (!firstPage || definition !== undefined || adopted === null || result.revision !== adopted.revision
          || !isCanonicalUnsignedRevision(result.revision)) {
          return { kind: 'discarded', reason: 'invalidPage' };
        }
        if (supportsWorkflowSubjectIndex !== adopted.supportsWorkflowSubjectIndex
          || supportsMissedIssueEvidence !== adopted.supportsMissedIssueEvidence
          || !isSameAutomationEventDeclarationReleaseV1(result.eventDeclarationRelease, adopted.eventDeclarationRelease)) {
          if (useAuthoritativeRead) return { kind: 'discarded', reason: 'invalidPage' };
          // The Event catalog revision intentionally does not change for a
          // release-only declaration update. Re-adopt one complete snapshot so
          // E3 never keeps a compiled validator after its declaration release
          // advanced.
          useAuthoritativeRead = true;
          continue;
        }
        if (params.transport.kind === 'durablePush') {
          if (typeof result.scope !== 'string') {
            return { kind: 'discarded', reason: 'invalidPage' };
          }
          if (result.scope !== adopted.storedDefinitionScope) {
            if (useAuthoritativeRead) return { kind: 'discarded', reason: 'invalidPage' };
            // The catalog revision deliberately did not move. Rebuild from the
            // canonical reader so the endpoint-scoped adopted set changes as
            // one unit instead of treating the old set as current.
            useAuthoritativeRead = true;
            continue;
          }
        }
        if (!await isCurrent(signal, adopted.accountCurrentness)) {
          return { kind: 'discarded', reason: 'notCurrent' };
        }
        catalogRefreshFailed = false;
        catalogRefreshConflictCode = null;
        return { kind: 'unchanged', revision: result.revision };
      }
      if (!isCanonicalUnsignedRevision(result.revision)
        || (expectedRevision !== undefined && result.revision !== expectedRevision)
        || !isAutomationEventSourcesListPageProgressingV1(result)) {
        return { kind: 'discarded', reason: 'invalidPage' };
      }
      expectedRevision ??= result.revision;
      expectedWorkflowSubjectSupport ??= supportsWorkflowSubjectIndex;
      expectedMissedIssueEvidenceSupport ??= supportsMissedIssueEvidence;
      if (expectedWorkflowSubjectSupport !== supportsWorkflowSubjectIndex
        || expectedMissedIssueEvidenceSupport !== supportsMissedIssueEvidence) {
        return { kind: 'discarded', reason: 'invalidPage' };
      }
      if (
        expectedEventDeclarationRelease !== undefined
        && !isSameAutomationEventDeclarationReleaseV1(
          expectedEventDeclarationRelease,
          result.eventDeclarationRelease,
        )
      ) return { kind: 'discarded', reason: 'invalidPage' };
      expectedEventDeclarationRelease ??= result.eventDeclarationRelease;
      if (params.transport.kind === 'durablePush' && typeof result.scope !== 'string') {
        return { kind: 'discarded', reason: 'invalidPage' };
      }
      if (!hasExpectedStoredDefinitionScope) {
        expectedStoredDefinitionScope = result.scope;
        hasExpectedStoredDefinitionScope = true;
      } else if (result.scope !== expectedStoredDefinitionScope) {
        return { kind: 'discarded', reason: 'invalidPage' };
      }

      attemptAccountEncryption ??= await readCurrentAccountEncryption(signal);
      if (attemptAccountEncryption === null) return { kind: 'discarded', reason: 'notCurrent' };
      const attemptAccountCurrentness = attemptAccountEncryption.witness;

      for (const storedDefinition of result.definitions) {
        const stableKey = definitionStableKey(storedDefinition);
        if (seenStableKeys.has(stableKey)) {
          return { kind: 'discarded', reason: 'invalidPage' };
        }
        let projected:
          | AutomationEventAdoptedDefinitionV1
          | AutomationEventAdoptedDefinitionForAdmissionV1
          | null;
        try {
          projected = await params.projectStoredDefinition({
            storedDefinition,
            eventDeclarationRelease: result.eventDeclarationRelease,
            accountEncryption: attemptAccountEncryption,
            signal,
          });
        } catch {
          return { kind: 'discarded', reason: 'unavailable' };
        }
        if (signal.aborted || !params.isOccurrenceCurrent()) return { kind: 'discarded', reason: 'notCurrent' };
        if (projected === null) return { kind: 'discarded', reason: 'invalidPage' };
        const projectedDefinition = isDefinitionPreparedForAdmission(projected)
          ? projected.definition
          : projected;
        const { webhookRoutingSourceInstanceId, ...publicProjection } = projectedDefinition;
        const parsed = AutomationEventSourceDefinitionV1Schema.safeParse(publicProjection);
        if (
          !parsed.success
          || !projectionMatchesStoredDefinition(storedDefinition, parsed.data)
          || (
            parsed.data.observationTransport.kind === 'durablePush'
            && typeof webhookRoutingSourceInstanceId !== 'string'
          )
          || (
            // Only durable push owns the generic endpoint-routing source
            // instance; checkpointed-pull and session-socket definitions must
            // not carry one.
            parsed.data.observationTransport.kind !== 'durablePush'
            && webhookRoutingSourceInstanceId !== undefined
          )
        ) {
          return { kind: 'discarded', reason: 'invalidPage' };
        }
        seenStableKeys.add(stableKey);
        const definition = webhookRoutingSourceInstanceId === undefined
          ? parsed.data
          : { ...parsed.data, webhookRoutingSourceInstanceId };
        candidate.push(isDefinitionPreparedForAdmission(projected)
          ? {
            definition,
            payloadValidator: projected.payloadValidator,
            subjectDeclaration: projected.subjectDeclaration,
            eventDeclarationRelease: projected.eventDeclarationRelease,
          }
          : definition);
      }

      if (result.nextCursor === null) {
        // Closing boundary: admit the candidate only while the Account content
        // identity every definition was opened under is still current.
        if (!await isCurrent(signal, attemptAccountCurrentness)) {
          return { kind: 'discarded', reason: 'notCurrent' };
        }
        const snapshot = buildSnapshot(
          expectedRevision,
          expectedStoredDefinitionScope,
          expectedWorkflowSubjectSupport,
          expectedMissedIssueEvidenceSupport,
          expectedEventDeclarationRelease!,
          attemptAccountCurrentness,
          candidate,
        );
        if (snapshot === null) return { kind: 'discarded', reason: 'invalidPage' };
        if (definition === undefined) {
          if (adopted !== null && compareCanonicalUnsignedRevisions(expectedRevision, adopted.revision) < 0) {
            return { kind: 'discarded', reason: 'cursorStale' };
          }
          adopted = snapshot;
          catalogRefreshFailed = false;
          catalogRefreshConflictCode = null;
          params.onAdopted?.();
        }
        return { kind: 'snapshot', snapshot };
      }
      if (seenCursors.has(result.nextCursor)) {
        return { kind: 'discarded', reason: 'invalidPage' };
      }
      if (!await isCallerCurrent(signal)) return { kind: 'discarded', reason: 'notCurrent' };
      seenCursors.add(result.nextCursor);
      cursor = result.nextCursor;
      firstPage = false;
    }
  }

  async function validateDurableWebhookInvocation(paramsForValidation: Readonly<{
    snapshot: AdoptedSnapshot;
    reference: PluginWebhookInvocationReferenceV1;
    signal: AbortSignal;
  }>): Promise<'current' | 'refresh' | 'unavailable'> {
    let result: AutomationEventStoredDefinitionsReadResultV1;
    try {
      const parsed = safeReadAutomationEventStoredDefinitionsV1(
        await params.readStoredDefinitions({
          caller: params.caller,
          input: listInput({ knownRevision: paramsForValidation.snapshot.revision }),
          webhookInvocationReference: paramsForValidation.reference,
          signal: paramsForValidation.signal,
        }),
      );
      if (!parsed.success) return 'unavailable';
      result = parsed.data;
    } catch {
      return 'unavailable';
    }
    if (!await isCurrent(paramsForValidation.signal)) return 'unavailable';
    // A host-injected delivery reference asks the server to validate one exact
    // endpoint. Its scope is intentionally endpoint-local, whereas the adopted
    // snapshot scope covers every endpoint currently targeted to this caller.
    // The server's reference validation owns exact endpoint currentness.
    return result.kind === 'unchanged'
      && result.revision === paramsForValidation.snapshot.revision
      && typeof result.scope === 'string'
      && isSameAutomationEventDeclarationReleaseV1(
        result.eventDeclarationRelease,
        paramsForValidation.snapshot.eventDeclarationRelease,
      )
      ? 'current'
      : 'refresh';
  }

  async function classifyCheckpointRetirements(paramsForClassification: Readonly<{
    snapshot: AdoptedSnapshot;
    candidates: readonly AutomationEventCheckpointRetirementCandidateV1[];
    signal: AbortSignal;
  }>): Promise<
    | Readonly<{ kind: 'unchanged'; checkpointRetirements: readonly AutomationEventCheckpointRetirementCandidateV1[] }>
    | Readonly<{ kind: 'cursorStale'; currentRevision: string }>
    | Readonly<{ kind: 'unavailable' }>
  > {
    let result: AutomationEventStoredDefinitionsReadResultV1;
    try {
      const parsed = safeReadAutomationEventStoredDefinitionsV1(
        await params.readStoredDefinitions({
          caller: params.caller,
          input: listInput({
            knownRevision: paramsForClassification.snapshot.revision,
            checkpointRetirementCandidates: paramsForClassification.candidates,
          }),
          signal: paramsForClassification.signal,
        }),
      );
      if (!parsed.success) return { kind: 'unavailable' };
      result = parsed.data;
    } catch {
      return { kind: 'unavailable' };
    }
    if (!await isCurrent(paramsForClassification.signal)) return { kind: 'unavailable' };
    if (result.kind === 'cursorStale') return result;
    if (
      result.kind !== 'unchanged'
      || result.revision !== paramsForClassification.snapshot.revision
      || !isSameAutomationEventDeclarationReleaseV1(
        result.eventDeclarationRelease,
        paramsForClassification.snapshot.eventDeclarationRelease,
      )
      || result.scope !== paramsForClassification.snapshot.storedDefinitionScope
      || result.checkpointRetirements === undefined
    ) return { kind: 'unavailable' };
    const requested = new Set(paramsForClassification.candidates.map(checkpointRetirementCandidateKey));
    if (result.checkpointRetirements.some((candidate) => !requested.has(checkpointRetirementCandidateKey(candidate)))) {
      return { kind: 'unavailable' };
    }
    return {
      kind: 'unchanged',
      checkpointRetirements: result.checkpointRetirements,
    };
  }

  async function refresh(signal = createEmptySignal()): Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1> {
    const result = await readSnapshot(signal);
    catalogRefreshFailed = result.kind === 'discarded' && result.reason !== 'notCurrent';
    return result.kind === 'snapshot' ? { kind: 'adopted', revision: result.snapshot.revision } : result;
  }

  function acquireAdoptedSnapshotRefresh(intent?: AutomationEventSourcesListInputV1['catalogRefresh']): AdoptedSnapshotRefresh {
    if (adoptedSnapshotRefresh !== null && !adoptedSnapshotRefresh.controller.signal.aborted) {
      if (intent === undefined) adoptedSnapshotRefresh.expedite();
      adoptedSnapshotRefresh.waiters += 1;
      return adoptedSnapshotRefresh;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([params.occurrenceSignal, controller.signal]);
    let retryAt = intent?.kind === 'retry' && !catalogInvalidated ? intent.retryAt : undefined;
    let releaseWait: (() => void) | undefined;
    const execute = async () => {
      while (retryAt !== undefined && retryAt > Date.now() && !signal.aborted) {
        const delay = Math.min(retryAt - Date.now(), 2_147_483_647);
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            releaseWait = undefined;
            resolve();
          };
          const timer = setTimeout(done, delay);
          releaseWait = done;
          signal.addEventListener('abort', done, { once: true });
          if (signal.aborted) done();
        });
      }
      if (intent?.kind === 'retry') consumedCatalogRetryAt = intent.retryAt;
      return refresh(signal);
    };
    const inFlight: AdoptedSnapshotRefresh = {
      controller,
      promise: execute(),
      waiters: 1,
      expedite() { retryAt = undefined; releaseWait?.(); },
    };
    adoptedSnapshotRefresh = inFlight;
    void inFlight.promise.then(
      () => {
        if (adoptedSnapshotRefresh === inFlight) {
          adoptedSnapshotRefresh = null;
        }
      },
      () => {
        if (adoptedSnapshotRefresh === inFlight) {
          adoptedSnapshotRefresh = null;
        }
      },
    );
    return inFlight;
  }

  async function joinAdoptedSnapshotRefresh(
    signal: AbortSignal,
    intent?: AutomationEventSourcesListInputV1['catalogRefresh'],
  ): Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1> {
    if (signal.aborted) return { kind: 'discarded', reason: 'notCurrent' };
    if (catalogRefreshConflictCode !== null && !catalogInvalidated && adoptedSnapshotRefresh === null) {
      return { kind: 'discarded', reason: 'conflict', conflictCode: catalogRefreshConflictCode };
    }
    if (intent !== undefined && adoptedSnapshotRefresh === null) {
      if (!catalogInvalidated && !catalogRefreshFailed && adopted !== null) return { kind: 'unchanged', revision: adopted.revision };
      if (intent.kind === 'refresh' && catalogRefreshFailed && !catalogInvalidated) return { kind: 'discarded', reason: 'unavailable' };
      // Observer waits may settle in separate timer turns. A completed failed
      // retry still belongs to every subscriber of that deadline.
      if (intent.kind === 'retry' && catalogRefreshFailed && !catalogInvalidated
        && consumedCatalogRetryAt !== undefined && intent.retryAt <= consumedCatalogRetryAt) return { kind: 'discarded', reason: 'unavailable' };
    }
    const inFlight = acquireAdoptedSnapshotRefresh(intent);
    try {
      return await new Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1>((resolve) => {
        let settled = false;
        function settle(result: AutomationEventAdoptedDefinitionSetRefreshResultV1): void {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          resolve(result);
        }
        function onAbort(): void {
          settle({ kind: 'discarded', reason: 'notCurrent' });
        }
        signal.addEventListener('abort', onAbort, { once: true });
        void inFlight.promise.then(
          (result) => settle(result),
          () => settle({ kind: 'discarded', reason: 'unavailable' }),
        );
        if (signal.aborted) onAbort();
      });
    } finally {
      inFlight.waiters -= 1;
      if (inFlight.waiters === 0 && adoptedSnapshotRefresh === inFlight) {
        inFlight.controller.abort();
      }
    }
  }

  function readReconciledCatalog(): AdoptedSnapshot | null {
    return catalogInvalidated || catalogRefreshFailed || adoptedSnapshotRefresh !== null ? null : adopted;
  }

  async function reconcileCatalog(signal = createEmptySignal()): Promise<AutomationEventAdoptedDefinitionSetRefreshResultV1> {
    // Host reconciliation follows the definition invalidation feed. An
    // explicit refresh or delivery/retirement proof still reads the server.
    if (!isOccurrenceCurrent(signal)) return { kind: 'discarded', reason: 'notCurrent' };
    const current = readReconciledCatalog();
    if (current !== null) return { kind: 'unchanged', revision: current.revision };
    const result = await joinAdoptedSnapshotRefresh(signal);
    if (result.kind === 'discarded' || !catalogInvalidated) return result;
    // An invalidation delivered during the shared read still owns its scan.
    return joinAdoptedSnapshotRefresh(signal);
  }

  /**
   * The occurrence-local owner exists before its first catalog read can
   * succeed, and a transient first read must not strand the plugin for the
   * whole occurrence. When no snapshot is retained yet, join the one in-flight
   * refresh — or perform it — exactly as a revision-confirming read already
   * does. This adds no retry registry: the single-flight refresh below is the
   * only refresh path, for both transports.
   */
  async function requireAdoptedSnapshot(signal: AbortSignal): Promise<AdoptedSnapshot | null> {
    if (adopted !== null) return adopted;
    const refreshed = await joinAdoptedSnapshotRefresh(signal);
    if (refreshed.kind === 'discarded' || !await isCallerCurrent(signal)) return null;
    return adopted;
  }

  async function readExactWatcherProjection(
    selector: NonNullable<AutomationEventSourcesListInputV1['definition']>,
    signal: AbortSignal,
    knownRevision?: string,
  ): Promise<AutomationEventAdoptedDefinitionPublicProjectionResultV1> {
    if (params.transport.kind === 'durablePush') return { kind: 'unavailable' };
    // A conditional Home read can answer unchanged before selecting the row.
    // Read the exact definition, then confirm a caller revision only if it exists.
    const refreshed = await readSnapshot(signal, selector);
    if (refreshed.kind === 'discarded') {
      return refreshed.reason === 'conflict'
        ? { kind: 'unavailable', retryable: false, conflictCode: refreshed.conflictCode }
        : { kind: 'unavailable' };
    }
    if (refreshed.kind !== 'snapshot') return { kind: 'unavailable' };
    const snapshot = refreshed.snapshot;

    const { definition } = snapshot.definitionsByAdmissionKey.get(admissionKey(selector)) ?? {};
    const transport = definition?.observationTransport;
    const selected = definition !== undefined && transport?.kind === params.transport.kind
      && sameMaterialization(transport.watcherMaterializationRef, params.caller) ? definition : undefined;
    if (!await isCurrent(signal, snapshot.accountCurrentness)) return { kind: 'unavailable' };
    if (selected !== undefined && knownRevision === snapshot.revision) {
      return { kind: 'unchanged', revision: snapshot.revision };
    }
    return {
      kind: 'page',
      revision: snapshot.revision,
      definitions: selected === undefined ? [] : [projectPublicDefinition(selected)],
      nextCursor: null,
    };
  }

  const definitionSet: AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1 = {
    invalidate(options) {
      if (
        options?.preserveCallerConflict === true
        && catalogRefreshConflictCode !== null
        && isCallerScopedStoredDefinitionsConflictCode(catalogRefreshConflictCode)
      ) {
        return;
      }
      catalogInvalidated = true;
      catalogRefreshFailed = false;
      catalogRefreshConflictCode = null;
      consumedCatalogRetryAt = undefined;
      adoptedSnapshotRefresh?.expedite();
    },
    refresh,
    reconcileCatalog,
    readCheckpointedSourceAutomation(source, signal) {
      const current = readReconciledCatalog();
      if (params.transport.kind !== 'checkpointedPull' || current === null || !isOccurrenceCurrent(signal)
          || !params.isObservedAccountContentCurrent?.(current.accountCurrentness)) return undefined;
      return selectSourceDefinitions(current, source).length > 0;
    },
    readPublicProjection(request) {
      const snapshot = adopted;
      if (
        snapshot === null
        || params.occurrenceSignal.aborted
        || !params.isOccurrenceCurrent()
      ) return { kind: 'initializing' };
      return {
        kind: 'available',
        revision: snapshot.revision,
        definitions: (request === undefined ? snapshot.definitions : request.definitions.flatMap((selector) => {
          const selected = snapshot.definitionsByAdmissionKey.get(admissionKey(selector));
          return selected === undefined ? [] : [selected.definition];
        })).map((definition) => projectPublicDefinition(definition)),
      };
    },
    async readCurrentCheckpointedPullSource(request) {
      const reset = PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse(request.reset);
      if (!reset.success || params.transport.kind !== 'checkpointedPull') return null;
      const signal = AbortSignal.any([params.occurrenceSignal, request.signal ?? createEmptySignal()]);
      const projection = await readExactWatcherProjection(reset.data, signal);
      return projection.kind === 'page' ? projection.definitions[0] ?? null : null;
    },
    async listPublicProjection(request) {
      const signal = AbortSignal.any([params.occurrenceSignal, request.signal ?? createEmptySignal()]);
      if (!await isCallerCurrent(signal)) return { kind: 'unavailable' };
      if (
        !request.accountId.trim()
        || !sameTransport(request.input.transport, params.transport)
      ) return { kind: 'unavailable' };
      if (request.input.definition !== undefined) {
        return readExactWatcherProjection(request.input.definition, signal, request.input.knownRevision);
      }
      let snapshot: AdoptedSnapshot | null;
      let sourceSetReadopted = false;
      const exactPullSource = params.transport.kind === 'checkpointedPull'
        && request.input.cursor === undefined
        && request.input.source !== undefined;
      if (exactPullSource && request.input.catalogRefresh === undefined
          && request.input.knownRevision === undefined
          && readReconciledCatalog() === null) {
        // A one-shot observation has no prior catalog revision to confirm.
        // Join the host's refresh before deciding whether the source is armed.
        const refreshed = await reconcileCatalog(signal);
        if (refreshed.kind === 'discarded') {
          if (refreshed.reason === 'conflict') {
            return { kind: 'unavailable', retryable: false, conflictCode: refreshed.conflictCode };
          }
          if (!signal.aborted) logger.warnLocalFile('Automation Event source catalog unavailable', { reason: refreshed.reason });
          return { kind: 'unavailable' };
        }
        snapshot = adopted;
      } else if (
        request.input.catalogRefresh !== undefined
        || (params.transport.kind === 'checkpointedPull'
          && request.input.cursor === undefined
          && request.input.knownRevision !== undefined)
        || (params.transport.kind === 'durablePush' && request.webhookInvocationReference === undefined)
      ) {
        // Pull revision confirmation and every background durable disclosure
        // use the same adopted owner. Endpoint target moves can change durable
        // membership without a catalog revision, including between cursor pages.
        const refreshed = await joinAdoptedSnapshotRefresh(signal, request.input.catalogRefresh);
        if (refreshed.kind === 'discarded' || !await isCallerCurrent(signal)) {
          return refreshed.kind === 'discarded' && refreshed.reason === 'conflict'
            ? { kind: 'unavailable', retryable: false, conflictCode: refreshed.conflictCode }
            : { kind: 'unavailable' };
        }
        snapshot = adopted;
        sourceSetReadopted = refreshed.kind === 'adopted';
      } else {
        snapshot = await requireAdoptedSnapshot(signal);
      }
      if (snapshot === null) {
        return catalogRefreshConflictCode !== null && !catalogInvalidated
          ? { kind: 'unavailable', retryable: false, conflictCode: catalogRefreshConflictCode }
          : { kind: 'unavailable' };
      }

      if (params.transport.kind === 'durablePush' && request.webhookInvocationReference !== undefined) {
        const reference = request.webhookInvocationReference;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const currentness = await validateDurableWebhookInvocation({
            snapshot,
            reference,
            signal,
          });
          if (currentness === 'current') break;
          if (currentness !== 'refresh' || attempt === 1) return { kind: 'unavailable' };
          // Keep one complete occurrence-local adopted set. A ref-scoped
          // private confirmation only proves the exact delivery current; a
          // moved catalog revision is rebuilt from the canonical all-target
          // reader before this delivery may receive a public projection.
          const refreshed = await refresh(signal);
          if (refreshed.kind === 'discarded') {
            return refreshed.reason === 'conflict'
              ? { kind: 'unavailable', retryable: false, conflictCode: refreshed.conflictCode }
              : { kind: 'unavailable' };
          }
          snapshot = adopted;
          if (snapshot === null) return { kind: 'unavailable' };
        }
      }
      if (snapshot === null) return { kind: 'unavailable' };
      const accountCurrentness = snapshot.accountCurrentness;
      const disclose = async (
        projection: AutomationEventSourcesListResultV1,
      ): Promise<AutomationEventAdoptedDefinitionPublicProjectionResultV1> => (
        await isCurrent(signal, accountCurrentness) ? projection : { kind: 'unavailable' }
      );

      const sourceDefinitions = request.input.source === undefined ? snapshot.definitions
        : selectSourceDefinitions(snapshot, request.input.source);
      const projectionDefinitions = params.transport.kind === 'durablePush' && request.webhookInvocationReference !== undefined
        ? sourceDefinitions.filter((definition) => matchesDurableWebhookInvocation({
          definition,
          reference: request.webhookInvocationReference!,
          caller: params.caller,
        }))
        : sourceDefinitions;

      if (
        request.input.checkpointRetirementCandidates !== undefined
        && request.input.cursor === undefined
        && request.input.knownRevision !== snapshot.revision
      ) {
        return AutomationEventSourcesListResultV1Schema.parse({
          kind: 'cursorStale',
          currentRevision: snapshot.revision,
        });
      }
      if (request.input.cursor === undefined && request.input.knownRevision === snapshot.revision && !sourceSetReadopted) {
        if (request.input.checkpointRetirementCandidates !== undefined) {
          const classification = await classifyCheckpointRetirements({
            snapshot,
            candidates: request.input.checkpointRetirementCandidates,
            signal,
          });
          if (classification.kind === 'cursorStale') {
            return AutomationEventSourcesListResultV1Schema.parse(classification);
          }
          if (classification.kind === 'unavailable') return { kind: 'unavailable' };
          return await disclose(AutomationEventSourcesListResultV1Schema.parse({
            kind: 'unchanged',
            revision: snapshot.revision,
            checkpointRetirements: classification.checkpointRetirements,
          }));
        }
        return await disclose(AutomationEventSourcesListResultV1Schema.parse({
          kind: 'unchanged',
          revision: snapshot.revision,
        }));
      }

      const scope = createPublicProjectionScopeFingerprint({
        accountId: request.accountId,
        caller: params.caller,
        transport: params.transport,
        ...(request.input.source === undefined ? {} : { source: request.input.source }),
        ...(snapshot.storedDefinitionScope === undefined
          ? {}
          : { storedDefinitionScope: snapshot.storedDefinitionScope }),
        ...(params.transport.kind === 'durablePush' && request.webhookInvocationReference !== undefined
          ? {
            webhookInvocationScope: {
              webhookEndpointId: request.webhookInvocationReference!.endpoint.webhookEndpointId,
              endpointRevision: request.webhookInvocationReference!.endpoint.revision,
              sourceInstanceId: request.webhookInvocationReference!.endpoint.sourceInstanceId,
            },
          }
          : {}),
      });
      let startIndex = 0;
      if (request.input.cursor !== undefined) {
        const cursor = decodePublicProjectionCursor(request.input.cursor);
        if (
          cursor === null
          || cursor.scope !== scope
          || cursor.revision !== snapshot.revision
        ) {
          return AutomationEventSourcesListResultV1Schema.parse({
            kind: 'cursorStale',
            currentRevision: snapshot.revision,
          });
        }
        const lastIndex = projectionDefinitions.findIndex((definition) => (
          publicProjectionDefinitionKeyDigest(definition) === cursor.lastDefinitionKeyDigest
        ));
        if (lastIndex < 0) {
          return AutomationEventSourcesListResultV1Schema.parse({
            kind: 'cursorStale',
            currentRevision: snapshot.revision,
          });
        }
        startIndex = lastIndex + 1;
      }

      const selectedDefinitions = projectionDefinitions
        .slice(startIndex, startIndex + request.input.pageSize);
      const definitions = selectedDefinitions.map((definition) => projectPublicDefinition(definition));
      const lastDefinition = selectedDefinitions.at(-1);
      const nextCursor = startIndex + selectedDefinitions.length < projectionDefinitions.length && lastDefinition
        ? encodePublicProjectionCursor({
          v: 1,
          scope,
          revision: snapshot.revision,
          lastDefinitionKeyDigest: publicProjectionDefinitionKeyDigest(lastDefinition),
        })
        : null;
      return await disclose(AutomationEventSourcesListResultV1Schema.parse({
        kind: 'page',
        revision: snapshot.revision,
        definitions,
        nextCursor,
      }));
    },
    async prepareAdmission(request) {
      const signal = AbortSignal.any([params.occurrenceSignal, request.signal ?? createEmptySignal()]);
      const input = AutomationEventAdmitInputV1Schema.safeParse(request.input);
      if (!input.success || !await isCallerCurrent(signal)) return null;
      const admissionInput = input.data;
      const snapshot = await requireAdoptedSnapshot(signal);
      if (snapshot === null) return null;

      const selectorKeys = new Set(admissionInput.definitions.map(admissionKey));
      if (selectorKeys.size !== admissionInput.definitions.length) return null;
      const selectedDefinitions = admissionInput.definitions.map((selector) => {
        const selected = snapshot.definitionsByAdmissionKey.get(admissionKey(selector));
        return selected === undefined
          || !isExactAdoptedDefinitionForPreparation({
            definition: selected.definition,
            selector,
            eventRef: admissionInput.eventRef,
            caller: params.caller,
            transport: params.transport,
          })
          || selected.payloadValidator === null
          ? null
          : selected;
      });
      if (selectedDefinitions.some((definition) => definition === null)) return null;
      const selected = selectedDefinitions as AutomationEventAdoptedDefinitionSnapshotRecordV1[];
      const eventDeclarationRelease = snapshot.eventDeclarationRelease;
      if (selected.some((definition) => (
        definition.eventDeclarationRelease === null
        || !isSameAutomationEventDeclarationReleaseV1(
          eventDeclarationRelease,
          definition.eventDeclarationRelease,
        )
      ))) return null;

      const webhookInvocationReference = params.transport.kind === 'durablePush'
        ? readExactDurablePushInvocationReference({ selectedDefinitions: selected, caller: params.caller })
        : null;
      if (params.transport.kind === 'durablePush' && webhookInvocationReference === null) return null;

      // Confirm the mode and key under which this snapshot opened its definitions.
      const resolveAdmissionAccountEncryption = params.resolveAdmissionAccountEncryption;
      const accountEncryption = await readCurrentAccountEncryption(
        signal,
        snapshot.accountCurrentness,
        resolveAdmissionAccountEncryption
          && ((admissionSignal) => resolveAdmissionAccountEncryption(snapshot.accountCurrentness.mode, admissionSignal)),
      );
      if (accountEncryption === null) return null;

      if (accountEncryption.witness.mode === 'plain') {
        const accountCurrentness = accountEncryption.witness;
        const hostEvidenceBase = {
          v: 1 as const,
          t: 'plain' as const,
          ...(webhookInvocationReference === null ? {} : { webhookInvocationReference }),
        };
        async function* preparePlainRequests(): AutomationEventAdmitPreparedRequestSequenceV1 {
          let definitionIndex = 0;
          while (definitionIndex < admissionInput.definitions.length) {
            signal.throwIfAborted();
            if (!await isCallerCurrent(signal)) return;

            const hostEvidence = { ...hostEvidenceBase, accountCurrentness };
            let cursor = definitionIndex;
            const run = await collectBoundedRequestItems({
              bodyWithoutItems: {
                v: 1,
                caller: request.caller,
                input: { ...admissionInput, definitions: [] },
                hostEvidence,
              },
              readNextItem: () => (cursor < admissionInput.definitions.length
                ? admissionInput.definitions[cursor++]!
                : null),
            });
            // A single definition that cannot form a complete private request
            // leaves the remaining suffix unsafe; E2 owns its public result.
            if (run.items.length === 0) return;
            const candidate = AutomationEventAdmitHttpRequestV1Schema.safeParse({
              v: 1,
              caller: request.caller,
              input: {
                ...admissionInput,
                definitions: admissionInput.definitions.slice(
                  definitionIndex,
                  definitionIndex + run.items.length,
                ),
              },
              hostEvidence,
            });
            if (!candidate.success) return;
            signal.throwIfAborted();
            if (!await isCurrent(signal, accountCurrentness)) return;
            yield candidate.data;
            definitionIndex += run.items.length;
          }
        }
        return preparePlainRequests();
      }
      if (!isAvailableE2eeAutomationAccountEncryptionV1(accountEncryption)) return null;
      const accountMaterial = accountEncryption.material.material;
      const { writePolicy } = accountEncryption;
      const subjectDeclaration = selected[0]?.subjectDeclaration;
      const projectedSubjects = projectPluginAutomationSubjectsV1({
        serverId: subjectDeclaration?.subjectServerId ?? '', pluginId: admissionInput.eventRef.pluginId,
        value: admissionInput.payload, projections: subjectDeclaration?.subjectProjections ?? [],
        subjectKinds: (subjectDeclaration?.subjectKinds ?? []).map(definition => ({ pluginId: admissionInput.eventRef.pluginId, definition })),
      });
      const subjectContexts = [
        ...(admissionInput.subjectContexts ?? []).filter(context => context.subject.kind !== 'plugin'),
        ...(projectedSubjects.ok ? projectedSubjects.subjects : []),
      ];

      const serverId = subjectDeclaration?.subjectServerId;
      const workflowSubject = snapshot.supportsWorkflowSubjectIndex && serverId && projectedSubjects.ok ? projectAdmittedEventWorkflowSubjectV1({
        serverId, pluginId: admissionInput.eventRef.pluginId, payload: admissionInput.payload,
        subjects: projectedSubjects.subjects,
      }) : undefined;
      try {
        const accountCurrentness = accountEncryption.witness;
        const encryptedHostEvidenceBase = {
          v: 1,
          t: 'encrypted',
          adoptedRevision: snapshot.revision,
          eventRef: admissionInput.eventRef,
          eventDeclarationRelease,
          ...(webhookInvocationReference === null ? {} : { webhookInvocationReference }),
        } as const;
        const payloadValidationCache = new Map<PluginJsonSchemaValidator, boolean>();
        const isPayloadValid = (validator: PluginJsonSchemaValidator): boolean => {
          const cached = payloadValidationCache.get(validator);
          if (cached !== undefined) return cached;
          const valid = isValidPluginJsonSchemaValue(validator, admissionInput.payload);
          payloadValidationCache.set(validator, valid);
          return valid;
        };
        const buildEncryptedDefinition = async (
          selectedDefinition: AutomationEventAdoptedDefinitionSnapshotRecordV1,
        ): Promise<AutomationEventAdmitEncryptedDefinitionEvidenceV1> => {
          const definition = selectedDefinition.definition;
          const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: admissionInput.eventRef,
            sourceSelectorId: definition.sourceSelectorId,
            occurrenceId: admissionInput.occurrenceId,
            occurredAt: admissionInput.occurredAt,
            payload: admissionInput.payload,
          });
          const occurrenceKey = deriveAutomationOccurrenceKeyV1({
            triggerId: definition.triggerId,
            evidence,
          });
          const baseWithoutEnvelope = {
            automationId: definition.automationId,
            triggerId: definition.triggerId,
            triggerRevision: definition.triggerRevision,
            sourceSelectorId: definition.sourceSelectorId,
            sourceContractVersion: definition.sourceContractVersion,
            observationTransport: definition.observationTransport.kind,
            occurrenceKey,
            occurredAt: admissionInput.occurredAt,
            ...deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1({
              encryption: accountEncryption,
              accountId: request.accountId,
              automationId: definition.automationId,
              triggerId: definition.triggerId,
              occurrenceKey,
              evidence,
            }),
          };

          const sealSkipped = (
            reason: Extract<AutomationEventAdmitEncryptedDefinitionEvidenceV1['outcome'], { kind: 'skipped' }>['reason'],
            filterRuleIndex?: number,
          ): AutomationEventAdmitEncryptedDefinitionEvidenceV1 => ({
            ...baseWithoutEnvelope,
            triggerEvidenceEnvelope: sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
              material: accountMaterial,
              writePolicy,
              evidence,
              randomBytes: request.randomBytes,
            }),
            outcome: { kind: 'skipped', reason, ...(filterRuleIndex === undefined ? {} : { filterRuleIndex }) },
          });

          const observationStartsAt = definition.observationTransport.kind === 'durablePush'
            ? definition.observationTransport.observationStartsAt
            : null;
          if (
            observationStartsAt !== null
            && admissionInput.observationReceivedAt <= observationStartsAt
          ) {
            return sealSkipped('beforeObservationStart');
          }
          if (!isAutomationEventObservationFreshV1({
            occurredAt: admissionInput.occurredAt,
            observationReceivedAt: admissionInput.observationReceivedAt,
            maximumObservationAgeMs: definition.maximumObservationAgeMs,
          })) {
            return sealSkipped('outsideFreshness');
          }
          if (!isPayloadValid(selectedDefinition.payloadValidator!) || !projectedSubjects.ok) {
            return sealSkipped('occurrenceRejected');
          }
          if (!automationSubjectMatchesV1(definition.subject, subjectContexts)) {
            return sealSkipped('subjectMismatch');
          }
          const filterResult = evaluateAutomationEventFilterResultV1(definition.filter, admissionInput.payload, definition.filterPolicy);
          if (!filterResult.matched) {
            return sealSkipped('filtered', filterResult.filterRuleIndex);
          }

          const sealInput = {
            material: accountMaterial,
            writePolicy,
            randomBytes: request.randomBytes,
            evidence: {
              ...evidence,
              ...(subjectContexts.length ? { subjectContexts } : {}),
              sourceInstanceId: definition.sourceInstanceId,
              sourceContractVersion: definition.sourceContractVersion,
              observationReceivedAt: admissionInput.observationReceivedAt,
              filter: {
                version: definition.filter?.v ?? null,
                result: 'matched',
              },
            },
          } as const;
          const triggerEvidence = await params.writeInstallationEvidence?.({
            ...sealInput, accountId: request.accountId, automationId: definition.automationId, signal,
            occurrence: { triggerId: definition.triggerId, triggerRevision: definition.triggerRevision, occurrenceKey },
          }) ?? sealAutomationRunTriggerEvidenceEnvelopeV1(sealInput);
          const missedIssueEvidence = snapshot.supportsMissedIssueEvidence && definition.observationTransport.kind === 'durablePush'
            ? readAdmittedAutomationMissedIssueEvidenceV1({
                pluginId: admissionInput.eventRef.pluginId,
                payload: admissionInput.payload,
                sourceInstanceId: definition.sourceInstanceId,
              })
            : undefined;
          return {
            ...baseWithoutEnvelope,
            triggerEvidenceEnvelope: triggerEvidence,
            ...(workflowSubject === undefined ? {} : { workflowSubject }),
            ...(definition.overlapPolicy === undefined ? {} : { overlapPolicy: definition.overlapPolicy }),
            outcome: missedIssueEvidence === undefined ? { kind: 'matched' } : {
              kind: 'matched',
              missedIssueEvidenceEnvelope: sealAutomationMissedIssueEvidenceEnvelopeV1({
                material: accountMaterial, writePolicy, evidence: missedIssueEvidence, randomBytes: request.randomBytes,
              }),
            },
          };
        };
        async function* prepareEncryptedRequests(): AutomationEventAdmitPreparedRequestSequenceV1 {
          let definitionIndex = 0;
          let carriedEvidence: AutomationEventAdmitEncryptedDefinitionEvidenceV1 | null = null;
          while (definitionIndex < selected.length || carriedEvidence !== null) {
            signal.throwIfAborted();
            if (!await isCallerCurrent(signal)) return;

            const run = await collectBoundedRequestItems({
              bodyWithoutItems: {
                v: 1,
                caller: request.caller,
                hostEvidence: {
                  ...encryptedHostEvidenceBase,
                  accountCurrentness,
                  definitions: [],
                },
              },
              // Evidence rejected by the budget stays sealed and is carried
              // into the next request rather than being derived twice.
              readNextItem: (): AutomationEventAdmitEncryptedDefinitionEvidenceV1 | null | Promise<AutomationEventAdmitEncryptedDefinitionEvidenceV1> => {
                if (carriedEvidence !== null) {
                  const carried = carriedEvidence;
                  carriedEvidence = null;
                  return carried;
                }
                if (definitionIndex >= selected.length) return null;
                return buildEncryptedDefinition(selected[definitionIndex++]!);
              },
            });
            carriedEvidence = run.carried;
            // A single sealed definition that cannot form a complete private
            // request leaves the remaining suffix unsafe; E2 owns its result.
            if (run.items.length === 0) return;
            const parsed = AutomationEventAdmitHttpRequestV1Schema.safeParse({
              v: 1,
              caller: request.caller,
              hostEvidence: {
                ...encryptedHostEvidenceBase,
                accountCurrentness,
                definitions: run.items,
              },
            });
            if (!parsed.success) return;
            signal.throwIfAborted();
            if (!await isCurrent(signal, accountCurrentness)) return;
            yield parsed.data;
          }
        }
        return prepareEncryptedRequests();
      } catch {
        return null;
      }
    },
  };
  return Object.freeze(definitionSet);
}
