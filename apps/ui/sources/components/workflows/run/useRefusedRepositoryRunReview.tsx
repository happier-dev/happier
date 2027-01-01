import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isWorkflowPoolProject, isWorkflowProjectTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';

import { isPullRequestStartedWorkflowRun, type describeScheduledRepositoryRunRefusal } from '../presentation/repositoryWorkflowPresentation';
import { readRepositoryTriggerFile } from '../triggers/sessionTriggerGroups';
import { describeWaitingRepositoryFiles, useRepositoryWorkflowApproval } from '../triggers/useRepositoryWorkflowApproval';
import { useHeldWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSetsById';
import { useWorkflowPressedStart } from './useWorkflowPressedStart';

type RunRefusal = ReturnType<typeof describeScheduledRepositoryRunRefusal>;

const NO_IDS: readonly string[] = [];

/**
 * A Run that its schedule could not start because a file waited for a yes: which file waits now, the review that
 * takes the yes, and then the start by hand. A pull request reads its base branch, which a yes in the checkout doesn't
 * reach, so its own words stay.
 */
export function useRefusedRepositoryRunReview(run: WorkflowRunSummaryV1 | null, refusal: RunRefusal,
    accountLifetime: ServerAccountScopeLifetime | null, active: boolean) {
    const automationId = active && refusal?.code === 'approval_required' && run?.origin.kind === 'automation'
        && !isPullRequestStartedWorkflowRun(run.origin) ? run.origin.automationId : null;
    const ids = React.useMemo(() => automationId === null ? NO_IDS : [automationId], [automationId]);
    const set = useHeldWorkflowTriggerSets(ids, accountLifetime).get(automationId ?? '');
    const workflow = set ? readRepositoryTriggerFile(set)?.workflow ?? null : null;
    const project = set?.project && !isWorkflowPoolProject(set.project) && isWorkflowProjectTarget(set.project) ? set.project : null;
    const { approval, offline, busy, review, retry } = useRepositoryWorkflowApproval({ project, workflow, triggers: set, accountLifetime });
    const { start, startSheet } = useWorkflowPressedStart();
    const [starting, setStarting] = React.useState(false);
    const runNow = () => {
        if (project === null || workflow === null) return;
        setStarting(true);
        void start({ workflow: { kind: 'repository', project, workflow }, serverId: accountLifetime?.scope.serverId })
            .finally(() => setStarting(false));
    };
    // The schedule is gone, or its file has no checkout to read it in: what happened stays said, with nothing to press.
    if (project === null || workflow === null) return null;
    const reviewing = { label: t('workflows.destination.repository.reviewFile'), busy, onPress: review };
    switch (approval?.state) {
        case undefined: return { message: null, settled: false, action: { ...reviewing, busy: true }, startSheet };
        case 'waiting': return { message: describeWaitingRepositoryFiles(approval.files), settled: false,
            action: approval.files.length === 1 ? reviewing : { ...reviewing, label: t('workflows.destination.repository.reviewFiles') }, startSheet };
        // What stopped this Run stays said; what is different now follows it.
        case 'approved': return { message: [refusal?.message, t('workflows.destination.repository.approvedNow')].filter(Boolean).join('\n'), settled: true,
            action: { label: t('workflows.editor.runNow'), busy: starting, onPress: runNow }, startSheet };
        case 'unreadable': return { message: approval.message, settled: false,
            action: offline ? null : { label: t('common.retry'), busy, onPress: retry }, startSheet };
    }
}
