import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { useWorkflowRunsStartingComputer } from '../presentation/useWorkflowRunsStartingComputer';

/** On the Workflow's own page: a Run of it whose new computer is still being made, or why there was none. */
export function WorkflowStartingComputerNotice(props: Readonly<{ serverId: string; workflow: string }>): React.ReactElement {
    const router = useRouter();
    const starting = useWorkflowRunsStartingComputer(props.serverId, props.workflow);
    return <>{starting.map(run => {
        const testID = `workflow-starting-computer:${run.runId}`;
        const open = { label: t('workflows.destination.now.open'), testID: `${testID}:open`, onPress: () => router.push(run.route as never) };
        return run.state === 'failed'
            ? <SurfaceStateCard key={run.runId} testID={testID} size="line" kind="error" title={run.line} accessibilitySemantics="alert" action={open} />
            : <SurfaceStateCard key={run.runId} testID={testID} size="line" kind="loading" title={run.line}
                reason={t('workflows.destination.now.newComputerBody')} accessibilitySemantics="status"
                action={run.cancel ? { label: t('workflows.run.stop'), testID: `${testID}:stop`, busy: run.cancelling, onPress: run.cancel } : open} />;
    })}</>;
}
