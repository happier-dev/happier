import * as React from 'react';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useRouter, type Href } from 'expo-router';
import { approvalArtifactBodyMatchesHeaderV1, type ParsedApprovalArtifactBodyV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { DiscussionDraftAnswer, useDiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';

import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { useFailedApprovalDismissal } from '@/components/tools/shell/approvals/failedApprovalDismissal';
import { ApprovalDecisionFooter } from '@/components/tools/shell/approvals/ApprovalDecisionFooter';
import { ApprovalPromptChrome } from '@/components/tools/shell/approvals/ApprovalPromptChrome';
import { ApprovalInlineDecisionBar, ApprovalInlineFields, useInlineApprovalDecision, useInlineDecisionAnswer } from '@/components/approvals/ApprovalInlineDecision';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { readApprovalArtifactTitleInput, useApprovalRequestTitle } from '@/components/approvals/approvalRequestTitle';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useArtifact, useOpenApprovalArtifactBodyDemand, useSessionDisplayNameProjections } from '@/sync/store/hooks';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useDiscussionSessionAgentIdProjection, useDiscussionSessionLabelProjection } from './discussionSessionLabel';
import type { WaitingSessionAnswer } from './useWaitingSessionAnswer';
import { DiscussionTaskReturnDraft, useDiscussionTaskReturnReview } from './DiscussionTaskReturnReview';
import { readApprovalDecisionFailure } from '@/components/tools/shell/approvals/useApprovalDecisionHandler';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { formatApprovalStatusLabel, resolveApprovalDisplayStatus, resolveTargetApprovalDisplayStatus } from '@/components/approvals/approvalStatusLabel';

/**
 * A private draft or request waiting on this viewer, decided in the Discussion thread the way a Session
 * decides its own: the shared inline decision core, with the request page one tap away. Specialized
 * or unavailable requests keep the caller's recovery surface, or open the shared review in place.
 */
export const DiscussionWaitingApprovalCard = React.memo(function DiscussionWaitingApprovalCard(props: Readonly<{
  approvalId: string;
  serverId: string;
  returnHref?: string;
  resolveRosterSessionLabel?: (sessionId: string) => string | undefined;
  /** What the host insets this card by, so a Task's draft can start at the thread's faces. */
  textInset?: number;
  /** Rendered when the request cannot be decided here. */
  fallback?: React.ReactElement;
}>) {
  const artifact = useArtifact(props.approvalId);
  useOpenApprovalArtifactBodyDemand(artifact, props.serverId);
  const parsed = React.useMemo(
    () => (artifact && typeof artifact.body === 'string'
      ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null),
    [artifact],
  );
  const request = parsed?.family === 'built_in' && parsed.request.v === 2 && parsed.request.status === 'open' ? parsed.request : null;
  const failure = parsed?.family === 'built_in' ? readApprovalExecutionFailure(parsed.request) : null;
  const { dismissed, dismiss } = useFailedApprovalDismissal();
  const dismissFailure = React.useCallback(() => dismiss(props.approvalId), [dismiss, props.approvalId]);
  if (failure && dismissed[props.approvalId] !== undefined) return null;
  // An answer that failed, or a review that was opened, belongs to its own request and not to the next one shown here.
  const fallback = props.fallback ?? <WaitingApprovalReview key={props.approvalId} approvalId={props.approvalId} serverId={props.serverId}
    onDismiss={failure ? dismissFailure : undefined}
    title={parsed && parsed.request.status !== 'open'
      ? formatApprovalStatusLabel(parsed.family === 'built_in'
        ? resolveApprovalDisplayStatus(parsed.request) : resolveTargetApprovalDisplayStatus(parsed.request)) : undefined} />;
  if (!artifact || !parsed || !request) return fallback;
  return <Card key={props.approvalId} {...props} fallback={fallback} artifact={artifact} parsed={parsed as BuiltInApproval} request={request} />;
});

/** Specialized requests retain the same full review in place as requester-bound thread cards. */
function WaitingApprovalReview(props: Readonly<{ approvalId: string; serverId: string; title?: string; onDismiss?: () => void }>) {
  const [reviewRequested, setReviewRequested] = React.useState(false);
  const review = useInPlaceApprovalReview({ approvalId: props.approvalId, serverId: props.serverId, approvalPending: reviewRequested });
  const openReview = React.useCallback(() => {
    setReviewRequested(true);
    review.reopen();
  }, [review.reopen]);
  return <View><DiscussionWaitingApprovalNotice
    title={props.title ?? t('session.collaboration.discussion.home.approvalPending')}
    onReview={openReview}
  />{props.onDismiss ? <ApprovalDecisionFooter isDeciding={false}
    testIDPrefix="session-discussion-waiting-approval" onDismiss={props.onDismiss} /> : null}</View>;
}

/** Only the mounted fallback publishes Review; an inline decision never mounts this notice. */
export function DiscussionWaitingApprovalNotice(props: Readonly<{ title: string; onReview: () => void }>) {
  useCurrentUiContextLocalCommands([{ key: 'approval.review', title: t('approvals.review'), invoke: props.onReview }]);
  return <SurfaceStateCard
    testID="session-discussion-waiting-approval"
    size="line"
    kind="warning"
    accessibilitySemantics="status"
    title={props.title}
    action={{ testID: 'session-discussion-waiting-approval-review', label: t('approvals.review'), onPress: props.onReview }}
  />;
}

type BuiltInApproval = Extract<ParsedApprovalArtifactBodyV1, { family: 'built_in' }>;

function Card(props: Readonly<{
  artifact: DecryptedArtifact;
  approvalId: string;
  parsed: BuiltInApproval;
  request: BuiltInApproval['request'];
  serverId: string;
  returnHref?: string;
  resolveRosterSessionLabel?: (sessionId: string) => string | undefined;
  textInset?: number;
  fallback: React.ReactElement;
}>) {
  const router = useRouter();
  const phone = useDeviceType() === 'phone';
  const { artifact, request } = props;
  const sessionId = request.v === 2 ? request.executionOriginV1.sessionId ?? request.createdBy.sessionId ?? '' : '';
  const draftApproval = useDiscussionDraftApproval(request, props.serverId);
  const { review: taskReturn, copiesOpen, refused } = useDiscussionTaskReturnReview(draftApproval, props.serverId, artifact.id);
  const inline = useInlineApprovalDecision({ id: artifact.id, header: artifact.header ?? null }, request, sessionId, props.serverId,
    undefined, taskReturn?.prepareApprove);
  // This card shows everything a Task's result is reviewed for, so it is decided here and not on its page.
  const decision = React.useMemo(() => taskReturn && inline.review?.admission?.status === 'available'
    ? { ...inline, decidesHere: true } : inline, [inline, taskReturn]);
  const readersChanged = readApprovalDecisionFailure(inline.failure?.cause)?.errorCode === 'discussion_audience_changed';
  React.useEffect(() => { if (inline.failure) refused(inline.failure.cause); }, [inline.failure, refused]);
  const titleInput = readApprovalArtifactTitleInput(artifact, props.parsed, [sessionId]);
  const requestTitle = useApprovalRequestTitle(titleInput, props.serverId).title;
  const draft = draftApproval !== null;
  // A request that names no one keeps the Action's own title with the generic line.
  const { name: sessionName, addresses: waitingSessionAddresses } = useWaitingSession(props.serverId, sessionId);
  const rosterLabel = props.resolveRosterSessionLabel?.(sessionId);
  const waitingName = rosterLabel ?? sessionName;
  const agentId = useSessionDisplayNameProjections(waitingSessionAddresses, useDiscussionSessionAgentIdProjection())[0] ?? null;
  const title = waitingName
    ? t(draft ? 'session.collaboration.discussion.home.draftWaitingNamed' : 'session.collaboration.discussion.home.approvalPendingNamed', { name: waitingName })
    : requestTitle;
  // A draft is read as the answer it would post; the Action's operands wait behind Details.
  const draftAnswer = draftApproval?.answer ?? null;
  const openPage = React.useCallback(() => {
    router.push(buildApprovalHref(artifact.id, props.serverId, props.returnHref) as Href);
  }, [artifact.id, props.returnHref, props.serverId, router]);
  if (!decision.decidesHere) return props.fallback;
  const bar = (leading?: React.ReactElement) => <ApprovalInlineDecisionBar
    decision={decision}
    testIDPrefix="session-discussion-waiting-approval"
    layout={phone ? 'stacked' : 'inline'}
    onOpenPage={openPage}
    openPageLabel={t('approvals.review')}
    approveLabel={draftApproval?.postLabel}
    declineLabel={draftApproval?.declineLabel}
    approveDisabled={taskReturn !== null && taskReturn.prepareApprove === null}
    leading={leading}
    notArrived={leading ? { title: t('session.collaboration.discussion.draftReview.notArrived'),
      reason: t('session.collaboration.discussion.draftReview.stillHere'), again: t('session.collaboration.discussion.draftReview.again') } : undefined}
  />;
  if (taskReturn && draftApproval) return <DiscussionTaskReturnDraft cardTestID="session-discussion-waiting-approval"
    testID="session-discussion-waiting-approval-draft" draft={draftApproval} review={taskReturn} copiesOpen={copiesOpen} serverId={props.serverId} outset={props.textInset} readersChanged={readersChanged}
    agent={{ id: agentId, machineId: null, name: agentId ? resolveAgentCatalogTitle(agentId) : t('session.collaboration.discussion.viaAgent') }}
    footer={bar} />;
  return (
    <WaitingChrome
      title={title}
      subtitle={waitingName
        ? draft ? undefined : requestTitle
        : draft ? t('session.collaboration.discussion.home.draftWaiting') : t('session.collaboration.discussion.home.approvalPending')}
      phone={phone}
      bar={bar()}
      draft={draftAnswer}
    >
      <ApprovalInlineFields decision={decision} serverId={props.serverId} collapsed={phone || draftAnswer !== null} summary={draftAnswer} />
    </WaitingChrome>
  );
}

/** Who is waiting leads the card (lab T2-A), as the list line names them. */
function useWaitingSession(serverId: string, sessionId: string) {
  const addresses = React.useMemo(
    () => (sessionId ? [{ serverId, sessionId }] : EMPTY_WAITING_SESSION_ADDRESSES),
    [serverId, sessionId],
  );
  // A Session nobody has listed or opened on this device has no name or Agent yet, so the card asks for the one it shows.
  useSessionContentDemand(addresses, { tag: 'discussion.waitingSession', hydrate: 'unsettled', contentDemand: 'list-display' });
  const name = useSessionDisplayNameProjections(addresses, useDiscussionSessionLabelProjection(true))[0]?.trim() || null;
  return { name, addresses };
}

function WaitingChrome(props: Readonly<{
  title: string;
  subtitle?: string;
  phone: boolean;
  bar: React.ReactElement;
  draft: string | null;
  children?: React.ReactNode;
}>) {
  return (
    <ApprovalPromptChrome
      testID="session-discussion-waiting-approval"
      title={props.title}
      subtitle={props.subtitle}
      subtitleNumberOfLines={2}
      tone="attention"
      footer={
        <View style={props.phone ? styles.stacked : undefined}>
          {props.bar}
        </View>
      }
    >
      {props.draft !== null ? <DiscussionDraftAnswer testID="session-discussion-waiting-approval-draft" answer={props.draft} /> : null}
      {props.children}
    </ApprovalPromptChrome>
  );
}

/**
 * The same draft card for an answer of the person's own Session on somebody else's computer. That computer can't ask
 * for the approval, so the answer waits with its question and no request exists.
 */
export function DiscussionSessionAnswerCard(props: Readonly<{ answer: WaitingSessionAnswer; serverId: string; reviewerLabel?: string }>) {
  const { answer, serverId } = props;
  const phone = useDeviceType() === 'phone';
  const { name: sessionName } = useWaitingSession(serverId, answer.sessionId);
  const name = props.reviewerLabel ?? sessionName;
  const { decide } = answer;
  const answering = useInlineDecisionAnswer(React.useCallback(async (decision: 'approve' | 'reject') => {
    await decide(decision);
    return true;
  }, [decide]));
  const generic = t('session.collaboration.discussion.home.draftWaiting');
  return (
    <WaitingChrome
      title={name ? t('session.collaboration.discussion.home.draftWaitingNamed', { name }) : generic}
      phone={phone}
      bar={<ApprovalInlineDecisionBar
        decision={{ request: null, review: null, fields: null, decidesHere: true, ...answering }}
        testIDPrefix="session-discussion-waiting-approval"
        layout={phone ? 'stacked' : 'inline'}
        onOpenPage={NO_PAGE}
        openPageLabel={t('approvals.review')}
        approveLabel={t('session.collaboration.discussion.draftReview.post')}
        declineLabel={t('session.collaboration.discussion.draftReview.decline')}
      />}
      draft={answer.text}
    />
  );
}

/** Everything about this answer is on its card; it has no page of its own. */
const NO_PAGE = () => undefined;

const styles = StyleSheet.create(() => ({
  stacked: { width: '100%' },
}));

const EMPTY_WAITING_SESSION_ADDRESSES: readonly { serverId: string; sessionId: string }[] = Object.freeze([]);
