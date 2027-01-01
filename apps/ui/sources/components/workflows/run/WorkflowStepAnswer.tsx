import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readWorkflowInvocationActionApprovalV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { workflowActionApprovalIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { isExperimentQuestion } from '@/components/experiments/experimentStarter';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage, useWorkflowRun } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { useWorkflowStepOccurrenceRead } from '../editor/useWorkflowTestRunPresentation';
import { useRetainedWorkflowRunDetail } from './useOpenedWorkflowRunDetail';
import { useWorkflowRunControlSubmit } from './useWorkflowRunControlSubmit';
import type { WorkflowRunInvocationHistoryRead } from './useWorkflowRunInvocationHistory';
import { WorkflowInvocationReview } from './WorkflowInvocationReview';

/**
 * A step that waits for a person, answered where the editor shows its Run (lab workflow-canvas-v2 `edge-waiting`): the
 * Run page's own review, sending and drafts, in its card form. What a card cannot hold (an Agent's whole result, a
 * question its Agent asks, an experiment's own question) leads to that step on the Run page.
 */
export function WorkflowStepAnswer(props: Readonly<{
    runId: string;
    invocationId: string;
    history: Pick<WorkflowRunInvocationHistoryRead, 'attempt' | 'retry' | 'reportFailure'>;
    lifetime: ServerAccountScopeLifetime;
    /** Which of a repeated step's items asks, where others ran beside it. */
    itemLabel?: string | undefined;
}>): React.ReactElement | null {
    const { runId, history, lifetime } = props;
    const router = useRouter();
    const visible = useDestinationVisibility();
    const active = useHostActivelyViewed() && visible;
    const key = workflowRunStoreKey(runId, lifetime.scope);
    // An Action held for approval asks in a row of its own beneath it.
    const approvalId = workflowActionApprovalIdV1(props.invocationId);
    const scope = React.useMemo(() => ({ workflowRunInvocationsByRunId: [key] as const }), [key]);
    const asksApproval = useStorage(state => state.workflowRunInvocationsByRunId[key]?.factsById[approvalId] !== undefined, scope);
    const detail = useRetainedWorkflowRunDetail(runId, lifetime);
    const run = useWorkflowRun(runId, { scope: lifetime.scope })?.summary ?? detail?.run;
    const definition = detail?.definition ?? undefined;
    const fact = useWorkflowStepOccurrenceRead({ runId, definition: detail?.definition ?? null, blockId: '', lifetime,
        invocationId: asksApproval ? approvalId : props.invocationId, readAttempt: history.attempt, onReadFailure: history.reportFailure });
    const buffers = useStorage(state => state.getWorkflowRunReviewBuffers(runId, lifetime.scope));
    const canEdit = detail?.callerAccess.canEdit === true;
    const { submitControl, controlError } = useWorkflowRunControlSubmit({ runId, revision: run?.revision, accountLifetime: lifetime, canEdit });
    const canStop = canEdit && run?.availability.cancel === true && !asksApproval;
    const waitPresentation = React.useMemo(() => canStop ? { onStop: () => submitControl('cancel') } : undefined, [canStop, submitControl]);
    const current = React.useCallback(() => lifetime.isCurrent(), [lifetime]);
    if (detail === undefined || run === undefined || fact === null) return null;
    const progress = fact.opened?.progress;
    const item = props.itemLabel === undefined ? null : <Text style={styles.item}>{props.itemLabel}</Text>;
    if (fact.lifecycle !== 'waiting_for_review' || (progress !== undefined
        && (progress.blockKind !== 'wait' || isExperimentQuestion(definition, progress.invocationPath.blockId)))) {
        // An Action its own policy holds asks through its request, as the Run page's "Needs you" opens it.
        const request = fact.lifecycle === 'waiting_for_approval' ? readWorkflowInvocationActionApprovalV1(progress?.execution) : null;
        return <View style={styles.answer}>
            {item}
            <TextLinkButton testID={`workflow-step-answer-${fact.id}-review`} size="meta"
                label={t(request === null ? 'workflows.run.review' : 'inbox.work.detail.openApproval')}
                onPress={() => router.push((request === null ? createWorkflowInvocationRoute(runId, fact.id, lifetime.scope.serverId)
                    : buildApprovalHref(request.artifactId, lifetime.scope.serverId)) as never)} />
        </View>;
    }
    // A Wait for a date asks nobody; its opened content is what says what is asked.
    if (fact.waitDateOnly === true || progress === undefined || fact.opened === undefined) return null;
    return <View style={styles.answer}>
        {item}
        <WorkflowInvocationReview key={fact.id} presentation="card" run={run} callerAccess={detail.callerAccess}
            acceptedContext={detail.acceptedContext ?? undefined} definition={definition} invocation={fact}
            progress={progress} contentRevision={fact.contentRevision} buffers={buffers}
            active={active} confirmed={fact.opened.index.contentRevision === fact.contentRevision} compact={false}
            viewerAccountId={lifetime.scope.accountId} accountLifetime={lifetime} current={current}
            waitPresentation={waitPresentation} allowAuthoring={false}
            onSettled={(settled) => {
                getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(settled)], lifetime.scope);
                history.retry();
            }}
            onOpenDraft={() => {}} onOpenRun={(id) => router.push(createWorkflowRunRoute(id, lifetime.scope.serverId) as never)}
            readState={controlError === null ? undefined : <Text accessibilityRole="alert" style={styles.error}>{controlError.message}</Text>} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    answer: { gap: theme.space.s8, minWidth: 0 },
    item: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.secondary },
    error: { ...Typography.variant('meta'), color: theme.colors.text.destructive, marginTop: theme.space.s8 },
}));
