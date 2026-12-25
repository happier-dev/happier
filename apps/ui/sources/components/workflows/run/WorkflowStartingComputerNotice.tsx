import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { useWorkflowRunsStartingComputer } from '../presentation/useWorkflowRunsStartingComputer';

/** On the Workflow's own page: a Run of it whose new computer is still being made, or why there was none. */
export function WorkflowStartingComputerNotice(props: Readonly<{ serverId: string; workflow: string }>): React.ReactElement {
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const starting = useWorkflowRunsStartingComputer(props.serverId, props.workflow);
    return <>{starting.map(run => {
        const testID = `workflow-starting-computer:${run.runId}`;
        // A phone has room for what happens alone; the action says where to go on.
        const reason = phone ? undefined : run.state === 'queued' ? t('workflows.destination.now.newComputerBody') : run.detail;
        return <SurfaceStateCard key={run.runId} testID={testID} size="line" lineLayout="notice"
            kind={run.state === 'queued' ? 'loading' : run.state === 'asks' ? 'warning' : 'error'}
            icon={<WorkflowRunStateMark presentation={run.mark} size={ICON_SIZE.sm} />}
            title={run.line} reason={reason} accessibilitySemantics={run.state === 'failed' ? 'alert' : 'status'}
            action={run.cancel ? { label: t('workflows.run.stop'), testID: `${testID}:stop`, busy: run.cancelling, onPress: run.cancel }
                : { label: t(run.state === 'asks' ? 'inbox.openInbox' : 'workflows.destination.now.open'), testID: `${testID}:open`,
                    onPress: () => router.push(run.route as never) }} />;
    })}</>;
}
