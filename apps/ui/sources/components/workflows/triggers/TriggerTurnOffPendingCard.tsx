import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';

/** The person turned this set off, but whoever starts it hasn't confirmed that: it may still run. Stays until it has. */
export function TriggerTurnOffPendingCard(props: Readonly<{
    testID: string;
    set: Pick<WorkflowTriggerSetV1, 'automationId' | 'revision'>;
    accountLifetime?: ServerAccountScopeLifetime | null;
    onTurnedOff?: (written: WorkflowTriggerSetV1) => void;
}>): React.ReactElement {
    const { set, accountLifetime, onTurnedOff } = props;
    const [problem, setProblem] = React.useState<string | null>(null);
    const tryAgain = async () => {
        setProblem(null);
        try {
            const written = await writeAccountTriggerEnabled(set, null, false, accountLifetime);
            onTurnedOff?.(written.set);
        } catch (error) {
            // Still not confirmed is what this card already says.
            setProblem(error instanceof WorkflowActionError && error.rawCode === 'automation_not_turned_off'
                ? null : formatWorkflowProblemMessage(error));
        }
    };
    return <SurfaceStateCard testID={props.testID} size="line" lineLayout="cause" kind="warning"
        title={t('workflows.triggers.custody.turnOffPending.title')}
        reason={problem ?? t('workflows.triggers.custody.turnOffPending.reason')}
        action={{ testID: `${props.testID}-retry`, label: t('workflows.triggers.popover.tryAgain'), onPress: tryAgain }} />;
}
