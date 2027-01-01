import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { removeWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';

import { accountTriggerRemoval } from './accountTriggerRows';

/**
 * The person turned this set off, but whoever starts it hasn't confirmed that: it may still run. Stays until it has.
 * Content that can't be opened any more can't be used to ask, so there it offers deleting instead of another try.
 */
export function TriggerTurnOffPendingCard(props: Readonly<{
    testID: string;
    set: WorkflowTriggerSetV1;
    accountLifetime?: ServerAccountScopeLifetime | null;
    onTurnedOff?: (written: WorkflowTriggerSetV1) => void;
}>): React.ReactElement {
    const { set, accountLifetime, onTurnedOff } = props;
    const [problem, setProblem] = React.useState<string | null>(null);
    const tryAgain = async () => {
        setProblem(null);
        try {
            const written = await writeAccountTriggerEnabled(set, null, false, accountLifetime);
            publishWorkflowTriggerPostWriteFailure(written);
            onTurnedOff?.(written.set);
        } catch (error) {
            // Still not confirmed is what this card already says.
            setProblem(error instanceof WorkflowActionError && error.rawCode === 'automation_not_turned_off'
                ? null : formatWorkflowProblemMessage(error));
        }
    };
    const remove = async () => {
        setProblem(null);
        try {
            // The Action asks the one question.
            publishWorkflowTriggerPostWriteFailure(await removeWorkflowTrigger(accountTriggerRemoval(set, null),
                accountLifetime === undefined ? {} : { accountLifetime }), { set, triggerId: null });
        } catch (error) {
            setProblem(error instanceof WorkflowActionError && error.rawCode === 'approval_canceled' ? null : formatWorkflowProblemMessage(error));
        }
    };
    return <SurfaceStateCard testID={props.testID} size="line" lineLayout="cause" kind="warning"
        title={t('workflows.triggers.custody.turnOffPending.title')}
        reason={problem ?? t(set.contentLost ? 'workflows.triggers.custody.turnOffPending.unopenableReason' : 'workflows.triggers.custody.turnOffPending.reason')}
        action={set.contentLost ? { testID: `${props.testID}-delete`, label: t('common.delete'), onPress: remove }
            : { testID: `${props.testID}-retry`, label: t('workflows.triggers.popover.tryAgain'), onPress: tryAgain }} />;
}
