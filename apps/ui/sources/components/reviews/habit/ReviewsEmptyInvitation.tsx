import * as React from 'react';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { addWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { ReviewHabitLaunchProfileField } from './ReviewHabitLaunchProfileField';

import {
  buildReviewHabitTriggerRequest,
  findAccountReviewHabit,
  projectReviewHabitPlacement,
  REVIEW_HABIT_WORKFLOW_ID,
} from './reviewHabit';
import {
  ReviewHabitReviewerSetup,
  alertReviewHabitWriteFailed,
} from './ReviewHabitSetup';

const REVIEW_HABIT_SETS = Object.freeze({ workflow: REVIEW_HABIT_WORKFLOW_ID });

/**
 * The Reviews page with nothing yet (lab `list-empty`): Start a review, and Review after each turn, which sets up
 * the all-sessions review habit in place rather than a second form. The habit is the ordinary Account trigger
 * that links the built-in review; once it exists the invitation offers only Start a review.
 */
export function ReviewsEmptyInvitation(
  props: Readonly<{
    startReview: (() => void) | undefined;
  }>,
) {
  const lifetime = useActiveServerAccountScopeLifetime();
  const read = useWorkflowTriggerSets(REVIEW_HABIT_SETS, lifetime ?? null);
  const habit = React.useMemo(
    () => findAccountReviewHabit(read.sets),
    [read.sets],
  );
  const [setupOwner, setSetupOwner] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime;
    step: 'profile' | 'reviewer';
  }> | null>(null);
  const setup = setupOwner && setupOwner.lifetime === lifetime ? setupOwner.step : null;
  const [profileId, setProfileId] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const cancel = React.useCallback(() => setSetupOwner(null), []);
  const { retry } = read;
  const choose = React.useCallback(
    async (reviewer: ReviewReviewerSelectionV1) => {
      setSetupOwner(null);
      const project = projectReviewHabitPlacement(reviewer);
      const request = project
        ? buildReviewHabitTriggerRequest({ kind: 'account', project, ...(profileId ? { launchProfileId: profileId } : {}) }, [
            reviewer,
          ])
        : null;
      if (!request || !lifetime?.isCurrent()) return;
      setSaving(true);
      try {
        await addWorkflowTrigger(request, { accountLifetime: lifetime });
        retry();
      } catch (error) {
        alertReviewHabitWriteFailed(error);
      } finally {
        setSaving(false);
      }
    },
    [lifetime, profileId, retry],
  );
  const offerHabit =
    lifetime !== null && read.status === 'ready' && habit === null;
  return (
    <SurfaceStateCard
      testID="reviews:empty"
      kind="empty"
      scene="checksPassed"
      title={t('reviewWalkthrough.detail.emptyTitle')}
      reason={t('reviewWalkthrough.detail.emptyReason')}
      replacesContent
      action={
        props.startReview
          ? {
              testID: 'reviews:empty:start',
              shortcutCommandId: 'session.new',
              label: t('reviewWalkthrough.detail.startReview'),
              onPress: props.startReview,
            }
          : undefined
      }
      secondaryAction={
        offerHabit
          ? {
              testID: 'reviews:empty:habit',
              label: t('reviewWalkthrough.detail.reviewAfterEachTurn'),
              onPress: () => {
                if (!lifetime?.isCurrent()) return;
                setProfileId(null);
                setSetupOwner({ lifetime, step: 'profile' });
              },
              disabled: saving || setup !== null,
            }
          : undefined
      }
      actionFooter={
        setup === 'profile' && lifetime ? <>
          <ReviewHabitLaunchProfileField accountLifetime={lifetime} profileId={profileId} onChange={setProfileId} />
          <RoundButton testID="review-habit-profile-continue" title={t('common.continue')}
            onPress={() => setSetupOwner({ lifetime, step: 'reviewer' })} />
          <RoundButton title={t('common.cancel')} onPress={cancel} />
        </> : setup === 'reviewer' && lifetime ? (
          <ReviewHabitReviewerSetup
            accountLifetime={lifetime}
            consumerSessionId={null}
            onChoose={(reviewer) => {
              void choose(reviewer);
            }}
            onCancel={cancel}
          />
        ) : undefined
      }
    />
  );
}
