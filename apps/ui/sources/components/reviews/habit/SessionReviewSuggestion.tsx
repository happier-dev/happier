import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { reviewQaStartSeed } from '@/components/reviews/reviewQaStartSeed';
import { useReviewList } from '@/components/reviews/useReviewList';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Typography } from '@/constants/Typography';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useDerivedSessionChangeSet } from '@/sync/domains/session/changes/hooks/useDerivedSessionChangeSet';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
  useActiveServerAccountScopeLifetime,
  useSessionSelector,
} from '@/sync/store/hooks';
import { t } from '@/text';

import { isSessionReviewHabitOn, REVIEW_HABIT_WORKFLOW_ID } from './reviewHabit';
import {
  isSessionReviewSuggestionTurn,
  resolveSessionReviewSuggestion,
} from './sessionReviewSuggestionDecision';

const REVIEW_HABIT_SETS = Object.freeze({ workflow: REVIEW_HABIT_WORKFLOW_ID });
/** Coverage takes the greatest captured Session sequence in this page, whose order is updatedAt, not coverage. */
const COVERING_REVIEWS_PAGE = 20;

/**
 * The transcript's session-finished suggestion (lab `session-finished`): "N changed files haven't been reviewed ·
 * Review them · Review after each turn". Nothing is read while the agent works; the changes, Reviews and habit are
 * read only once it is idle, and only while it has changed files. The decision owner uses the latest turn's
 * accepted changed-files fact, so older unreviewed files do not repeat the suggestion after an unchanged turn.
 * A turn that changed the interface offers to try it instead (lab `session:suggest`): "UI changed in N files · Try it ·
 * Review and try it · Try UI changes after each turn"; the last opens the same habit, whose testing is switched on there.
 */
export const SessionReviewSuggestion = React.memo(
  function SessionReviewSuggestion(
    props: Readonly<{
      sessionId: string;
      serverId?: string | null;
    }>,
  ) {
    const serverId = props.serverId ?? null;
    const presented = useLayoutPresentationActive();
    const thinking = useSessionSelector(
      props.sessionId,
      serverId,
      (session) => session?.thinking === true,
    );
    // Both offers start work in the Session, so a person who may only read it gets neither.
    const maySend = useSessionSelector(
      props.sessionId,
      serverId,
      (session) => session?.access?.capabilities.submitAgentInput === true,
    );
    return !presented || thinking || !maySend || !serverId ? null : (
      <IdleSessionChanges sessionId={props.sessionId} serverId={serverId} />
    );
  },
);

function IdleSessionChanges(
  props: Readonly<{ sessionId: string; serverId: string }>,
) {
  const address = React.useMemo(
    () => ({ serverId: props.serverId, sessionId: props.sessionId }),
    [props.serverId, props.sessionId],
  );
  const { sessionChangeSet } = useDerivedSessionChangeSet(address, undefined, { includeDiffs: false });
  const latestTurn = useSessionSelector(props.sessionId, props.serverId, session =>
    session?.sessionTurns?.turns.find(turn => turn.turnId === session.latestTurnId));
  return sessionChangeSet && sessionChangeSet.files.length > 0 && isSessionReviewSuggestionTurn(latestTurn) ? (
    <ChangedSessionSuggestion
      sessionId={props.sessionId}
      serverId={props.serverId}
      changeSet={sessionChangeSet}
      latestTurn={latestTurn}
    />
  ) : null;
}

function ChangedSessionSuggestion(
  props: Readonly<{
    sessionId: string;
    serverId: string;
    latestTurn: SessionTurnV1;
    changeSet: NonNullable<
      ReturnType<typeof useDerivedSessionChangeSet>['sessionChangeSet']
    >;
  }>,
) {
  const { sessionId, serverId } = props;
  const lifetime = useActiveServerAccountScopeLifetime();
  const sameHome =
    lifetime !== null &&
    areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, serverId);
  const reviews = useReviewList(
    {
      sourceSessionId: sessionId,
      state: 'completed',
      limit: COVERING_REVIEWS_PAGE,
    },
    { enabled: sameHome },
  );
  const sessionHabitRequest = React.useMemo(() => ({ lifetimeSession: { sessionId } }), [sessionId]);
  const sessionHabit = useWorkflowTriggerSets(
    sameHome ? sessionHabitRequest : null,
    sameHome ? lifetime : null,
  );
  const accountHabit = useWorkflowTriggerSets(
    sameHome ? REVIEW_HABIT_SETS : null,
    sameHome ? lifetime : null,
  );
  const habitKnown =
    sessionHabit.status === 'ready' && accountHabit.status === 'ready';
  const suggestion = React.useMemo(
    () =>
      !sameHome || !habitKnown
        ? null
        : resolveSessionReviewSuggestion({
            sessionId,
            thinking: false,
            latestTurnId: props.latestTurn.turnId,
            turns: [props.latestTurn],
            changeSet: props.changeSet,
            reviews: reviews.items,
            habitOn: isSessionReviewHabitOn(
              sessionHabit.sets,
              accountHabit.sets,
              props.latestTurn.automationLifecycleFacts,
            ),
          }),
    [
      sameHome,
      habitKnown,
      sessionId,
      props.latestTurn,
      props.changeSet,
      reviews.items,
      sessionHabit.sets,
      accountHabit.sets,
    ],
  );
  const openRunDraft = useOpenExecutionRunLauncherDraft();
  const router = useRouter();
  const reviewThem = React.useCallback(() => {
    if (!lifetime?.isCurrent()) return;
    void openRunDraft({ scope: lifetime.scope, sessionId, actionId: 'review.start' });
  }, [lifetime, openRunDraft, sessionId]);
  const tryIt = React.useCallback((includeReview: boolean) => {
    if (!lifetime?.isCurrent()) return;
    void openRunDraft(reviewQaStartSeed({ scope: lifetime.scope, sessionId, includeReview }));
  }, [lifetime, openRunDraft, sessionId]);
  // Session Info opens the habit cadence and reviewer choices.
  const openReviewHabit = React.useCallback(() => {
    router.push({
      pathname: '/session/[id]/triggers',
      params: { id: sessionId, serverId },
    } as never);
  }, [router, serverId, sessionId]);
  return suggestion ? (
    <SuggestionLine
      unreviewedCount={suggestion.unreviewedCount}
      changedUiCount={suggestion.latestTurnHasUnreviewedUiChanges ? suggestion.unreviewedUiCount : null}
      onReviewThem={reviewThem}
      onTryIt={tryIt}
      onOpenReviewHabit={openReviewHabit}
    />
  ) : null;
}

/** The line itself, from settled facts. */
function SuggestionLine(
  props: Readonly<{
    unreviewedCount: number;
    /** Set when the latest turn changed the interface: the line then offers to try it. */
    changedUiCount: number | null;
    onReviewThem: () => void;
    onTryIt: (includeReview: boolean) => void;
    onOpenReviewHabit: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  // The transcript's own column, so the line sits on the message text's edge.
  const columnStyle = useLayoutMaxWidthStyle();
  const { changedUiCount } = props;
  return (
    <View style={styles.row}>
      <View
        style={[styles.column, columnStyle]}
        testID="session-review-suggestion"
      >
        <View style={styles.fact}>
          <Icon
            name={changedUiCount === null ? 'check-square' : 'cursor-click'}
            size={14}
            color={theme.colors.text.tertiary}
          />
          <Text variant="body" style={{ color: theme.colors.text.secondary }}>
            {changedUiCount === null
              ? t('reviewWalkthrough.detail.reviewSuggestionUnreviewed', { count: props.unreviewedCount })
              : t('reviewWalkthrough.detail.reviewSuggestionUiChanged', { count: changedUiCount })}
          </Text>
        </View>
        {changedUiCount === null ? (
          <>
            <SuggestionOffer
              testID="session-review-suggestion:review"
              title={t('reviewWalkthrough.detail.reviewSuggestionReviewThem', { count: props.unreviewedCount })}
              onPress={props.onReviewThem}
            />
            <SuggestionOffer
              testID="session-review-suggestion:habit"
              title={t('reviewWalkthrough.detail.reviewHabitTitle')}
              onPress={props.onOpenReviewHabit}
            />
          </>
        ) : (
          <>
            <SuggestionOffer
              testID="session-review-suggestion:try"
              leading={<Icon name="cursor-click" size={13} color={theme.colors.text.primary} style={styles.offerMark} />}
              title={t('reviewWalkthrough.start.tryIt.title')}
              onPress={() => props.onTryIt(false)}
            />
            <SuggestionOffer
              testID="session-review-suggestion:review-and-try"
              title={t('reviewWalkthrough.detail.reviewSuggestionReviewAndTryIt')}
              onPress={() => props.onTryIt(true)}
            />
            <SuggestionOffer
              testID="session-review-suggestion:try-habit"
              title={t('reviewWalkthrough.detail.reviewSuggestionTryEachTurn')}
              onPress={props.onOpenReviewHabit}
            />
          </>
        )}
      </View>
    </View>
  );
}

/** One offer of the line: the lab's round pill at the small control height. */
function SuggestionOffer(
  props: Readonly<{ testID: string; title: string; leading?: React.ReactNode; onPress: () => void }>,
) {
  return (
    <RoundButton
      testID={props.testID}
      size="small"
      display="secondary"
      capsuleHeight={PAGE_LIST_METRICS.smallControlHeightPx}
      textStyle={styles.offerText}
      leading={props.leading}
      title={props.title}
      onPress={props.onPress}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    justifyContent: 'center',
    paddingTop: theme.space.s4,
    paddingBottom: theme.space.s8,
  },
  column: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
  },
  fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  offerText: { ...Typography.variant('body', 'medium') },
  offerMark: { marginEnd: theme.space.s2 },
}));
