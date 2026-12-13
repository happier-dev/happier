import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { t } from '@/text';

import type { ApprovalReviewModalProps } from './ApprovalReviewModal';
import type { ApprovalReviewInput } from './useApprovalReview';

const LazyApprovalReviewModal = retryableLazy(async () => ({
  default: (await import('./ApprovalReviewModal')).ApprovalReviewModal,
}));

function ApprovalReviewModalLoadingFallback() {
  const { theme } = useUnistyles();
  return (
    <View style={styles.loading}>
      <ActivitySpinner size="large" color={theme.colors.text.secondary} />
    </View>
  );
}

function ApprovalReviewModalHost(props: ApprovalReviewModalProps) {
  return (
    <React.Suspense fallback={<ApprovalReviewModalLoadingFallback />}>
      <LazyApprovalReviewModal {...props} />
    </React.Suspense>
  );
}

/** Presents one approval in place; returns the modal id so its host can withdraw it. */
export function showApprovalReview(
  input: Readonly<{
    artifactId: string;
    serverId: string;
    initialAccessGrants?: ApprovalReviewInput['initialAccessGrants'];
    onDismissed: () => void;
    onDecisionRecorded?: ApprovalReviewInput['onDecisionRecorded'];
  }>,
): string {
  return Modal.show({
    component: ApprovalReviewModalHost,
    props: input,
    onRequestClose: input.onDismissed,
    // A stray click outside never closes a consent; Close, Escape and the decisions do.
    closeOnBackdrop: false,
    chrome: {
      kind: 'card',
      title: t('approvals.review'),
      testID: 'approvals.in-place.modal',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      dimensions: {
        width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide,
        maxHeightRatio: 0.9,
        size: 'md',
      },
    },
  });
}

/**
 * Presents a mounted Action's pending approval where the person pressed the control
 * (`useMountedActionExecution().approval`): it opens once per approval, closes when the approval
 * settles, and a review closed without an answer can be reopened from the surface's waiting line.
 */
export function useInPlaceApprovalReview(
  approval: Readonly<{
    approvalId: string | null;
    approvalPending: boolean;
    serverId: string | null;
    onDecisionRecorded?: ApprovalReviewInput['onDecisionRecorded'];
  }>,
) {
  const { approvalId, approvalPending, serverId } = approval;
  const [closedId, setClosedId] = React.useState<string | null>(null);
  const shown = React.useRef<Readonly<{
    artifactId: string;
    modalId: string;
  }> | null>(null);
  const presentId =
    approvalPending && approvalId && serverId && closedId !== approvalId
      ? approvalId
      : null;
  React.useEffect(() => {
    const current = shown.current;
    if (current && current.artifactId !== presentId) {
      shown.current = null;
      Modal.hide(current.modalId);
    }
    if (!presentId || !serverId || shown.current) return;
    const modalId = showApprovalReview({
      artifactId: presentId,
      serverId,
      onDecisionRecorded: approval.onDecisionRecorded,
      onDismissed: () => {
        if (shown.current?.modalId === modalId) shown.current = null;
        setClosedId(presentId);
      },
    });
    shown.current = { artifactId: presentId, modalId };
  }, [presentId, serverId, approval.onDecisionRecorded]);
  // The surface that asked owns the review: leaving it withdraws the dialog, never the request.
  React.useEffect(
    () => () => {
      if (shown.current) Modal.hide(shown.current.modalId);
      shown.current = null;
    },
    [],
  );
  const reopen = React.useCallback(() => setClosedId(null), []);
  return {
    waiting: Boolean(approvalPending && approvalId && closedId === approvalId),
    reopen,
  };
}

export type InPlaceApprovalReview = ReturnType<typeof useInPlaceApprovalReview>;

const styles = StyleSheet.create(() => ({
  loading: {
    minHeight: 160,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));
