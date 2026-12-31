import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';

import { presentSpendingLimitPause } from './scheduleHoldPresentation';

/** The limit was reached: until when the schedule rests, and the person's own way to go on now. */
export function ScheduleLimitPause(props: Readonly<{
    testID: string;
    set: WorkflowTriggerSetV1;
    triggerId: WorkflowTriggerSetV1['triggers'][number]['id'];
    accountLifetime?: ServerAccountScopeLifetime | null;
    onResumed?: (written: WorkflowTriggerSetV1) => void;
}>) {
    const { set, triggerId, accountLifetime, onResumed } = props;
    const [problem, setProblem] = React.useState<string | null>(null);
    const pause = presentSpendingLimitPause(set, triggerId, Date.now());
    if (!pause) return null;
    const resume = async () => {
        setProblem(null);
        try {
            const written = await updateWorkflowTrigger({ automationId: set.automationId, triggerId, expectedRevision: set.revision,
                patch: { pausedUntil: null } }, accountLifetime === undefined ? {} : { accountLifetime });
            publishWorkflowTriggerPostWriteFailure(written);
            onResumed?.(written.set);
        } catch (error) {
            setProblem(formatWorkflowProblemMessage(error));
        }
    };
    return <SurfaceStateCard testID={props.testID} size="line" kind="warning" title={pause.text} reason={problem ?? undefined}
        action={{ testID: `${props.testID}-resume`, label: t('stayInCharge.limitMonthlyResume'), onPress: resume }} />;
}
