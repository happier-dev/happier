import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { useApprovalWorkspaceFileTarget, type ApprovalWorkspaceFileContext } from './useApprovalWorkspaceFileTarget';
import { useApprovalReview, type ApprovalReviewInput } from './useApprovalReview';

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface.base,
  },
  page: {
    flex: 1,
    minHeight: 0,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.space.s24,
  },
  recoveryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: theme.space.s12,
    marginTop: theme.space.s12,
  },
}));

function ApprovalFileLink({ file }: Readonly<{ file: ApprovalWorkspaceFileContext }>) {
  const target = useApprovalWorkspaceFileTarget(file);
  const { canOpen, open } = useWorkspaceFileOpener();
  if (!target || !canOpen) return null;
  return (
    <ItemGroup surface="none">
      <Item testID="approvals.open-file" title={t('files.viewer.openFile')} accessibilityRole="link" webRole="link"
        onPress={() => { void open(target, { rootPath: file.source.rootPath, view: 'view' }); }} />
    </ItemGroup>
  );
}

/** The Inbox's approval page: the shared review (`useApprovalReview`) in page chrome. */
export const ApprovalDetailScreen = React.memo((props: ApprovalReviewInput) => {
  const { theme } = useUnistyles();
  const review = useApprovalReview(props);

  if (review.kind === 'loading') {
    return (
      <View style={styles.container}>
        <View style={styles.loading}>
          <ActivitySpinner size="large" color={theme.colors.text.secondary} />
        </View>
      </View>
    );
  }

  if (review.kind === 'locked') {
    return (
      <View style={styles.container}>
        <View style={styles.loading}>
          <Text style={{ color: theme.colors.text.secondary }}>{review.message}</Text>
          <View style={{ height: 12 }} />
          <RoundButton
            size="normal"
            display="secondary"
            title={t('common.back')}
            onPress={() => review.goBack()}
          />
        </View>
      </View>
    );
  }

  if (review.kind === 'error') {
    return (
      <View style={styles.container}>
        <View style={styles.loading}>
          <SurfaceStateCard testID="approvals.loadError" kind={review.nothingHere ? 'empty' : 'error'} size="line" title={review.message}
            diagnosticCode={review.diagnosticCode} />
          <View style={styles.recoveryActions}>
            {review.retry ? (
              <RoundButton
                testID="approvals.retry"
                size="normal"
                title={t('common.retry')}
                accessibilityLabel={t('common.retry')}
                onPress={review.retry}
              />
            ) : null}
            <RoundButton
              size="normal"
              display="secondary"
              title={t('common.back')}
              accessibilityLabel={t('common.back')}
              onPress={() => review.goBack()}
            />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.page}>
    <ItemList>
      <PageHeader
        testID="approvals.header"
        alwaysShowTitle
        // A pane's open-in-window and close controls end the title's line, as a pane header's do; the status and facts
        // run beneath at full width instead of pushing the controls under them (VISUAL-PASS-RELAUNCH3 D17).
        actionsLayout="hang"
        title={review.title}
        description={review.description}
        details={review.workflowReason}
        meta={review.headerFacts.length > 0 ? review.headerFacts : undefined}
      />

      {review.statusFollowsFacts ? null : review.requestGroup}
      {review.sections}
      {review.workspaceFile ? <ApprovalFileLink file={review.workspaceFile} /> : null}
      {/* A confidential entry is the decision itself: its credential form leads, like any decision. */}
      {review.confidential}
      {review.requesterContext}
      {review.sessionConsent}
      {review.decision && !review.pinDecision ? <ItemGroup surface="none">{review.decision}</ItemGroup> : null}
      {review.statusFollowsFacts ? review.requestGroup : null}
      {review.workspaceSyncReview}
      {review.requesterConfirmationSection}
    </ItemList>
    {review.decision && review.pinDecision ? (
      <PagePinnedBar testID="approvals.pinned-decision">{review.decision}</PagePinnedBar>
    ) : null}
    </View>
  );
});

ApprovalDetailScreen.displayName = 'ApprovalDetailScreen';
