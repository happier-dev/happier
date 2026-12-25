import * as React from 'react';
import type { DiscussionAddressV1 } from '@happier-dev/protocol/discussions';
import { createWorkflowRunActionChip } from '@/components/sessions/agentInput/sessionActions/createWorkflowRunActionChip';
import { WorkflowStartPicker, type WorkflowStartPlacement, type WorkflowStartReference } from '@/components/workflows/run/WorkflowStartPicker';
import { createWorkflowStartDetailsTab } from '@/components/workflows/run/workflowStartDetailsModel';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useDiscussionWorkflowCapture } from './useDiscussionWorkflowCapture';

const selectNoPaneState = () => null;

/** Data binding only. The Discussion composition owner places this shared chip. */
export function useDiscussionWorkflowRun(params: Readonly<{
    discussion: DiscussionAddressV1 | null;
    accountLifetime: ServerAccountScopeLifetime;
    paneScopeId: string;
    disabled?: boolean;
}>) {
    const saveAsPattern = useDiscussionWorkflowCapture(params);
    const pane = useAppPaneScope(params.paneScopeId, selectNoPaneState);
    const scoped = params.discussion !== null && areServerProfileIdentifiersEquivalent(params.accountLifetime.scope.serverId, params.discussion.serverId);
    const select = React.useCallback((selection: WorkflowStartReference, placement?: WorkflowStartPlacement) => {
        if (!params.discussion || !params.accountLifetime.isCurrent() || !scoped || params.disabled || selection.source.kind === 'repo') return;
        pane.openDetailsTab(createWorkflowStartDetailsTab(selection.source, selection.name,
            { kind: 'discussion', discussion: params.discussion }), { intent: 'pinned', start: true, ...placement });
    }, [pane.openDetailsTab, params.accountLifetime, params.disabled, params.discussion, scoped]);
    const chip = React.useMemo(() => createWorkflowRunActionChip({
        label: t('workflows.start.runPattern'), title: t('workflows.start.runPatternTitle'),
        testID: 'discussion-workflow-run-chip',
        currentUiContextCommandScope: 'discussion.workflow',
        disabled: params.disabled || !scoped,
        renderContent: ({ requestClose, maxHeight }) => <WorkflowStartPicker forDiscussion
            accountLifetime={params.accountLifetime} onSelectReference={select} onRequestClose={requestClose} maxHeight={maxHeight}
            currentUiContextCommandScope="discussion.workflow" />,
    }), [params.accountLifetime, params.disabled, scoped, select]);
    return React.useMemo(() => ({ chip, select, saveAsPattern }), [chip, saveAsPattern, select]);
}
