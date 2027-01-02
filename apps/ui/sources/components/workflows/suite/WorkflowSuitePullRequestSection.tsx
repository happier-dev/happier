import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

import type { useWorkflowPullRequestChoices } from '../editor/useWorkflowPullRequestChoices';
import { createWorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import type { WorkflowRunWindow } from '../library/workflowLibraryReads';
import { isTerminalWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { WorkflowPullRequestRepositoriesContext } from '../triggers/WorkflowTriggerTestsRow';
import { PullRequestChoiceRows, showSuitePullRequestPreview, type WorkflowPullRequestPreviewRun } from './SuitePullRequestPreviewSheet';
import { createWorkflowPullRequestPreviewSource } from './workflowPullRequestPreviewSource';

const NO_RUN: WorkflowPullRequestPreviewRun = { kind: 'none' };

/** "On the pull request" on a suite's page, under "When" while a pull request starts it. */
export function WorkflowSuitePullRequestSection(props: Parameters<typeof useWorkflowPullRequestChoices>[0] & Readonly<{
    /** The suite's Runs; null or absent for one nobody saved yet. */
    runs?: Pick<WorkflowRunWindow, 'rows' | 'status' | 'retry' | 'serverId' | 'accountLifetime'> | null;
    onRunNow?: () => void;
    createSource?: typeof createWorkflowPullRequestPreviewSource;
}>): React.ReactElement {
    const { createSource = createWorkflowPullRequestPreviewSource, draftStore, editable, onChange, onRunNow, runs = null, testIDPrefix } = props;
    const router = useRouter();
    const lifetime = runs?.accountLifetime ?? null;
    // A skipped Run counts too: an older result would pass for the current one.
    const row = runs?.rows.find(({ summary }) => summary !== null && isTerminalWorkflowRunState(summary.state)) ?? null;
    const runId = row?.id ?? null;
    const source = React.useMemo(() => runId === null || lifetime === null ? null : createSource({ runId, lifetime }), [createSource, lifetime, runId]);
    const [lastRun] = React.useState(() => createWorkflowEditorReadable(NO_RUN));
    const retry = runs?.retry;
    const repositories = React.useContext(WorkflowPullRequestRepositoriesContext);
    const status = runs?.status ?? 'loaded';
    const startedAt = row?.summary ? Date.parse(row.summary.createdAt) : 0;
    const route = row === null ? null : createWorkflowRunListRowRoute(row, runs?.serverId, lifetime?.scope.accountId);
    // An open preview follows the Runs: it waits for the list, and takes up a Run that finishes meanwhile.
    React.useEffect(() => {
        lastRun.set(source !== null ? { kind: 'run', source, startedAt, repositories, onOpen: () => router.push(route as never) }
            : status === 'loaded' ? NO_RUN : status === 'failed' ? { kind: 'failed', onRetry: () => { void retry?.(); } } : { kind: 'loading' });
    }, [lastRun, repositories, retry, route, router, source, startedAt, status]);
    const choices = { draftStore, onChange, editable, testIDPrefix };
    return (
        <ItemGroup title={t('workflowSuites.settings.onPullRequest')} constrainToContentWidth={false}>
            <PullRequestChoiceRows {...choices} notes />
            <Item testID={`${testIDPrefix}-preview-row`} title={t('workflowSuites.settings.preview')} onPress={() => showSuitePullRequestPreview({ ...choices,
                testID: `${testIDPrefix}-preview`, lastRun, ...(onRunNow === undefined ? {} : { onRunNow }) })} />
        </ItemGroup>
    );
}
