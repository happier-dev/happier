import * as React from 'react';
import { SESSION_RUNNER_RUNTIME_METADATA_KEY } from '@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV1';

import { buildStaleSessionRunnerNoticePresentation } from '@/components/sessions/sessionRunner/staleSessionRunnerNoticePresentation';
import { useSessionRunnerRuntimeStatusRetention } from '@/components/sessions/sessionRunner/useSessionRunnerRuntimeStatusRetention';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readStaleSessionRunnerRuntimeState } from '@/sync/domains/sessionRunnerRuntime/sessionRunnerRuntimeStatus';
import { tLoose } from '@/text';

/**
 * Says in Session Info that the runner is out of date while Restart can't be pressed. The composer's notice speaks
 * only while it can, so a Session that never becomes free would otherwise carry no hint at all.
 */
export const SessionRunnerInfoNotice = React.memo(function SessionRunnerInfoNotice(props: Readonly<{
    sessionId: string;
    serverId: string;
    machineId: string | null;
    metadata: object | null;
    canManageMachine: boolean;
}>) {
    const { status } = useSessionRunnerRuntimeStatusRetention({
        enabled: true,
        serverId: props.serverId,
        sessionId: props.sessionId,
        machineId: props.machineId,
    });
    const runtimeState = readStaleSessionRunnerRuntimeState({
        metadata: status ? { [SESSION_RUNNER_RUNTIME_METADATA_KEY]: status.state } : props.metadata,
        sessionActive: true,
        sessionId: props.sessionId,
        machineId: props.machineId,
    });
    const notice = runtimeState ? buildStaleSessionRunnerNoticePresentation({
        runtimeState,
        operationStatus: null,
        translate: tLoose,
        canManageMachine: props.canManageMachine,
    }) : null;
    if (!notice?.banner.disabled) return null;
    return (
        <ItemGroup surface="none">
            <SurfaceStateCard
                testID="session-info-runner-notice"
                kind="warning"
                layout="inline"
                title={notice.banner.title}
                reason={notice.banner.body}
            />
        </ItemGroup>
    );
});
