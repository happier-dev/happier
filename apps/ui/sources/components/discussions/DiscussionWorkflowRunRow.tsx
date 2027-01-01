import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter, type Href } from 'expo-router';
import type {
  WorkflowRunPrivateMetadataV1,
  WorkflowRunStartResultV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { formatElapsedDuration } from '@/components/machines/durationWords';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { TranscriptContentDemandProvider, useTranscriptRowContentDemand } from '@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand';
import type { DiscussionWorkflowRound } from './discussionTimelineProjection';
import { WorkflowRunFoldHeader } from '@/components/workflows/presentation/WorkflowRunFoldHeader';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { WorkflowPendingRunApprovalNotice } from '@/components/workflows/run/WorkflowStartingLine';
import {
  formatWorkflowRunDisplayName,
  resolveWorkflowRunDisplayName,
} from '@/components/workflows/presentation/workflowRunDisplayName';
import { useWorkflowInlineRunControls } from '@/components/workflows/run/useWorkflowInlineRunControls';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
  describeWorkflowRunState,
  isTerminalWorkflowRunState,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import { createWorkflowRunAgainRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

type DiscussionWorkflowRunProps = Readonly<{
  run: WorkflowRunSummaryV1;
  metadata: WorkflowRunPrivateMetadataV1 | null | undefined;
  supportsAnotherRound: boolean | undefined;
  canEdit: boolean;
  accountLifetime: ServerAccountScopeLifetime;
  /** The new Run stays here: the list re-reads and shows it under its message. */
  onStarted: (result: WorkflowRunStartResultV1) => void;
  /** The committed replies this Run published here, in thread order. */
  publishedMessageIds: readonly string[];
  /** Save as pattern from this finished Run's replies; the Discussion's one capture controller. */
  onSaveAsPattern: (messageIds: readonly string[]) => void;
}>;

/** How a Run of this Discussion stands: its state, then its answers once it ended, or how far it is. */
export function describeDiscussionWorkflowRun(
  run: WorkflowRunSummaryV1,
  answerCount: number,
  { canReview, cancelRequested }: Readonly<{ canReview: boolean; cancelRequested?: boolean }>,
) {
  const lifecycle = describeWorkflowRunState(run, { cancelRequested, inAttentionWindow: canReview ? undefined : false });
  const progress = describeWorkflowRunProgress(run.stepProgress);
  return {
    lifecycle,
    details: [lifecycle.label, ...(isTerminalWorkflowRunState(run.state)
      ? answerCount > 0 ? [t('workflows.start.answerCount', { count: answerCount })] : []
      : progress ? [progress] : [])],
  };
}

/** What the Run is and how it stands, as the header line reads it: the name, its state, then its answers or progress. */
function useRunLine(props: Pick<DiscussionWorkflowRunProps, 'run' | 'metadata' | 'publishedMessageIds' | 'canEdit'> & Readonly<{ cancelRequested?: boolean }>) {
  const { run, metadata } = props;
  const answerCount = props.publishedMessageIds.length;
  return React.useMemo(() => ({
    verb: formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(metadata)),
    ...describeDiscussionWorkflowRun(run, answerCount, { canReview: props.canEdit, cancelRequested: props.cancelRequested }),
  }), [answerCount, metadata, props.canEdit, props.cancelRequested, run]);
}

/**
 * A Pattern run started from this Discussion, under the message that started it (lab T4 FD): the shared
 * Run band names it and its state, and Open goes to the full Run. Replies arrive as ordinary attributed
 * messages; this row never repeats them.
 *
 * The Run's own operations (Run again, Another round, Save as pattern) live in exactly one place: on the end row
 * after its last published reply when the timeline placed one (`endRow`), otherwise on this header
 * (a live Run, or a finished one with nothing published here).
 */
export const DiscussionWorkflowRunRow = React.memo(function DiscussionWorkflowRunRow(
  props: DiscussionWorkflowRunProps & Readonly<{ endRow?: boolean }>,
) {
  return props.endRow === true
    ? <DiscussionWorkflowRunHeader {...props} actions={null} refusal={null} />
    : <DiscussionWorkflowRunWithControls {...props} placement="header" />;
});

/** The quiet row that closes a finished Run after its last published reply and offers its next actions. */
export const DiscussionWorkflowRunEndRow = React.memo(function DiscussionWorkflowRunEndRow(props: DiscussionWorkflowRunProps & Readonly<{
  /** How far the thread's reply text stands in from its row edge (past the speaker face): the end row starts there. */
  replyTextInset: number;
}>) {
  return <DiscussionWorkflowRunWithControls {...props} placement="end" />;
});

function DiscussionWorkflowRunWithControls(props: DiscussionWorkflowRunProps & Readonly<{ placement: 'header' | 'end'; replyTextInset?: number }>) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const controls = useWorkflowInlineRunControls({
    run: props.run,
    definition: null,
    acceptedContext: null,
    supportsAnotherRound: props.supportsAnotherRound,
    accountLifetime: props.accountLifetime,
    canEdit: props.canEdit,
    onStarted: props.onStarted,
  });
  const runId = props.run.id;
  const pending = controls.start.pendingRunId !== null && controls.start.isPending(controls.start.pendingRunId);
  const anotherRound = controls.anotherRound;
  const runAgain = controls.canOpenReuse ? () => {
    if (props.accountLifetime.isCurrent()) {
      router.push(createWorkflowRunAgainRoute(runId, props.accountLifetime.scope.serverId) as Href);
    }
  } : null;
  const { publishedMessageIds, onSaveAsPattern } = props;
  const savePattern = React.useCallback(() => onSaveAsPattern(publishedMessageIds), [onSaveAsPattern, publishedMessageIds]);
  const canSavePattern = isTerminalWorkflowRunState(props.run.state) && publishedMessageIds.length > 0;
  const operationPending = pending || controls.pendingControl !== null;
  // A phone keeps the band to one line (lab T4-Fp): Pause, Resume and Stop are named icons of one size, so
  // Resume takes Pause's place and Stop never slides under the finger that just paused.
  const phone = useDeviceType() === 'phone';
  const pauseLabel = t('workflows.run.pauseAtBoundary');
  const pause = props.canEdit && controls.availability.pause ? phone ? (
    <IconButton
      testID={`discussion-workflow-run-pause:${runId}`}
      iconName="pause-circle"
      variant="plain"
      accessibilityLabel={pauseLabel}
      tooltip={pauseLabel}
      disabled={operationPending}
      busy={controls.pendingControl === 'pause'}
      onPress={() => void controls.submitControl('pause')}
    />
  ) : (
    <SectionActionButton
      testID={`discussion-workflow-run-pause:${runId}`}
      title={pauseLabel}
      icon="pause-circle"
      disabled={operationPending}
      loading={controls.pendingControl === 'pause'}
      onPress={() => void controls.submitControl('pause')}
    />
  ) : null;
  const resumeLabel = props.run.state === 'interrupted' ? t('common.continue') : t('workflows.run.resume');
  const resume = controls.canResume ? phone ? (
    <IconButton
      testID={`discussion-workflow-run-resume:${runId}`}
      iconName="play-circle"
      variant="plain"
      accessibilityLabel={resumeLabel}
      tooltip={resumeLabel}
      disabled={operationPending}
      busy={controls.pendingControl === 'resume'}
      onPress={() => void controls.submitControl('resume')}
    />
  ) : (
    <SectionActionButton
      testID={`discussion-workflow-run-resume:${runId}`}
      title={resumeLabel}
      icon="play-circle"
      disabled={operationPending}
      loading={controls.pendingControl === 'resume'}
      onPress={() => void controls.submitControl('resume')}
    />
  ) : null;
  const stopLabel = controls.pendingControl === 'cancel' ? t('workflows.run.stopping')
    : controls.cancelRequested ? t('workflows.run.stopAgain') : t('workflows.run.stop');
  // Stop stays bordered beside the quiet Pause, as on the Run page.
  const stop = props.canEdit && controls.availability.cancel ? phone ? (
    <IconButton
      testID={`discussion-workflow-run-stop:${runId}`}
      icon={<Icon name="stop" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
      accessibilityLabel={stopLabel}
      tooltip={stopLabel}
      disabled={operationPending}
      busy={controls.pendingControl === 'cancel'}
      onPress={() => void controls.submitControl('cancel')}
    />
  ) : (
    <ToolbarButton
      testID={`discussion-workflow-run-stop:${runId}`}
      label={stopLabel}
      icon={<Icon name="stop" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
      destructive
      disabled={operationPending}
      busy={controls.pendingControl === 'cancel'}
      onPress={() => void controls.submitControl('cancel')}
    />
  ) : null;
  const replay = runAgain ? (
    <SectionActionButton
      testID={`discussion-workflow-run-again:${runId}`}
      title={t('workflows.run.runAgain')}
      icon="arrow-clockwise"
      disabled={operationPending}
      onPress={runAgain}
    />
  ) : null;
  const another = anotherRound ? (
    <ToolbarButton
      testID={`discussion-workflow-run-another-round:${runId}`}
      label={t('workflows.start.anotherRound')}
      icon={<Icon name="arrows-clockwise" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
      disabled={operationPending}
      busy={pending}
      onPress={() => void anotherRound()}
    />
  ) : null;
  const save = canSavePattern ? (
    // Quiet beside the bordered Another round (lab T4 FD): keeping the replies is the rarer step.
    <SectionActionButton
      testID={`discussion-workflow-run-save-pattern:${runId}`}
      title={t('workflows.start.capture.title')}
      icon="bookmark"
      onPress={savePattern}
    />
  ) : null;
  // A phone row has room for one named step: the likeliest stays (Another round, else Run again) and the rest wait in ⋯.
  const folded: readonly PageHeaderMenuAction[] = !phone ? [] : [
    ...(runAgain && another ? [{ id: 'run-again', testID: `discussion-workflow-run-again:${runId}`, title: t('workflows.run.runAgain'),
      icon: 'arrow-clockwise' as const, disabled: operationPending, onSelect: runAgain }] : []),
    ...(canSavePattern && (another || replay) ? [{ id: 'save-pattern', testID: `discussion-workflow-run-save-pattern:${runId}`,
      title: t('workflows.start.capture.title'), icon: 'bookmark' as const, onSelect: savePattern }] : []),
  ];
  const nextSteps = <>
    {folded.some(action => action.id === 'run-again') ? null : replay}
    {another}
    {folded.some(action => action.id === 'save-pattern') ? null : save}
    {folded.length > 0 ? <PageHeaderMenu triggerTestID={`discussion-workflow-run-more:${runId}`} actions={folded} /> : null}
  </>;
  const startRefusal = controls.start.refusal;
  const refusal = controls.controlError ? (
    <SurfaceStateCard
      testID={`discussion-workflow-run-control-error:${runId}`}
      size="line"
      kind="error"
      accessibilitySemantics={controls.controlError.accessibilitySemantics}
      title={controls.controlError.title}
      reason={controls.controlError.message}
    />
  ) : startRefusal ? (
    <SurfaceStateCard
      testID={`discussion-workflow-run-refusal:${runId}`}
      size="line"
      kind="error"
      accessibilitySemantics="status"
      title={startRefusal.message}
    />
  ) : null;
  const feedback = <>
    <WorkflowPendingRunApprovalNotice approval={controls.start.pendingApproval} testID={`discussion-workflow-run-approval:${runId}`} />
    {refusal}
  </>;
  if (props.placement === 'header') {
    return <DiscussionWorkflowRunHeader {...props} cancelRequested={controls.cancelRequested}
      actions={pause || resume || stop || replay || another || save ? <>{pause}{resume}{stop}{nextSteps}</> : null} refusal={feedback} />;
  }
  return <DiscussionWorkflowRunEnd {...props} actions={nextSteps} refusal={feedback} />;
}

function DiscussionWorkflowRunHeader(props: DiscussionWorkflowRunProps & Readonly<{
  cancelRequested?: boolean;
  actions: React.ReactNode;
  refusal: React.ReactNode;
}>) {
  const router = useRouter();
  const column = useLayoutMaxWidthStyle();
  const serverId = props.accountLifetime.scope.serverId;
  const runId = props.run.id;
  const open = React.useCallback(() => {
    router.push(createWorkflowRunRoute(runId, serverId) as Href);
  }, [router, runId, serverId]);
  const line = useRunLine(props);
  const presentation = React.useMemo(() => ({ verb: line.verb, details: line.details,
    meta: null, icon: null, workflowName: null, trigger: null, runState: line.lifecycle }), [line]);
  return (
    <View style={[styles.outer, column]} testID={`discussion-workflow-run:${runId}`}>
      <View style={styles.container}>
        <WorkflowRunFoldHeader runId={runId} disclosure={null} presentation={presentation} onOpen={open} actions={props.actions} />
        {props.refusal}
      </View>
    </View>
  );
}

function DiscussionWorkflowRunEnd(props: DiscussionWorkflowRunProps & Readonly<{
  replyTextInset?: number;
  actions: React.ReactNode;
  refusal: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const column = useLayoutMaxWidthStyle();
  const line = useRunLine(props);
  const { createdAt, finishedAt } = props.run;
  const elapsedMs = finishedAt === null ? Number.NaN : Date.parse(finishedAt) - Date.parse(createdAt);
  const elapsed = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? formatElapsedDuration(elapsedMs) : null;
  const runId = props.run.id;
  return (
    <View style={[styles.outer, column]} testID={`discussion-workflow-run-end:${runId}`}>
      <View style={[styles.endContainer, { paddingLeft: theme.space.s16 + (props.replyTextInset ?? 0) }]}>
        <View style={styles.end}>
          {/* Which run these act on, in the thread's quiet meta voice: the replies above can be several runs'. */}
          <View style={styles.endSummary}>
            <WorkflowRunStateMark presentation={line.lifecycle} size={ICON_SIZE.xs} />
            <Text style={styles.endLine} numberOfLines={2}>
              {[line.verb, line.lifecycle.label, ...(elapsed ? [elapsed] : [])].join(' · ')}
            </Text>
          </View>
          <View style={styles.endActions}>{props.actions}</View>
        </View>
        {props.refusal}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // As the Session fold: centered in the thread column, at most its width.
  outer: { width: '100%', alignSelf: 'center' },
  container: {
    width: '100%',
    paddingHorizontal: theme.space.s16,
    // The band follows the message that started it as its own line, not as part of that bubble.
    paddingTop: theme.space.s8,
    paddingBottom: theme.space.s12,
    gap: theme.space.s4,
  },
  // Under the last reply, on the replies' text edge: no band, the actions carry it.
  endContainer: {
    width: '100%',
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s6,
    paddingBottom: theme.space.s12,
    gap: theme.space.s4,
  },
  end: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s12,
    rowGap: theme.space.s6,
  },
  // The summary takes the line's free width, which puts the actions at its end; on a phone they wrap
  // beneath it and start on the reply's text edge.
  endSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  endLine: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
  endActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
  },
}));


/** One recorded round wraps the same Discussion rows used outside a round. */
export const DiscussionWorkflowRoundRow = React.memo(function DiscussionWorkflowRoundRow(props: Readonly<{
  round: DiscussionWorkflowRound;
  children: React.ReactNode;
  digest: React.ReactNode;
  rows: readonly Readonly<{ message: Readonly<{ id: string }> }>[];
  /** The message this Discussion was opened at. A reply folded in this round opens it once. */
  linkedMessageId?: string;
  onVisibleMessageIdsChange?: (key: string, messageIds: readonly string[] | null) => void;
  resolveSessionLabel: (sessionId: string) => string | null;
}>) {
  const viewable = useTranscriptRowContentDemand();
  // The round's band sits in the thread column like the Run band above it; its replies keep their own rows.
  const column = useLayoutMaxWidthStyle();
  const messageIds = React.useMemo(() => props.rows.map(row => row.message.id), [props.rows]);
  // The digest is readable while the round is folded, so a link to it leaves the fold alone.
  const linkedReplyId = props.linkedMessageId !== undefined && props.linkedMessageId !== props.round.digestMessageId
    && messageIds.includes(props.linkedMessageId) ? props.linkedMessageId : null;
  const [choice, setChoice] = React.useState<boolean | null>(linkedReplyId === null ? null : true);
  const [openedReplyId, setOpenedReplyId] = React.useState(linkedReplyId);
  if (openedReplyId !== linkedReplyId) {
    setOpenedReplyId(linkedReplyId);
    if (linkedReplyId !== null) setChoice(true);
  }
  const expanded = !props.round.finished || props.round.digestMessageId === null || choice === true;
  const roundKey = JSON.stringify([props.round.runId, props.round.index, messageIds[0]]);
  const digestMessageId = props.round.digestMessageId;
  const displayedMessageIds = React.useMemo(() => expanded ? messageIds
    : digestMessageId && messageIds.includes(digestMessageId) ? [digestMessageId] : [], [digestMessageId, expanded, messageIds]);
  React.useEffect(() => {
    props.onVisibleMessageIdsChange?.(roundKey, viewable ? displayedMessageIds : []);
    return () => props.onVisibleMessageIdsChange?.(roundKey, null);
  }, [displayedMessageIds, props.onVisibleMessageIdsChange, roundKey, viewable]);
  const names = props.round.sitOut.map(id => props.resolveSessionLabel(id) ?? t('session.collaboration.discussion.participants.session')).join(', ');
  return <View testID={`discussion-workflow-round:${props.round.runId}:${props.round.index}`}>
    <ExpandableItem expanded={expanded} onExpandedChange={setChoice} showDivider={false}
      testID={`discussion-workflow-round-fold:${props.round.runId}:${props.round.index}`}
      header={({ expanded: disclosed, headerProps }) => <View style={[styles.outer, column]}><View style={styles.container}><WorkflowRunFoldHeader
        runId={`${props.round.runId}:round:${props.round.index}`}
        disclosure={{ expanded: disclosed, headerProps }}
        presentation={{ verb: t('workflows.run.occurrenceRound', { number: String(props.round.index + 1) }),
          details: [t('session.collaboration.discussion.workflowRound.speakers', { count: props.round.speakerCount })],
          meta: null, icon: null, workflowName: null, trigger: null, runState: null }} onOpen={null} /></View></View>}
    ><TranscriptContentDemandProvider enabled={expanded}>{props.children}</TranscriptContentDemandProvider></ExpandableItem>
    {!expanded ? props.digest : null}
    {names || props.round.allPassed ? <View style={[styles.outer, column]}><View style={styles.endContainer}>
      {names ? <Text style={styles.endLine}>{t('session.collaboration.discussion.workflowRound.sitOut', { names })}</Text> : null}
      {props.round.allPassed ? <Text style={styles.endLine} accessibilityLiveRegion="polite">{t('session.collaboration.discussion.workflowRound.everyonePassed')}</Text> : null}
    </View></View> : null}
  </View>;
});
