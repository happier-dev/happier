import * as React from 'react';
import { View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { useApprovalReview, type ApprovalReviewInput } from './useApprovalReview';

export type ApprovalReviewModalProps = CustomModalInjectedProps &
  Readonly<{
    artifactId: string;
    serverId: string;
    /** The host owns withdrawal or reopening when the person closes the review. */
    onDismissed?: () => void;
    onDecisionRecorded?: ApprovalReviewInput['onDecisionRecorded'];
  }>;

/**
 * An approval reviewed where it was asked for: the same review and decision controller as the Inbox page
 * (`useApprovalReview`), in a dialog (a bottom sheet on a phone). What is decided fills the body and the
 * decision stays in the card's footer. The requester facts identify who asked and which Account runs it.
 */
export function ApprovalReviewModal(props: ApprovalReviewModalProps) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const { onClose, onDismissed, setChrome } = props;
  const close = React.useCallback(() => {
    onDismissed?.();
    onClose();
  }, [onClose, onDismissed]);
  const openRoute = React.useCallback((route: Href) => {
    close();
    router.push(route);
  }, [close, router]);
  const review = useApprovalReview({
    artifactId: props.artifactId,
    serverId: props.serverId,
    onBack: close,
    onDecisionRecorded: props.onDecisionRecorded,
    // A route opens behind this dialog, so the review closes first.
    onOpenRoute: openRoute,
  });
  const ready = review.kind === 'ready' ? review : null;
  const decision = ready?.decision ?? null;
  const readyTitle = ready?.title;
  // Once answered, the page's header names the status; here that line is the subtitle.
  const settledStatus = ready && !ready.open ? ready.headerFacts.find(fact => fact.key === 'status')?.text : undefined;
  const readySubtitle = ready ? (joinHappierFacts(settledStatus, ready.description, ready.pendingOverrideStatus) || null) : undefined;
  const chrome = React.useMemo(() => ({
    kind: 'card' as const,
    ...(readyTitle !== undefined
      ? { title: readyTitle, subtitle: readySubtitle }
      : {}),
    footer: decision,
  }), [readyTitle, readySubtitle, decision]);
  useModalCardChrome(setChrome, chrome);

  if (review.kind === 'loading') {
    return (
      <View style={styles.loading}>
        <ActivitySpinner size="large" color={theme.colors.text.secondary} />
      </View>
    );
  }
  if (review.kind !== 'ready') {
    return (
      <View style={styles.body}>
        <SurfaceStateCard
          testID="approvals.in-place.unavailable"
          size="line"
          kind="error"
          title={review.message}
          action={
            review.kind === 'error' && review.retry
              ? { label: t('common.retry'), onPress: review.retry }
              : undefined
          }
        />
      </View>
    );
  }
  return (
    <ListPresentationProvider value="page" pageInsets="contained">
      <View testID="approvals.in-place" style={styles.body}>
        {review.workflowReason}
        {/* While it waits, the facts are the whole story; once answered, its status and outcome lead. */}
        {review.open && !review.requestNotice ? null : review.requestGroup}
        {review.sections}
        {review.confidential}
        {review.requesterConfirmationSection}
        {review.requesterContext}
        {review.requesterConfirmationSection ? (
          <View style={styles.recordFooter}>
            <Text variant="meta" style={styles.recordText}>
              {t('approvals.requesterRecord')}
            </Text>
            <TextLinkButton
              testID="approvals.in-place.actions-settings"
              label={t('approvals.requesterActionsSettings')}
              size="meta"
              onPress={() => {
                close();
                router.push('/settings/actions');
              }}
            />
          </View>
        ) : null}
        {/* "Next time in this Session" sits right above the decision in the card's footer. */}
        {review.sessionConsent}
        {/* Without card chrome (an embedding host), the decision ends the body. */}
        {setChrome ? null : decision}
      </View>
    </ListPresentationProvider>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Card chrome pads only its header and footer; the body aligns with the title's edge.
  body: {
    gap: theme.space.s16,
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s16,
  },
  loading: {
    minHeight: 160,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordFooter: {
    gap: theme.space.s4,
    alignItems: 'flex-start',
  },
  recordText: {
    color: theme.colors.text.secondary,
  },
}));
