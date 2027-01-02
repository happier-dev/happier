import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { MANAGED_LIFECYCLE_PENDING } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SessionAttachmentHandleV1 } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure, projectActionFailureCauseV1, projectUnexpectedActionFailureV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { supportsSessionMessageInputJsonSchema } from '@happier-dev/protocol/actions/actionInputJsonSchemaValidation';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { hasUnsupportedParticipantTeamMessageContentV1, normalizeParticipantRecipientRoutingIdentityV1, readParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { buildTrustedHostSessionInputAdmissionV1, buildUnavailableSessionInputTargetFailureV1, projectSessionMessageTurnFailureV1, rejectUnavailableSessionInputV1, supportsAccountPendingForSessionInput, type SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isApprovalResultRouteAwayV1 } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { isHostApprovalResultInputV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import { readSessionMessageReply } from '@/sync/api/session/sessionMessageReplyApi';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import { readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { PrepareComposerAttachmentsForDispatch } from '@/sync/ops/pendingMessageComposerAdmission';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { isSessionWithoutRequesterSignInCauseV1, refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { MachineAvailabilityDiagnosticV1Schema, readMachineAvailabilityDiagnosticV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { isSessionInputHandoffOfflineRefusal } from '@happier-dev/protocol/actions/executor/session/inputHandoff';
import { isSessionMachineNotSharedV1, refuseSessionMachineNotSharedV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { isMachineAwayUntilOwnDeviceStartsIt, isMachineStartedByWaitingInput } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import type { HomeResumeIntent } from '@/sync/domains/session/input/types';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { observeComposerSubmissionCleanup } from '@/sync/domains/transfers/ops/observeComposerSubmissionCleanup';
import { renewLentConnectedAccountsInContext, renewReportedLentConnectedAccountInContext } from '@/sync/ops/connectedAccounts/renewLentConnectedAccounts';
import { resolveSessionMessageMachineId, type readMachineControlTargetForSessionAuthority } from '@/sync/ops/sessionMachineTarget';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { projectServerScopedSessionSendMessageResult, sendSessionMessageWithServerScope, STALE_SESSION_ATTACHMENTS } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { HappyError } from '@/utils/errors/errors';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { captureLazyActionAccountContext, withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';
import { executeAccountHomeCloudAction, isActionMachineMissingAtHome, readActionMachineAtHome } from '@/sync/api/externalActionAccountTransport';
import { randomUUID } from '@/platform/randomUUID';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { endSessionStopHold } from './endSessionStopHold';
import { sessionUnarchiveWithServerScope } from '@/sync/ops/sessionArchive';
import { tellSessionElsewhere } from '@/sync/ops/sessions/tellSessionsElsewhere';
import { createUiAccountAction } from './accountActionDeps';
import { readSessionMessageInputSchema } from './sessionMessageInputSchema';
import { observeSessionAtHome, openSessionAtHome } from './openSessionAtHome';

export type SessionMessageDelivery = (
  args: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0],
  homeResume?: HomeResumeIntent,
  onAdmittedStartRefusal?: (refusal: ActionExecuteFailure) => void,
) => ReturnType<NonNullable<ActionExecutorDeps['sessionSendMessage']>>;

export function projectSessionMessageTarget({ session, target }: Awaited<ReturnType<typeof readMachineControlTargetForSessionAuthority>>) {
  const metadata = readSessionOwnerMetadataView(session);
  const processStartTime = metadata?.hostProcessStartTimeMs;
  const processFingerprint = metadata?.hostProcessInstanceFingerprint;
  const machineId = resolveSessionMessageMachineId(session, target);
  return { sessionId: session.id, machineId, replacementContinuation: session.replacementContinuation, runtimePlacement: session.runtimePlacement, encryptionMode: session.encryptionMode, archived: session.archivedAt != null,
    stopped: session.active === false, start: session[SESSION_OWNER_METADATA_PROJECTION], metadata,
    stopHold: metadata ? readSessionExplicitStopV1FromMetadata(metadata) : null,
    isRecipient: isSessionAccessRecipient(session.access, session.accessLevel),
    hostOccurrence: [metadata?.hostPid ?? null, typeof processStartTime === 'number' ? processStartTime : null,
      typeof processFingerprint === 'string' ? processFingerprint : null] as const };
}

/** Starts work that can only be sent to a running Session, through the Home's Resume request. */
export async function startSessionAtHomeForImmediateWork({ account, target, signal, renew }: Readonly<{
  account: LazyActionAccountContext;
  target: ReturnType<typeof projectSessionMessageTarget>;
  signal?: AbortSignal;
  renew: boolean;
}>) {
  const { sessionId, machineId, stopHold } = target;
  if (!machineId) return isSessionMachineNotSharedV1({ role: target.isRecipient ? 'recipient' : 'owner', machineId })
    ? refuseSessionMachineNotSharedV1()
    : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable:session.open' } as const;
  if (renew) {
    const refusal = await renewLentConnectedAccountsInContext(account, target, signal);
    if (refusal) return refusal;
  }
  return openSessionAtHome({
    account, sessionId, machineId, signal, requireRunning: true,
    onAccepted: () => endSessionStopHold({ accountLifetime: account.accountOnlyLifetime, sessionId, seen: stopHold }),
  });
}

export function readSessionMessageStartDecision(
  scope: ServerAccountScope,
  { machineId, isRecipient, stopped }: Pick<ReturnType<typeof projectSessionMessageTarget>, 'machineId' | 'isRecipient' | 'stopped'>,
  requestedAction: Parameters<SessionMessageDelivery>[0]['requestedAction'],
  homeResume?: HomeResumeIntent,
  resumedOnReplacement = false,
) {
  const machine = !isRecipient && machineId !== null
    ? resolveServerScopedMachine(storage.getState(), scope.serverId, machineId) : null;
  // Home keeps the message and starts the cloud computer while the sender moves on.
  const pendingForManagedStart = !resumedOnReplacement && (machine?.managedInputRuntime?.state === 'starting'
    || machine?.managedInputRuntime?.wakeState === 'asleep'
    || machine != null && isMachineAwayUntilOwnDeviceStartsIt(scope, machine))
    && requestedAction?.kind !== 'reset_start';
  const reachability = machine ? resolveMachineReachability(scope, machine) : 'unknown';
  const waitsWithoutAuthorization = homeResume === 'queue_only' || homeResume === 'while_reachable';
  const triesForegroundStart = homeResume === 'while_reachable' && stopped && reachability === 'reachable';
  // Guests may not see the owner's computer. Home decides whether it answers.
  const asksForStart = pendingForManagedStart ? !waitsWithoutAuthorization
    : requestedAction?.kind === 'enqueue' ? homeResume === 'when_available'
      : stopped && requestedAction?.kind !== 'reset_start';
  return { machine, pendingForManagedStart, reachability, asksForStart, triesForegroundStart,
    defaultResumeWhenAvailable: waitsWithoutAuthorization ? false : undefined };
}

type AuthoredStructuredInput = Extract<Parameters<SessionMessageDelivery>[0]['authoredInput'], { message: string }>['structuredInput'];

export const preparedSessionMessageTarget = Symbol('preparedSessionMessageTarget');
export type SessionMessageTargetContext = ActionExecutorContext & {
  readonly [preparedSessionMessageTarget]?: Readonly<{
    serverId: string;
    accountId: string;
    endpointUrl: string;
    credentialAuthorityKind: LazyActionAccountContext['credentialAuthorityKind'];
    facts: ReturnType<typeof projectSessionMessageTarget>;
  }>;
};

export async function deliverSessionMessageToAccountPending(
  args: Parameters<SessionMessageDelivery>[0],
  resumeWhenAvailable?: boolean,
  pendingOptions?: Readonly<{ retainForRetry?: true; reviewApplyRetrySelection?: string;
    prepareComposerAttachmentsForDispatch?: PrepareComposerAttachmentsForDispatch }>,
) {
  const { sessionId, message, serverId, recipient, requestedAction, displayText, messageMeta, permissionModeOverride, localId, signal } = args;
  const hostAdmissionOrigin = args.inputAdmission
    ? { kind: 'action' as const, admission: args.inputAdmission }
    : args.callerSurface === 'voice' ? 'voice' as const : undefined;
  const metaOverrides = permissionModeOverride ? { ...messageMeta, permissionMode: permissionModeOverride } : messageMeta;
  return projectServerScopedSessionSendMessageResult(await sendSessionMessageWithServerScope({
    sessionId, message, messageLocalId: localId, serverId, recipient, requestedAction, displayText,
    metaOverrides: args.modelSelection ? withSessionMessageModelSelectionV1(metaOverrides, args.modelSelection) : metaOverrides,
    hostAdmissionOrigin, signal, resumeWhenAvailable, ...pendingOptions, requireOwnBoundKey: args.requireOwnBoundResultKey,
  }));
}

export type SessionMessageComposerSubmission = Readonly<{
    sourceComposerRef: import('@happier-dev/protocol/plugins/ui/composerRef').ComposerRefV1;
    isCurrent: () => boolean;
    /** What is attached, in the host's own words, when the approval is the only place the person sees it. */
    reviewLabel?: string;
    homePictureSubmission?: import('@/sync/api/homeSessionInputPictures').HomeSessionPictureSubmission;
    legacyAttachments?: Readonly<{
      drafts: readonly import('@/components/sessions/attachments/attachmentDraftModel').AttachmentDraft[];
      config: import('@/sync/domains/transfers/ops/uploadSessionAttachment').AttachmentsUploadConfig;
      originalMessage: string;
      onUploadedDraftCheckpoint: (checkpoint: import('@/components/sessions/attachments/uploadAttachmentDraftsToSession').AttachmentTargetUploadedDraftCheckpoint) => Promise<void> | void;
      onUploadedDraftCheckpointStale: (attempt: Readonly<Pick<import('@/components/sessions/attachments/uploadAttachmentDraftsToSession').AttachmentTargetUploadedDraftCheckpoint,
        'target' | 'executionTarget' | 'messageLocalId'>> & Readonly<{
          handles: readonly import('@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1').SessionAttachmentHandleV1[];
        }>) => void;
    }>;
  }>;

/** One Home transport owns delivery, target schema admission and Composer attachment custody. */
export function createSessionMessageDelivery(params: Readonly<{
  account?: LazyActionAccountContext;
  composerSubmission?: SessionMessageComposerSubmission;
  /** A person wrote this message in the App. */
  authoredInApp?: boolean;
  readTarget: (account: LazyActionAccountContext, sessionId: string, signal?: AbortSignal)
    => ReturnType<typeof readMachineControlTargetForSessionAuthority>;
  assertExpectedAccount: (account: Pick<LazyActionAccountContext, 'accountId'>, context?: ActionExecutorContext) => void;
  /** Starts a stopped Session and waits until it answers; what it returns says why it didn't. */
  startStoppedSession: (account: LazyActionAccountContext, stopped: Awaited<ReturnType<typeof readMachineControlTargetForSessionAuthority>>,
    context: ActionExecutorContext, heldLocalId?: string) => Promise<ActionExecuteFailure | null>;
  /** The transport issues the message to this Session and the call waits for its result. */
  onReplyAwaited?: (target: SessionAddress, signal?: AbortSignal) => void;
}>): SessionMessageDelivery {
  const accountContext = params.account;
  const composerSubmission = params.composerSubmission;
  const readAccountSessionControlTarget = params.readTarget;
  const assertExpectedActionAccount = params.assertExpectedAccount;
  return async (args, homeResume, onAdmittedStartRefusal) => {
    const { sessionId, serverId, localId, signal } = args;
    const requiresReplyCustody = args.reply === 'wait' || args.reply === 'return';
    if (composerSubmission && (!composerSubmission.isCurrent() || signal?.aborted)) {
      return { ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired' };
    }
    if (!args.authoredInput) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    // Dispatch has resolved the exact Home. Borrow its Account for
    // reply/input custody; the remote Action still authorizes the
    // resolved target and requester.
    const ownedAccount = !accountContext && serverId
      ? await captureLazyActionAccountContext(serverId, signal) : null;
    const account = accountContext ?? ownedAccount;
    if (!account) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    try {
      if (ownedAccount) assertExpectedActionAccount(account, args.context);
      account.assertCurrent();
      throwIfAborted(signal);
      const { [preparedSessionMessageTarget]: prepared, ...actionContext } = args.context as SessionMessageTargetContext;
      const currentPreparation = prepared?.facts.sessionId === sessionId
        && prepared.serverId === account.serverId && prepared.accountId === account.accountId
        && prepared.endpointUrl === account.endpointUrl && prepared.credentialAuthorityKind === account.credentialAuthorityKind
        ? prepared : undefined;
      let target: ReturnType<typeof projectSessionMessageTarget>;
      let opened: Awaited<ReturnType<typeof readAccountSessionControlTarget>> | undefined;
      try {
        target = currentPreparation && !currentPreparation.facts.replacementContinuation ? currentPreparation.facts
          : projectSessionMessageTarget(opened = await readAccountSessionControlTarget(account, sessionId, signal));
      } catch (error) {
        if (error instanceof SessionSnapshotReadError && error.errorCode === 'not_found') {
          return buildUnavailableSessionInputTargetFailureV1();
        }
        throw error;
      }
      // The Session's own host stores the message, so what the person reads travels with it.
      const authoredInput = args.displayText !== undefined && 'message' in args.authoredInput
        ? { ...args.authoredInput, messageMeta: { ...args.authoredInput.messageMeta, displayText: args.displayText } }
        : args.authoredInput;
      const participantRecipient = args.recipient ?? readParticipantRecipientRoutingIdentityV1(args.messageMeta, 'stored');
      if (participantRecipient && participantRecipient.kind !== 'execution_run' && (
        composerSubmission?.legacyAttachments
        || hasUnsupportedParticipantTeamMessageContentV1(args.messageMeta)
        || 'message' in authoredInput && hasUnsupportedParticipantTeamMessageContentV1({
          [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: authoredInput.structuredInput,
        })
      )) return buildUnavailableSessionInputTargetFailureV1();
      const personAuthoredInApp = params.authoredInApp && actionContext.surface === 'ui' && actionContext.authority === 'present_user';
      if (target.archived) {
        if (!personAuthoredInApp || args.sessionInputSource) {
          return { ok: false, errorCode: 'session_input_archived', error: 'session_input_archived', effectAttempted: false };
        }
        const unarchived = await sessionUnarchiveWithServerScope(sessionId, {
          authority: { scope: account.accountLifetime.scope, request: account.request }, signal,
        });
        if (!unarchived.success) {
          return { ok: false, errorCode: unarchived.code ?? 'action_failed',
            error: unarchived.message ?? unarchived.code ?? 'action_failed', effectAttempted: false };
        }
        account.assertCurrent();
        throwIfAborted(signal);
        if (composerSubmission && !composerSubmission.isCurrent()) {
          return { ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired', effectAttempted: false };
        }
        if (opened) opened = { ...opened, session: { ...opened.session, archivedAt: null } };
      }
      const pictureSubmission = composerSubmission?.homePictureSubmission;
      if (pictureSubmission && (participantRecipient || target.runtimePlacement?.kind !== 'home')) {
        return buildUnavailableSessionInputTargetFailureV1();
      }
      if (target.runtimePlacement?.kind === 'home' && !args.requireOwnBoundResultKey) {
        if (args.sessionInputSource || composerSubmission?.legacyAttachments) {
          return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.message.send' };
        }
        const input = pictureSubmission?.retainedSendInput ?? { ...authoredInput, sessionId };
        await pictureSubmission?.onSendPrepared?.(input);
        const execution = await executeAccountHomeCloudAction({
          account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { ...input, sessionId },
          sessionEncryptionMode: target.encryptionMode, ownerMetadata: target.start?.ownerMetadata, sessionMetadata: target.metadata, personAuthoredInApp,
          requestId: actionContext.actionRequestId ?? randomUUID(),
          context: { ...actionContext, actionCaller: args.actionCaller ?? actionContext.actionCaller }, signal,
        });
        return execution.ok ? execution.result : execution;
      }
      let resumedOnReplacement = false;
      let startReplacement: ((heldLocalId?: string) => Promise<ActionExecuteFailure | null>) | undefined;
      const continuation = target.replacementContinuation;
      if (opened && continuation && personAuthoredInApp
        && homeResume !== 'queue_only' && args.requestedAction?.kind !== 'reset_start') {
        if (continuation.status === 'restricted') return refuseActionOnSessionWithoutRequesterSignInV1();
        if (continuation.status !== 'resume' || (actionContext.externalActionTarget?.kind === 'machine'
          && actionContext.externalActionTarget.machineId !== continuation.machineId)) return buildUnavailableSessionInputTargetFailureV1();
        const basePath = opened.target?.basePath ?? readSessionOwnerMetadataView(opened.session)?.path;
        if (!basePath) return buildUnavailableSessionInputTargetFailureV1();
        if (!opened.session.active) {
          const stopped = { session: opened.session,
            target: { machineId: continuation.machineId, basePath, confidence: 'metadata_direct' as const } };
          startReplacement = async heldLocalId => {
            const refused = await params.startStoppedSession(account, stopped, { ...actionContext, signal }, heldLocalId);
            if (refused) return {
              ...refused,
              details: {
                ...(typeof refused.details === 'object' && refused.details !== null ? refused.details : {}),
                replacementContinuation: continuation,
              },
            };
            if (heldLocalId) return null;
            const readResumingAt = () => {
              const session = storage.getState().sessions[sessionId];
              const scope = account.accountLifetime.scope;
              return typeof session?.serverId === 'string'
                && areServerAccountScopesEqual(getActiveServerAccountScope(), scope)
                && areServerProfileIdentifiersEquivalent(session.serverId, scope.serverId) ? session.resumingAt ?? null : null;
            };
            const wasResuming = readResumingAt() !== null;
            const unavailable = buildUnavailableSessionInputTargetFailureV1();
            const active = await observeSessionAtHome<true | ActionExecuteFailure>({ account, sessionId, machineId: continuation.machineId, signal },
              async (machine, observationSignal) => {
                const resumingEnded = wasResuming && readResumingAt() === null;
                const current = await readAccountSessionControlTarget(account, sessionId, observationSignal).catch(error => {
                  if (error instanceof SessionSnapshotReadError && error.errorCode === 'not_found') return null;
                  throw error;
                });
                if (!current || current.session.archivedAt != null) return unavailable;
                if (current.session.active && !current.session.replacementContinuation) return true;
                if (!current.session.active && resumingEnded) {
                  return { ...unavailable, details: { retryable: true } };
                }
                return machine === 'away' || machine === 'removed' ? unavailable : null;
              });
            return active === true ? null : active;
          };
        }
        target = { ...target, machineId: continuation.machineId, stopped: false };
        resumedOnReplacement = true;
      }
      const { machineId, isRecipient, hostOccurrence } = target;
      const { machine, pendingForManagedStart, reachability, asksForStart, triesForegroundStart, defaultResumeWhenAvailable } =
        readSessionMessageStartDecision(account.accountLifetime.scope, target, args.requestedAction, homeResume, resumedOnReplacement);
      // An ordinary message waits for a Machine that is away, unless the Home itself starts that Machine.
      // One that would join the running turn when it can is as ordinary: without that turn it waits too.
      const ordinarySend = args.requestedAction?.kind === 'enqueue' || args.requestedAction?.kind === 'steer_if_active';
      const mayWaitForMachine = ordinarySend && machine?.managedMachineRef === null;
      const pendingWhileOffline = !resumedOnReplacement && mayWaitForMachine && reachability === 'unreachable';
      // That Machine runs the Session without the person's sign-in, and the Action below would carry it there.
      const startsWithoutSignIn = isMachineStartedByWaitingInput(machine);
      const pendingWithoutSignIn = startsWithoutSignIn && args.requestedAction?.kind !== 'reset_start';
      const authoredByPerson = params.authoredInApp === true && args.context.surface === 'ui';
      const hasUploadedComposerFiles = authoredByPerson && !isRecipient && !target.stopped && 'message' in authoredInput
        && Boolean(authoredInput.structuredInput?.sessionAttachments?.length);
      // While the Session runs, it takes its person's files itself and names them in the message before that waits.
      const takesFiles = (pendingWithoutSignIn || mayWaitForMachine) && !target.stopped;
      // Ordinary Send can use the transport's exact Machine read. Input with a target-schema or upload step
      // still needs to know whether the Home shows the Machine before contacting it.
      const requiresTargetInputApartFromReply = !('message' in authoredInput)
        || authoredInput.structuredInput !== undefined || authoredInput.recipient?.kind === 'execution_run'
        || authoredInput.idempotencyKey !== undefined || authoredInput.forgeEvidence !== undefined
        || args.actionCaller?.kind === 'plugin' || args.sessionInputSource !== undefined
        || args.context.authority === 'account_automation' || composerSubmission?.legacyAttachments !== undefined;
      const requiresTargetInputSchema = requiresReplyCustody || requiresTargetInputApartFromReply;
      const structuredInput = 'message' in authoredInput ? authoredInput.structuredInput : undefined;
      const composerAttachments = structuredInput?.composerAttachments;
      const hasAuthoredComposerAttachments = actionContext.surface === 'ui' && actionContext.authority === 'present_user'
        && (composerSubmission
          ? composerSubmission.sourceComposerRef.kind === 'session' && composerSubmission.sourceComposerRef.sessionId === sessionId
          : personAuthoredInApp)
        && !composerSubmission?.legacyAttachments && !!composerAttachments?.length;
      const checksStoppedMachineVisibility = authoredByPerson && target.stopped && !isRecipient && machineId !== null;
      const stoppedMachineAtHome = checksStoppedMachineVisibility && (requiresTargetInputSchema || startsWithoutSignIn)
        ? await readActionMachineAtHome(account, machineId, signal) : undefined;
      const hiddenByHome = stoppedMachineAtHome?.notFound === true;
      const pendingForHiddenMachine = hiddenByHome && args.requestedAction?.kind === 'enqueue';
      // The Machine starts a stopped Session for any message it is handed, so one that is only queued isn't handed to it.
      const onlyQueued = homeResume === 'queue_only' && target.stopped;
      // The Home keeps the original Send if the computer disconnects before answering.
      const pendingForStoppedSession = authoredByPerson && target.stopped
        && mayWaitForMachine && !requiresTargetInputSchema
        && (homeResume === 'when_available' || homeResume === 'while_reachable');
      // A finished approval's answer may wait at its own Home for an away computer, a cloud computer included.
      const isApprovalResult = isHostApprovalResultInputV1({ authority: args.context.authority,
        actionCaller: args.actionCaller, localId });
      // The Home derives the queued sender from the Account, so its envelope carries no requester of its own.
      const approvalResultAdmission = isApprovalResult ? buildTrustedHostSessionInputAdmissionV1('mcp') : undefined;
      const requester = args.context.actionRequestAttributionV1?.requester;
      const approvalResultMayWait = isApprovalResult && args.requestedAction?.kind === 'enqueue'
        && !isRecipient
        && (!args.context.actionRequestAttributionV1
          || requester != null && requester.accountId === account.accountId && requester.serverId === account.serverIdentityId);
      const allowsForgeEvidence = isApprovalResult ? !(pendingForManagedStart || pendingWhileOffline || pendingForHiddenMachine)
        : isRecipient && !pendingForHiddenMachine;
      const humanOrigin = (isRecipient || pendingWithoutSignIn) && args.reply === 'return' && args.returnToSessionId
        && (args.callerSurface ?? actionContext.surface) === 'ui' && actionContext.authority === 'present_user' && !args.inputAdmission
        ? { sessionId: args.returnToSessionId } : undefined;
      // A person's ordinary Ask can use Home's reply ledger during daemon reply recovery.
      const startupAsk = args.reply === 'wait' && target.stopped && !continuation && !isRecipient
        && !requiresTargetInputApartFromReply && !args.inputAdmission && !args.requireOwnBoundResultKey
        && (args.callerSurface ?? actionContext.surface) === 'ui' && actionContext.authority === 'present_user'
        && (args.requestedAction?.kind === 'steer_if_active' || args.requestedAction?.kind === 'send_now')
        && args.modelOverride === undefined && args.providerConnectionId === undefined && args.timeoutSeconds === undefined
        && homeResume !== 'queue_only';
      const hostInputAdmission = (humanOrigin || startupAsk) && buildTrustedHostSessionInputAdmissionV1('ui');
      const homeAdmission = approvalResultAdmission ?? (hostInputAdmission && humanOrigin ? {
        ...hostInputAdmission,
        request: { ...hostInputAdmission.request, replyIntent: { mode: 'return' as const, humanOrigin } },
      } : args.inputAdmission ?? (args.callerSurface === 'agent' && actionContext.surface === 'ui'
        ? buildTrustedHostSessionInputAdmissionV1(args.callerSurface) : undefined));
      const pendingTriageReferences = hasAuthoredComposerAttachments && composerAttachments
        ? composerAttachments.every((await import('../prepareRequesterComposerAttachments')).isTriageEntryAttachment)
        : false;
      const startupAskAdmission = startupAsk && hostInputAdmission ? {
        ...hostInputAdmission,
        request: { ...hostInputAdmission.request, replyIntent: { mode: 'wait' as const } },
      } : undefined;
      const requestedInput = args.authoredInput;
      const canWaitAtHomeOnScopedMachineWith = (admission: typeof homeAdmission, resolvesAtDispatch = false) => account.credentialAuthorityKind === 'account'
        && (!args.actionCaller || args.actionCaller.kind === 'host')
        && (isApprovalResult ? approvalResultMayWait
          : args.context.authority !== 'account_automation' && !args.context.actionRequestAttributionV1)
        && args.context.externalActionTarget?.kind !== 'machine'
        && !args.context.externalActionExecutionAuthorization
        && !args.sessionInputSource && (takesFiles || !composerSubmission?.legacyAttachments)
        && 'message' in requestedInput
        && (allowsForgeEvidence || requestedInput.forgeEvidence === undefined)
        && supportsAccountPendingForSessionInput({ ...requestedInput,
          // The Home is a guest's only way to the Session, and it can't wait: the answer arrives there like any other.
          ...(isRecipient && args.reply !== 'return' ? { reply: undefined, wait: undefined } : {}),
          ...((takesFiles || hasUploadedComposerFiles) && requestedInput.structuredInput
            ? { structuredInput: { ...requestedInput.structuredInput, sessionAttachments: undefined } } : {}),
          ...(pendingTriageReferences ? { preparesComposerAttachments: true }
            : resolvesAtDispatch ? { resolvesComposerAttachmentsAtDispatch: true } : {}),
          request: admission?.request });
      const canWaitAtHomeOnScopedMachine = canWaitAtHomeOnScopedMachineWith(homeAdmission);
      const canWaitAtHome = canWaitAtHomeOnScopedMachine && !pendingTriageReferences;
      const renewal = !isApprovalResult && !args.sessionInputSource && !participantRecipient && 'message' in authoredInput
        && args.requestedAction?.kind !== 'reset_start'
        ? renewReportedLentConnectedAccountInContext(account, target,
          { ...actionContext, actionCaller: args.actionCaller ?? actionContext.actionCaller }, signal)
        : undefined;
      const renewalRefusal = await renewal;
      if (renewalRefusal) return renewalRefusal;
      const isMountedReviewApply = actionContext.retainReviewSessionMessageForRetry === true
        && actionContext.surface === 'ui' && actionContext.authority === 'present_user' && (args.actionCaller ?? actionContext.actionCaller)?.kind === 'host';
      let requesterStructuredInput: AuthoredStructuredInput;
      const renewBeforeHomeStart = async () => {
        if (target.stopped && !isRecipient && !isApprovalResult) {
          return await renewLentConnectedAccountsInContext(account, target, signal);
        }
      };
      const waitAtHome = async (resumeWhenAvailable?: boolean, withFiles?: Pick<typeof args, 'message' | 'messageMeta'>,
        options?: Readonly<{ retainForRetry?: true; inputAdmission?: typeof homeAdmission; dispatchScopedAttachments?: true }>) => {
        const resume = defaultResumeWhenAvailable ?? resumeWhenAvailable;
        if (resume) {
          const refusal = await renewBeforeHomeStart();
          if (refusal) return refusal;
        }
        const meta = withFiles?.messageMeta ?? args.messageMeta;
        const messageMeta = requesterStructuredInput ? {
          ...meta,
          [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: {
            ...requesterStructuredInput,
            ...readRecord(meta?.[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]),
            composerAttachments: requesterStructuredInput.composerAttachments,
          },
        } : meta;
        const waiting = await withActionAccountRequestSignal(account, signal, pendingSignal =>
          deliverSessionMessageToAccountPending({ ...args, ...withFiles, messageMeta, serverId: account.serverId, signal: pendingSignal,
            inputAdmission: options?.inputAdmission ?? homeAdmission },
          resume, { retainForRetry: options?.retainForRetry,
            reviewApplyRetrySelection: isMountedReviewApply ? actionContext.reviewApplyRetrySelection : undefined,
            ...(options?.dispatchScopedAttachments ? {
              prepareComposerAttachmentsForDispatch: async attachments => {
                const { readRequesterComposerAttachments } = await import('../prepareRequesterComposerAttachments');
                const prepared = await readRequesterComposerAttachments({
                  attachments, scope: account.accountLifetime.scope, signal: pendingSignal,
                });
                if (composerSubmission?.isCurrent() === false || !account.accountLifetime.isCurrent() || pendingSignal?.aborted) {
                  throw createActionExecuteFailureError({
                    ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired', effectAttempted: false,
                  });
                }
                return prepared;
              },
            } : {}) })).catch((error: unknown) => {
              const refusal = options?.dispatchScopedAttachments && parseActionExecuteFailure(error instanceof HappyError ? error.cause : error);
              if (refusal) return refusal;
              throw error;
            });
        if (resume && authoredByPerson && 'status' in waiting && waiting.status === 'accepted') {
          endSessionStopHold({ accountLifetime: account.accountOnlyLifetime, sessionId, seen: target.stopHold });
        }
        if (authoredByPerson && pendingWithoutSignIn) tellSessionElsewhere(account.accountOnlyLifetime, sessionId);
        return waiting;
      };
      if (startReplacement) {
        if ((ordinarySend || args.requestedAction?.kind === 'send_now') && canWaitAtHome && !isRecipient
          && !requiresTargetInputSchema && !isApprovalResult) {
          // A replacement may discover that the Agent's old conversation is gone. Resume the
          // waiting original, so the Home can still release it into Continue with history.
          const waiting = await waitAtHome(false);
          if (!('status' in waiting) || waiting.status !== 'accepted' && waiting.status !== 'alreadyAccepted') return waiting;
          const refused = await startReplacement(waiting.localId);
          if (!refused) return waiting;
          onAdmittedStartRefusal?.(refused);
          const errorDetail = normalizeSpawnSessionErrorDetail(
            refused.details && typeof refused.details === 'object' && 'errorDetail' in refused.details
              ? refused.details.errorDetail : undefined,
          ) ?? normalizeSpawnSessionErrorDetail({ kind: 'launch_error', code: refused.errorCode, message: refused.error });
          return { status: 'failed', localId: waiting.localId, code: 'resume_failed', admissionResult: waiting,
            ...(errorDetail ? { errorDetail } : {}) };
        }
        const refused = await startReplacement();
        if (refused) return refused;
      }
      // The Session takes the person's files; the message then names each by the handle it got for it.
      const uploadFiles = async (executionMachineId: string, structuredInput: AuthoredStructuredInput) => {
        const files = composerSubmission?.legacyAttachments;
        if (!files) return null;
        if (!localId) return { ok: false as const, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        const { uploadSessionMessageAttachmentDrafts } = await import('@/components/sessions/attachments/uploadSessionMessageAttachmentDrafts');
        const uploaded = await uploadSessionMessageAttachmentDrafts({
          target: { serverId: account.serverId, accountId: account.accountId, sessionId },
          executionTarget: { serverId: account.serverId, machineId: executionMachineId },
          drafts: files.drafts, config: files.config,
          onUploadedDraftCheckpoint: files.onUploadedDraftCheckpoint,
          messageLocalId: localId, ...(signal ? { signal } : {}),
          isCurrent: () => account.accountLifetime.isCurrent() && composerSubmission.isCurrent(),
        });
        if (!uploaded) return rejectUnavailableSessionInputV1('session.message.composer_attachment_upload');
        if ('ok' in uploaded) return uploaded;
        const { reconcileBrowserContextPictures } = await import('@/sync/domains/session/input/browserContext');
        const { appendPictureStepNotes } = await import('@/components/sessions/attachments/pictureStepNotes');
        return { message: appendPictureStepNotes(files.originalMessage, files.drafts),
          structuredInput: { v: 1 as const, ...structuredInput, sessionAttachments: uploaded.map(attachment => attachment.attachmentHandle),
            ...(structuredInput?.browserContext ? { browserContext: reconcileBrowserContextPictures(structuredInput.browserContext, uploaded) } : {}) } };
      };
      const forgetStaleFiles = (executionMachineId: string, handles: readonly SessionAttachmentHandleV1[]) => {
        if (localId) composerSubmission?.legacyAttachments?.onUploadedDraftCheckpointStale({
          target: { serverId: account.serverId, accountId: account.accountId, sessionId },
          executionTarget: { serverId: account.serverId, machineId: executionMachineId }, messageLocalId: localId, handles,
        });
      };
      // The running Session takes the files first, so the waiting message no longer depends on their upload.
      const waitWithFiles = async (executionMachineId: string, resumeWhenAvailable?: boolean, taken?: Awaited<ReturnType<typeof uploadFiles>>) => {
        const structuredInput = args.authoredInput && 'message' in args.authoredInput ? args.authoredInput.structuredInput : undefined;
        const files = taken ?? await uploadFiles(executionMachineId, structuredInput);
        if (files && !('message' in files)) return files;
        const waiting = await waitAtHome(resumeWhenAvailable, files ? { message: files.message,
          messageMeta: { ...args.messageMeta, [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: files.structuredInput } } : undefined);
        if (files && 'ok' in waiting && waiting.errorCode === STALE_SESSION_ATTACHMENTS) {
          forgetStaleFiles(executionMachineId, files.structuredInput.sessionAttachments);
        }
        return waiting;
      };
      const queueApprovalResult = async () => {
        // A cloud computer's own route would have started it for this message; the Home does so instead.
        const queued = await waitAtHome(machine?.managedMachineRef && !pendingWithoutSignIn && target.stopped ? true : undefined);
        // Only the exact Run's Pending receipt can settle a Run result.
        if (!('ok' in queued) || queued.errorCode !== 'session_input_idempotency_conflict' || !localId
          || args.recipient?.kind === 'execution_run') return queued;
        const arrival = await readConflictingSessionMessageArrival({ scope: account.accountLifetime.scope, sessionId, localId,
          message: args.message, isCurrent: account.accountLifetime.isCurrent });
        return arrival === 'arrived' ? { status: 'alreadyAccepted' as const, localId }
          : arrival === 'absent' ? { status: 'outcomeUnknown' as const, localId, code: queued.errorCode } : queued;
      };
      if (isApprovalResult && args.requireOwnBoundResultKey) return await queueApprovalResult();
      if (isApprovalResult && canWaitAtHome && (machine === null || pendingWhileOffline || pendingWithoutSignIn)) {
        return await queueApprovalResult();
      }
      const queueIfAway = (errorCode: string | null | undefined) => isApprovalResult && canWaitAtHome
        && isApprovalResultRouteAwayV1(errorCode) ? queueApprovalResult() : null;
      // The requester can prepare a Task without access to the shared Session's computer.
      const sharedTaskCanWait = isRecipient && machineId === null && pendingTriageReferences;
      const scopedAttachmentsCanWait = hasAuthoredComposerAttachments && (!isRecipient || sharedTaskCanWait) && !participantRecipient
        && !requiresReplyCustody && args.requestedAction?.kind !== 'reset_start'
        && (args.callerSurface === undefined || args.callerSurface === 'ui')
        && structuredInput?.sessionAttachments === undefined && structuredInput?.reviewComments === undefined
        && composerAttachments?.every(attachment => attachment.content === undefined && attachment.forgeEvidence === undefined
          && !readSessionInputForgeEvidenceAttachmentV1(attachment.value))
        && canWaitAtHomeOnScopedMachineWith(homeAdmission, true);
      // Foreign Task-only sends keep their existing Pending preparation.
      const canDispatchScopedAttachments = (placement: Parameters<typeof isMachineStartedByWaitingInput>[0]) =>
        isMachineStartedByWaitingInput(placement)
        && (!pendingTriageReferences || placement?.access?.custodian.accountId === account.accountId);
      const resumeAfterRenewal = defaultResumeWhenAvailable !== false;
      const waitWithScopedAttachments = () => waitAtHome(
        renewal ? resumeAfterRenewal : asksForStart ? true : undefined, undefined, { dispatchScopedAttachments: true });
      if (!isRecipient && scopedAttachmentsCanWait && canDispatchScopedAttachments(stoppedMachineAtHome ? stoppedMachineAtHome.machine : machine)) {
        return await waitWithScopedAttachments();
      }
      if (renewal && canWaitAtHome) {
        // The renewed grant can end the running process. Home can keep the input across that transition.
        return takesFiles && machineId ? await waitWithFiles(machineId, resumeAfterRenewal) : await waitAtHome(resumeAfterRenewal);
      }
      // The Home carries the message to a scoped Session without lending the person's sign-in.
      if (pendingTriageReferences && canWaitAtHomeOnScopedMachine && machineId && args.requestedAction?.kind !== 'reset_start'
        && (pendingWithoutSignIn || isMachineStartedByWaitingInput(stoppedMachineAtHome?.machine))) {
        if (target.stopped && !onlyQueued) {
          // The running Session prepares the Task before the Home can take the message.
          const started = await startSessionAtHomeForImmediateWork({ account, target, signal, renew: !isRecipient && !isApprovalResult });
          if (!started.ok) return started;
          if (composerSubmission?.isCurrent() === false || !account.accountLifetime.isCurrent() || signal?.aborted) {
            return { ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired' };
          }
          return await waitAtHome(false);
        }
        return await waitAtHome(asksForStart ? true : undefined);
      }
      const waitsWithSharedTask = sharedTaskCanWait && scopedAttachmentsCanWait;
      if (!isApprovalResult && (canWaitAtHome || waitsWithSharedTask)
        && (isRecipient || pendingForManagedStart || pendingWhileOffline || pendingForHiddenMachine || pendingWithoutSignIn
          || pendingForStoppedSession || onlyQueued)) {
        if (takesFiles && machineId) return await waitWithFiles(machineId, asksForStart ? true : undefined);
        const waiting = waitsWithSharedTask ? await waitWithScopedAttachments()
          : await waitAtHome((isRecipient || pendingForManagedStart || pendingWhileOffline || pendingForStoppedSession || pendingWithoutSignIn)
            && asksForStart ? true : undefined);
        if (triesForegroundStart && !pendingWithoutSignIn && 'status' in waiting
          && (waiting.status === 'accepted' || waiting.status === 'alreadyAccepted')) {
          const stopped = opened ?? await readAccountSessionControlTarget(account, sessionId, signal);
          const refused = await params.startStoppedSession(account, stopped, { ...actionContext, signal }, waiting.localId);
          if (!refused) return waiting;
          onAdmittedStartRefusal?.(refused);
          const errorDetail = normalizeSpawnSessionErrorDetail(
            refused.details && typeof refused.details === 'object' && 'errorDetail' in refused.details
              ? refused.details.errorDetail : undefined,
          ) ?? normalizeSpawnSessionErrorDetail({ kind: 'launch_error', code: refused.errorCode, message: refused.error });
          return { status: 'failed', localId: waiting.localId, code: 'resume_failed', admissionResult: waiting,
            ...(errorDetail ? { errorDetail } : {}) };
        }
        const start = args.context.hostReviewedChild?.preparedChildren?.find(child => child.role === 'managed-wake');
        if (start && pendingForManagedStart && asksForStart && 'status' in waiting && waiting.status === 'accepted') {
          // The Home has the message. A start that fails here leaves it waiting, and the computer's page says why.
          await args.context.hostReviewedChild?.invoke(start).catch(() => undefined);
        }
        // The Home keeps it. Whether the Session starts for a guest is up to its owner's computer, so nobody can call it sent yet.
        return isRecipient && target.stopped && 'status' in waiting && waiting.status === 'accepted'
          ? { status: 'held' as const, localId: waiting.localId, code: 'session_input_target_unavailable' as const } : waiting;
      }
      // The Home knew before the app that this Machine is away. It handed the message to nobody, so it waits there.
      const waitsAfterRefusal = (refusal: Pick<ActionExecuteFailure, 'errorCode' | 'details' | 'failureCause' | 'effectAttempted'>) => {
        if (isApprovalResult || !canWaitAtHome || !ordinarySend || refusal.errorCode !== 'target_unavailable'
          || refusal.effectAttempted === true) return false;
        const cause = refusal.failureCause;
        return cause?.phase === 'machines.managed.wake' && 'nativeErrorReason' in cause && cause.nativeErrorReason === MANAGED_LIFECYCLE_PENDING
          || MachineAvailabilityDiagnosticV1Schema.safeParse(refusal.details).data?.reason === 'machine_offline';
      };
      if (!isApprovalResult && isSessionMachineNotSharedV1({ role: isRecipient ? 'recipient' : 'owner', machineId })) return refuseSessionMachineNotSharedV1();
      const unavailableMachine = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } as const;
      if (!machineId || hiddenByHome) return unavailableMachine;
      // The Home didn't take it, and the transport would refuse it. Say so before anything is read or uploaded there.
      if (startsWithoutSignIn) return refuseActionOnSessionWithoutRequesterSignInV1();
      // The exact Action route can learn this before the App's Machine list. The Home can still take the message.
      const waitAfterSignInRefusal = async (refusal: Pick<ActionExecuteFailure, 'effectAttempted' | 'failureCause'>,
        files?: Awaited<ReturnType<typeof uploadFiles>>) => {
        if (args.requestedAction?.kind === 'reset_start' || refusal.effectAttempted !== false
          || !isSessionWithoutRequesterSignInCauseV1(refusal.failureCause)) return null;
        if (scopedAttachmentsCanWait) {
          const placement = stoppedMachineAtHome ?? await readActionMachineAtHome(account, machineId, signal).catch(() => null);
          // Keep the Send's typed refusal when the extra Machine read fails.
          if (!placement && !pendingTriageReferences) return null;
          if (placement && canDispatchScopedAttachments(placement.machine)) return waitWithScopedAttachments();
        }
        if (!canWaitAtHomeOnScopedMachine) return null;
        if (isApprovalResult) return queueApprovalResult();
        const resume = asksForStart ? true : undefined;
        return composerSubmission?.legacyAttachments ? waitWithFiles(machineId, resume, files) : waitAtHome(resume);
      };
      // Relay the validated authored variant, not its local text/metadata projection.
      const authoredTargetInput = { ...authoredInput, sessionId };
      let input = authoredTargetInput;
      const context: ActionExecutorContext = { ...actionContext, actionCaller: args.actionCaller ?? args.context.actionCaller,
        serverId: account.serverId, runtimeAccountId: account.accountId,
        externalActionTarget: { kind: 'machine', machineId } };
      const activeSessionId = !target.stopped && !isRecipient && !isApprovalResult
        && !args.sessionInputSource && args.requestedAction?.kind !== 'reset_start' ? sessionId : undefined;
      const execute = createUiAccountAction({ account, ...(activeSessionId ? { activeSessionId } : {}) });
      const nameUnavailableMachine = (failure: ActionExecuteFailure): ActionExecuteFailure => {
        if (failure.errorCode !== 'target_unavailable' || !(
          args.reply === 'return' && actionContext.surface === 'ui'
          || isSessionInputHandoffOfflineRefusal(context, failure)
        )) return failure;
        const diagnostic = readMachineAvailabilityDiagnosticV1(failure.details);
        if (!diagnostic) return failure;
        const namedMachine = machine ?? resolveServerScopedMachine(storage.getState(), account.serverId, machineId);
        const machineDisplayName = getMachineDisplayName(namedMachine);
        return machineDisplayName ? { ...failure, details: { diagnostic, machineDisplayName } } : failure;
      };
      const projectObservedReply = async (
        reply: Awaited<ReturnType<typeof readSessionMessageReply>>, localId: string, scope: ServerAccountScope,
      ): Promise<SessionMessageSendResultV1 | undefined> => {
        account.assertCurrent();
        throwIfAborted(signal);
        if (reply.status !== 'available' || reply.progress.mode !== 'wait') return undefined;
        const { outcome } = reply.progress;
        if (!outcome) return undefined;
        if (outcome.kind === 'failed') {
          return projectSessionMessageTurnFailureV1(outcome, localId);
        }
        if (!('result' in outcome)) return { status: 'replied', localId, outcome };
        if (outcome.result.sessionId !== sessionId) return undefined;
        const { messageId } = outcome.result;
        const transcript = await readSessionTranscriptForAction({ context, sessionId, messageId, roles: ['assistant'], signal,
          ...(reply.sidechainId ? { scope: 'sidechain', sidechainId: reply.sidechainId } : {}) }, scope);
        account.assertCurrent();
        throwIfAborted(signal);
        const text = transcript.ok ? transcript.items[0]?.text : undefined;
        if (text === undefined) return undefined;
        const messageRef = { kind: 'session' as const, session: { serverId: account.serverId, sessionId }, messageId };
        return { status: 'replied', localId, outcome: outcome.kind === 'answer'
          ? { kind: 'answer', text, messageRef } : { kind: 'cancelled', partialText: text, messageRef } };
      };
      let advertisedInputSchema: object | undefined;
      if (requiresReplyCustody) {
        // Overlap independent machine capability HTTP read and target input-schema RPC while keeping capability refusal precedence first.
        const [machinesOutcome, schemaOutcome] = await Promise.allSettled([
          withActionAccountRequestSignal(account, signal, ownedSignal => readMachineRows({
            readTransport: account.readTransport, request: (path, init) => account.request(path, { ...init, signal: ownedSignal }),
            machineIds: [machineId], signal: ownedSignal })),
          readSessionMessageInputSchema({ account, sessionId, hostOccurrence, machineId, context, signal }),
        ]);
        if (machinesOutcome.status === 'rejected') throw machinesOutcome.reason;
        account.assertCurrent();
        throwIfAborted(signal);
        const row = machinesOutcome.value.get(machineId);
        const machine = row?.revokedAt === null && row.replacedByMachineId === null ? row : null;
        if (!supportsMachineOperationProtocolCapabilityV1(machine?.operationProtocolCapabilities, 'sessionMessageReply')) {
          if (!machine || !startupAskAdmission || !canWaitAtHomeOnScopedMachineWith(startupAskAdmission)) {
            return { ok: false, errorCode: 'session_input_target_update_required', error: 'session_input_target_update_required' };
          }
          // Keep the daemon's exact start refusal whenever it can own the Ask.
          const admission = await waitAtHome(true, undefined, { inputAdmission: startupAskAdmission });
          if (!('status' in admission) || admission.status !== 'accepted' && admission.status !== 'alreadyAccepted') return admission;
          const scope = account.accountLifetime.scope;
          const reply = await readSessionMessageReply({ scope, sessionId, localId: admission.localId, signal, waitForSettlement: true });
          return await projectObservedReply(reply, admission.localId, scope)
            ?? { ok: false, errorCode: 'session_reply_unavailable', error: 'session_reply_unavailable', details: { admission } };
        }
        if (schemaOutcome.status === 'rejected') {
          throwIfAborted(signal);
          account.assertCurrent();
          const refusal = normalizeActionExecutorThrownError(schemaOutcome.reason, 'session.message.input_schema');
          if (args.reply === 'return' && actionContext.surface === 'ui' && refusal.errorCode === 'target_unavailable') {
            return nameUnavailableMachine({ ok: false, ...refusal });
          }
          return { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable',
            failureCause: projectActionFailureCauseV1(schemaOutcome.reason, 'session.message.input_schema') };
        }
        advertisedInputSchema = schemaOutcome.value;
        account.assertCurrent();
        throwIfAborted(signal);
        if (!supportsSessionMessageInputJsonSchema(advertisedInputSchema, input)) {
          return { ok: false, errorCode: 'session_input_target_update_required', error: 'session_input_target_update_required' };
        }
      } else if (requiresTargetInputSchema) {
        try {
          advertisedInputSchema = await readSessionMessageInputSchema({ account, sessionId, hostOccurrence, machineId, context, signal });
        } catch (error) {
          throwIfAborted(signal);
          account.assertCurrent();
          const refusal = normalizeActionExecutorThrownError(error, 'session.message.input_schema');
          const queued = isApprovalResult ? await queueIfAway(refusal.errorCode) : null;
          if (queued) return queued;
          // Only the schema read ran, so the Send itself has had no effect.
          const waiting = await waitAfterSignInRefusal({ ...refusal, effectAttempted: false });
          if (waiting) return waiting;
          if (waitsAfterRefusal(refusal)) return await waitWithFiles(machineId, asksForStart ? true : undefined);
          if (personAuthoredInApp && !isApprovalResult) {
            // Only the schema read ran. A lost read receipt leaves Send unadmitted.
            if (isActionOutcomeUnknownErrorCodeV1(refusal.errorCode)) {
              return { ...refusal, ...projectUnexpectedActionFailureV1(false), effectAttempted: false };
            }
            return { ok: false, ...refusal, effectAttempted: false };
          }
          if (isSessionInputHandoffOfflineRefusal(context, refusal)) {
            return nameUnavailableMachine({ ok: false, ...refusal, effectAttempted: false });
          }
          return { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable',
            failureCause: refusal.failureCause };
        }
        account.assertCurrent();
        throwIfAborted(signal);
        if (!supportsSessionMessageInputJsonSchema(advertisedInputSchema, input)) {
          return { ok: false, errorCode: 'session_input_target_update_required', error: 'session_input_target_update_required' };
        }
      }
      if ((personAuthoredInApp || composerSubmission) && 'message' in input && input.structuredInput?.composerAttachments?.length) {
        const attachments = input.structuredInput.composerAttachments;
        try {
          const { prepareRequesterComposerAttachments } = await import('../prepareRequesterComposerAttachments');
          const prepared = await withActionAccountRequestSignal(account, signal, readSignal =>
            prepareRequesterComposerAttachments({ attachments, scope: account.accountLifetime.scope, machineId,
              signal: readSignal, account, machineAtHome: stoppedMachineAtHome }));
          if (composerSubmission?.isCurrent() === false || !account.accountLifetime.isCurrent() || signal?.aborted) {
            return { ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired' };
          }
          if (prepared.some((attachment, index) => attachment !== attachments[index])) {
            const { RawIngressStructuredInputV1Schema } = await import('@happier-dev/protocol/runtime/input/structuredInputV1');
            requesterStructuredInput = RawIngressStructuredInputV1Schema.parse({ ...input.structuredInput, composerAttachments: prepared });
            input = { ...input, structuredInput: requesterStructuredInput };
          }
        } catch (error) {
          const failure = parseActionExecuteFailure(error instanceof HappyError ? error.cause : error);
          if (failure) return failure;
          throw error;
        }
      }
      // Only a running Session takes files; the message alone would start it, but the files go first.
      if (localId && composerSubmission?.legacyAttachments && 'message' in input && target.stopped) {
        const refused = await params.startStoppedSession(account, await readAccountSessionControlTarget(account, sessionId, signal),
          { ...context, ...(signal ? { signal } : {}) });
        if (refused) return refused;
      }
      let files: Awaited<ReturnType<typeof uploadFiles>> = null;
      if ('message' in input) {
        files = await uploadFiles(machineId, input.structuredInput);
        if (files && !('message' in files)) return files;
        if (files) input = { ...input, ...files };
      }
      let preparedAttachments: Awaited<ReturnType<typeof import('@/sync/domains/transfers/ops/prepareTargetComposerAttachments').prepareTargetComposerAttachments>> = null;
      if (composerSubmission && 'message' in input && input.structuredInput?.composerAttachments?.length) {
        if (!localId || !composerSubmission.isCurrent() || signal?.aborted) {
          return { ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired' };
        }
        const { prepareTargetComposerAttachments } = await import('@/sync/domains/transfers/ops/prepareTargetComposerAttachments');
        preparedAttachments = await prepareTargetComposerAttachments({
          attachments: input.structuredInput.composerAttachments,
          sourceComposerRef: composerSubmission.sourceComposerRef,
          targetComposerRef: { kind: 'session', sessionId },
          executionTarget: { serverId: account.serverId, machineId },
          messageLocalId: localId, signal, isCurrent: () => account.accountLifetime.isCurrent() && composerSubmission.isCurrent(),
        });
        if (!preparedAttachments) return rejectUnavailableSessionInputV1('session.message.composer_attachment_prepare');
        const { RawIngressStructuredInputV1Schema } = await import('@happier-dev/protocol/runtime/input/structuredInputV1');
        input = { ...input, structuredInput: RawIngressStructuredInputV1Schema.parse({
          ...input.structuredInput, composerAttachments: preparedAttachments.attachments,
        }) };
        if (!composerSubmission.isCurrent() || !account.accountLifetime.isCurrent() || signal?.aborted) {
          await observeComposerSubmissionCleanup(preparedAttachments.releaseOnRejection);
          return { ok: false, errorCode: 'session_account_scope_retired', error: 'session_account_scope_retired' };
        }
      }
      if (input !== authoredTargetInput && advertisedInputSchema && !supportsSessionMessageInputJsonSchema(advertisedInputSchema, input)) {
        await observeComposerSubmissionCleanup(preparedAttachments?.releaseOnRejection);
        return { ok: false, errorCode: 'session_input_target_update_required', error: 'session_input_target_update_required' };
      }
      const onReplyAwaited = args.reply === 'wait' ? params.onReplyAwaited : undefined;
      const executionContext = onReplyAwaited ? {
        ...context,
        onTransportIssued: () => {
          context.onTransportIssued?.();
          // Let physical dispatch proceed before starting playback. Acceptance is still pending.
          queueMicrotask(() => onReplyAwaited({ serverId: account.serverId, sessionId }, signal));
        },
      } : context;
      let result: Awaited<ReturnType<typeof execute>>;
      try {
        result = await execute({ actionId: 'session.message.send', input, context: executionContext, ...(signal ? { signal } : {}) });
      } catch (error) {
        const queued = isApprovalResult ? await queueIfAway(normalizeActionExecutorThrownError(error).errorCode) : null;
        if (queued) return queued;
        throw error;
      }
      const failure = ActionExecuteFailureSchema.safeParse(result);
      if (checksStoppedMachineVisibility && !requiresTargetInputSchema && (
        isActionMachineMissingAtHome(result)
        || failure.success && failure.data.effectAttempted !== true
          && (failure.data.errorCode === 'access_denied' || failure.data.errorCode === 'target_unavailable'
            || failure.data.errorCode === 'machine_unavailable' || failure.data.errorCode === 'admission_unavailable')
          && !waitsAfterRefusal(failure.data)
          && (await readActionMachineAtHome(account, machineId, signal)).notFound
      )) {
        // An exact miss leaves the message untouched. Home's waiting-input admission can say whether it may wait.
        return canWaitAtHome && args.requestedAction?.kind === 'enqueue' ? await waitAtHome() : unavailableMachine;
      }
      const receiptLost = failure.success && failure.data.effectAttempted !== false
        && isActionOutcomeUnknownErrorCodeV1(failure.data.errorCode);
      if (receiptLost && localId && canWaitAtHome && isMountedReviewApply
        && !requiresReplyCustody && !isRecipient && !composerSubmission && 'message' in input) {
        const arrival = await readConflictingSessionMessageArrival({ scope: account.accountLifetime.scope, sessionId, localId,
          message: input.message, isCurrent: account.accountLifetime.isCurrent }).catch(() => undefined);
        account.assertCurrent();
        throwIfAborted(signal);
        if (arrival === 'arrived') return { status: 'alreadyAccepted' as const, localId };
        if (arrival !== 'different') return await waitAtHome(undefined, undefined, { retainForRetry: true });
      }
      if (args.reply === 'wait' && localId && receiptLost) {
        // The original input can still be settling when the Action receipt is lost.
        const scope = account.accountLifetime.scope;
        const reply = await readSessionMessageReply({ scope, sessionId, localId, signal, waitForSettlement: true });
        const settlement = await projectObservedReply(reply, localId, scope);
        if (settlement) return settlement;
      }
      if (receiptLost && localId && canWaitAtHome && !isApprovalResult && !requiresReplyCustody
        && !isRecipient && 'message' in input) {
        // A computer may have stored this exact input before its Action receipt was lost.
        // Reuse Home's pending road with the same local ID so either case settles once.
        const waiting = await waitWithFiles(machineId, asksForStart ? true : undefined, files);
        if ('status' in waiting ? waiting.status !== 'outcomeUnknown'
          : waiting.errorCode !== 'session_input_idempotency_conflict') return waiting;
        const arrival = await readConflictingSessionMessageArrival({ scope: account.accountLifetime.scope, sessionId, localId,
          message: input.message, includeRetainedInput: true, signal,
          recipient: participantRecipient ? normalizeParticipantRecipientRoutingIdentityV1(participantRecipient) : null,
          isCurrent: account.accountLifetime.isCurrent }).catch(() => undefined);
        account.assertCurrent();
        throwIfAborted(signal);
        return arrival === 'arrived' ? { status: 'alreadyAccepted' as const, localId } : waiting;
      }
      const queued = failure.success ? await queueIfAway(failure.data.errorCode) : null;
      if (queued) return queued;
      if (failure.success && waitsAfterRefusal(failure.data)) return await waitWithFiles(machineId, asksForStart ? true : undefined, files);
      const waiting = failure.success ? await waitAfterSignInRefusal(failure.data, files) : null;
      if (waiting) return waiting;
      if (failure.success && failure.data.errorCode === STALE_SESSION_ATTACHMENTS
        && composerSubmission?.legacyAttachments && localId && 'message' in input) {
        forgetStaleFiles(machineId, input.structuredInput?.sessionAttachments ?? []);
        await observeComposerSubmissionCleanup(preparedAttachments?.releaseOnRejection);
        return result;
      }
      const { SessionMessageSendResultV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
      const receipt = answerReader(SessionMessageSendResultV1Schema).safeParse(result);
      if (preparedAttachments && receipt.success && (receipt.data.status === 'rejected'
        || receipt.data.status === 'alreadyAccepted' || receipt.data.status === 'replied')) {
        await observeComposerSubmissionCleanup(preparedAttachments.releaseOnRejection);
      }
      return failure.success ? nameUnavailableMachine(failure.data) : receipt.success ? receipt.data : result;
    } finally {
      ownedAccount?.dispose();
    }
  };
}
