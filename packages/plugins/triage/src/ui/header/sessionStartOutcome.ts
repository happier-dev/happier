import { defineProtocolJsonValue, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/plugin-sdk/protocol';
import { readTaskTakeRefusalCopyV1, type TriageSessionHandoffResultV1 } from '@happier-dev/triage-protocol/v1';

import { canRetryTriageOutsideTakeV1, type TriageStartEntrySessionInputV1, type TriageStartEntrySessionResultV1 } from '../../actions/entrySessionProtocol.js';
import { TRIAGE_SEVERAL_TASKS_COPY_V1, TRIAGE_TASK_TAKEN_FIRST_COPY_V1, readTriageStoppedTakeCodeV1, readTriageTaskChoicesV1 } from '../list/bulkSessionOutcome.js';
import { TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } from '../../sourceResourceFailure.js';
import type { TriageEntrySessionStartPhaseV1 } from '../../sessions/entrySessionStartController.js';
import type { TriageNewSessionFailureV1 } from './newSessionSeedCommand.js';

export function readTriageCreationResumeV1(result: TriageStartEntrySessionResultV1):
  Extract<NonNullable<TriageStartEntrySessionInputV1['resume']>, { phase: 'creationPending' }> | undefined {
  if (result.type !== 'creationPending' && !(result.type === 'creationFailed'
    && (result.preparedReviewWorkspace !== undefined || result.committedSessionId !== undefined))) return undefined;
  return {
    phase: 'creationPending',
    ...(result.taskStart === undefined ? {} : { taskStart: result.taskStart }),
    ...(result.preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace: result.preparedReviewWorkspace }),
  };
}

/**
 * A Session id or a resumable creation answers for the logical start.
 * An early refusal only answers for its dispatch, not an earlier lost reply.
 * Both single and bulk controllers use this before releasing unknown custody.
 */
export function resolvesTriageUnknownSessionStartV1(result: TriageStartEntrySessionResultV1): boolean {
  return readTriageCreationResumeV1(result) !== undefined
    || result.type === 'linkPending'
    || result.type === 'openPending'
    || result.type === 'linked'
    || result.type === 'opened';
}

/** The source refused because the pull request got new commits after the page read it: the page reads it again. */
export function isTriageReviewOfMovedPullRequestV1(result: TriageStartEntrySessionResultV1): boolean {
  return result.type === 'workspacePreparationFailed' && result.failure?.codes[0] === 'observedHeadMoved';
}

/**
 * What a press is allowed to tell the reader, and the ONE place it is decided.
 *
 * A control whose press reports nothing is not really pressable: every arm the
 * orchestrator can settle on — a Session that exists but is not linked, one that
 * is linked but did not open, a creation whose outcome is genuinely unknown —
 * leaves the reader holding a different next move, and collapsing them into
 * silence or one shrug is what made the earlier header untestable as a product
 * surface.
 *
 * `opened` says nothing on purpose: the host has already navigated to the
 * Session, so the notice would be addressed to a screen the reader has left.
 * `choosing` says nothing for the same reason — the host's own New Session
 * surface is what they are looking at.
 *
 * It projects; it does not retry. `resumeEntrySessionStart` owns the phase
 * retries — reached by pressing the same action again, which the controller's
 * retained custody turns into a resume of the same Session rather than a second
 * one — and a notice that offered its own would be a second retry policy.
 */

export type TriageEntrySessionNoticeV1 = Readonly<{
  tone: 'muted' | 'warning' | 'danger' | 'attention';
  labelKey: string;
  label: string;
  /** A dispatched start must be retried with its retained identity. */
  retrySameStart?: true;
  /** Values the translated `labelKey` takes (the Session a send names); `label` already carries them in English. */
  labelParams?: Readonly<Record<string, string>>;
  failureCode?: string;
  failureDetails?: ProtocolJsonValue;
  failure?: TriageNewSessionFailureV1;
  /** The separate repository-hosting sign-in the notice offers to open; pressing the action again then retries. */
  hostingSignIn?: NonNullable<TriageNewSessionFailureV1['hostingSignIn']>;
}>;

/** Who a send went to, so its notice can name the Session (N13); the caller resolves the name from it. */
export type TriageEntrySessionNoticeContextV1 = Readonly<{ sessionName?: string }>;

const SELECTED_SESSION_NAME_V1 = 'the selected Session';

/** A notice about one existing Session, named by the caller's resolved title or "the selected Session". */
function sessionNotice(
  tone: TriageEntrySessionNoticeV1['tone'],
  labelKey: string,
  label: string,
  context: TriageEntrySessionNoticeContextV1 | undefined,
  failure?: TriageNewSessionFailureV1,
): TriageEntrySessionNoticeV1 {
  const session = context?.sessionName ?? SELECTED_SESSION_NAME_V1;
  return Object.freeze({ ...notice(tone, labelKey, label.replace('{session}', session), failure), labelParams: { session } });
}

/** The existing Session a phase sends to, when it names one: the caller reads its title for the notice. */
export function readTriageEntrySessionNoticeSessionV1(
  phase: TriageEntrySessionStartPhaseV1,
): Readonly<{ serverId: string; sessionId: string }> | undefined {
  if (phase.kind !== 'handoffSettled') return undefined;
  const handoff = phase.result.handoff;
  if (handoff.kind === 'sendResult') return handoff.session;
  if (handoff.kind === 'composed' && handoff.destination.kind === 'existing') return handoff.destination.session;
  const start = phase.result.result;
  return start !== undefined && 'sessionAddress' in start ? start.sessionAddress : undefined;
}

export function readTriageEntrySessionTaskChoicesV1(phase: TriageEntrySessionStartPhaseV1) {
  const start = phase.kind === 'settled' ? phase.result : phase.kind === 'handoffSettled' ? phase.result.result : undefined;
  if (start?.type !== 'linkPending') return null;
  const choices = readTriageTaskChoicesV1(start);
  return choices === null ? null : { sessionId: start.sessionId, serverId: start.sessionAddress?.serverId, choices };
}

function notice(
  tone: TriageEntrySessionNoticeV1['tone'],
  labelKey: string,
  label: string,
  failure?: TriageNewSessionFailureV1,
): TriageEntrySessionNoticeV1 {
  return Object.freeze({ tone, labelKey, label, ...(failure === undefined ? {} : { failure }) });
}

const REJECTION_NOTICE_V1: Readonly<Record<
  Extract<TriageStartEntrySessionResultV1, Readonly<{ type: 'rejected' }>>['reason'],
  TriageEntrySessionNoticeV1
>> = Object.freeze({
  existingSessionRequiresReferenceOnlyMode: notice(
    'warning',
    'plugins.triage.surface.session.rejected.existingSession',
    'This action needs its own working directory, so it cannot run in a session that already exists.',
  ),
  referenceOnlyModeRequiresReferenceOnlyWorkspace: notice(
    'warning',
    'plugins.triage.surface.session.rejected.referenceOnly',
    'This action does not work in a checkout, so it was not started in one.',
  ),
  pullRequestModeRequiresPreparedWorkspace: notice(
    'warning',
    'plugins.triage.surface.session.rejected.preparedWorkspace',
    'This action needs a review workspace prepared by the source, and none was.',
  ),
  pullRequestWorkspaceEntryMismatch: notice(
    'warning',
    'plugins.triage.surface.session.rejected.preparedWorkspaceEntryMismatch',
    'The selected review workspace did not belong to this pull request, so nothing was started.',
  ),
  repositoryModeRequiresSelectedProject: notice(
    'warning',
    'plugins.triage.surface.session.rejected.selectedProject',
    'This action needs the project you selected, and no project came back with your choice.',
  ),
  orchestrationRequiresNewSessionWithEntryInput: notice(
    'warning',
    'plugins.triage.surface.session.rejected.orchestration',
    'Orchestrate this needs a new session, your prompt and the attached issue.',
  ),
  orchestrationRequiresComputer: notice(
    'warning',
    'plugins.triage.surface.session.rejected.orchestrationRequiresComputer',
    'Choose a computer to orchestrate or start a session without the panel.',
  ),
});

function unknownCreationNotice(): TriageEntrySessionNoticeV1 {
  return {
    ...notice(
      'warning',
      'plugins.triage.surface.session.creationUnknown',
      'Happier could not confirm whether this session was created. Pressing again resumes the same one rather than starting a second.',
    ),
    retrySameStart: true,
  };
}

function settledNotice(
  result: TriageStartEntrySessionResultV1,
  reviewLinkPending: boolean,
): TriageEntrySessionNoticeV1 | null {
  switch (result.type) {
    case 'opened':
      return null;
    case 'linked':
      if (result.finalOpen === 'suppressed') return null;
      return notice(
        'warning',
        'plugins.triage.surface.session.linkedNotOpened',
        'The session was created and linked, but it was not opened.',
      );
    case 'linkPending': {
      const take = linkPendingTakeNotice(result);
      if (take !== null) return take;
      if (reviewLinkPending) return notice(
        'warning',
        'plugins.triage.surface.session.reviewLinkPending',
        'The pull request link is not attached yet. Press the Review action again to attach it.',
        result.failure,
      );
      return notice(
        'warning',
        'plugins.triage.surface.session.linkPending',
        'The session was created, but this entry is not linked to it yet. Press the same action again to finish linking.',
        result.failure,
      );
    }
    case 'openPending':
      if (result.retryDelivery === true) return undeliveredNotice(result);
      return notice(
        'warning',
        'plugins.triage.surface.session.openPending',
        'The session was created and linked, but Happier could not open it.',
      );
    case 'creationPending':
      // "Accepted but not yet settled" and "we do not know" are different things
      // to tell somebody deciding whether to press again.
      return result.outcome === 'accepted'
        ? notice(
          'muted',
          'plugins.triage.surface.session.creationAccepted',
          'This session is still being created.',
        )
        : unknownCreationNotice();
    case 'creationFailed': {
      const codes = [result.failureCode, result.failureCause?.errorCode, result.failureCause?.nativeErrorCode]
        .filter((code): code is string => typeof code === 'string');
      const failure = notice(
        'danger',
        'plugins.triage.surface.session.creationFailed',
        'This session could not be created.',
        codes.length === 0 ? undefined : { codes },
      );
      return {
        ...failure,
        failureCode: result.failureCode,
        failureDetails: defineProtocolJsonValue().parse({
          ...(result.failureCause === undefined ? {} : { failureCause: result.failureCause }),
          ...(result.spawnFailure === undefined ? {} : { details: result.spawnFailure }),
        }),
      };
    }
    case 'workspacePreparationFailed':
      if (isTriageReviewOfMovedPullRequestV1(result)) {
        return notice(
          'warning',
          'plugins.triage.surface.session.pullRequestMoved',
          'This pull request has new commits, so nothing was started. Start the review again to review them.',
        );
      }
      if (result.failure?.codes[0] === 'workspaceMismatch') {
        return notice(
          'warning',
          'plugins.triage.surface.session.reviewFolderMismatch',
          'This folder is not a copy of the pull request’s repository, so nothing was started. Choose another folder.',
        );
      }
      // `retryable` asks one question: could this same request, repeated
      // unchanged, succeed later? Saying so is the difference between offering
      // a useful retry and offering one that re-sends known-stale facts.
      return result.retryable
        ? notice(
          'warning',
          'plugins.triage.surface.session.workspaceUnavailable',
          'The workspace could not be prepared just now, so nothing was started. Try again.',
          result.failure,
        )
        : notice(
          'warning',
          'plugins.triage.surface.session.workspaceRefused',
          'No workspace could be prepared for this entry, so nothing was started.',
          result.failure,
        );
    case 'rejected':
      return REJECTION_NOTICE_V1[result.reason];
  }
}

type FailedHandoffSend = Extract<
  Extract<TriageSessionHandoffResultV1, { kind: 'sendResult' }>['result'],
  { status: 'failed' }
>;

function describeFailedHandoffSend(result: FailedHandoffSend, context: TriageEntrySessionNoticeContextV1 | undefined): TriageEntrySessionNoticeV1 {
  switch (result.code) {
    case 'resume_failed': {
      const detail = result.errorDetail;
      const diagnostics = detail === undefined ? [] : [
        'code' in detail ? detail.code : detail.kind,
        'reason' in detail && typeof detail.reason === 'string' ? detail.reason : undefined,
        'uxDiagnostic' in detail ? detail.uxDiagnostic?.code : undefined,
        detail.kind === 'spawn_failure' ? detail.errno : undefined,
        ...(detail.kind === 'launch_error' ? [
          detail.subtype, detail.rpcErrorCode, detail.failureCause?.code, detail.failureCause?.reason, detail.failureCause?.failureReason,
          detail.spawnFailure?.reason, detail.spawnFailure?.errno, detail.profileRefusal?.reason,
          detail.agentIsolationRefusal?.reason, detail.currentnessFailure?.reason,
        ] : []),
        ...(detail.kind === 'provider_error' ? [detail.providerError.code, detail.providerError.reason,
          detail.providerError.savedSecretReason] : []),
      ];
      const failure = { codes: [result.code, ...diagnostics].filter((code): code is string => typeof code === 'string') };
      if (diagnostics.includes('held_by_person')) {
        return describePersonStoppedSend(context, failure);
      }
      return sessionNotice(
        'warning',
        'plugins.triage.surface.session.resumeFailedIn',
        'Couldn’t deliver to {session}: it could not resume. Send it again once it’s running.',
        context,
        failure,
      );
    }
    case 'session_input_turn_failed': {
      const issue = result.runtimeIssueV1;
      return sessionNotice(
        'warning',
        'plugins.triage.surface.session.turnFailedIn',
        'The turn failed in {session}. Check it before sending again.',
        context,
        { codes: [result.code, issue?.code, issue?.failureCause?.code, issue?.failureCause?.reason, issue?.failureCause?.failureReason]
          .filter((code): code is string => typeof code === 'string') },
      );
    }
  }
}

function describePersonStoppedSend(context: TriageEntrySessionNoticeContextV1 | undefined,
  failure: TriageNewSessionFailureV1): TriageEntrySessionNoticeV1 {
  return sessionNotice('attention', 'plugins.triage.surface.session.stoppedByPerson',
    '{session} is stopped by a person.', context, failure);
}

export function describeTriageStoppedTakeV1(result: TriageStartEntrySessionResultV1): TriageEntrySessionNoticeV1 | null {
  if (result.type !== 'linkPending') return null;
  const failureCode = readTriageStoppedTakeCodeV1(result);
  if (failureCode === undefined) return null;
  const reason = failureCode === 'task_claimed'
    ? undefined : readTaskTakeRefusalCopyV1(failureCode);
  const { key, fallback } = TRIAGE_TASK_TAKEN_FIRST_COPY_V1;
  return Object.freeze({ ...notice('warning', reason?.labelKey ?? key, reason?.label ?? fallback, result.failure), failureCode });
}

function linkPendingTakeNotice(
  result: Extract<TriageStartEntrySessionResultV1, { type: 'linkPending' }>,
): TriageEntrySessionNoticeV1 | null {
  const stopped = describeTriageStoppedTakeV1(result);
  const take = result.outsideTake;
  if (stopped !== null || take === undefined) return stopped;
  const failureCode = 'reason' in take ? take.reason : take.status;
  const reason = take.status === 'refused' ? readTaskTakeRefusalCopyV1(failureCode) : undefined;
  if (reason) return Object.freeze({ ...notice('warning', reason.labelKey, reason.label, result.failure), failureCode });
  const copy = take.status === 'task_choices'
    ? TRIAGE_SEVERAL_TASKS_COPY_V1
    : canRetryTriageOutsideTakeV1(take)
      ? { key: 'plugins.triage.surface.session.handoffUncertain', fallback: 'Happier could not confirm this action. Press again to resume the same request.' }
      : { key: 'plugins.triage.surface.session.handoffUnavailable', fallback: 'This action could not be completed.' };
  return Object.freeze({ ...notice('warning', copy.key, copy.fallback, result.failure), failureCode });
}

/** Says that nothing was sent, why, and what to do. The refusal's own code stays readable beside it. */
function refusedNotice(code: string | undefined): TriageEntrySessionNoticeV1 {
  const words = code === 'session_input_unauthorized' || code === 'session_access_forbidden'
    ? notice('warning', 'plugins.triage.surface.session.refusedNoAccess',
      'Nothing was sent: you can\u2019t write to this session. Start a new session on your own computer instead.')
    : code === 'session_input_archived'
      ? notice('warning', 'plugins.triage.surface.session.refusedArchived',
        'Nothing was sent: this session is archived. Choose another one or start a new session.')
      : notice('warning', 'plugins.triage.surface.session.refusedMessage',
        'Nothing was sent: the session didn\u2019t accept your message. Press the button to try again.');
  return Object.freeze({ ...words, ...(code === undefined ? {} : { failureCode: code }) });
}

/** The Session exists, but its message is still owed. Only a named refusal proves that nothing was sent. */
function undeliveredNotice(
  result: Extract<TriageStartEntrySessionResultV1, { type: 'openPending' }>,
): TriageEntrySessionNoticeV1 {
  if (result.delivery !== 'rejected') return notice('warning', 'plugins.triage.surface.session.sendUnknown',
    'Happier couldn\u2019t confirm that your message was sent. Press again: it sends the same one, not a second.');
  const refusal = result.deliveryResult?.status === 'rejected' ? result.deliveryResult.code : undefined;
  const code = result.deliveryFailure?.diagnostic.codes[0] ?? (typeof refusal === 'string' ? refusal : undefined);
  // Giving the work back failed: that is what the reader has to know beside the refusal.
  if (result.failure !== undefined) return Object.freeze({
    ...notice('warning', 'plugins.triage.surface.session.refusedStillTaken',
      'Nothing was sent, but this still counts as taken. Press the button to try again.', result.failure),
    ...(code === undefined ? {} : { failureCode: code }),
  });
  return refusedNotice(code);
}

export function describeTriageEntrySessionPhaseV1(
  phase: TriageEntrySessionStartPhaseV1,
  context?: TriageEntrySessionNoticeContextV1,
): TriageEntrySessionNoticeV1 | null {
  switch (phase.kind) {
    case 'idle':
    case 'choosing':
    case 'resolving':
    case 'starting':
    // The host's pending approval says this one, with the way to it.
    case 'waitingForApproval':
      return null;
    case 'handoffSettled': {
      const start = phase.result.result;
      const take = start?.type === 'linkPending' ? linkPendingTakeNotice(start) : null;
      if (take !== null) return take;
      if (start?.type === 'openPending' && start.retryDelivery === true) return undeliveredNotice(start);
      const result = phase.result.handoff;
      switch (result.kind) {
        case 'cancelled': return null;
        case 'composed':
          return notice('muted', 'plugins.triage.surface.session.handoffComposed', 'Added this entry to the Session draft.');
        case 'sendResult': {
          const send = result.result;
          if (typeof send !== 'object' || send === null || 'kind' in send || !('status' in send)) {
            return notice('warning', 'plugins.triage.surface.session.handoffReceipt', 'Check the selected Session for this action’s delivery result.');
          }
          switch (send.status) {
            case 'rejected':
              return refusedNotice(typeof send.code === 'string' ? send.code : undefined);
            case 'failed':
              return describeFailedHandoffSend(send, context);
            case 'cancelled':
              return notice('warning', 'plugins.triage.surface.session.handoffRefused', 'The selected Session could not accept this action’s input.');
            case 'held': {
              const reason = send.failureCause?.errorCode;
              if (reason === 'held_by_person') return describePersonStoppedSend(context, { codes: [reason] });
              return sessionNotice('muted', 'plugins.triage.surface.session.heldIn',
                'Waiting in {session} until it can take your message.', context,
                typeof reason === 'string' ? { codes: [reason] } : undefined);
            }
            default:
              return sessionNotice('muted', 'plugins.triage.surface.session.sentTo', 'Sent to {session}.', context);
          }
        }
        case 'uncertain':
          return {
            ...(result.phase === 'link'
              ? notice('warning', 'plugins.triage.surface.session.linkUncertain',
                'The Session link could not be confirmed. Press again to resume the same request.')
              : notice('warning', 'plugins.triage.surface.session.handoffUncertain',
                'Happier could not confirm this action. Press again to resume the same request.')),
            retrySameStart: true,
          };
        case 'unavailable': {
          const labels: Record<typeof result.reason, string> = {
            configuredActionUnavailable: 'This configured action is no longer available.',
            evidenceInvalid: 'The entry could not be read for this action.',
            repositoryMismatch: 'The selected Session belongs to a different repository.',
            scopeMismatch: 'This action does not match the selected Session’s scope.',
            sessionUnavailable: 'The selected Session is unavailable.',
            agentMismatch: 'The selected Session uses a different Agent than this action requires.',
            composerUnavailable: 'The selected Session’s draft is unavailable.',
            targetUnavailable: 'The selected Session’s workspace cannot run this action.',
          };
          return notice('warning', `plugins.triage.surface.session.handoffUnavailable.${result.reason}`, labels[result.reason]);
        }
        case 'selectionRequired':
        case 'placement_choice_required':
          return notice('warning', 'plugins.triage.surface.session.handoffSelection', 'This action needs another Session or workspace choice.');
        case 'entryExecution': {
          const native = phase.result;
          if (native.status === 'seeded' || native.status === 'cancelled') return null;
          if (native.status === 'unavailable') return unavailableNotice(native.reason ?? 'dispatch', native.failure);
          if (native.result !== undefined) return describeTriageEntrySessionPhaseV1({ kind: 'settled', result: native.result });
          return notice('warning', 'plugins.triage.surface.session.handoffUnavailable', 'This action could not be completed.');
        }
      }
    }
    case 'settled': {
      // The start's own verdict comes first: whether the Session exists is a
      // bigger fact than what happened to the prompt afterwards. A delivery
      // that failed is only reported once the start itself settled cleanly,
      // because telling a reader their prompt did not land is useless while
      // they are being told nothing was created.
      const settled = settledNotice(phase.result, phase.reviewLinkPending === true);
      if (phase.result.type !== 'opened') return settled;
      // The native start result owns delivery for both imperative and host-controlled runs.
      switch (phase.result.delivery) {
        case 'rejected':
        case 'failed':
        case 'cancelled': {
          const refusal = phase.result.deliveryFailure;
          const described = notice('warning', 'plugins.triage.surface.session.deliveryFailed',
            'The session opened, but this action\u2019s prompt could not be placed in it.', refusal?.diagnostic);
          const failureCode = refusal?.diagnostic.codes[0];
          if (failureCode === undefined) return described;
          return Object.freeze({ ...described, failureCode,
            ...(refusal?.failureCause === undefined ? {} : {
              failureDetails: defineProtocolJsonValue().parse({ failureCause: refusal.failureCause }),
            }),
          });
        }
        case 'outcomeUnknown':
          return notice('warning', 'plugins.triage.surface.session.deliveryUnknown',
            'The session opened, but Happier could not confirm whether this action\u2019s prompt was sent. Pressing again resends the same one rather than a second.');
        default:
          return settled;
      }
    }
    case 'unavailable': {
      const described = unavailableNotice(phase.reason, phase.failure);
      return phase.failure === undefined ? described : Object.freeze({ ...described, failure: phase.failure });
    }
  }
}

function unavailableNotice(reason: string, failure?: Extract<TriageEntrySessionStartPhaseV1, { kind: 'unavailable' }>['failure']): TriageEntrySessionNoticeV1 {
  if (failure?.codes.includes(TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1)) {
    return notice('warning', 'plugins.triage.internal.contentWithheld', TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1);
  }
  switch (reason) {
    case 'priorHandoffOutcomeUnknown':
      return notice('warning', 'plugins.triage.surface.session.priorHandoffOutcomeUnknown',
        'This action cannot start while a previous action’s outcome is unconfirmed.');
    case 'handoffOutcomeUnknown':
      return notice('warning', 'plugins.triage.surface.session.handoffOutcomeUnknown',
        'Happier could not confirm this action’s outcome. Check your Sessions for any work already started.');
    case 'repositoryHostingSignInRequired': {
      // Repository hosting signs in apart from the PRs & Issues connection, and nothing finds this pull request's
      // checkout until it does. The notice opens that one sign-in; the reader presses the action again afterwards.
      const described = notice(
        'attention',
        'plugins.triage.surface.session.repositoryHostingSignInRequired',
        'Happier can\u2019t find a checkout of this repository until you choose an account for repository access. Choose one, then start again.',
      );
      return failure?.hostingSignIn === undefined ? described : Object.freeze({ ...described, hostingSignIn: failure.hostingSignIn });
    }
    case 'newSessionUnsupported':
      return notice(
        'warning',
        'plugins.triage.surface.session.newSessionUnsupported',
        'This screen cannot open the New Session surface, so nothing was started.',
      );
    case 'newSessionUnavailable': {
      if (failure?.codes.includes('workspaceMismatch')) {
        return notice(
          'warning',
          'plugins.triage.surface.session.workspaceMismatch',
          'This project cannot prepare the source’s checkout. Choose a project on the source’s Machine with a matching repository.',
        );
      }
      const fallback = notice(
        'warning',
        'plugins.triage.surface.session.newSessionUnavailable',
        'The New Session surface did not settle on something a session can be started from.',
      );
      return failure === undefined ? fallback : Object.freeze({ ...fallback, failure });
    }
    case 'preparedWorkspaceUnsupported':
      return notice(
        'warning',
        'plugins.triage.surface.session.preparationUnsupported',
        'This source cannot prepare a review workspace, so actions that need one cannot start here.',
      );
    // The four reference refusals. Each says which catalog, and each says
    // whether the fix is to repair the configuration or to try again —
    // because nothing was created, and the reader is the one who decides.
    case 'profileMissing':
      return notice(
        'warning',
        'plugins.triage.surface.session.profileMissing',
        'This action\u2019s preset no longer exists, so nothing was started. Pick another one in Configure actions.',
      );
    case 'profileUnavailable':
      return notice(
        'warning',
        'plugins.triage.surface.session.profileUnavailable',
        'Happier could not read your presets, so nothing was started. Try again in a moment.',
      );
    case 'promptMissing':
      return notice(
        'warning',
        'plugins.triage.surface.session.promptMissing',
        'This action\u2019s prompt no longer exists in your Prompt Library, so nothing was started. Pick another one in Configure actions.',
      );
    case 'promptInvalid':
      return notice(
        'warning',
        'plugins.triage.surface.session.promptInvalid',
        'This action\u2019s prompt resolved to no content, so nothing was started. Edit the prompt before trying again.',
      );
    case 'instructionMissing':
      return notice(
        'warning',
        'plugins.triage.surface.session.instructionMissing',
        'This action needs an instruction before it can start work. Choose a Prompt Library entry in Configure actions.',
      );
    case 'promptUnavailable':
      return notice(
        'warning',
        'plugins.triage.surface.session.promptUnavailable',
        'Happier could not read this action\u2019s prompt, so nothing was started. Try again in a moment.',
      );
    case 'dispatch':
      return notice(
        'danger',
        'plugins.triage.surface.session.dispatchFailed',
        'Nothing was started: this screen could not reach the session it asked for.',
      );
    // The request left and its answer did not come back, so "nothing was
    // started" is not something this screen knows. It is the same fact the
    // orchestrator's own unknown creation reports, and the same sentence,
    // because the reader's next move is identical: press again, and the
    // retained identity resumes the one request rather than making a second.
    case 'startOutcomeUnknown':
      return unknownCreationNotice();
    default: return notice('warning', 'plugins.triage.surface.session.handoffUnavailable', 'This action could not be completed.');
  }
}
