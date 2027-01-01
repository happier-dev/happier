import { isDiscussionTaskReturnApproval } from './approvalRequestV1.js';
import { readUsageCoachReviewFacts } from '../usage/coach/coachRemedy.js';
import { projectApprovedLaunchProfileReceiptV1 } from '../profiles/launchProfileRevisionV1.js';
import { isWorkspaceSyncRelationshipWriteActionId } from '../actions/actionIds.js';
import { ACTION_IDS, SECRET_REQUEST_ACTION_ID_V1, type ActionId } from '../actions/actionIds.js';

const ACTION_ID_SET: ReadonlySet<string> = new Set(ACTION_IDS);
import { requiresLiveApprovalInput } from '../actions/specs/definition.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { PROJECT_PREPARE_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import { isFileEditorMutationActionId } from '../actions/scopeActionIdsV1.js';
import { readFileEditorApprovalReview } from '../actions/scopeActionFamily.js';
import { readRecord } from '../inputs/inputRecords.js';
import { computeActionInputApprovalDigestV1 } from '../actions/decisionAuthority.js';
import { readPluginInstallApprovalPendingReview } from '../actions/actionApprovalPresentation.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../json/strictJsonValue.js';
import { ApprovalRequestUpdateSchema, ApprovalRequestV2Schema, isHistoricalPublishApprovalRequestV2, isUnansweredSessionSecretTargetFailureV1, settleApprovalExecutionOriginReplayInputsV1, type ApprovalRequest, type ApprovalRequestV2, type CurrentApprovalRequest, type StoredApprovalRequestV2 } from './approvalRequestV1.js';
import { isRpcMachineAdmissionUnavailableCause, RPC_ERROR_CODES } from '../rpc/errors.js';
import { isMachineRequestReachabilityFailureV1 } from '../machines/machineReachabilityV1.js';
import { SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1, type SessionInputAdmissionResultV1 } from '../sessions/messages/sessionInputAdmission.js';
import { actionAutomationTriggerKeyV1, isApprovalRequestExecutionApproved } from './approvalAutomaticChecks.js';
import { isRequesterAppSecondOpinionV1, isRequesterAppSessionAccessV1, resolveApprovalExecutor } from './resolveApprovalExecutor.js';
import { projectApprovalArtifactReceiptFactsV1 } from './approvalArtifactHeaderV1.js';
import { readPluginPublicationApprovalSubject } from './creation.js';
import { developmentPluginInstallApprovalIdentityV1, digestApprovalTranscriptToolInputV1, digestMachineTerminalMemberV1,
  digestPluginInstallApprovalReviewV1, digestPluginInstallDevelopmentIdentityV1 } from './approvalReceiptFactsV1.js';
import { MachineStorageDeleteNowInputV1Schema, MachineStorageTrashMoveInputV1Schema, PileApplyResultStoredV1Schema } from '../storage/storageV1.js';
import { DiscussionReplyInputV1Schema } from '../discussions/actions.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/acquireActionIdV1.js';
import { ManagedAcquireInputV1Schema } from '../machines/managed/actionsV1.js';
import { readManagedAcquireSessionStartV1 } from '../machines/managed/agentStartV1.js';
import { isMachineTerminalOpenOrRestartActionIdV1 } from '../actions/specs/machineTerminalActionIdsV1.js';
import { readLocalServiceDeclarationName } from '../actions/specs/localServices.js';
import { DaemonLocalServiceLauncherStartRequestV1Schema } from '../local/services/launcher/v1.js';
import { projectSessionBoardUpsertReceiptBindingV1 } from '../sessions/board/actions.js';
import { SPAWN_SESSION_ERROR_CODES } from '../sessions/creation/spawnSessionErrorCode.js';
import { matchesAdmittedApprovalFailureReceiptV1 } from './approvalExecutionFailure.js';
export { createApprovalRequestArtifact, deriveApprovalRequestArtifactId, assertApprovalRequestCreationBinding, ApprovalRequestConflict } from './creation.js';

/**
 * The one approval subject/transition contract for built-in approval Artifacts.
 *
 * Every Artifact adapter (the CLI/daemon store and the UI writer) asks this
 * owner whether a proposed body may replace the stored one, then commits it with
 * the revision it read (Artifact CAS). The immutable subject is everything except
 * the lifecycle fields and validated append-only Storage retry receipts; the lifecycle is
 *
 *   open -> approved -> executing -> executed | failed
 *   open -> executing            (local person-approved deferred execution)
 *   open -> rejected | canceled
 *   open -> failed               (bound Session exited before a secret answer)
 *   approved -> failed            (definitive pre-execution failure)
 *   approved | executing -> open  (the deciding sign-in was refused before any effect)
 *
 * The signed admitted operands (`actionArgs`) stay immutable during replay.
 * A person's spec-admitted choice lives separately on the decision. Execution
 * validates that choice against the original operands after origin verification.
 * Settlement replaces both inputs with the Action's private review or observation
 * projection (`settleApprovalRequestActionArgs`), never with caller-authored
 * arguments, so no durable history keeps write-only secrets after replay.
 * A new UI Storage retry may append only its settled result; it never changes
 * the original terminal execution or grants replay authority.
 */

type ApprovalRequestStatus = ApprovalRequest['status'];

export function isApprovalResultRouteUnavailableV1(code: string | null | undefined): boolean {
  return code === 'server_unreachable' || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE
    || isMachineRequestReachabilityFailureV1({ rpcErrorCode: code });
}

/** Nothing was sent: the route was away, or the Home refused before forwarding (computer offline, revoked, replaced or missing). A host may send the result again without a person; delivery checks admission again. */
export function canReplayApprovalResultDeliveryV1(delivery: SessionInputAdmissionResultV1): boolean {
  const cause = delivery.status === 'rejected' ? delivery.failureCause : undefined;
  if (cause?.phase === SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1 || isRpcMachineAdmissionUnavailableCause(cause)) return true;
  return Boolean(cause && 'errorCode' in cause && cause.phase === 'approval.result.delivery'
    && isApprovalResultRouteUnavailableV1(cause.errorCode));
}

/**
 * The Home may also have no connection to the computer for a call. An answer may then wait at the Home, and an earlier
 * receipt stands. It never allows a repeat without a person: the computer itself can answer with this code.
 */
export function isApprovalResultRouteAwayV1(code: string | null | undefined): boolean {
  return isApprovalResultRouteUnavailableV1(code) || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE;
}

export function isApprovalResultAgentSignedOutV1(delivery: SessionInputAdmissionResultV1 | undefined): boolean {
  return (delivery?.status === 'held' || delivery?.status === 'rejected')
    && delivery.failureCause?.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT;
}

/** A result not known to have arrived may be sent again by a person; the recorded run never changes with it. */
export function canSendApprovalResultAgainV1(delivery: SessionInputAdmissionResultV1 | undefined): boolean {
  return delivery?.status === 'rejected' || delivery?.status === 'outcomeUnknown' || isApprovalResultAgentSignedOutV1(delivery);
}

/** This attempt says nothing new about an earlier one, which may have arrived. */
export function isApprovalResultRouteRefusalV1(delivery: SessionInputAdmissionResultV1): boolean {
  const cause = delivery.status === 'rejected' ? delivery.failureCause : undefined;
  return Boolean(cause && 'errorCode' in cause && isApprovalResultRouteAwayV1(cause.errorCode));
}

const SETTLED_STATUSES: ReadonlySet<ApprovalRequestStatus> = new Set([
  'rejected',
  'canceled',
  'executed',
  'failed',
  'outcome_unknown',
]);

function isSettled(status: ApprovalRequestStatus): boolean {
  return SETTLED_STATUSES.has(status);
}

/**
 * The operands a settled approval durably keeps: when the Action's spec declares
 * `retainInputOnSettlement`, its private `approvalPresentation.projectInput` of the
 * admitted input, or that input itself without one; otherwise `projectObservationInput`. Review history keeps exactly the declared operands people approved,
 * without widening what shared Action observations disclose. Existing history is
 * read as written. A current input without a declared projection is discarded.
 */
export function settleApprovalRequestActionArgs(request: ApprovalRequest): unknown {
  if (isSettled(request.status)) return request.actionArgs;
  if (typeof request.actionId !== 'string' || !ACTION_ID_SET.has(request.actionId)) return null;
  const actionId = request.actionId as ActionId;
  const spec = getActionSpec(actionId);
  if (actionId === SECRET_REQUEST_ACTION_ID_V1) return null;
  if (requiresLiveApprovalInput(spec, request.actionArgs)) return request.actionArgs;
  if (spec.approvalPresentation?.retainInputOnSettlement && spec.inputSchema.safeParse(request.actionArgs).success) {
    const review = spec.approvalPresentation.projectInput
      ? spec.approvalPresentation.projectInput(request.actionArgs, {
        ...readUsageCoachReviewFacts(request.preview), settlement: true,
      }) : request.actionArgs;
    return spec.approvalPresentation.inputSchema ? spec.approvalPresentation.inputSchema.parse(review) : review;
  }
  return spec.projectObservationInput?.(request.actionArgs) ?? null;
}

/**
 * Whether `input` is the one this request was admitted with. Settlement can drop the operands and keep
 * their digest. Settled history from before that digest cannot be compared; it can no longer run either.
 */
export function matchesApprovalRequestInput(request: ApprovalRequest, input: unknown): boolean {
  if (sameStrictJsonValue(request.actionArgs, input)) return true;
  if (request.v !== 2 || isHistoricalPublishApprovalRequestV2(request) || !isSettled(request.status)) return false;
  return request.requestInputDigest === undefined
    || request.requestInputDigest === computeActionInputApprovalDigestV1(request.actionId, input);
}

/** The decision choice shares the existing terminal secret-projection contract. */
export function settleApprovalRequestDecision(request: ApprovalRequest): ApprovalRequest['decision'] {
  if (request.v !== 2 || request.decision?.narrowedInput === undefined || isSettled(request.status)) return request.decision;
  return { ...request.decision, narrowedInput: projectNativeJsonValueForTransport(
    settleApprovalRequestActionArgs({ ...request, actionArgs: request.decision.narrowedInput }),
  ) };
}

/** Raw replay operands share one lifetime, including the original finite invocation envelope. */
export function settleApprovalRequestReplayInputs(request: ApprovalRequestV2, execution?: ApprovalRequest['execution']): ApprovalRequestV2;
export function settleApprovalRequestReplayInputs(request: StoredApprovalRequestV2, execution?: ApprovalRequest['execution']): StoredApprovalRequestV2;
export function settleApprovalRequestReplayInputs(request: CurrentApprovalRequest, execution?: ApprovalRequest['execution']): CurrentApprovalRequest;
export function settleApprovalRequestReplayInputs(request: ApprovalRequest, execution?: ApprovalRequest['execution']): ApprovalRequest;
export function settleApprovalRequestReplayInputs(request: ApprovalRequest, execution?: ApprovalRequest['execution']): ApprovalRequest {
  if (isSettled(request.status) || isHistoricalPublishApprovalRequestV2(request)) return request;
  const actionArgs = settleApprovalRequestActionArgs(request);
  const decision = settleApprovalRequestDecision(request);
  const { preview: _preview, admittedPresetSecretBindingsV1: _bindings, origin: originalToolOrigin, ...subject } = request;
  const origin = originalToolOrigin && settleTranscriptOrigin(originalToolOrigin);
  const preview = request.v === 2 && isRequesterAppSessionAccessV1(request) ? { requesterAppSessionAccess: true }
    : request.actionId === SECRET_REQUEST_ACTION_ID_V1 && request.preview && typeof request.preview === 'object'
    && 'sessionSecretRequestInstance' in request.preview && typeof request.preview.sessionSecretRequestInstance === 'string'
    ? { sessionSecretRequestInstance: request.preview.sessionSecretRequestInstance } : undefined;
  // Confidential fill keeps its declared value-free request; its schema also
  // admits the same private review while pending, with no confidential value.
  const keptArgs = request.actionId === 'computer.secret.fill' || request.actionId === 'browser.automation.secret.fill'
    ? request.actionArgs : actionArgs;
  const settled = {
    ...subject, actionArgs: keptArgs, decision,
    ...(origin ? { origin } : {}), ...(preview ? { preview } : {}),
  };
  if (settled.v !== 2 || request.v !== 2) return settled;
  const settledReceiptV1 = projectApprovalReceiptFacts(request, execution);
  const requestInputDigest = request.requestInputDigest
    ?? computeActionInputApprovalDigestV1(request.actionId, request.actionArgs);
  const executionOriginV1 = settleApprovalExecutionOriginReplayInputsV1(request.executionOriginV1);
  const automaticChecks = request.automaticChecks;
  const humanDecision = automaticChecks?.humanDecision;
  const { admittedSessionRolesV1: _sessionRoles, startedCrewRunRow: _crewRow, startedCrewRunRole: _crewRole,
    admittedSessionBirthSettings: _birthSettings, ...receiptSubject } = settled;
  return { ...receiptSubject, requestInputDigest, executionOriginV1,
    ...(request.launchProfile ? { launchProfile: projectApprovedLaunchProfileReceiptV1(request.launchProfile) } : {}),
    ...(Object.keys(settledReceiptV1).length ? { settledReceiptV1 } : {}),
    ...(automaticChecks ? { automaticChecks: { ...automaticChecks,
      ...(humanDecision ? { humanDecision: settleApprovalRequestDecision({ ...request, decision: humanDecision }) } : {}) } } : {}) };
}

function settleTranscriptOrigin(origin: NonNullable<ApprovalRequest['origin']>): NonNullable<ApprovalRequest['origin']> {
  const { toolInput, ...binding } = origin;
  const digest = !origin.messageId && !origin.parentMessageId && !origin.toolCallId
    ? digestApprovalTranscriptToolInputV1(toolInput) : undefined;
  return digest ? { ...binding, toolInputDigest: digest } : binding;
}

function projectApprovalReceiptFacts(request: ApprovalRequestV2, execution: ApprovalRequest['execution']) {
  const storageRetryRefs = projectStorageRetryRefs(request, execution);
  const reply = request.actionId === 'discussion.reply' && request.executionOriginV1.discussionReplyReturn
    ? DiscussionReplyInputV1Schema.safeParse(request.actionArgs) : null;
  const acquire = request.actionId === MANAGED_ACQUIRE_ACTION_ID_V1 ? ManagedAcquireInputV1Schema.safeParse(request.actionArgs) : null;
  const terminal = isMachineTerminalOpenOrRestartActionIdV1(request.actionId)
    ? getActionSpec(request.actionId).inputSchema.safeParse(request.actionArgs) : null;
  const service = request.actionId === 'localServices.launcher.start'
    ? DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(request.actionArgs) : null;
  const serviceName = service?.success ? readLocalServiceDeclarationName(service.data.declaration) : null;
  const fileEdit = isFileEditorMutationActionId(request.actionId) ? readFileEditorApprovalReview(request.preview) : undefined;
  const pluginObligationKey = readPluginPublicationApprovalSubject(request)?.localId;
  const pending = request.actionId === 'plugins.install' ? readPluginInstallApprovalPendingReview(request.preview) : null;
  const development = pending ? developmentPluginInstallApprovalIdentityV1(pending, request.executionOriginV1) : null;
  const boardUpsert = request.actionId === 'session.board.item.upsert' && request.origin?.kind === 'transcript_tool_call'
    ? projectSessionBoardUpsertReceiptBindingV1(request.actionArgs) : undefined;
  return {
    ...projectApprovalArtifactReceiptFactsV1(request),
    ...(boardUpsert ? { boardUpsert } : {}),
    ...(storageRetryRefs ? { storageRetryRefs } : {}),
    ...(reply?.success && reply.data.localId && reply.data.replyTarget.kind === 'message'
      ? { discussionReply: { localId: reply.data.localId, messageId: reply.data.replyTarget.messageId } } : {}),
    ...(acquire?.success && readManagedAcquireSessionStartV1(acquire.data.agentStart) ? { managedAgentStartHomeId: acquire.data.selection.homeId } : {}),
    ...(terminal?.success ? { terminalMemberDigest: digestMachineTerminalMemberV1(terminal.data as Record<string, unknown>) } : {}),
    ...(service?.success ? { serviceStart: { machineId: service.data.machineId, targetId: service.data.targetId,
      ...(serviceName ? { name: serviceName } : {}) } } : {}),
    ...(fileEdit ? { fileEdit: { path: fileEdit.path, ...(fileEdit.resolution ? { resolution: fileEdit.resolution } : {}) } } : {}),
    ...(pluginObligationKey ? { pluginObligationKey } : {}),
    ...(pending ? { pluginInstall: { pendingChangeId: pending.pendingChangeId, reviewDigest: digestPluginInstallApprovalReviewV1(pending),
      ...(development ? { developmentIdentityDigest: digestPluginInstallDevelopmentIdentityV1(development) } : {}) } } : {}),
  };
}

/** A new retry uses the settled failure and the already admitted operand set. */
function projectStorageRetryRefs(request: ApprovalRequestV2, execution: ApprovalRequest['execution']) {
  if (execution?.ok !== true) return undefined;
  const trash = request.actionId === 'machines.storage.trash.move';
  if (!trash && request.actionId !== 'machines.storage.deleteNow') return undefined;
  const result = PileApplyResultStoredV1Schema.safeParse(execution.result);
  if (!result.success || result.data.mode !== (trash ? 'trash' : 'delete')) return undefined;
  const admitted = resolveApprovalRequestExecutionInput(request);
  if (!admitted.ok) return undefined;
  const input = (trash ? MachineStorageTrashMoveInputV1Schema : MachineStorageDeleteNowInputV1Schema).safeParse(admitted.input);
  if (!input.success || input.data.machineId !== request.executionOriginV1.machineId) return undefined;
  const unsuccessful = new Set(result.data.outcomes.filter(outcome => outcome.status !== 'moved' && outcome.status !== 'deleted')
    .map(outcome => outcome.itemId));
  return input.data.items.filter(({ ref }) => unsuccessful.has(ref.itemId))
    .map(({ ref: { itemId, path } }) => ({ itemId, path }));
}

/** Input admission only, shared by the transition writer and the replay executor. */
export function resolveApprovalRequestExecutionInput(request: ApprovalRequest):
  | Readonly<{ ok: true; input: unknown }>
  | Readonly<{ ok: false; errorCode: 'invalid_parameters'; error: 'invalid_parameters' }> {
  if (request.v === 2 && request.actionId === PROJECT_PREPARE_ACTION_ID_V1
    && request.automaticChecks?.humanApprovalRequired === false
    && !(request.decision?.kind === 'approve' && request.decision.authority === 'present_user')) {
    const { consentScope, expectedEffectDigest, ...requestedSetupInput } = readRecord(request.actionArgs);
    // The preview stages this-time consent for a possible person override. The
    // request digest identifies any scope added by the preview, while keeping
    // an exact setup consent that was already part of the admitted invocation.
    if (consentScope === 'thisTime' && expectedEffectDigest !== undefined
      && request.requestInputDigest === computeActionInputApprovalDigestV1(PROJECT_PREPARE_ACTION_ID_V1, requestedSetupInput)) {
      return { ok: true, input: requestedSetupInput };
    }
  }
  if (request.v !== 2 || request.decision?.narrowedInput === undefined) return { ok: true, input: request.actionArgs };
  const spec = typeof request.actionId === 'string' && ACTION_ID_SET.has(request.actionId)
    ? getActionSpec(request.actionId as ActionId) : null;
  if (request.decision.kind === 'approve' && request.decision.authority === 'present_user' && spec?.approvalNarrowing) {
    const narrowed = spec.approvalNarrowing.narrow(request.actionArgs, request.decision.narrowedInput);
    const admitted = narrowed === null ? null : spec.inputSchema.safeParse(narrowed);
    if (admitted?.success) return { ok: true, input: admitted.data };
  }
  return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
}

function isOmittedJsonObjectMember(value: unknown): boolean {
  return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

function normalizeDurableLeaf(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'function' || typeof value === 'symbol' || value === undefined) return null;
  return value;
}

function unwrapToJson(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return (value as { toJSON: () => unknown }).toJSON();
  }
  return value;
}

/** Compare the JSON both adapters actually persist (absent and `undefined` fields agree). */
function durablyEqual(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return left === right;
  const a = unwrapToJson(left);
  const b = unwrapToJson(right);
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return normalizeDurableLeaf(a) === normalizeDurableLeaf(b);
  }
  const aArr = Array.isArray(a);
  if (aArr !== Array.isArray(b)) return false;
  if (aArr) {
    const leftItems = a as readonly unknown[];
    const rightItems = b as readonly unknown[];
    if (leftItems.length !== rightItems.length) return false;
    for (let i = 0; i < leftItems.length; i += 1) {
      const li = leftItems[i];
      const ri = rightItems[i];
      if (li === ri) continue;
      if (!durablyEqual(normalizeDurableLeaf(li), normalizeDurableLeaf(ri))) return false;
    }
    return true;
  }
  const leftRec = a as Readonly<Record<string, unknown>>;
  const rightRec = b as Readonly<Record<string, unknown>>;
  const leftKeys = Object.keys(leftRec);
  const rightKeys = Object.keys(rightRec);
  let leftPresent = 0;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    const lv = leftRec[key];
    if (isOmittedJsonObjectMember(lv)) continue;
    leftPresent += 1;
    if (!Object.prototype.hasOwnProperty.call(rightRec, key)) return false;
    const rv = rightRec[key];
    if (isOmittedJsonObjectMember(rv)) return false;
    if (lv !== rv && !durablyEqual(lv, rv)) return false;
  }
  let rightPresent = 0;
  for (let i = 0; i < rightKeys.length; i += 1) {
    if (!isOmittedJsonObjectMember(rightRec[rightKeys[i]!])) rightPresent += 1;
  }
  return leftPresent === rightPresent;
}

function noticeBucketKey(notice: Readonly<{ code: string; automationId?: string; triggerId?: string }>): string {
  return `${notice.code}:${notice.automationId ?? ''}:${notice.triggerId ?? ''}`;
}

function immutableSubject(request: ApprovalRequest, actionArgs: unknown): Readonly<Record<string, unknown>> {
  const {
    status: _status,
    updatedAtMs: _updatedAtMs,
    decision: _decision,
    execution: _execution,
    delivery: _delivery,
    actionArgs: _actionArgs,
    storageRetryResults: _storageRetryResults,
    automaticChecks: _automaticChecks,
    ...subject
  } = request;
  const automatic = request.v === 2 ? request.automaticChecks : undefined;
  return { ...subject, actionArgs, ...(automatic ? { automaticChecks: {
    selected: automatic.selected, subjects: automatic.subjects, selectionStatus: automatic.selectionStatus,
    humanApprovalRequired: automatic.humanApprovalRequired,
  } } : {}) };
}

/** Admission facts and answered decisions survive every pending continuation. */
function preservesAutomaticChecks(existing: ApprovalRequest, next: ApprovalRequest): boolean {
  const prior = existing.v === 2 ? existing.automaticChecks : undefined;
  const following = next.v === 2 ? next.automaticChecks : undefined;
  return preservesApprovalAutomaticChecksV1(prior, following);
}

export function preservesApprovalAutomaticChecksV1(
  prior: import('./approvalAutomaticChecks.js').ApprovalAutomaticChecksV1 | undefined,
  following: import('./approvalAutomaticChecks.js').ApprovalAutomaticChecksV1 | undefined,
): boolean {
  if (!prior || !following) return prior === following;
  if (prior.humanDecision && !durablyEqual(prior.humanDecision, following.humanDecision)) return false;
  if (prior.results.length && !durablyEqual(prior.results, following.results)) return false;
  if (prior.notices !== following.notices && prior.notices.length > 0) {
    let noticeBuckets: Map<string, typeof following.notices[number][]> | undefined;
    for (let i = 0; i < prior.notices.length; i += 1) {
      const notice = prior.notices[i]!;
      const sameIndex = i < following.notices.length ? following.notices[i] : undefined;
      if (sameIndex !== undefined && (sameIndex === notice || durablyEqual(sameIndex, notice))) continue;
      if (!noticeBuckets) {
        noticeBuckets = new Map();
        for (const candidate of following.notices) {
          const key = noticeBucketKey(candidate as Readonly<{ code: string; automationId?: string; triggerId?: string }>);
          const list = noticeBuckets.get(key);
          if (list) list.push(candidate);
          else noticeBuckets.set(key, [candidate]);
        }
      }
      const candidates = noticeBuckets.get(noticeBucketKey(notice as Readonly<{ code: string; automationId?: string; triggerId?: string }>));
      if (!candidates || !candidates.some(candidate => candidate === notice || durablyEqual(candidate, notice))) return false;
    }
  }
  if (prior.runs !== following.runs && prior.runs.length > 0) {
    let runBuckets: Map<string, typeof following.runs[number][]> | undefined;
    for (let i = 0; i < prior.runs.length; i += 1) {
      const run = prior.runs[i]!;
      const sameIndex = i < following.runs.length ? following.runs[i] : undefined;
      if (sameIndex !== undefined && (sameIndex === run || durablyEqual(sameIndex, run))) continue;
      if (!runBuckets) {
        runBuckets = new Map();
        for (const candidate of following.runs) {
          const key = actionAutomationTriggerKeyV1(candidate);
          const list = runBuckets.get(key);
          if (list) list.push(candidate);
          else runBuckets.set(key, [candidate]);
        }
      }
      const candidates = runBuckets.get(actionAutomationTriggerKeyV1(run));
      if (!candidates || !candidates.some(candidate => candidate === run || durablyEqual(candidate, run))) return false;
    }
  }
  if (prior.consents.length !== following.consents.length) return false;
  if (prior.consents !== following.consents && prior.consents.length > 0) {
    let consentBuckets: Map<string, typeof following.consents[number][]> | undefined;
    for (let i = 0; i < prior.consents.length; i += 1) {
      const consent = prior.consents[i]!;
      const consentKey = actionAutomationTriggerKeyV1(consent);
      const sameIndex = following.consents[i]!;
      if (actionAutomationTriggerKeyV1(sameIndex) === consentKey && (consent.decision === 'pending' || sameIndex === consent || durablyEqual(sameIndex, consent))) continue;
      if (!consentBuckets) {
        consentBuckets = new Map();
        for (const candidate of following.consents) {
          const key = actionAutomationTriggerKeyV1(candidate);
          const list = consentBuckets.get(key);
          if (list) list.push(candidate);
          else consentBuckets.set(key, [candidate]);
        }
      }
      const candidates = consentBuckets.get(consentKey);
      if (!candidates || !candidates.some(candidate => consent.decision === 'pending' || candidate === consent || durablyEqual(candidate, consent))) return false;
    }
  }
  if (prior.phase === 'passed' || prior.phase === 'refused') return durablyEqual(prior, following);
  if (prior.phase === 'checking' && following.phase === 'consent') return false;
  if (prior.phase === 'override' && following.phase !== 'override' && following.phase !== 'passed') return false;
  return true;
}

export type ApprovalRequestTransitionDecision =
  | Readonly<{ ok: true; changed: boolean }>
  | Readonly<{ ok: false; errorCode: 'subject_mismatch'; error: 'approval_request_subject_mismatch' }>
  | Readonly<{ ok: false; errorCode: 'invalid_transition'; error: 'approval_request_invalid_transition' }>;

const SUBJECT_MISMATCH = {
  ok: false,
  errorCode: 'subject_mismatch',
  error: 'approval_request_subject_mismatch',
} as const;

const INVALID_TRANSITION = {
  ok: false,
  errorCode: 'invalid_transition',
  error: 'approval_request_invalid_transition',
} as const;

/** An empty admitted selection can settle in the person's existing execution claim. */
export function canClaimOpenApprovalRequestV2(request: StoredApprovalRequestV2): boolean {
  const checks = request.automaticChecks;
  return request.status === 'open' && request.approval?.flow === 'deferred' && !request.requesterConfirmation
    && (!checks || checks.phase === 'consent' && checks.humanApprovalRequired && !checks.humanDecision && checks.selected.length === 0);
}

/**
 * The Ask that a refused approval leaves behind. The approval is withdrawn with the choice it
 * carried, so running the Action needs a new decision. Check results are cleared; the next
 * approval asks for the checks again, and those may count a run that already passed.
 * Null when the request has no such approval, or when no other person's sign-in could run it:
 * a daemon runs a claimed request with its own sign-in, and a live caller waits only once.
 */
export function reopenRefusedApprovalRequestV2(request: ApprovalRequest): StoredApprovalRequestV2 | null {
  if (request.v !== 2 || isHistoricalPublishApprovalRequestV2(request)
    || request.status !== 'approved' && request.status !== 'executing'
    || request.decision?.kind !== 'approve' || request.approval?.flow !== 'deferred' || request.requesterConfirmation
    || request.status === 'executing' && resolveApprovalExecutor(request).kind !== 'app'
      && !isDiscussionTaskReturnApproval(request)) return null;
  const { decision: _decision, automaticChecks, ...ask } = request;
  if (!automaticChecks) return { ...ask, status: 'open' };
  const { humanDecision: _humanDecision, ...checks } = automaticChecks;
  return { ...ask, status: 'open', automaticChecks: checks.humanApprovalRequired
    ? { ...checks, phase: 'consent', runs: [], results: [] }
    // Only a failed check asked for this approval; its results still stand.
    : { ...automaticChecks, phase: 'override' } };
}

/**
 * Decide whether `next` may replace the stored `existing` request. `changed:
 * false` is an idempotent repeat of a non-claiming write; an identical
 * `executing` write is refused so a second executor can never believe it won the
 * effect claim.
 */
export function decideApprovalRequestTransition(
  existing: ApprovalRequest,
  next: ApprovalRequest,
  options?: Readonly<{ expectedStatus?: ApprovalRequest['status'] }>,
): ApprovalRequestTransitionDecision {
  if (options?.expectedStatus !== undefined && existing.status !== options.expectedStatus) return INVALID_TRANSITION;
  if (next.status === 'open' && options?.expectedStatus === existing.status && next.updatedAtMs >= existing.updatedAtMs) {
    const reopened = reopenRefusedApprovalRequestV2(existing);
    if (reopened && durablyEqual({ ...reopened, updatedAtMs: next.updatedAtMs }, next)) return { ok: true, changed: true };
  }
  const settling = !isSettled(existing.status) && isSettled(next.status);
  const expected = settling ? settleApprovalRequestReplayInputs(existing, next.execution) : existing;
  if (!durablyEqual(immutableSubject(expected, expected.actionArgs), immutableSubject(next, next.actionArgs))) {
    return SUBJECT_MISMATCH;
  }
  if (settling && existing.v === 2 && next.v === 2 && !isHistoricalPublishApprovalRequestV2(existing)
    && next.execution?.receiptDetailsDigest && !matchesAdmittedApprovalFailureReceiptV1(existing, next.execution)) {
    return SUBJECT_MISMATCH;
  }
  if (!preservesAutomaticChecks(expected, next)) return SUBJECT_MISMATCH;
  if (existing.status === 'open') {
    if (next.v === 2 && next.decision?.narrowedInput !== undefined
      && (next.status !== 'approved' || !resolveApprovalRequestExecutionInput(next).ok)) return SUBJECT_MISMATCH;
  } else if (!durablyEqual(expected.decision, next.decision)) {
    return SUBJECT_MISMATCH;
  }
  let nextV2ValidCache: boolean | undefined;
  const isNextV2Valid = (): boolean => (nextV2ValidCache ??= ApprovalRequestV2Schema.safeParse(next).success);
  const storageRetryUnchanged = durablyEqual(existing.storageRetryResults, next.storageRetryResults);
  const isStorageRetryReceipt = !storageRetryUnchanged
    && existing.v === 2 && next.v === 2
    && existing.status === 'executed' && next.status === 'executed'
    && durablyEqual(existing.execution, next.execution)
    && (next.storageRetryResults?.length ?? 0) > (existing.storageRetryResults?.length ?? 0)
    && durablyEqual(existing.storageRetryResults ?? [], next.storageRetryResults?.slice(0, existing.storageRetryResults?.length ?? 0))
    && isNextV2Valid();
  if (!storageRetryUnchanged && !isStorageRetryReceipt) return SUBJECT_MISMATCH;
  const deliveryUnchanged = durablyEqual(existing.delivery, next.delivery);
  const checkDeliveryReceipt = () => existing.v === 2 && next.v === 2
    && isSettled(existing.status) && next.status === existing.status
    && next.delivery !== undefined
    && (existing.delivery === undefined || canSendApprovalResultAgainV1(existing.delivery))
    && durablyEqual(existing.execution, next.execution)
    && durablyEqual(existing.automaticChecks, next.automaticChecks)
    && storageRetryUnchanged
    && isNextV2Valid();
  const isDeliveryReceipt = !deliveryUnchanged && checkDeliveryReceipt();
  if (!deliveryUnchanged && !isDeliveryReceipt) return SUBJECT_MISMATCH;
  if (existing.status === next.status && existing.updatedAtMs === next.updatedAtMs && durablyEqual(existing, next)) {
    return existing.status === 'executing' ? INVALID_TRANSITION : { ok: true, changed: false };
  }
  let nextUpdateValidCache: boolean | undefined;
  const isNextUpdateValid = (): boolean => (nextUpdateValidCache ??= ApprovalRequestUpdateSchema.safeParse(next).success);
  // A decision outside the stored-request reader's update schema is refused here, never committed unreadable.
  const isOpenDecision = existing.status === 'open'
    && (next.status === 'approved' || next.status === 'rejected' || next.status === 'canceled')
    && (next.v !== 2 || isNextUpdateValid());
  const isAutomaticPendingDecision = existing.v === 2 && next.v === 2
    && existing.status === 'open' && next.status === 'open'
    && existing.automaticChecks !== undefined && next.automaticChecks !== undefined
    && isNextV2Valid();
  const isAutomaticRefusal = existing.v === 2 && next.v === 2 && existing.status === 'open'
    && next.status === 'failed' && next.automaticChecks?.phase === 'refused'
    && next.execution?.ok === false && next.execution.effectAttempted === false;
  const isSecretTargetExit = existing.v === 2 && next.v === 2 && existing.status === 'open'
    && options?.expectedStatus === 'open' && isUnansweredSessionSecretTargetFailureV1(next)
    && isNextV2Valid();
  // Only current V2 carries the executing claim. Released ApprovalRequestV1
  // has terminal execution results, but no intermediate `executing` state.
  const isOpenExecutionClaim = existing.v === 2 && next.v === 2
    && next.status === 'executing'
    && options?.expectedStatus === 'open' && canClaimOpenApprovalRequestV2(existing)
    && next.decision?.authority === 'present_user' && next.decision.narrowedInput === undefined
    && isNextUpdateValid();
  const isApprovedExecution = existing.v === 2
    && next.v === 2
    && next.status === 'executing'
    && (existing.status === 'approved' || isOpenExecutionClaim)
    && isApprovalRequestExecutionApproved(next)
    && next.execution === undefined;
  // A definitive replay-currentness/context failure happens before an Action
  // effect starts, so it settles an approved V2 request directly.
  const isApprovedPreExecutionFailure = existing.v === 2
    && existing.status === 'approved'
    && next.v === 2
    && (next.status === 'failed' || next.status === 'outcome_unknown')
    && isApprovalRequestExecutionApproved(next)
    && next.execution?.ok === false;
  // Released V1 has no replay authority or executing claim; the decision owner
  // may only close an approved V1 request with the fixed non-effectful stale
  // tombstone.
  const isLegacyApprovedStaleFailure = existing.v === 1
    && existing.status === 'approved'
    && next.v === 1
    && next.status === 'failed'
    && next.decision?.kind === 'approve'
    && next.execution?.ok === false
    && next.execution.errorCode === 'approval_stale'
    && next.execution.error === 'approval_stale';
  const isExecutingTerminal = existing.v === 2
    && existing.status === 'executing'
    && next.v === 2
    && (next.status === 'executed' || next.status === 'failed' || next.status === 'outcome_unknown')
    && isApprovalRequestExecutionApproved(next)
    && next.execution !== undefined
    // Cancellation owns only unclaimed custody. The writer may have re-read
    // an execution claim after the canceling caller read `approved`.
    && !(next.execution.errorCode === 'approval_canceled' && next.execution.effectAttempted === false);
  const isSecondOpinionPublicationRetry = existing.v === 2 && next.v === 2
    && existing.status === 'executing' && options?.expectedStatus === 'executing' && next.status === 'approved'
    && isRequesterAppSecondOpinionV1(existing) && isApprovalRequestExecutionApproved(next)
    && next.execution === undefined && isNextUpdateValid();
  // Read-back may settle the original admitted worker link, but can never
  // grant another effect claim or rewrite its subject, decision or start time.
  const isWorkspaceLinkReadBack = existing.v === 2 && next.v === 2
    && isWorkspaceSyncRelationshipWriteActionId(existing.actionId)
    && existing.status === 'outcome_unknown' && existing.execution !== undefined && next.execution !== undefined
    && existing.execution.effectAttempted !== false
    && next.execution.effectAttempted === existing.execution.effectAttempted
    && next.execution.executedAtMs === existing.execution.executedAtMs
    && (next.status === 'executed' && next.execution.ok === true
      || next.status === 'failed' && next.execution.ok === false);
  if (
    (!isOpenDecision
      && !isAutomaticPendingDecision
      && !isAutomaticRefusal
      && !isSecretTargetExit
      && !isApprovedExecution
      && !isApprovedPreExecutionFailure
      && !isLegacyApprovedStaleFailure
      && !isExecutingTerminal
      && !isSecondOpinionPublicationRetry
      && !isWorkspaceLinkReadBack
      && !isStorageRetryReceipt
      && !isDeliveryReceipt
      && !(deliveryUnchanged && checkDeliveryReceipt()))
    || next.updatedAtMs < existing.updatedAtMs
  ) {
    return INVALID_TRANSITION;
  }
  return { ok: true, changed: true };
}
