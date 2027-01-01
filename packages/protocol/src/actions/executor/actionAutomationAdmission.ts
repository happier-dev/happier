import { z } from '../../zodRuntimePolicy.js';
import { answerReader } from '../../json/storedReadSchema.js';
import { automationSubjectKeyV1, automationSubjectSharedKeyV1,
  type AutomationSubjectV1, type AutomationSubjectContextV1 } from '../../automations/automationSubjectV1.js';
import type { ActionApprovalPolicyScopeV1 } from '../actionApprovalPolicy.js';
import type { ActionExecuteFailure, ActionExecutorContext } from './types.js';
import type { ActionSettlementV1 } from './actionSettlement.js';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitRequestV1Schema,
  AutomationActionAdmitResultV1Schema, type AutomationActionAdmitResultV1,
  type AutomationActionAdmitRequestV1, type RestrictedSpawnBeforeActionSelectionV1 } from '../../automations/automationActionOccurrenceV1.js';
import type { AutomationActionOccurrenceEvidenceV1 } from '../../automations/automationActionOccurrenceV1.js';
import { ActionAutomationTriggerReferenceV1Schema, ActionAutomationConsentReferenceV1Schema,
  ActionAutomationIndexV1Schema, ActionAutomationIndexChangeV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1,
  type ActionAutomationIndexSelectionV1, type OpenedActionTriggerV1 } from '../../automations/automationActionTriggerV1.js';
import type { ChangeEntry } from '../../changes/index.js';
import { artifactKindsMayIncludeKindV1, isAutomationDefinitionChangeV1, readArtifactKindsChangeHintV1 } from '../../changes/index.js';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import type { ActionAutomationRunV1, ActionAutomationConsentReviewV1 } from '../../approvals/approvalAutomaticChecks.js';
import type { WorkflowFinalResultV1, WorkflowRunStateV1 } from '../../workflows/workflowProgressV1.js';
import { readActionAutomationExecutionMachineV1 } from './actionSettlement.js';
import { ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1, type ActionAutomationNoticeV1 } from '../actionExecutionResult.js';
import { readActionErrorCodeV1 } from '../actionErrorClassV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { isSharedRequesterActionV1, readActionWorkflowOriginRunIdV1 } from '../actionRequestAttributionV1.js';
import type { FeaturesResponse } from '../../features/payload/featuresResponseSchema.js';
import { readServerEnabledBit } from '../../features/serverEnabledBit.js';

import { matchesOpenedActionAutomationTriggerV1 } from './actionAutomationPrivateMatching.js';

const indexReader = answerReader(ActionAutomationIndexV1Schema);
const indexChangeReader = answerReader(ActionAutomationIndexChangeV1Schema);
const admitResultReader = answerReader(AutomationActionAdmitResultV1Schema);

export { ActionAutomationTriggerReferenceV1Schema } from '../../automations/automationActionTriggerV1.js';
export { ActionAutomationIndexV1Schema, ActionAutomationIndexChangeV1Schema,
  AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '../../automations/automationActionTriggerV1.js';
export type ActionAutomationTriggerReferenceV1 = z.infer<typeof ActionAutomationTriggerReferenceV1Schema> & Readonly<{
  /** Host-local identity recovered from the admitted matching context, never part of a server tuple. */
  subject?: AutomationSubjectV1;
}>;
export type ActionAutomationConsentReferenceV1 = z.infer<typeof ActionAutomationConsentReferenceV1Schema>;
export type ActionAutomationIndexRowV1 = ActionAutomationTriggerReferenceV1 | ActionAutomationConsentReferenceV1;
/** The structural references for one Account's own rules around an Action. */
export function readOwnActionTriggerReferencesV1(accountId: string, actionId: string,
  rows: readonly ActionAutomationIndexRowV1[]): ActionAutomationTriggerReferenceV1[] {
  return rows.flatMap(row => 'phase' in row && row.ownerAccountId === accountId && row.actionIds.includes(actionId) ? [row] : []);
}

export type ActionAutomationIndexChangeV1 = Readonly<{
  automationId: string;
  /** One complete replacement of this Automation's structural rows; empty means removal. */
  rows: readonly ActionAutomationIndexRowV1[];
}>;

/** Both hosts consume the structural tuple carried by the existing Automation update. */
export function readActionAutomationIndexUpdateV1(body: unknown): ActionAutomationIndexChangeV1 | undefined {
  return decodeActionAutomationIndexUpdate(body) ?? undefined;
}

function decodeActionAutomationIndexUpdate(body: unknown): ActionAutomationIndexChangeV1 | null | undefined {
  const record = readRecord(body);
  if (record.t === 'automation-delete' && typeof record.automationId === 'string') {
    return { automationId: record.automationId, rows: [] };
  }
  if (record.t !== 'automation-upsert' || record.actionIndex === undefined) return undefined;
  const parsed = indexChangeReader.safeParse(record.actionIndex);
  return parsed.success ? parsed.data : null;
}
export type ActionAutomationSelectedTriggerV1 = ActionAutomationTriggerReferenceV1 & Readonly<{
  consent?: Readonly<{ status: 'current' | 'missing' | 'stale'; row?: ActionAutomationTriggerReferenceV1;
    review?: ActionAutomationConsentReviewV1 }>;
}>;
export type ActionAutomationConsentResolutionV1 = Readonly<{ current: true; row: ActionAutomationTriggerReferenceV1 }>
  | Readonly<{ current: false; review?: ActionAutomationConsentReviewV1 }>;
export type ActionAutomationSelectionV1 = Readonly<{
  status: 'ready' | 'unavailable';
  subjects: readonly AutomationSubjectContextV1[];
  before: readonly ActionAutomationSelectedTriggerV1[];
  after: readonly ActionAutomationSelectedTriggerV1[];
  notices?: readonly ActionAutomationNoticeV1[];
  /** Account-opened matching belongs to this admitted invocation, never its stored Artifact. */
  privateMatching?: ActionAutomationPrivateMatchingV1;
}>;
export type ActionAutomationPrivateMatchingV1 = (evidence: AutomationActionOccurrenceEvidenceV1,
  selected: readonly ActionAutomationSelectedTriggerV1[]) => Promise<Readonly<{
    matched: readonly ActionAutomationSelectedTriggerV1[];
    notices: readonly ActionAutomationNoticeV1[];
  }>>;
export type ActionAutomationPrepareMatchingV1 = (selection: ActionAutomationSelectionV1,
  context: ActionExecutorContext) => Promise<ActionAutomationPrivateMatchingV1>;

/** Admission has not dispatched an effect when its canonical owner cannot select checks. */
export function actionAutomationAdmissionUnavailableV1(reason: 'owner_unavailable' | 'selection_unavailable'): ActionExecuteFailure {
  return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
    failureCause: { phase: 'action.automations.admission', errorClass: 'Error', errorCode: 'target_unavailable',
      httpStatus: null, nativeErrorReason: `action_automation_${reason}` } };
}

export function automaticCheckStartRefusalV1(
  rule: Readonly<{ automationId: string; triggerId: string; name?: string }>,
  reason = 'start_unavailable',
): ActionExecuteFailure {
  const { automationId, triggerId, name } = rule;
  return { ...actionAutomationAdmissionUnavailableV1('selection_unavailable'),
    details: { kind: 'automatic_check_start_refusal', automationId, triggerId, reason, ...(name === undefined ? {} : { name }) } };
}

/** A missing private owner is visible; a structural tuple never proves an empty filter. */
export function unavailableActionAutomationMatchingV1(reason: string): ActionAutomationPrivateMatchingV1 {
  return async (_evidence, selected) => ({ matched: [], notices: selected.map(row => ({ code: 'action_automation_skipped',
    reason, automationId: row.automationId, triggerId: row.triggerId, workflowId: row.workflowId })) });
}
export async function matchActionAutomationTriggersV1(selection: ActionAutomationSelectionV1,
  evidence: AutomationActionOccurrenceEvidenceV1, selected: readonly ActionAutomationSelectedTriggerV1[]) {
  return (selection.privateMatching ?? unavailableActionAutomationMatchingV1('content_unavailable'))(evidence, selected);
}
function projectBeforeActionEvidenceV1(
  actionId: string, requestId: string, context: ActionExecutorContext, selection: Pick<ActionAutomationSelectionV1, 'subjects'>,
): AutomationActionOccurrenceEvidenceV1 {
  const machineId = readActionAutomationExecutionMachineV1(context);
  const originRunId = readActionWorkflowOriginRunIdV1(context);
  return { v: 1, kind: 'action', actionId, requestId, phase: 'before', occurredAt: Date.now(),
    ...(machineId ? { machineId } : {}), ...(originRunId ? { originRunId } : {}),
    subjects: selection.subjects.map(({ role, subject }) => ({ role, kind: subject.kind, key: automationSubjectKeyV1(subject) })),
  };
}

function readActorActionAutomationTrigger(row: ActionAutomationSelectedTriggerV1) {
  if (row.consent === undefined) return row;
  return row.consent.status === 'current' ? row.consent.row : undefined;
}

/** Project an Account-custodied invocation for the Restricted E2EE mint. The executor owns settlement. */
export async function readRestrictedSpawnBeforeActionSelectionV1(
  context: ActionExecutorContext | undefined,
): Promise<RestrictedSpawnBeforeActionSelectionV1 | undefined> {
  const invocation = context?.actionAutomationAdmission;
  if (!context || invocation?.actionId !== 'session.spawn_new') return undefined;
  const { selection } = invocation;
  // When the rules couldn't be read, the executor already let this start go on and says so in its result.
  if (selection.before.length === 0) return [];
  if (!context.actionRequestId) return undefined;
  const evidence = projectBeforeActionEvidenceV1(invocation.actionId, context.actionRequestId, context, selection);
  const bySource = new Map(selection.before.flatMap(row => {
    const trigger = readActorActionAutomationTrigger(row);
    return trigger ? [[row, trigger] as const] : [];
  }));
  const result = await matchActionAutomationTriggersV1(selection, evidence, [...bySource.keys()]);
  if (result.notices.some(notice => notice.code !== 'action_automation_skipped' || notice.reason !== 'conditionNotMatched')) return undefined;
  return result.matched.flatMap(row => {
    const trigger = bySource.get(row);
    return trigger ? [{ automationId: trigger.automationId, triggerId: trigger.triggerId, triggerRevision: trigger.triggerRevision }] : [];
  });
}
export type ActionAutomationSelectArgsV1 = Readonly<{
  actionId: string;
  input: unknown;
  context: ActionExecutorContext;
  approvalScope?: ActionApprovalPolicyScopeV1;
  /** Additional facts from the admitted operand's owner, never guessed from arbitrary input ids. */
  subjects?: readonly AutomationSubjectContextV1[];
  /** Existing Session origin owner; acquired only when this Action bucket needs matching context. */
  loadSubjectFacts?: () => Promise<readonly AutomationSubjectContextV1[]>;
  resolveConsent?: (args: Readonly<{ selection: ActionAutomationSelectedTriggerV1; context: ActionExecutorContext }>)
    => Promise<ActionAutomationConsentResolutionV1>;
  prepareMatching?: ActionAutomationPrepareMatchingV1;
  /** Native completion combines its Action buckets before opening selected private rows once. */
  deferPrivateMatching?: true;
  /** For Actions with a later domain event, select After only for shared consent. */
  includeAfter?: 'shared';
  /** Terminal native observations consume only after checks, including their selector notices. */
  includeBefore?: false;
  signal?: AbortSignal;
}>;
export type ActionAutomationStartResultV1 = Readonly<{
  runs: readonly ActionAutomationRunV1[];
  notices: readonly ActionAutomationNoticeV1[];
  /** This host cannot evaluate the admitted Before selection. An installed matcher may instead refuse a specific check. */
  notEvaluated?: typeof ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1;
}>;
export type ActionAutomationStartV1 = (args: Readonly<{
  selected: readonly ActionAutomationTriggerReferenceV1[];
  actionId: string;
  input: unknown;
  context: ActionExecutorContext;
  approvalArtifactId?: string;
  result?: import('../actionExecutionResult.js').ActionExecuteResult;
}>) => Promise<ActionAutomationStartResultV1>;
export type ActionAutomationAllowConsentV1 = (args: Readonly<{
  selection: ActionAutomationSelectedTriggerV1;
  context: ActionExecutorContext;
  executionContext: ActionExecutorContext;
  decisionInput: Readonly<{ artifactId: string; decision: 'approve';
    triggerConsent: Readonly<{ automationId: string; triggerId: ActionAutomationTriggerReferenceV1['triggerId']; decision: 'allow' }> }>;
}>) => Promise<ActionAutomationTriggerReferenceV1>;
export type ActionAutomationRunObservationV1 = Readonly<{
  state: WorkflowRunStateV1;
  finalResult?: WorkflowFinalResultV1;
  resultId?: string;
  errorCode?: string | null;
}>;
export type ActionAutomationWaitV1 = (args: Readonly<{
  run: ActionAutomationRunV1;
  context: ActionExecutorContext;
}>) => Promise<ActionAutomationRunObservationV1>;
export type ActionAutomationCancelV1 = (args: Parameters<ActionAutomationWaitV1>[0]) => Promise<void>;
export type ActionAutomationPortV1 = Readonly<{
  /** Explicit inability to read Account check content, independent of a failed attempt to start a check. */
  capability?: 'notEvaluated';
  prepareMatching?: ActionAutomationPrepareMatchingV1;
  select(args: ActionAutomationSelectArgsV1): Promise<ActionAutomationSelectionV1>;
  /** Pre-warm the structural Action Automation index off the Action critical path. */
  warm?: (signal?: AbortSignal) => Promise<void>;
  hasAfterActions?: (actionIds: readonly string[]) => Promise<boolean>;
  /** Whether an enabled Before trigger that reaches this Account names one of these Actions. */
  hasBeforeActions?: (actionIds: readonly string[]) => Promise<boolean>;
  settle(args: Readonly<{ selection: ActionAutomationSelectionV1; event: ActionSettlementV1;
    context: ActionExecutorContext }>): Promise<readonly ActionAutomationNoticeV1[] | void>;
  start?: ActionAutomationStartV1;
  allowConsent?: ActionAutomationAllowConsentV1;
  wait?: ActionAutomationWaitV1;
  cancel?: ActionAutomationCancelV1;
  /** Terminal native Event consumers reuse this port's authenticated occurrence transport. */
  admitOccurrence?: (input: AutomationActionAdmitRequestV1, context: ActionExecutorContext) => Promise<AutomationActionAdmitResultV1>;
}>;

export type WorkflowActionAutomationChecksV1 = Readonly<{
  prepareMatching: ActionAutomationPrepareMatchingV1;
  resolveConsent: NonNullable<ActionAutomationSelectArgsV1['resolveConsent']>;
  allowConsent: ActionAutomationAllowConsentV1;
}> & Pick<ActionAutomationPortV1, 'wait' | 'cancel'>;

export type MatchingActionAutomationPortV1 = ActionAutomationPortV1 &
  Readonly<{ capability?: never; prepareMatching: ActionAutomationPrepareMatchingV1 }>;

export type NotEvaluatedActionAutomationPortV1 = ActionAutomationPortV1 &
  Readonly<{ capability: 'notEvaluated'; prepareMatching?: never }>;

/** Hosts without Account credentials cannot read either the index or private matching. */
export const notEvaluatedActionAutomationPortV1: NotEvaluatedActionAutomationPortV1 = Object.freeze({
  capability: 'notEvaluated' as const,
  async select(args: ActionAutomationSelectArgsV1): Promise<ActionAutomationSelectionV1> {
    return { status: 'unavailable', subjects: projectActionAutomationSubjectsV1(args), before: [], after: [],
      notices: [{ code: 'action_automations_not_checked', reason: ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 }] };
  },
  async start(): Promise<ActionAutomationStartResultV1> {
    return { runs: [], notices: [], notEvaluated: ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 };
  },
  async settle() {},
});

type MatchableLocalSubject = Readonly<{ kind: AutomationSubjectV1['kind']; key: string; subject: AutomationSubjectV1 }>;

function projectActionAutomationSubjectsWithKeysV1(args: ActionAutomationSelectArgsV1): Readonly<{
  subjects: readonly AutomationSubjectContextV1[];
  matchableLocalSubjects: readonly MatchableLocalSubject[];
}> {
  const subjects: AutomationSubjectContextV1[] = [...(args.subjects ?? [])];
  for (const target of args.context.sessionTargetsV1?.targets ?? []) {
    subjects.push({ role: 'operand', subject: { kind: 'session', serverId: target.serverId, sessionId: target.sessionId } });
  }
  const serverId = args.context.serverIdentityId ?? args.context.serverId;
  const externalTarget = args.context.externalActionTarget;
  if (serverId && externalTarget?.kind === 'machine') subjects.push({ role: 'operand', subject: {
    kind: 'machine', serverId, machineId: externalTarget.machineId,
  } });
  const sessionMachineId = args.context.expectedSessionMachineId;
  const sessionTargets = args.context.sessionTargetsV1?.targets;
  if (serverId && sessionMachineId && externalTarget?.kind === 'session'
    && (!sessionTargets || (sessionTargets.length === 1 && sessionTargets[0]?.sessionId === externalTarget.sessionId))) subjects.push({ role: 'context', subject: {
    kind: 'machine', serverId, machineId: sessionMachineId,
  } });
  if (serverId && (args.approvalScope?.kind === 'machine' || args.approvalScope?.kind === 'environment')) {
    const scope = args.approvalScope;
    subjects.push({ role: 'operand', subject: scope.kind === 'machine'
      ? { kind: 'machine', serverId, machineId: scope.machineId }
      : { kind: 'environment', serverId, environmentId: scope.environmentId } });
  }
  const profile = args.context.approvalProfile;
  if (serverId && profile?.resolution.status === 'available') subjects.push({ role: 'context', subject: {
    kind: 'approvalProfile', serverId, profileId: profile.resolution.requestedId,
  } });
  const unique = new Map<string, AutomationSubjectContextV1>();
  const matchableByKey = new Map<string, MatchableLocalSubject>();
  for (const context of subjects) {
    const localKey = automationSubjectKeyV1(context.subject);
    unique.set(`${context.role}:${localKey}`, context);
    if ((context.subject.kind !== 'approvalProfile' || context.role === 'context') && !matchableByKey.has(localKey)) {
      matchableByKey.set(localKey, { kind: context.subject.kind, key: localKey, subject: context.subject });
    }
  }
  return {
    subjects: Object.freeze([...unique.values()]),
    matchableLocalSubjects: [...matchableByKey.values()],
  };
}

/** An enrolled Workflow step consumes the rules its requester admitted with this Run. */
export async function matchCarriedBeforeActionRulesV1(args: ActionAutomationSelectArgsV1,
  rules: readonly OpenedActionTriggerV1[]) {
  const additionalSubjects = await args.loadSubjectFacts?.();
  (args.signal ?? args.context.signal)?.throwIfAborted();
  const { subjects, matchableLocalSubjects } = projectActionAutomationSubjectsWithKeysV1({
    ...args, subjects: [...(args.subjects ?? []), ...(additionalSubjects ?? [])],
  });
  const evidence = projectBeforeActionEvidenceV1(args.actionId, args.context.actionRequestId ?? '', args.context, { subjects });
  const cause = args.context.workflowAutomationCause;
  const producingBeforeTriggerId = cause?.kind === 'trigger' && cause.triggerKind === 'action' && cause.evidence.phase === 'before'
    ? cause.triggerId : undefined;
  const match = args.includeBefore === false ? undefined : rules.find(({ trigger, triggerId }) => {
    const subject = trigger.subject;
    return triggerId !== producingBeforeTriggerId && matchesOpenedActionAutomationTriggerV1(trigger, evidence)
      && (!subject || matchableLocalSubjects.some(({ key }) => key === automationSubjectKeyV1(subject)));
  });
  return { subjects, match };
}

/** The Session binder, approval-scope owner and profile binding supply all identities. */
export function projectActionAutomationSubjectsV1(args: ActionAutomationSelectArgsV1): readonly AutomationSubjectContextV1[] {
  return projectActionAutomationSubjectsWithKeysV1(args).subjects;
}

type ReadHomeFeatures = (signal?: AbortSignal, onWait?: () => void) => Promise<Pick<FeaturesResponse, 'features'> | null>;
type IndexAvailability = Readonly<{ status: 'disabled' | 'ready' } | { status: 'unavailable'; reason: string }>;
type SharedSubjectKindBucket = {
  workflowIds: Map<string, number>;
  bySharedKey: Map<string, Set<ActionAutomationTriggerReferenceV1>>;
};
type ActionBucket = {
  unscopedOwn: Set<ActionAutomationTriggerReferenceV1>;
  ownBySubjectKey: Map<string, Set<ActionAutomationTriggerReferenceV1>>;
  sharedByKind: Map<string, SharedSubjectKindBucket>;
  afterTotal: number;
  beforeSelectableTotal: number;
  beforeTriggerIds: Map<string, number>;
  afterOwnSelectableTotal: number;
  afterSharedSelectableTotal: number;
  totalRows: number;
};

function addMapSetEntry<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  set.add(value);
}

function deleteMapSetEntry<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(value);
  if (set.size === 0) map.delete(key);
}

function incrementMapCount<K>(map: Map<K, number>, key: K): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function decrementMapCount<K>(map: Map<K, number>, key: K): void {
  const count = map.get(key);
  if (count === undefined) return;
  if (count <= 1) map.delete(key);
  else map.set(key, count - 1);
}

/** One Account index; existing transport recovery selects changed scopes or invalidates an unknown snapshot. */
export function createActionAutomationPortV1(options: Readonly<{
  accountId: string;
  readHomeFeatures?: ReadHomeFeatures;
  seed(): Promise<unknown>;
  refresh?(selection: ActionAutomationIndexSelectionV1): Promise<unknown>;
  subscribe?(apply: (change: ActionAutomationIndexChangeV1) => void, invalidate: (selection?: ActionAutomationIndexSelectionV1) => void): () => void;
  settle: ActionAutomationPortV1['settle'];
  start?: ActionAutomationPortV1['start'];
  allowConsent?: ActionAutomationPortV1['allowConsent'];
}>): ActionAutomationPortV1 & Readonly<{ dispose(): void; reconnect(): void; invalidate(selection?: ActionAutomationIndexSelectionV1): void; apply(change: ActionAutomationIndexChangeV1): void; applyUpdate(body: unknown): void;
  refreshChanges(changes: readonly Pick<ChangeEntry, 'kind' | 'entityId' | 'hint'>[]): Promise<void>;
  retainConsent(row: ActionAutomationTriggerReferenceV1): void;
  warm(signal?: AbortSignal): Promise<void>;
  readOwnActionTriggers(actionId: string, signal?: AbortSignal): Promise<ActionAutomationTriggerReferenceV1[]> }> {
  const buckets = new Map<string, ActionBucket>();
  const rowsByAutomation = new Map<string, readonly ActionAutomationIndexRowV1[]>();
  const automationsByWorkflowId = new Map<string, Set<string>>();
  const consents = new Map<string, Map<string, ActionAutomationIndexRowV1>>();
  const changedWhileSeeding = new Set<string>();
  let loading: Promise<string | undefined> | undefined;
  let state: 'unloaded' | 'loading' | 'ready' | 'unavailable' = 'unloaded';
  let disposed = false;
  let featuresVerified = false;
  let fullRefreshPending = false;
  let pendingRefreshSelection: { automationIds: Set<string>; workflowDefinitionIds: Set<string> } | undefined;
  const invalidate = (selection?: ActionAutomationIndexSelectionV1) => {
    // Secondary-Home recovery reconciles either a targeted subset via options.refresh
    // or the full catalog via seed on the next admission without wiping live subscriptions.
    const hasTargetedSelection = selection !== undefined
      && ((selection.automationIds?.length ?? 0) > 0 || (selection.workflowDefinitionIds?.length ?? 0) > 0);
    if (hasTargetedSelection && options.refresh && (state === 'ready' || state === 'loading') && !fullRefreshPending) {
      pendingRefreshSelection ??= { automationIds: new Set(), workflowDefinitionIds: new Set() };
      for (const automationId of selection.automationIds) pendingRefreshSelection.automationIds.add(automationId);
      for (const workflowId of selection.workflowDefinitionIds) pendingRefreshSelection.workflowDefinitionIds.add(workflowId);
      return;
    }
    pendingRefreshSelection = undefined;
    if (state === 'ready') {
      fullRefreshPending = true;
      return;
    }
    if (state === 'loading') {
      fullRefreshPending = true;
      return;
    }
    if (state === 'unavailable') loading = undefined;
  };
  const consentKey = (row: Readonly<{ automationId: string; triggerId: string }>) => JSON.stringify([row.automationId, row.triggerId]);
  const retainConsentReference = (row: ActionAutomationIndexRowV1) => {
    if (!row.consentFor) return;
    const source = consentKey(row.consentFor);
    let references = consents.get(source);
    if (!references) { references = new Map(); consents.set(source, references); }
    references.set(consentKey(row), row);
  };
  const getOrCreateBucket = (actionId: string): ActionBucket => {
    let bucket = buckets.get(actionId);
    if (!bucket) {
      bucket = {
        unscopedOwn: new Set(),
        ownBySubjectKey: new Map(),
        sharedByKind: new Map(),
        afterTotal: 0,
        beforeSelectableTotal: 0,
        beforeTriggerIds: new Map(),
        afterOwnSelectableTotal: 0,
        afterSharedSelectableTotal: 0,
        totalRows: 0,
      };
      buckets.set(actionId, bucket);
    }
    return bucket;
  };
  const indexTriggerRow = (row: ActionAutomationTriggerReferenceV1) => {
    const own = row.ownerAccountId === options.accountId;
    const reachableShared = !own && row.reachesOthers === true && row.subjectKey !== undefined && row.subjectKind !== undefined;
    for (const actionId of row.actionIds) {
      const bucket = getOrCreateBucket(actionId);
      bucket.totalRows += 1;
      if (row.phase === 'after') bucket.afterTotal += 1;
      if (own || reachableShared) {
        if (row.phase === 'before') {
          bucket.beforeSelectableTotal += 1;
          incrementMapCount(bucket.beforeTriggerIds, row.triggerId);
        } else if (own) bucket.afterOwnSelectableTotal += 1;
        else bucket.afterSharedSelectableTotal += 1;
      }
      if (own) {
        if (row.subjectKey === undefined) bucket.unscopedOwn.add(row);
        else addMapSetEntry(bucket.ownBySubjectKey, row.subjectKey, row);
      } else if (reachableShared) {
        let kindBucket = bucket.sharedByKind.get(row.subjectKind!);
        if (!kindBucket) { kindBucket = { workflowIds: new Map(), bySharedKey: new Map() }; bucket.sharedByKind.set(row.subjectKind!, kindBucket); }
        incrementMapCount(kindBucket.workflowIds, row.workflowId);
        addMapSetEntry(kindBucket.bySharedKey, row.subjectKey!, row);
      }
    }
  };
  const unindexTriggerRow = (row: ActionAutomationTriggerReferenceV1) => {
    const own = row.ownerAccountId === options.accountId;
    const reachableShared = !own && row.reachesOthers === true && row.subjectKey !== undefined && row.subjectKind !== undefined;
    for (const actionId of row.actionIds) {
      const bucket = buckets.get(actionId);
      if (!bucket) continue;
      bucket.totalRows -= 1;
      if (row.phase === 'after') bucket.afterTotal -= 1;
      if (own || reachableShared) {
        if (row.phase === 'before') {
          bucket.beforeSelectableTotal -= 1;
          decrementMapCount(bucket.beforeTriggerIds, row.triggerId);
        } else if (own) bucket.afterOwnSelectableTotal -= 1;
        else bucket.afterSharedSelectableTotal -= 1;
      }
      if (own) {
        if (row.subjectKey === undefined) bucket.unscopedOwn.delete(row);
        else deleteMapSetEntry(bucket.ownBySubjectKey, row.subjectKey, row);
      } else if (reachableShared) {
        const kindBucket = bucket.sharedByKind.get(row.subjectKind!);
        if (kindBucket) {
          decrementMapCount(kindBucket.workflowIds, row.workflowId);
          deleteMapSetEntry(kindBucket.bySharedKey, row.subjectKey!, row);
          if (kindBucket.bySharedKey.size === 0) bucket.sharedByKind.delete(row.subjectKind!);
        }
      }
      if (bucket.totalRows <= 0) buckets.delete(actionId);
    }
  };
  const apply = (change: ActionAutomationIndexChangeV1) => {
    for (const row of rowsByAutomation.get(change.automationId) ?? []) {
      deleteMapSetEntry(automationsByWorkflowId, row.workflowId, change.automationId);
      if (row.consentFor) {
        const source = consentKey(row.consentFor);
        const references = consents.get(source);
        references?.delete(consentKey(row));
        if (references?.size === 0) consents.delete(source);
      } else if ('actionIds' in row) unindexTriggerRow(row);
    }
    if (change.rows.length === 0) rowsByAutomation.delete(change.automationId);
    else rowsByAutomation.set(change.automationId, change.rows);
    for (const row of change.rows) {
      addMapSetEntry(automationsByWorkflowId, row.workflowId, change.automationId);
      if (row.consentFor) { retainConsentReference(row); continue; }
      if ('actionIds' in row) indexTriggerRow(row);
    }
  };
  const applyPushed = (change: ActionAutomationIndexChangeV1) => {
    // A Home's push leaves out the content of somebody else's check. The next admission reads it with its own credential.
    const withoutContent = change.rows.some(row => 'actionIds' in row && row.ownerAccountId !== options.accountId
      && row.reachesOthers === true && row.sharedDefinitionEnvelope === undefined);
    if (!withoutContent && (state === 'unloaded' || state === 'loading')) changedWhileSeeding.add(change.automationId);
    apply(change);
    if (withoutContent) invalidate({ automationIds: [change.automationId], workflowDefinitionIds: [] });
  };
  let unsubscribe: (() => void) | undefined;
  const readRows = async (
    read: () => Promise<unknown>,
    selection?: ActionAutomationIndexSelectionV1,
    replaceAll = false,
  ) => {
    state = 'loading';
    try {
      const seed = indexReader.parse(await read());
      const grouped = new Map<string, ActionAutomationIndexRowV1[]>();
      for (const row of seed.rows) {
        const group = grouped.get(row.automationId) ?? [];
        group.push(row); grouped.set(row.automationId, group);
      }
      if (replaceAll) {
        for (const existingAutomationId of [...rowsByAutomation.keys()]) {
          if (!grouped.has(existingAutomationId) && !changedWhileSeeding.has(existingAutomationId)) {
            apply({ automationId: existingAutomationId, rows: [] });
          }
        }
      } else if (selection) {
        const selectedAutomations = new Set<string>();
        for (const automationId of selection.automationIds) {
          if (rowsByAutomation.has(automationId)) selectedAutomations.add(automationId);
        }
        for (const workflowId of selection.workflowDefinitionIds) {
          for (const automationId of automationsByWorkflowId.get(workflowId) ?? []) {
            selectedAutomations.add(automationId);
          }
        }
        for (const automationId of selectedAutomations) {
          if (!changedWhileSeeding.has(automationId)) apply({ automationId, rows: [] });
        }
      }
      for (const [automationId, rows] of grouped) if (!changedWhileSeeding.has(automationId)) apply({ automationId, rows });
      state = 'ready';
      return undefined;
    } catch (error) {
      // Report only a typed boundary code. Exception text may contain private HTTP data.
      state = 'unavailable';
      return readActionErrorCodeV1(error) ?? 'automation_index_unavailable';
    } finally { changedWhileSeeding.clear(); }
  };
  const load = () => {
    if (disposed) return Promise.resolve('action_account_scope_changed');
    return loading ??= readRows(async () => {
      if (disposed) throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
      unsubscribe ??= options.subscribe?.(applyPushed, invalidate);
      return await options.seed();
    }, undefined, true);
  };
  const resetIndex = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    loading = undefined;
    state = 'unloaded';
    featuresVerified = false;
    fullRefreshPending = false;
    pendingRefreshSelection = undefined;
    buckets.clear(); rowsByAutomation.clear(); automationsByWorkflowId.clear(); consents.clear(); changedWhileSeeding.clear();
  };
  const readHomeFeatures = options.readHomeFeatures;
  const indexEnabled = readHomeFeatures && (async (signal?: AbortSignal, onWait?: () => void) => {
    const features = await readHomeFeatures(signal, onWait);
    signal?.throwIfAborted();
    if (features === null || readServerEnabledBit(features, 'workflows') === true) {
      featuresVerified = true;
      return true;
    }
    featuresVerified = false;
    resetIndex();
    return false;
  });
  const ensureLoaded = async (signal?: AbortSignal,
    progress?: ActionExecutorContext['operationProgress']): Promise<IndexAvailability> => {
    signal?.throwIfAborted();
    if (disposed) return { status: 'unavailable', reason: 'action_account_scope_changed' };
    let checking = false;
    const showChecking = progress && (() => {
      if (checking) return;
      checking = true;
      progress?.update({ label: 'Checking automations…' });
      progress?.automationIndexPending?.(true);
    });
    try {
      if (indexEnabled && !featuresVerified && !await indexEnabled(signal, showChecking)) return { status: 'disabled' };
      if (disposed) return { status: 'unavailable', reason: 'action_account_scope_changed' };
      // Retry on a new invocation. Callers already awaiting the failed read still receive its refusal.
      if (state === 'unavailable') resetIndex();
      if (state === 'ready') {
        if (fullRefreshPending) {
          fullRefreshPending = false;
          pendingRefreshSelection = undefined;
          loading = readRows(() => options.seed(), undefined, true);
        } else if (pendingRefreshSelection && options.refresh) {
          const selection: ActionAutomationIndexSelectionV1 = {
            automationIds: [...pendingRefreshSelection.automationIds],
            workflowDefinitionIds: [...pendingRefreshSelection.workflowDefinitionIds],
          };
          pendingRefreshSelection = undefined;
          const refresh = options.refresh;
          loading = readRows(() => refresh(selection), selection);
        } else if (loading === undefined) {
          resetIndex();
        }
      }
      let refusal: string | undefined;
      if (state === 'unloaded' || state === 'loading') {
        showChecking?.();
        const pending = load();
        if (signal) {
          refusal = await new Promise<string | undefined>((resolve, reject) => {
            const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
            signal.addEventListener('abort', abort, { once: true });
            pending.then(reason => { signal.removeEventListener('abort', abort); resolve(reason); }, reject);
            if (signal.aborted) abort();
          });
        } else refusal = await pending;
      }
      signal?.throwIfAborted();
      if (refusal === undefined && (fullRefreshPending || (pendingRefreshSelection && options.refresh))) {
        return await ensureLoaded(signal, progress);
      }
      return refusal === undefined ? { status: 'ready' } : { status: 'unavailable', reason: refusal };
    } finally {
      if (checking) progress?.automationIndexPending?.(false);
    }
  };
  const hasActions = async (actionIds: readonly string[], count: 'afterTotal' | 'beforeSelectableTotal') => {
    const availability = await ensureLoaded();
    if (availability.status === 'unavailable') throw new Error(availability.reason);
    return availability.status === 'ready' && actionIds.some(actionId => (buckets.get(actionId)?.[count] ?? 0) > 0);
  };
  return {
    async readOwnActionTriggers(actionId, signal) {
      const availability = await ensureLoaded(signal);
      if (availability.status === 'unavailable') throw new Error(availability.reason);
      if (availability.status === 'disabled') return [];
      return [...rowsByAutomation.values()].flatMap(rows => readOwnActionTriggerReferencesV1(options.accountId, actionId, rows));
    },
    hasAfterActions: (actionIds: readonly string[]) => hasActions(actionIds, 'afterTotal'),
    hasBeforeActions: (actionIds: readonly string[]) => hasActions(actionIds, 'beforeSelectableTotal'),
    async warm(signal?: AbortSignal) {
      await ensureLoaded(signal);
    },
    async select(args) {
      const signal = args.signal ?? args.context.signal;
      const availability = await ensureLoaded(signal, args.context.operationProgress);
      if (availability.status === 'disabled') return { status: 'ready', subjects: projectActionAutomationSubjectsV1(args), before: [], after: [], notices: [] };
      if (availability.status === 'unavailable') return { status: 'unavailable', subjects: projectActionAutomationSubjectsV1(args), before: [], after: [],
        notices: [{ code: 'action_automations_not_checked', reason: availability.reason }] };
      const before: ActionAutomationSelectedTriggerV1[] = [];
      const after: ActionAutomationSelectedTriggerV1[] = [];
      const notices: ActionAutomationNoticeV1[] = [];
      // One Action bucket read serves both phases; matching consumes C1 identities.
      const cause = args.context.workflowAutomationCause;
      const producingBeforeTriggerId = cause?.kind === 'trigger' && cause.triggerKind === 'action' && cause.evidence.phase === 'before'
        ? cause.triggerId : undefined;
      const bucket = buckets.get(args.actionId);
      const includeBefore = args.includeBefore !== false;
      const hasBefore = includeBefore && bucket !== undefined
        && bucket.beforeSelectableTotal > (producingBeforeTriggerId ? (bucket.beforeTriggerIds.get(producingBeforeTriggerId) ?? 0) : 0);
      const hasAfter = bucket !== undefined && (args.includeAfter === 'shared'
        ? bucket.afterSharedSelectableTotal > 0
        : (bucket.afterOwnSelectableTotal + bucket.afterSharedSelectableTotal) > 0);
      if (!bucket || (!hasBefore && !hasAfter)) {
        return Object.freeze({ status: 'ready', subjects: projectActionAutomationSubjectsV1(args),
          before: Object.freeze(before), after: Object.freeze(after), notices: Object.freeze(notices) });
      }
      let additionalSubjects: readonly AutomationSubjectContextV1[] = [];
      if (args.loadSubjectFacts) {
        additionalSubjects = await args.loadSubjectFacts();
        signal?.throwIfAborted();
      }
      const { subjects, matchableLocalSubjects } = projectActionAutomationSubjectsWithKeysV1({
        ...args,
        subjects: [...(args.subjects ?? []), ...additionalSubjects],
      });
      const machineId = readActionAutomationExecutionMachineV1(args.context);
      const sharedRequester = isSharedRequesterActionV1(args.context);
      const candidates: Array<Readonly<{ row: ActionAutomationTriggerReferenceV1; matchedSubject?: AutomationSubjectV1 }>> = [];
      const acceptsPhase = (row: ActionAutomationTriggerReferenceV1, own: boolean) => row.phase === 'before'
        ? includeBefore && row.triggerId !== producingBeforeTriggerId
        : args.includeAfter !== 'shared' || !own;
      if (includeBefore || args.includeAfter !== 'shared') {
        for (const row of bucket.unscopedOwn) {
          if (acceptsPhase(row, true)) candidates.push({ row });
        }
      }
      for (const { kind, key, subject } of matchableLocalSubjects) {
        for (const row of bucket.ownBySubjectKey.get(key) ?? []) {
          if (acceptsPhase(row, true)) candidates.push({ row, matchedSubject: subject });
        }
        const kindBucket = bucket.sharedByKind.get(kind);
        if (!kindBucket) continue;
        for (const workflowId of kindBucket.workflowIds.keys()) {
          const sharedKey = automationSubjectSharedKeyV1(key, workflowId);
          for (const row of kindBucket.bySharedKey.get(sharedKey) ?? []) {
            if (acceptsPhase(row, false)) candidates.push({ row, matchedSubject: subject });
          }
        }
      }
      for (const { row, matchedSubject } of candidates) {
        const own = row.ownerAccountId === options.accountId;
        const skip = (reason: string) => notices.push({ code: 'action_automation_skipped', reason,
          automationId: row.automationId, triggerId: row.triggerId, workflowId: row.workflowId });
        // R17 (02-action-triggers.md:70): a shared check runs on the invocation Machine and is
        // Skipped visibly without one; the actor's own trigger keeps its own assignments, where
        // Home places its Run. `unavailable` means only that the index could not be read (R11).
        if (!own && !machineId) { skip('machineRequired'); continue; }
        const references = own ? [] : [...(consents.get(consentKey(row))?.values() ?? [])];
        // Equal revisions avoid a Workflow read at the incumbent private consent
        // owner. Ordering never proves consent current; every candidate is opened there.
        references.sort((left, right) => Number(right.consentedWorkflowRevision === row.workflowRevision)
          - Number(left.consentedWorkflowRevision === row.workflowRevision));
        const consent = references[0];
        const reference = matchedSubject ? { ...row, subject: matchedSubject } : row;
        let selected: ActionAutomationSelectedTriggerV1 = own ? reference : { ...reference, consent: {
          status: consent ? 'stale' : 'missing', ...(consent ? { row: { ...reference, ...consent } } : {}),
        } };
        if (!own && consent && args.resolveConsent) {
          for (const candidate of references) {
            const current = await args.resolveConsent({ selection: { ...reference,
              consent: { status: 'stale', row: { ...reference, ...candidate } } }, context: args.context });
            signal?.throwIfAborted();
            if (current.current) {
              retainConsentReference(current.row);
              selected = { ...reference, consent: { status: 'current', row: current.row } };
              break;
            }
            if (current.review && candidate === consent) {
              selected = { ...reference, consent: { status: 'stale', row: { ...reference, ...candidate }, review: current.review } };
            }
          }
        }
        if (!own && sharedRequester && selected.consent?.status !== 'current') {
          skip('actorConsentUnavailableForRequester');
          continue;
        }
        (row.phase === 'before' ? before : after).push(selected);
      }
      const selection: ActionAutomationSelectionV1 = { status: 'ready', subjects, before: Object.freeze(before), after: Object.freeze(after),
        notices: Object.freeze(notices) };
      const matching = args.includeAfter === 'shared' ? { ...selection, after: [] } : selection;
      return Object.freeze({ ...selection,
        ...(args.prepareMatching && !args.deferPrivateMatching && (matching.before.length || matching.after.length)
          ? { privateMatching: await args.prepareMatching(matching, args.context) } : {}) });
    },
    async settle(args) { if (args.selection.after.length > 0) return await options.settle(args); },
    ...(options.start ? { start: options.start } : {}),
    ...(options.allowConsent ? { allowConsent: options.allowConsent } : {}),
    apply: applyPushed,
    applyUpdate(body) {
      const change = decodeActionAutomationIndexUpdate(body);
      if (change) applyPushed(change);
      // A newer row may add a Before check. Stale rows cannot decide admission.
      else if (change === null) invalidate();
    },
    async refreshChanges(changes) {
      const refresh = options.refresh;
      if (!refresh || state === 'unloaded' || state === 'unavailable' || state === 'ready' && loading === undefined) return;
      const selection: ActionAutomationIndexSelectionV1 = {
        automationIds: [...new Set(changes.filter(isAutomationDefinitionChangeV1).map(change => change.entityId))],
        workflowDefinitionIds: [...new Set(changes.filter(change => change.kind === 'artifact'
          && artifactKindsMayIncludeKindV1(readArtifactKindsChangeHintV1(change.hint), [WORKFLOW_DEFINITION_ARTIFACT_KIND_V1]))
          .map(change => change.entityId))],
      };
      if (selection.automationIds.length === 0 && selection.workflowDefinitionIds.length === 0) return;
      if (indexEnabled && !await indexEnabled()) return;
      // Another recovery can take the same slot while this caller is awaiting it.
      while (state === 'loading') await loading;
      if (state !== 'ready') return;
      loading = readRows(() => refresh(selection), selection);
      await loading;
    },
    retainConsent(row) {
      if (!row.consentFor) return;
      retainConsentReference(row);
      const existing = rowsByAutomation.get(row.automationId) ?? [];
      const nextRows = [...existing.filter(item => item.triggerId !== row.triggerId), row];
      for (const old of existing) {
        if (old.triggerId === row.triggerId && old.workflowId !== row.workflowId
          && !nextRows.some(item => item.workflowId === old.workflowId)) {
          deleteMapSetEntry(automationsByWorkflowId, old.workflowId, row.automationId);
        }
      }
      addMapSetEntry(automationsByWorkflowId, row.workflowId, row.automationId);
      rowsByAutomation.set(row.automationId, nextRows);
    },
    reconnect() {
      // The existing transport owns this boundary. A failure from a seed already
      // in flight on the old connection must also be retryable at next admission.
      // Keep its unavailable result visible to invocations already awaiting it.
      if (state === 'loading') {
        const pending = loading;
        void pending?.then(() => { if (state === 'unavailable' && loading === pending) loading = undefined; });
      } else if (state === 'unavailable') loading = undefined;
    },
    invalidate,
    dispose() {
      disposed = true;
      const stop = unsubscribe;
      unsubscribe = undefined;
      stop?.();
      buckets.clear(); rowsByAutomation.clear(); automationsByWorkflowId.clear(); consents.clear();
    },
  };
}

/** Admission outcomes name the executing reference; notices retain the selected source identity. */
export function projectActionAutomationAdmitOutcomesV1(response: AutomationActionAdmitResultV1,
  admitted: readonly Readonly<{ row: ActionAutomationSelectedTriggerV1; trigger: ActionAutomationTriggerReferenceV1 }>[]): ActionAutomationStartResultV1 {
  const originalReferences = new Map(admitted.map(({ row, trigger }) =>
    [JSON.stringify([trigger.automationId, trigger.triggerId]), row] as const));
  const runs: ActionAutomationRunV1[] = [];
  const notices: ActionAutomationNoticeV1[] = [];
  for (const result of response.results) {
    const source = originalReferences.get(JSON.stringify([result.automationId, result.triggerId]));
    if (!source) continue;
    if (result.kind === 'skipped') notices.push({ code: 'action_automation_skipped', reason: result.reason,
      automationId: source.automationId, triggerId: source.triggerId, workflowId: source.workflowId });
    else runs.push({ automationId: source.automationId, triggerId: source.triggerId, runId: result.runId });
  }
  return { runs, notices };
}

/** Both hosts share occurrence construction; adapters supply only their existing authenticated HTTP owner. */
export function createActionAutomationHttpPortV1(options: Readonly<{
  accountId: string;
  readHomeFeatures?: ReadHomeFeatures;
  request(path: string, init: Readonly<{ method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal }>): Promise<unknown>;
  subscribe?: Parameters<typeof createActionAutomationPortV1>[0]['subscribe'];
  allowConsent?: ActionAutomationAllowConsentV1;
}>): ReturnType<typeof createActionAutomationPortV1> {
  const admitOccurrence: NonNullable<ActionAutomationPortV1['admitOccurrence']> = async (input, context) => (
    admitResultReader.parse(await options.request(AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1,
      { method: 'POST', body: AutomationActionAdmitRequestV1Schema.parse(input), signal: context.signal }))
  );
  const port = createActionAutomationPortV1({ accountId: options.accountId, readHomeFeatures: options.readHomeFeatures,
    seed: () => options.request(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { method: 'GET' }),
    refresh: selection => options.request(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { method: 'POST', body: selection }),
    subscribe: options.subscribe,
    ...(options.allowConsent ? { allowConsent: options.allowConsent } : {}),
    start: async ({ selected, actionId, context }) => {
      const selection = context.actionAutomationAdmission?.selection;
      const requestId = context.actionRequestId;
      if (!selection || !requestId || selected.length === 0) return { runs: [], notices: [] };
      const selectedKeys = new Set(selected.map(row => JSON.stringify([row.automationId, row.triggerId])));
      const admitted = selection.before.flatMap(row => {
        if (!selectedKeys.has(JSON.stringify([row.automationId, row.triggerId]))) return [];
        const trigger = readActorActionAutomationTrigger(row);
        return trigger ? [{ row, trigger }] : [];
      });
      if (admitted.length === 0) return { runs: [], notices: [] };
      const body = AutomationActionAdmitRequestV1Schema.parse({
        triggers: admitted.map(({ trigger }) => ({ automationId: trigger.automationId,
          triggerId: trigger.triggerId, triggerRevision: trigger.triggerRevision })),
        evidence: projectBeforeActionEvidenceV1(actionId, requestId, context, selection),
      });
      const matching = await matchActionAutomationTriggersV1(selection, body.evidence, admitted.map(item => item.row));
      const matched = admitted.filter(item => matching.matched.includes(item.row));
      if (matched.length === 0) return { runs: [], notices: matching.notices };
      const response = await admitOccurrence({ ...body, triggers: matched.map(({ trigger }) => ({
        automationId: trigger.automationId, triggerId: trigger.triggerId, triggerRevision: trigger.triggerRevision,
      })) }, context);
      const outcomes = projectActionAutomationAdmitOutcomesV1(response, matched);
      return { ...outcomes, notices: [...matching.notices, ...outcomes.notices] };
    },
    settle: async ({ selection, event, context }) => {
      const admitted = selection.after.flatMap(row => {
        const trigger = readActorActionAutomationTrigger(row);
        return trigger ? [{ row, trigger }] : [];
      });
      if (admitted.length === 0) return;
      const triggers = admitted.map(({ trigger }) => ({ automationId: trigger.automationId,
        triggerId: trigger.triggerId, triggerRevision: trigger.triggerRevision }));
      const input = AutomationActionAdmitRequestV1Schema.parse({ triggers, evidence: {
        v: 1, kind: 'action', actionId: event.actionId, requestId: event.requestId,
        phase: event.phase, status: event.status, ...(event.outcome === undefined ? {} : { outcome: event.outcome }), ...(event.errorCode ? { errorCode: event.errorCode } : {}),
        ...(event.originRunId ? { originRunId: event.originRunId } : {}),
        ...(event.machineId ? { machineId: event.machineId } : {}), occurredAt: event.occurredAt,
        subjects: selection.subjects.map(({ role, subject }) => ({ role, kind: subject.kind, key: automationSubjectKeyV1(subject) })),
      } });
      const matching = await matchActionAutomationTriggersV1(selection, input.evidence, admitted.map(item => item.row));
      const matched = admitted.filter(item => matching.matched.includes(item.row));
      if (matched.length === 0) return matching.notices;
      const response = await admitOccurrence({ ...input, triggers: matched.map(({ trigger }) => ({
        automationId: trigger.automationId, triggerId: trigger.triggerId, triggerRevision: trigger.triggerRevision,
      })) }, context);
      return [...matching.notices, ...projectActionAutomationAdmitOutcomesV1(response, matched).notices];
    },
  });
  return { ...port, admitOccurrence };
}

/** Each executable Account port binds Workflow matching to the Home's retained index. */
export function bindWorkflowActionAutomationChecksV1(
  { capability: _capability, ...port }: ReturnType<typeof createActionAutomationHttpPortV1>,
  checks: WorkflowActionAutomationChecksV1,
): MatchingActionAutomationPortV1 {
  const { resolveConsent, ...execution } = checks;
  return {
    ...port,
    ...execution,
    select: args => port.select({ ...args, resolveConsent, prepareMatching: checks.prepareMatching }),
    async allowConsent(args) {
      const consent = await checks.allowConsent(args);
      port.retainConsent(consent);
      return consent;
    },
  };
}
