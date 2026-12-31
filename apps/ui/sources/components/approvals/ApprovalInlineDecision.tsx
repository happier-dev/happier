import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ApprovalRequest} from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { presentApprovalFailure, readApprovalDecisionFailure, useApprovalDecisionHandler, type ApprovalDecisionOptions } from '@/components/tools/shell/approvals/useApprovalDecisionHandler';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { describeApprovalRequestFields } from './approvalFieldValues';
import type { ApprovalFieldsPresentation } from './approvalFieldRows';
import { useActionApprovalReview, type ActionApprovalReview } from './actionApprovalReview';
import { ApprovalDecisionBar } from './ApprovalDecisionBar';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

export function isTargetActionRequest(request: ApprovalRequest | TargetActionApprovalRequestV1): request is TargetActionApprovalRequestV1 {
  return 'kind' in request && request.kind === 'plugin_target_action';
}

type ApprovalDecision = 'approve' | 'reject';

export type InlineApprovalDecision = {
  request: ApprovalRequest | null;
  review: ActionApprovalReview | null;
  fields: ApprovalFieldsPresentation | null;
  deciding: ApprovalDecision | null;
  failure: Readonly<{ decision: ApprovalDecision; cause: unknown }> | null;
  answer: (decision: ApprovalDecision) => Promise<void>;
  decidesHere: boolean;
};

/** One answer at a time: while it is on its way both choices wait, and a failed one stays to be tried again. */
export function useInlineDecisionAnswer(decide: (decision: ApprovalDecision) => Promise<boolean>): Pick<InlineApprovalDecision, 'deciding' | 'failure' | 'answer'> {
  const [deciding, setDeciding] = React.useState<InlineApprovalDecision['deciding']>(null);
  const [failure, setFailure] = React.useState<InlineApprovalDecision['failure']>(null);
  const answer = React.useCallback(async (decision: ApprovalDecision) => {
    if (deciding !== null) return;
    setDeciding(decision);
    setFailure(null);
    try {
      // Only an answer the Home accepted is reported; a decision that ends without one leaves the request open.
      if (!await decide(decision)) setFailure({ decision, cause: null });
    } catch (error) {
      setFailure({ decision, cause: error });
    } finally {
      setDeciding(null);
    }
  }, [decide, deciding]);
  return { deciding, failure, answer };
}

/**
 * Deciding a request in place, outside a Session transcript (a Discussion thread): the same decision
 * owner, the same shared review (admission, declared verb, irreversibility) and the same fields card
 * the Session prompt card draws. Only a request the shared review shows whole is decided here; anything
 * that needs its own page keeps `onOpenPage`.
 */
export function useInlineApprovalDecision(
  artifact: Pick<DecryptedArtifact, 'id' | 'header'>,
  request: ApprovalRequest | TargetActionApprovalRequestV1,
  sessionId: string,
  serverId: string,
  onDecided?: (decision: ApprovalDecision) => void,
  /** What the person reviewed here beside the request; it goes with an approval. */
  prepareApprove?: (() => Promise<Pick<ApprovalDecisionOptions, 'narrowedInput'>>) | null,
): InlineApprovalDecision {
  const decide = useApprovalDecisionHandler(artifact, request, sessionId, serverId);
  // A plugin target-action request has no shared built-in review; it keeps its page.
  const builtIn = isTargetActionRequest(request) ? null : request;
  const review = useActionApprovalReview(builtIn, serverId);
  const { deciding, failure, answer: decideHere } = useInlineDecisionAnswer(React.useCallback(async (decision: ApprovalDecision) => {
    const options = decision === 'approve' ? await prepareApprove?.() : undefined;
    return decide(decision, { ...options, onExecution: () => onDecided?.(decision) });
  }, [prepareApprove, decide, onDecided]));
  const answer = React.useCallback(async (decision: ApprovalDecision) => {
    if (decision === 'approve' && prepareApprove === null) return;
    await decideHere(decision);
  }, [decideHere, prepareApprove]);
  const fields = React.useMemo(
    () => (builtIn && review?.simple ? review.admission?.presentation ?? describeApprovalRequestFields(builtIn) : null),
    [builtIn, review],
  );
  return { request: builtIn, review, fields, deciding, failure, answer, decidesHere: review?.simple === true };
}

export function ApprovalInlineFields(props: Readonly<{ decision: InlineApprovalDecision; serverId: string; collapsed: boolean;
  /** What the card already reads out (a draft's own text): the folded facts don't say it again. */
  summary?: string | null }>) {
  const { fields } = props.decision;
  return fields && fields.rows.length > 0
    ? <ActionApprovalFieldsCard presentation={fields} request={props.decision.request ?? undefined} serverId={props.serverId} collapsed={props.collapsed} summary={props.summary} />
    : null;
}

export function ApprovalInlineDecisionBar(props: Readonly<{
  decision: InlineApprovalDecision;
  testIDPrefix: string;
  layout: 'inline' | 'stacked';
  /** Where a request that needs its own page is decided; also the wording-free fallback for the primary action. */
  onOpenPage: () => void;
  openPageLabel: string;
  /** A request kind's own word for declining (a private draft); otherwise the bar's "Deny". */
  declineLabel?: string;
  /** A request kind's own word for approving ("Post"); otherwise the Action's declared verb. */
  approveLabel?: string;
  /** What approving needs isn't in view yet. */
  approveDisabled?: boolean;
  /** What is read before deciding, at the start of the bar's own line; declining is plain text there. On a phone it stands
   * above, and the two answers share the line under it at their full height. */
  leading?: React.ReactNode;
  /** The card's own words for an answer that didn't get through. They stand over `leading`, and the answer itself says "Try again". */
  notArrived?: Readonly<{ title: string; reason: string; again: string }>;
}>) {
  const { decision, notArrived } = props;
  useCurrentUiContextLocalCommands(!decision.decidesHere && decision.deciding === null ? [{
    key: 'approval.review.open', title: props.openPageLabel, invoke: props.onOpenPage,
  }] : [], { contextKey: props.testIDPrefix });
  // Those words are about the answer that was to go out; declining sends nothing.
  const unsent = decision.failure?.decision === 'approve' ? notArrived : undefined;
  const failure = decision.failure ? presentApprovalFailure(decision.failure.cause, unsent?.reason, unsent?.reason) : null;
  const refusal = readApprovalDecisionFailure(decision.failure?.cause);
  const diagnosticDetail = refusal && failure?.code
    ? presentActionExecutionFailure(refusal, failure.reason, { closedCodesOnly: true }).technicalDetails
        .filter(line => line.key !== 'code').map(line => `${line.label}: ${line.value}`).join('\n')
    : undefined;
  const retried = failure && decision.failure ? decision.failure.decision : null;
  // Only a failure without words of its own is "it didn't arrive"; a named refusal says what it is.
  const lost = unsent !== undefined && failure?.reason === unsent.reason;
  const bar = <ApprovalDecisionBar
      size={props.leading && props.layout === 'stacked' ? 'normal' : 'small'}
      quiet={props.leading ? 'rejectSecondary' : undefined}
      primaryFills={props.leading !== undefined}
      layout={props.leading ? 'inline' : props.layout}
      disabled={decision.deciding !== null}
      irreversible={decision.decidesHere && decision.review?.irreversible === true}
      approve={decision.decidesHere ? {
        label: (retried === 'approve' ? notArrived?.again : undefined) ?? props.approveLabel ?? decision.review?.approveVerb ?? undefined,
        testID: `${props.testIDPrefix}-approve`,
        busy: decision.deciding === 'approve',
        disabled: props.approveDisabled,
        onPress: () => { void decision.answer('approve'); },
      } : {
        label: props.openPageLabel,
        testID: `${props.testIDPrefix}-review`,
        onPress: props.onOpenPage,
      }}
      reject={{
        label: props.declineLabel,
        testID: `${props.testIDPrefix}-decline`,
        busy: decision.deciding === 'reject',
        onPress: () => { void decision.answer('reject'); },
      }}
    />;
  const failed = failure && decision.failure ? <SurfaceStateCard
      testID={`${props.testIDPrefix}-failure`}
      size="line"
      kind="error"
      title={lost ? unsent.title : failure.reason}
      titleContent={lost ? <Text variant="meta" emphasis="semiBold" style={styles.lost}>{unsent.title}</Text> : undefined}
      reason={lost ? failure.reason : undefined}
      diagnosticCode={lost ? undefined : failure.code}
      diagnosticDetail={lost ? undefined : diagnosticDetail}
      // More readers than were shown: they are named above now, and the answer is a new one.
      action={refusal?.errorCode === 'discussion_audience_changed' || notArrived && retried === 'approve'
        || retried === 'approve' && props.approveDisabled ? undefined
        : { label: t('common.retry'), onPress: () => { if (retried) void decision.answer(retried); } }}
    /> : null;
  return (
    <>
    {props.leading ? <>
      {failed ? <HappierBodyEdgeContext.Provider value>{failed}</HappierBodyEdgeContext.Provider> : null}
      <View style={props.layout === 'stacked' ? styles.stacked : styles.line}>
        {props.leading}
        {bar}
      </View>
    </> : <>{bar}{failed}</>}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12 },
  stacked: { gap: theme.space.s10 },
  lost: { color: theme.colors.state.danger.foreground },
}));
