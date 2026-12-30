import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
  HAPPIER_WORK_UPDATE_CARD_FACT_ICON_SIZE_PX,
  HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX,
  HappierWorkUpdateCard,
  joinHappierFacts,
  type HappierWorkUpdateCardFact,
} from '@happier-dev/plugin-ui/presentation';

import { describeWorkKind } from '@/components/sessions/work/workerKindGlyphs';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { renderWorkUpdateCardSurface, useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { WorkflowFlowView } from '@/components/workflows/flow/WorkflowFlowView';
import { WorkflowBuiltinMark } from '@/components/workflows/presentation/WorkflowBuiltinMark';
import { useWorkflowInlineRunControls } from '@/components/workflows/run/useWorkflowInlineRunControls';
import { useWorkflowRunProducedReview, WorkflowRunReview } from '@/components/workflows/run/WorkflowRunReview';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { WorkflowRunFoldHeader } from '@/components/workflows/presentation/WorkflowRunFoldHeader';
import {
  describeReviewAndConvergeRound,
  describeWorkflowTriggerRunFold,
  readWorkflowFinalLoopOutcome,
  REVIEW_AND_CONVERGE_CATALOG_REF,
  type WorkflowTriggerRunFoldPresentation,
} from '@/components/workflows/presentation/workflowTriggerRunFoldPresentation';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import {
  useSessionManagedWorkflowRunFlow,
  useSessionManagedWorkflowRunFlowRead,
  type SessionManagedWorkflowRunFlow,
} from '@/components/workflows/run/useContextManagedWorkflowRuns';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readWorkflowRunInvocationProgress } from '@/sync/domains/workflows/workflowInvocationReads';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import {
  useActiveServerAccountScope,
  useActiveServerAccountScopeLifetime,
  useWorkflowRun,
} from '@/sync/store/hooks';
import { useStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { findLast } from '@/utils/findLast';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';

import { useTranscriptRowLayoutMutation } from '../measurement/TranscriptRowLayoutMutationContext';
import { useSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { useTranscriptWorkflowRunAnswer } from '../source/TranscriptWorkflowRunAnswer';
import type { WorkflowOriginRunFold } from '../turnGrouping/workflowTranscriptTurns';

type RunRow = ReturnType<typeof useWorkflowRun>;

/**
 * The exact Run behind a fold, read through the one Account-scoped Run row owner.
 *
 * The accepted source, inputs and recorded result are frozen once the Run settles, so a mounted fold
 * opens the Run once and once more when its change-stream summary turns terminal; the store keeps the
 * body for every other surface. Static, public or another Home's transcripts read nothing private.
 */
function useTriggerRunRow(
  runId: string,
  serverId: string | null | undefined,
): Readonly<{ row: RunRow; scope: ServerAccountScope | null; loading: boolean }> {
  const source = useSessionTranscriptSource();
  const activeScope = useActiveServerAccountScope();
  const workflowsAvailable = useWorkflowsAvailability().available;
  const readable =
    source.kind === 'app' &&
    workflowsAvailable &&
    activeScope !== null &&
    typeof serverId === 'string' &&
    areServerProfileIdentifiersEquivalent(activeScope.serverId, serverId);
  const row = useWorkflowRun(readable ? runId : null);
  const [unreadable, setUnreadable] = React.useState<Readonly<{ runId: string; scope: ServerAccountScope }> | null>(null);
  const summaryTerminal = row?.summary
    ? isTerminalWorkflowRunState(row.summary.state)
    : false;
  const detailCurrent =
    row?.detail !== undefined &&
    (!summaryTerminal || isTerminalWorkflowRunState(row.detail.run.state));
  React.useEffect(() => {
    if (!readable || detailCurrent) return;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime === null) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    void workflowRunDetailActions.getRun(runId, controller.signal).then(
      (detail) => {
        if (controller.signal.aborted || !lifetime.isCurrent()) return;
        publishOpenedWorkflowRunDetail(detail, lifetime.scope);
      },
      () => {
        if (!controller.signal.aborted && lifetime.isCurrent()) setUnreadable({ runId, scope: activeScope });
      },
    );
    return () => {
      retirement.dispose();
      controller.abort();
    };
  }, [activeScope, detailCurrent, readable, runId, summaryTerminal]);
  const loading = readable && row?.detail === undefined
    && (unreadable?.runId !== runId || unreadable.scope !== activeScope);
  return { row: readable ? row : null, scope: readable ? activeScope : null, loading };
}

/**
 * Whether Keep going's second opinion disagreed (08 §3.1): the branch its own condition recorded. The step
 * index names the condition but not the branch, so its content is opened. Null until it is read. A Goal that
 * changed while the opinion was written refuses to be completed: then the first step of the other branch failed.
 */
const SecondOpinionOutcome = React.memo(function SecondOpinionOutcome(
  props: Readonly<{
    runId: string;
    serverId: string | null;
    children: (disagreed: boolean | null, completionRefused: boolean) => React.ReactNode;
  }>,
) {
  const flow = useSessionManagedWorkflowRunFlow(props.runId, props.serverId);
  const lifetime = useActiveServerAccountScopeLifetime();
  const { runId } = props;
  const decisionId = findLast(flow?.runStates.get('second-opinion-disagreed') ?? [], (state) => state.lifecycle === 'completed')?.invocationId;
  const storeKey = lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
  const subscription = React.useMemo(
    () => storeKey === null ? undefined : { workflowRunInvocationsByRunId: [storeKey] as const },
    [storeKey],
  );
  const selected = useStorage((state) => {
    const container = storeKey === null || decisionId === undefined ? undefined
      : state.workflowRunInvocationsByRunId[storeKey]?.factsById[decisionId]?.opened?.progress.container;
    return container?.kind === 'if' ? container.selected : null;
  }, subscription);
  React.useEffect(() => {
    if (lifetime === null || decisionId === undefined || selected !== null) return;
    const controller = new AbortController();
    // Unreadable content leaves the outcome unknown; the fold then says only that the run completed.
    void readWorkflowRunInvocationProgress({ runId, invocationId: decisionId, accountLifetime: lifetime,
      signal: controller.signal }).catch(() => undefined);
    return () => controller.abort();
  }, [decisionId, lifetime, runId, selected]);
  const completionRefused = useStorage((state) => storeKey !== null && selected === 'otherwise'
    && Object.values(state.workflowRunInvocationsByRunId[storeKey]?.factsById ?? {}).some((row) =>
      row.parentRecordId === decisionId && row.memberOrdinal === '0' && row.lifecycle === 'failed'), subscription);
  const disagreed = selected === null ? null : selected === 'then';
  return <>{props.children(disagreed, completionRefused)}</>;
});

export const WorkflowRunFold = React.memo(function WorkflowRunFold(
  props: Readonly<{
    turnId: string;
    run: WorkflowOriginRunFold;
    serverId?: string | null;
    children: React.ReactNode;
    reducedMotion?: boolean;
  }>,
) {
  const [expanded, setExpanded] = React.useState(false);
  const notifyLayoutMutation = useTranscriptRowLayoutMutation();
  const maxWidthStyle = useLayoutMaxWidthStyle();
  const { row, scope, loading } = useTriggerRunRow(props.run.runId, props.serverId);
  const changeExpanded = React.useCallback(
    (next: boolean) => {
      notifyLayoutMutation({
        reason: next ? 'expand' : 'collapse',
        sourceId: props.turnId,
      });
      setExpanded(next);
    },
    [notifyLayoutMutation, props.turnId],
  );

  const source = useSessionTranscriptSource();
  const runId = props.run.runId;
  const { canOpen } = useTranscriptWorkflowRunAnswer(runId, row !== null);
  const open = React.useMemo(() => source.navigate === null || !canOpen ? null : () => {
    navigateWithBlurOnWeb(() => source.navigate?.(createWorkflowRunRoute(runId, props.serverId ?? source.serverId)));
  }, [canOpen, props.serverId, runId, source.navigate, source.serverId]);
  const detail = row?.detail;
  const acceptedSource = detail?.acceptedContext.source;
  const catalogRef =
    acceptedSource?.kind === 'catalog' ? acceptedSource.ref : null;
  const inputs = detail?.acceptedContext.inputs as
    | Readonly<Record<string, unknown>>
    | undefined;
  const summary = row?.summary ?? null;
  const placeholder = <WorkflowRunFoldHeader runId={runId} disclosure={null} onOpen={null}
    presentation={{ verb: t('common.loading'), details: [], meta: null, icon: null,
      workflowName: null, trigger: null, runState: null }} />;
  const result = detail && isTerminalWorkflowRunState(detail.run.state) ? detail.result : undefined;
  const outcome = catalogRef === 'builtin:keep-going' && inputs?.secondOpinion === true && summary?.state === 'succeeded'
    ? readWorkflowFinalLoopOutcome(result)
    : null;
  const probeSecondOpinion = outcome?.kind === 'stop_condition' && outcome.arm === 0;
  const renderHeader = (secondOpinionDisagreed: boolean | null, completionRefused = false) => {
    const presentation = describeWorkflowTriggerRunFold({
      catalogRef,
      workflowTitle:
        row?.metadata?.kind === 'available' ? row.metadata.value.title : null,
      turnCount: props.run.turnCount,
      run: summary
        ? {
            state: summary.state,
            errorCode: summary.errorCode,
            workflowCustodyState: summary.workflowCustodyState,
          }
        : null,
      result,
      inputs: inputs ?? null,
      secondOpinionDisagreed,
      completionRefused,
      trigger:
        summary?.origin.kind === 'automation' ? summary.origin.cause : null,
    });
    // A Review & converge that is still running is its round card (cards-T3); once it settles it folds.
    if (catalogRef === REVIEW_AND_CONVERGE_CATALOG_REF && detail && summary
      && !isTerminalWorkflowRunState(detail.run.state)) {
      return (
          <ReviewRoundFlow
            runId={props.run.runId}
            serverId={props.serverId ?? source.serverId}
            definition={detail.definition}
            placeholder={placeholder}
            scope={scope}
            summary={summary}
            inputs={inputs ?? null}
            presentation={presentation}
            canEdit={detail?.callerAccess.canEdit === true}
            onOpen={open}
          >
            {props.run.turnCount > 0 ? <View style={styles.body}>{props.children}</View> : null}
          </ReviewRoundFlow>
      );
    }
    // A zero-turn Run's linked Review is the existing Session summary; other Runs keep their ordinary fold.
    if (props.run.turnCount === 0) {
      return (
        <WorkflowRunReview runId={props.run.runId} scope={scope} enabled={scope !== null}
          workflowFailureCode={summary?.errorCode} workflowTranscript transcriptPlaceholder={placeholder}
          fallback={<WorkflowRunFoldHeader runId={props.run.runId} disclosure={null}
            presentation={presentation} onOpen={open} />}
          footerAction={open ? <TextLinkButton testID="workflow-run-review:open-run" size="meta"
            label={t('workflows.run.open')} onPress={open} /> : null} />
      );
    }
    return (
      <ExpandableItem
        expanded={expanded}
        onExpandedChange={changeExpanded}
        showDivider={false}
        reducedMotion={props.reducedMotion}
        testID={`workflow-run-fold:${props.run.runId}`}
        header={({ expanded: isExpanded, headerProps }) => (
          <WorkflowRunFoldHeader
            runId={props.run.runId}
            disclosure={{ expanded: isExpanded, headerProps }}
            presentation={presentation}
            onOpen={open}
          />
        )}
      >
        <View style={styles.body}>{props.children}</View>
      </ExpandableItem>
    );
  };
  return (
    <View style={[styles.outer, maxWidthStyle]}>
      <View style={styles.container}>
        {loading ? placeholder : probeSecondOpinion ? (
          <SecondOpinionOutcome
            runId={props.run.runId}
            serverId={props.serverId ?? null}
          >
            {renderHeader}
          </SecondOpinionOutcome>
        ) : (
          renderHeader(false)
        )}
      </View>
    </View>
  );
});

/**
 * A running Review & converge in the session it reviews (07 S15, lab cards-T3): the Work update card
 * with the round it is on, its live map, the Findings its linked Review already holds (the same summary
 * the settled fold shows), what started it, and Stop reviewing / Open run.
 */
type ReviewRoundCardProps = Readonly<{
  runId: string;
  scope: ServerAccountScope | null;
  summary: WorkflowRunSummaryV1;
  inputs: Readonly<Record<string, unknown>> | null;
  presentation: WorkflowTriggerRunFoldPresentation;
  canEdit: boolean;
  onOpen: (() => void) | null;
}>;

function ReviewRoundFlow(props: ReviewRoundCardProps & Readonly<{
  serverId: string | null;
  definition: WorkflowDefinitionV1;
  placeholder: React.ReactElement;
  children: React.ReactNode;
}>) {
  const { children, definition, placeholder, serverId, ...card } = props;
  const { flow, invocationsLoaded, invocationFailure } = useSessionManagedWorkflowRunFlowRead(card.runId, serverId, definition);
  if (!invocationsLoaded && invocationFailure === null) return placeholder;
  return (
    <>
      <ReviewRoundCard {...card} flow={invocationsLoaded ? flow : null} failure={invocationsLoaded ? null : invocationFailure} />
      {children}
    </>
  );
}

const ReviewRoundCard = React.memo(function ReviewRoundCard(props: ReviewRoundCardProps & Readonly<{
  flow: SessionManagedWorkflowRunFlow | null;
  failure: { error: unknown } | null;
}>) {
  const { theme } = useUnistyles();
  const workTheme = useWorkTheme();
  const accountLifetime = useActiveServerAccountScopeLifetime();
  const { flow } = props;
  const flowProblem = props.failure === null ? null : resolveWorkflowProblemPresentation(props.failure.error, 'run');
  // The linked Review's Findings so far, through the one list key the settled fold and Run page read.
  const reviewReadable = props.scope !== null;
  const shownReview = useWorkflowRunProducedReview(props.runId, props.scope, reviewReadable, true);
  // Every round records its first step (skipped on round one) and its panel.
  const roundsStarted = Math.max(flow?.runStates.get('verify')?.length ?? 0, flow?.runStates.get('panel')?.length ?? 0);
  const round = describeReviewAndConvergeRound(props.inputs, roundsStarted);
  const status = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(props.summary) });
  const facts: HappierWorkUpdateCardFact[] = props.presentation.trigger === null ? [] : [{
    id: 'trigger',
    icon: <Icon name="repeat" size={HAPPIER_WORK_UPDATE_CARD_FACT_ICON_SIZE_PX} color={theme.colors.text.tertiary} />,
    label: props.presentation.trigger,
  }];
  const testID = `workflow-review-round:${props.runId}`;
  return (
    <HappierWorkUpdateCard
      testID={testID}
      tone={status.tone}
      theme={workTheme}
      host={WORK_HOST}
      renderSurface={renderWorkUpdateCardSurface}
      mark={props.presentation.icon
        ? <WorkflowBuiltinMark icon={props.presentation.icon} size={HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX} color={theme.colors.text.secondary} />
        : <Icon name="tree-structure" size={HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX} color={theme.colors.text.secondary} />}
      title={props.presentation.workflowName ?? t('workflows.run.untitled')}
      state={round ?? status.word}
      meta={joinHappierFacts(describeWorkKind('workflow_run'), formatShortRelativeTime(Date.parse(props.summary.createdAt)))}
      facts={facts}
      actions={(
        <>
          {accountLifetime !== null && props.canEdit && props.summary.availability.cancel ? (
            <StopReviewingAction run={props.summary} accountLifetime={accountLifetime} testID={`${testID}-stop`} />
          ) : null}
          {props.onOpen ? (
            <RoundButton testID={`${testID}-open`} size="small" display="secondary" title={t('workflows.run.open')} onPress={props.onOpen} />
          ) : null}
        </>
      )}
    >
      {flow === null && shownReview === null && flowProblem === null ? null : (
        <>
          {flowProblem === null ? null : (
            <SurfaceStateCard testID={`${testID}-map-unavailable`} kind="error" size="line"
              title={flowProblem.message} detail={flowProblem.code ?? undefined}
              accessibilitySemantics={flowProblem.accessibilitySemantics} />
          )}
          {flow === null ? null : (
            <WorkflowFlowView
              projection={flow.projection}
              runStates={flow.runStates}
              selectedNodeId={null}
              onSelectNode={props.onOpen ?? undefined}
              density="compact"
              runStateInHeader
              testIDPrefix={`${testID}-map`}
            />
          )}
          {shownReview === null ? null : (
            <WorkflowRunReview runId={props.runId} scope={props.scope} enabled={reviewReadable}
              workflowFailureCode={props.summary.errorCode} workflowTranscript testID={`${testID}-review`} />
          )}
        </>
      )}
    </HappierWorkUpdateCard>
  );
});

/** Stop reviewing is the Run's own Stop, through the inline Run controls owner; the run then folds. */
function StopReviewingAction(props: Readonly<{
  run: WorkflowRunSummaryV1;
  accountLifetime: ServerAccountScopeLifetime;
  testID: string;
}>) {
  const controls = useWorkflowInlineRunControls({
    run: props.run,
    definition: null,
    acceptedContext: null,
    accountLifetime: props.accountLifetime,
    canEdit: true,
    onStarted: noop,
  });
  if (controls.cancelRequested) return null;
  return (
    <>
      <RoundButton testID={props.testID} size="small" display="inverted" title={t('workflows.transcriptCard.stopReviewing')}
        loading={controls.pendingControl === 'cancel'} disabled={controls.pendingControl !== null}
        onPress={() => void controls.submitControl('cancel')} />
      {controls.controlError ? <SurfaceStateCard
        testID={`${props.testID}-control-error`} size="line" kind="error"
        accessibilitySemantics={controls.controlError.accessibilitySemantics}
        title={controls.controlError.title} reason={controls.controlError.message}
      /> : null}
    </>
  );
}

function noop(): void {}

const styles = StyleSheet.create((theme) => ({
  // The row sits in the transcript column exactly like a message: centered, at most the column's width.
  outer: { width: '100%', alignSelf: 'center' },
  container: {
    width: '100%',
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s12,
  },
  // The run's turns hang from the fold on a thread rail under its glyph, so they read as the
  // run's own and a following transcript row reads as outside it (the transcript's rail, as in SessionAskRecord).
  body: {
    marginTop: theme.space.s8,
    marginLeft: theme.space.s10,
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border.subtle,
  },
}));
