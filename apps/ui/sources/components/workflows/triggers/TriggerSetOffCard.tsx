import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useAccountWorkflowEditor } from './useAccountWorkflowEditor';

/** The Workflow is switched off as a whole, so none of its triggers starts it. */
export function TriggerSetOffCard(props: Readonly<{
    testID: string;
    set: WorkflowTriggerSetV1;
    accountLifetime?: ServerAccountScopeLifetime | null;
    onRetry: () => void;
}>): React.ReactElement {
    const { set, onRetry } = props;
    const read = React.useMemo(() => ({ sets: [set], retry: onRetry, attachedPage: undefined }), [set, onRetry]);
    const editor = useAccountWorkflowEditor({ read, titlesEnabled: false,
        ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }) });
    const workspace = set.context?.workspace;
    const missingAssignedComputer = set.executionPlacement === 'machine' && set.placements?.length === 0
        && workspace !== undefined && workspace.sessionPlacement === undefined && set.context?.presetTarget === undefined
        && set.triggers.some(trigger => trigger.kind === 'schedule');
    return <SurfaceStateCard testID={props.testID} size="line" lineLayout="cause" kind="unavailable"
        title={t('workflows.destination.off')}
        reason={t(missingAssignedComputer ? 'workflows.problem.automationAssignmentRequired' : 'automations.list.noNextRun')}
        action={{ testID: `${props.testID}-turn-on`, label: t('workflows.triggers.popover.turnOn'),
            disabled: editor.pending.has(set.automationId),
            onPress: () => { void editor.toggle({ automationId: set.automationId, triggerId: null }, true); } }} />;
}
