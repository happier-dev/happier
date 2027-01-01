import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';


import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readApprovedRequestContinuation } from '@/sync/domains/artifacts/approvalContinuation';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { useOpenApprovalArtifactBodyDemand, useServerScopedMachineLabel, useSessionSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import { useApprovalExecutorComputer } from '@/components/approvals/approvalLeftBehind';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { readApprovalArtifactTitleInput, useApprovalRequestTitle } from '@/components/approvals/approvalRequestTitle';
import { readResourceProposalApproval } from '@/components/approvals/resourceProposal/readResourceProposalApproval';
import { describeResourceProposalInboxFacts } from '@/components/approvals/resourceProposal/resourceProposalLabels';
import { readAdmittedApprovalArtifactBody } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import {
  describeUnnamedApprovalRequester,
  describeUnnamedApprovalSession,
  isHappierGuardApproval,
  isSessionStartForOwnAnswer,
  readApprovalRequestViewerDecision,
  readDirectApprovalRequesterAccountId,
  readApprovalRequesterSurface,
  resolveApprovalHomeSentenceName,
} from '@/components/approvals/approvalRequesterLabels';
import { readApprovalSessionName, useApprovalSessionReading } from '@/components/approvals/useApprovalSessionReading';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useApprovalRequesterWorkflowRun } from '@/components/approvals/useApprovalWorkflowRunRow';
import type { MachineAccessApprovalNames } from '@/components/approvals/machineAccessApproval';
import { useMachineAccessApprovalNames } from '@/components/approvals/useMachineAccessApprovalNames';
import { useDiscussionDraftApproval, type DiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';
import { readApprovalLead, readWorkspaceSyncConflictReview } from '@/components/approvals/actionApprovalPresentation';
import { resolveHomeListDisplayLabel, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readApprovalOriginMachineId } from '@/components/approvals/approvalEndpointLabels';
import { InboxWorkRow } from '../InboxWorkRow';
import { InboxRelativeTime } from '../InboxRelativeTime';
import { InboxDismissRowMenu } from '../InboxRowMenu';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { formatApprovalStatusLabel, formatApprovedWaitingNote } from '@/components/approvals/approvalStatusLabel';
import { presentApprovalFailureOutcome, readFailedApprovalReason } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { canShowApprovalQuickActions } from '@/components/approvals/approvalQuickActions';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { isFileEditorMutationActionId } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { readActionApprovalReview, type ActionApprovalReview } from '@/components/approvals/actionApprovalReview';
import { readProjectCommandApproval } from '@/components/approvals/ProjectCommandApprovalFacts';
import { ApprovalDecisionBar } from '@/components/approvals/ApprovalDecisionBar';
import {
  alertApprovalFailure,
  ApprovalExecutionError,
  readApprovalDecisionFailure,
  useApprovalDecisionHandler,
} from '@/components/tools/shell/approvals/useApprovalDecisionHandler';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isApprovalRequesterViewer } from '@/components/approvals/ApprovalRequesterConfirmationSection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** A row whose request is not read yet, or another family's, names no share. */
const NO_SHARE_REQUEST = { actionId: '' } as const;
const NO_SESSION_ADDRESSES: readonly SessionAddress[] = Object.freeze([]);

/**
 * The row is itself a target: its answer pills keep to their own gaps and never reach up or down into the
 * row's text (touch-target doctrine: a control nested in a tappable row keeps its drawn size).
 */
const ROW_BUTTON_REACH = { top: 0, bottom: 0 } as const;

/**
 * A simple approval's one-shot answer from its row uses the same verbs and decision handling as its page.
 * The shared review decides which requests the row can show whole.
 */
function ApprovalInboxDecision(
  props: Readonly<{
    artifact: DecryptedArtifact;
    approval: ApprovalRequest;
    viewerDecision: ReturnType<typeof readApprovalRequestViewerDecision>;
    computerDeleted: boolean;
    /** The verb and irreversibility the approval page and the transcript card read from the same owner. */
    review: Pick<ActionApprovalReview, 'approveVerb' | 'irreversible'>;
    /** A reply waiting for Post is decided in the words its card uses. */
    draft: DiscussionDraftApproval | null;
    /** The names the row already shows for a share. */
    shareNames: MachineAccessApprovalNames | undefined;
    sessionId: string;
    serverId: string;
  }>,
): React.ReactElement | null {
  const decide = useApprovalDecisionHandler(
    props.artifact,
    props.approval,
    props.sessionId,
    props.serverId,
  );
  const { viewerDecision } = props;
  const [deciding, setDeciding] = React.useState<'approve' | 'reject' | 'cancel' | null>(null);
  const [recorded, setRecorded] = React.useState(false);
  const { approveVerb, irreversible } = props.review;
  const run = (decision: 'approve' | 'reject' | 'cancel') => {
    if (deciding) return;
    setDeciding(decision);
    fireAndForget(
      decide(decision, { onExecution: () => setRecorded(true) })
        .catch((error: unknown) => {
          // The decision was saved and its effect refused: the alert gives the reason the settled row gives.
          const failure = error instanceof ApprovalExecutionError ? readApprovalDecisionFailure(error) : null;
          alertApprovalFailure(error, undefined, undefined,
            failure && presentApprovalFailureOutcome(props.approval, failure, null, props.shareNames).reason);
        })
        .finally(() => setDeciding(null)),
      { tag: `ApprovalInboxCard.${decision}` },
    );
  };
  if (recorded) return null;
  const dismiss = {
    label: viewerDecision.decision === 'reject' && props.draft ? props.draft.declineLabel : viewerDecision.label,
    testID: `inbox.approval.${props.artifact.id}.${viewerDecision.decision === 'cancel' ? 'cancel' : 'deny'}`,
    busy: deciding === viewerDecision.decision,
    onPress: () => run(viewerDecision.decision),
  };
  return (
    <ApprovalDecisionBar size="small" quiet hitReach={ROW_BUTTON_REACH} disabled={deciding !== null} irreversible={irreversible} hideIrreversibleNote
      approve={props.computerDeleted ? undefined : { testID: `inbox.approval.${props.artifact.id}.allow_once`,
        label: props.draft?.postLabel ?? approveVerb ?? undefined, busy: deciding === 'approve',
        onPress: () => run('approve') }}
      dismiss={viewerDecision.decision === 'cancel'
        ? { ...dismiss, accessibilityHint: viewerDecision.accessibilityHint } : undefined}
      reject={viewerDecision.decision === 'reject' ? dismiss : undefined} />
  );
}

export const ApprovalInboxCard = React.memo(
  (
    props: Readonly<{
      artifact: DecryptedArtifact;
      onPress: () => void;
      /** Puts away a step that failed after its yes. Only the Inbox's Updates draw one of those. */
      onDismissFailure?: () => void;
      /** Testable awareness-projection time. */
      nowMs?: number;
      showDivider?: boolean;
      /** The Inbox spans several Homes, so a row names the Home the request belongs to. */
      showHome?: boolean;
      /** The request whose detail is open beside the list. */
      selected?: boolean;
      density?: 'comfortable' | 'cozy' | 'compact' | 'tight';
      /** A phone or the rail popover: kind and age on the line beneath, no time column (`InboxWorkRow`). */
      narrow?: boolean;
      /**
       * The rail popover's inline answer (lab `inbox-I2`): one bordered action that opens the request.
       * A simple request the shared review shows whole is answered there instead;
       * anything else is decided on its page, which shows what would run first.
       */
      inlineActionLabel?: string;
      /**
       * A phone's page row has no room beside its text: a simple request's decisions sit beneath
       * it instead (lab coordination `P4-Ap`). Anything else is opened by the row itself.
       */
      decideBelow?: boolean;
    }>,
  ): React.ReactElement => {
    const { theme } = useUnistyles();
    // The list knows this row from its header; the mounted row reads its own body for its decision facts.
    useOpenApprovalArtifactBodyDemand(props.artifact, props.artifact.sourceServerId);

    const sessionId =
      typeof props.artifact.header?.sessionId === 'string'
        ? props.artifact.header.sessionId.trim()
        : '';
    // This device's profile for the Home that asked (the request may record another device's id).
    const serverId = resolveApprovalHomeServerId(props.artifact.header, props.artifact.sourceServerId);
    // The requester Session is demanded like a visible list row while this card shows, so it is named, not "locked".
    const requesterSessions = React.useMemo(() => {
      const address = normalizeSessionAddress(serverId || null, sessionId || null);
      return address ? [address] : NO_SESSION_ADDRESSES;
    }, [serverId, sessionId]);
    useSessionContentDemand(requesterSessions, { tag: 'inbox.hydrateApprovalRequester', hydrate: 'unsettled' });
    const legacySessionTitle = useSessionSelector(
      serverId ? '' : sessionId,
      undefined,
      (candidate) => (candidate ? readApprovalSessionName(candidate, null, props.nowMs) : null),
    );
    // The same exact-Home reading as the approval's title and page: its `resolving` state is the one source
    // of "the Home's list has not answered yet".
    const scopedReading = useApprovalSessionReading(
      serverId || null,
      sessionId,
    );
    const nowMs = React.useMemo(
      () => props.nowMs ?? Date.now(),
      [props.nowMs, scopedReading.session],
    );
    const parsedApproval = readAdmittedApprovalArtifactBody(props.artifact)?.parsed ?? null;
    const executorRequest = parsedApproval?.family === 'built_in' || parsedApproval?.family === 'target_action'
      ? parsedApproval.request : null;
    const computerNotice = useApprovalExecutorComputer(executorRequest, props.artifact.id);
    const actionId = parsedApproval?.family === 'built_in' ? parsedApproval.request.actionId : props.artifact.header?.actionId;
    const fileEditorReview = typeof actionId === 'string' && isFileEditorMutationActionId(actionId);
    const open = serverId && fileEditorReview && !props.onDismissFailure
      ? () => { showApprovalReview({ artifactId: props.artifact.id, serverId }); }
      : props.onPress;
    // The shared review owner, read once per approval version: list re-renders never re-derive it.
    const review = React.useMemo(
      () => parsedApproval?.family === 'built_in' ? readActionApprovalReview(parsedApproval.request) : null,
      [parsedApproval],
    );
    const requesterConfirmation = parsedApproval?.family === 'target_action'
      ? parsedApproval.request.requesterConfirmation
      : parsedApproval?.family === 'built_in' && parsedApproval.request.v === 2
        ? parsedApproval.request.requesterConfirmation
        : undefined;
    const builtIn = parsedApproval?.family === 'built_in';
    const requesterSurface = readApprovalRequesterSurface(parsedApproval?.request ?? null, builtIn);
    const requesterAccountId = readDirectApprovalRequesterAccountId(parsedApproval?.request ?? null, requesterSurface);
    const { binding } = useServerCredentialAccountScopeBinding(
      requesterConfirmation || requesterAccountId ? serverId : null,
    );
    const viewerScope = binding?.isCurrent() ? binding.scope : null;
    const requesterMayDecide = isApprovalRequesterViewer(requesterConfirmation, viewerScope);
    const viewerDecision = readApprovalRequestViewerDecision(requesterAccountId, viewerScope?.accountId,
      parsedApproval?.family === 'built_in' && isSessionStartForOwnAnswer(parsedApproval.request));
    // The card names the Machine; it subscribes to that name, not to the record its presence heartbeats replace.
    const originMachineLabel = useServerScopedMachineLabel(
      serverId || null,
      // The row names an asking Session, never its computer in its place while the name is still being read.
      sessionId ? '' : readApprovalOriginMachineId(parsedApproval, sessionId),
    );

    const workflowRun = useApprovalRequesterWorkflowRun(parsedApproval, serverId || null);

    // The one title rule shared with the approval page and its tab.
    const { title, actionTitle } = useApprovalRequestTitle(
      readApprovalArtifactTitleInput(props.artifact, parsedApproval),
      serverId || null,
    );

    const sessionTitle = serverId
      ? (scopedReading.session ? readApprovalSessionName(scopedReading.session, serverId, nowMs) : null)
      : legacySessionTitle;
    // What tells this request from its siblings, on one line like every other Inbox row: where it comes
    // from, the Action's name when the title does not already say it, the session that asked (by name,
    // or by where it lives when this device does not have it; never its id or its folder path),
    // the Home only when the Inbox spans several, and when it was asked. The viewer's approval
    // status is the fallback line and is always part of the accessible name.
    const isFact = (value: string | null | undefined): value is string =>
      typeof value === 'string' && value.trim().length > 0;
    const showHome = props.showHome && Boolean(serverId);
    const homeProfile = showHome ? getServerProfileById(serverId) : null;
    const homeName = showHome ? resolveHomeListDisplayLabel(homeProfile, serverId) : null;
    // While the Home's list is still being read, no claim is made about where the session lives.
    const askingSession = isHappierGuardApproval(parsedApproval?.request ?? null, builtIn)
      ? t('detailPages.approval.requesterGuard')
      : sessionTitle ??
      (sessionId && !(serverId && scopedReading.status === 'resolving')
        ? describeUnnamedApprovalRequester(
            requesterSurface,
            showHome ? resolveHomeSentenceLabel(homeProfile, serverId) : resolveApprovalHomeSentenceName(serverId),
          )
        : null);
    // An agent's cleanup or stop proposal says what it holds (lab `ra` A5): "7 items, all safe · …".
    const proposalFacts = React.useMemo(() => {
      const model =
        parsedApproval?.family === 'built_in'
          ? readResourceProposalApproval(parsedApproval.request)
          : null;
      return model ? describeResourceProposalInboxFacts(model) : null;
    }, [parsedApproval]);
    // Where it comes from follows what it is about on the line under the title: the Workflow or session that asked, or its Machine, unless
    // the title already names it as the request's own subject.
    const requester = workflowRun?.name ?? askingSession ?? originMachineLabel;
    const draft = useDiscussionDraftApproval(parsedApproval?.family === 'built_in' ? parsedApproval.request : null, serverId || null);
    const lead = React.useMemo(
      () => parsedApproval?.family === 'built_in' ? readApprovalLead(parsedApproval.request) : null,
      [parsedApproval],
    );
    // Who a machine is shared with: its title names the machine, the line beneath says whose access changes and to what.
    const shareNames = useMachineAccessApprovalNames(parsedApproval?.family === 'built_in' ? parsedApproval.request : NO_SHARE_REQUEST, serverId || null);
    const shareRecipientName = shareNames?.principal ?? null;
    const syncConflict = parsedApproval?.family === 'built_in' ? readWorkspaceSyncConflictReview(parsedApproval.request) : null;
    const source = requester && !title.includes(requester) ? requester : null;
    // An agent's request to remember a Project's setup says so on its row; the page spells out the consequence.
    const projectCommand = parsedApproval?.family === 'built_in' ? readProjectCommandApproval(parsedApproval.request) : null;
    const asksToRemember = projectCommand?.kind === 'setup' && projectCommand.remembersConsent
      ? t('projects.scripts.setup.agentAsksRememberedRow') : null;
    const homeFact = homeName && requester !== describeUnnamedApprovalSession(homeName) ? homeName : null;
    const distinguishingFacts = [
      computerNotice?.text,
      // The row has no room under its buttons: it says once, calmly, what its destructive verb means.
      // It leads the line so a narrow row truncates where the request comes from, never the consequence.
      review?.irreversible
        ? t('approvals.irreversibleFact')
        : null,
      // What would be posted tells replies apart; the Session that wrote them is often the same one.
      draft?.firstLine,
      syncConflict?.consequence,
      // One Session can wait on several requests with the same title and source: what each is about comes first.
      shareRecipientName,
      lead !== title ? lead : null,
      source,
      proposalFacts,
      asksToRemember,
      actionTitle && actionTitle !== title && !proposalFacts && !draft?.firstLine
        ? actionTitle
        : null,
      homeFact,
    ].filter(isFact);
    const quickActions = React.useMemo(
      () =>
        Boolean(props.inlineActionLabel || props.decideBelow)
          && canShowApprovalQuickActions(readOpenApprovalInboxEntry(props.artifact), serverId, requesterMayDecide),
      [props.artifact, props.inlineActionLabel, props.decideBelow, requesterMayDecide, serverId],
    );
    const quickApproval =
      quickActions && parsedApproval?.family === 'built_in'
        ? parsedApproval.request
        : null;
    const quickDecision =
      quickApproval && review && serverId ? (
        <ApprovalInboxDecision
          artifact={props.artifact}
          approval={quickApproval}
          viewerDecision={viewerDecision}
          computerDeleted={computerNotice?.kind === 'deleted'}
          review={review}
          draft={draft}
          shareNames={shareNames}
          sessionId={sessionId}
          serverId={serverId}
        />
      ) : null;
    const failed = props.artifact.header?.approvalStatus === 'failed';
    const failureReason = React.useMemo(() => failed && parsedApproval ? readFailedApprovalReason(parsedApproval, shareNames) : undefined,
      [failed, parsedApproval, shareNames]);
    const waitingForApp = executorRequest && readApprovedRequestContinuation(executorRequest) === 'app';
    const statusLabel = waitingForApp ? formatApprovedWaitingNote(executorRequest)
      : failed ? formatApprovalStatusLabel('failed') : viewerDecision.statusLabel;
    // A failed step says why (or that it failed, when no reason was recorded), what it was about and who asked.
    // What helps a decision (which kind of step, whether it can be undone) is over.
    const failedAbout = [shareRecipientName, lead !== title ? lead : null, source, homeFact].filter(isFact);
    const facts = waitingForApp ? [statusLabel, ...distinguishingFacts]
      : failed ? [(failureReason ?? statusLabel).replace(/\.\s*$/u, ''), ...failedAbout] : distinguishingFacts;
    const accessibilityLabel = joinHappierFacts(
      ...[title, statusLabel, ...(failed ? [failureReason, ...failedAbout] : distinguishingFacts)].filter(isFact),
    );

    return (
      <InboxWorkRow
        testID={`inbox.approval.${props.artifact.id}`}
        title={title}
        facts={facts.length > 0 ? facts : [statusLabel]}
        time={
          props.artifact.createdAt > 0 ? (
            <InboxRelativeTime
              // A failed step is news from when it failed, not from when it was asked.
              timestamp={failed ? props.artifact.updatedAt : props.artifact.createdAt}
              nowMs={props.nowMs}
            />
          ) : null
        }
        // The same leading column as the session and run rows it sits between.
        mark={failed ? (
            <WorkStatusRowMark status={resolveWorkStatusTone({ kind: 'action_operation', facts: { state: 'failed', observation: 'available', word: statusLabel } })}
              testIDSuffix={`inbox.approval.${props.artifact.id}`} />
          ) : <Icon
            name="shield-check"
            size={18}
            color={theme.colors.text.secondary}
          />
        }
        phase={failed ? 'finished' : undefined}
        wrapNoticeCopy={failed ? true : undefined}
        accessibilityLabel={accessibilityLabel}
        onPress={open}
        belowAccessory={quickDecision && props.decideBelow ? quickDecision : undefined}
        trailingAccessory={
          props.onDismissFailure ? (
            <InboxDismissRowMenu testID={`inbox.approval.${props.artifact.id}.dismiss`} onDismiss={props.onDismissFailure} />
          ) : quickDecision && !props.decideBelow ? (
            quickDecision
          ) : props.inlineActionLabel ? (
            <RoundButton
              testID={`inbox.approval.${props.artifact.id}.review`}
              size="small"
              display="secondary"
              hitReach={ROW_BUTTON_REACH}
              title={props.inlineActionLabel}
              onPress={open}
            />
          ) : undefined
        }
        selected={props.selected === true}
        showDivider={props.showDivider}
        narrow={props.narrow}
      />
    );
  },
);

ApprovalInboxCard.displayName = 'ApprovalInboxCard';
