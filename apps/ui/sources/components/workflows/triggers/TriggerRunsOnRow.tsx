import * as React from 'react';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';

import { WorkflowProjectTargetControl } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { isWorkflowProjectTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowRequesterDisclosure } from '../presentation/WorkflowRequesterDisclosure';

/**
 * Runs on (04 §5.4, INT §3.1 #9; 07 S4): one machine and folder per trigger set — the set's
 * Automation assignment — chosen through the Where owner's own field. One row, one field select
 * with the where-summary as its value, its consequence as the description; never per trigger.
 */
export function TriggerRunsOnRow(props: Readonly<{
    currentUiContextCommandScope?: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    testID: string;
    target: WorkflowProjectTargetV1 | null;
    onChange: (next: WorkflowProjectTargetV1) => void;
    description: string;
}>): React.ReactElement {
    const viewportClass = useViewportClass();
    const machineLabel = useServerScopedMachineLabel(
        props.accountLifetime?.scope.serverId,
        props.target?.machineId ?? null,
    );
    return (
        <>
        <WorkflowProjectTargetControl
            currentUiContextCommandScope={props.currentUiContextCommandScope}
            accountLifetime={props.accountLifetime}
            purpose="trigger"
            presentation="field"
            accessoryLayout={viewportClass === 'compact' ? 'stacked' : 'inline'}
            title={t('workflows.triggers.editor.runsOn')}
            subtitle={props.description}
            target={props.target}
            machineName={props.target === null ? null : machineLabel ?? t('machine.unnamedMachine')}
            machineEditable
            onChange={(next) => { if (isWorkflowProjectTarget(next)) props.onChange(next); }}
            testIDPrefix={props.testID}
        />
        <WorkflowRequesterDisclosure machineId={props.target?.machineId}
            accountLifetime={props.accountLifetime} retention="trigger" />
        </>
    );
}
