import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowLastRunWords } from '@/components/workflows/editor/WorkflowRecentRuns';
import type { WorkflowLibraryRunSummary } from '@/components/workflows/library/useWorkflowLibrarySummaries';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { readNextScheduledRunRefreshAtMs } from '@/components/workflows/triggers/formatTriggerSummary';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useDiscussionSavedWorkflow, type DiscussionSavedWorkflow } from './useDiscussionSavedWorkflows';

/**
 * A method saved from this Discussion: what starts it, then where it works, who pays, who sees the result, and how it
 * last ended. A part that couldn't be read says so and is asked for again on its own; the rest stays. Its ⋯ is the one
 * of the Workflows list: turn it off or on, and take the link away.
 */
export const DiscussionSavedMethodRow = React.memo(function DiscussionSavedMethodRow({ saved, icon, accountLifetime, retryListing, reviewableRunIds }: Readonly<{
    saved: DiscussionSavedWorkflow;
    icon: React.ReactElement;
    accountLifetime: ServerAccountScopeLifetime;
    retryListing: () => void;
    reviewableRunIds: ReadonlySet<string>;
}>) {
    const router = useRouter();
    const method = useDiscussionSavedWorkflow(saved, accountLifetime, retryListing);
    const { toggle, unlink, nextRunAt, failures } = method;
    const { title } = saved;
    const testID = `discussion-details-method-${saved.definitionId}`;
    const readNextRefresh = React.useCallback((nowMs: number) => readNextScheduledRunRefreshAtMs(nextRunAt, nowMs), [nextRunAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, nextRunAt !== null);
    const [unlinking, setUnlinking] = React.useState(false);
    const actions: ItemAction[] = [
        ...(toggle ? [{ id: 'toggle', title: t(toggle.labelKey), icon: toggle.off ? 'play' as const : 'pause' as const,
            disabled: toggle.busy, onPress: () => { void toggle.run(); } }] : []),
        ...(unlink ? [{ id: 'unlink', title: t('workflows.triggers.row.unlink'), icon: 'link-break' as const, disabled: unlinking, onPress: () => {
            setUnlinking(true);
            void unlink().catch(error => { void Modal.alert(t('common.error'), formatWorkflowProblemMessage(error)); })
                .finally(() => setUnlinking(false));
        } }] : []),
    ];
    const openRun = (runId: string) => router.push(createWorkflowRunRoute(runId, accountLifetime.scope.serverId) as Href);
    const { lastRun, lastGoodRunId } = method;
    const below = method.facts || lastRun || lastGoodRunId || failures.length > 0 ? <View style={styles.below}>
        {method.facts ? <Text testID={`${testID}-facts`} variant="meta" style={styles.quiet}>{method.facts}</Text> : null}
        {lastRun || lastGoodRunId ? <View style={styles.runs}>
            {lastRun ? <LastRunLink testID={`${testID}-last-run`} run={lastRun} canReview={reviewableRunIds.has(lastRun.runId)} onPress={() => openRun(lastRun.runId)} /> : null}
            {lastGoodRunId ? <TextLinkButton testID={`${testID}-last-good`} size="meta" presentation="inline"
                label={t('session.collaboration.discussion.work.lastGoodResult')} onPress={() => openRun(lastGoodRunId)} /> : null}
        </View> : null}
        {failures.map(failure => <SurfaceFreshnessLine key={failure.part} testID={`${testID}-${failure.part}-unavailable`} presentation="inline"
            reason={failure.reason} action={{ label: t('common.retry'), onPress: failure.retry }} />)}
    </View> : null;
    return <Item testID={testID} title={title} titleLines={2}
        subtitle={method.describe(nowMs)} subtitleLines={2} icon={icon} contentAlign="center"
        onPress={() => router.push(method.href as Href)} showChevron={false}
        {...(below ? { bottomElement: below, bottomElementInset: 'text' as const, bottomElementOutsidePressable: true } : {})}
        {...(actions.length > 0 ? { rightElementOutsidePressable: true, rightElement: <ItemRowActions title={title} actions={actions} overflowOnly
            overflowTriggerTestID={`discussion-details-method-menu-${saved.definitionId}`}
            overflowTriggerAccessibilityLabel={t('workflows.destination.rowMenu.accessibility')} /> } : {})} />;
});

/** "Last run: Completed · 42 min ago", the way into that Run. */
function LastRunLink({ run, testID, onPress, canReview }: Readonly<{
    run: NonNullable<WorkflowLibraryRunSummary['lastRun']>; testID: string; onPress: () => void; canReview: boolean;
}>) {
    const words = useWorkflowLastRunWords(run, { inAttentionWindow: canReview ? undefined : false });
    return <TextLinkButton testID={testID} size="meta" presentation="inline" label={joinHappierFacts(t('workflows.page.sections.lastRun'), words)} onPress={onPress} />;
}

const styles = StyleSheet.create((theme) => ({
    below: { gap: theme.space.s4 },
    runs: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s4 },
    quiet: { color: theme.colors.text.secondary },
}));
