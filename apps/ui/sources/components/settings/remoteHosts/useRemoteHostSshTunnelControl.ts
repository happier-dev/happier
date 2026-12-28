import * as React from 'react';
import { SshTunnelListResponseSchema, type SshTunnelSnapshot } from '@happier-dev/protocol/ssh/tunnels';
import type { SystemTaskResult } from '@happier-dev/protocol/system/tasks/spec';

import { getDefaultSystemTaskRunner, useSystemTaskSnapshot } from '@/components/systemTasks';
import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';
import { isSystemTaskBridgeUnavailableError } from '@/components/systemTasks/systemTaskStartError';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostActionsV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

function readSshTunnelList(result: SystemTaskResult | null): readonly SshTunnelSnapshot[] | null {
    if (!result?.ok) {
        return null;
    }

    const parsed = SshTunnelListResponseSchema.safeParse(result.data);
    if (!parsed.success || !parsed.data.ok) {
        return null;
    }

    return parsed.data.tunnels;
}

export function useRemoteHostSshTunnelControl(options: Readonly<{
    runner?: SystemTaskRunner;
}> = {}) {
    const router = useRouter();
    const runner = options.runner ?? getDefaultSystemTaskRunner();
    const execution = useMountedActionExecution(useActiveServerAccountScope(), { retainInvocation: true, onApprovalPending: registration => {
        if (registration.scope) router.pushRetainingCurrent(`/inbox/approvals/${encodeURIComponent(registration.artifactId)}?serverId=${encodeURIComponent(registration.scope.serverId)}`);
    } });
    const [bridgeUnavailable, setBridgeUnavailable] = React.useState(false);
    const isUnavailable = runner.mode !== 'tauri' || bridgeUnavailable;
    const [listTaskId, setListTaskId] = React.useState<string | null>(null);
    const [stopTaskId, setStopTaskId] = React.useState<string | null>(null);
    const [tunnels, setTunnels] = React.useState<readonly SshTunnelSnapshot[]>([]);
    const [stopErrorMessage, setStopErrorMessage] = React.useState<string | null>(null);
    const autoRefreshRequestedRef = React.useRef(false);
    const handledStopTaskIdRef = React.useRef<string | null>(null);

    const listSnapshot = useSystemTaskSnapshot(runner, listTaskId);
    const stopSnapshot = useSystemTaskSnapshot(runner, stopTaskId);

    const refreshTunnels = React.useCallback(async () => {
        if (isUnavailable) {
            return null;
        }
        try {
            const response = await execution.execute('remote_hosts.tunnel.list', {});
            if (!response.ok) throw new Error(response.error);
            const result = REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1['remote_hosts.tunnel.list'].parse(response.result);
            if (result.status !== 'task_started') throw new Error(result.status === 'unavailable' ? result.reason : result.status);
            if (!execution.isCurrent()) return null;
            const taskId = result.taskId;
            setBridgeUnavailable(false);
            setListTaskId(taskId);
            return taskId;
        } catch (error) {
            if (!execution.isCurrent()) return null;
            setBridgeUnavailable(isSystemTaskBridgeUnavailableError(error));
            return null;
        }
    }, [isUnavailable, execution.execute, execution.isCurrent]);

    const stopTunnel = React.useCallback(async (tunnelKey: string) => {
        if (isUnavailable) {
            return null;
        }
        try {
            const response = await execution.executeForPresentation('remote_hosts.tunnel.stop', { target: { kind: 'desktop', tunnelKey } });
            if (!response) return null;
            if (!response.ok) {
                if (isSystemTaskBridgeUnavailableError(response.error)) throw new Error(response.error);
                setStopErrorMessage(resolveActionExecutionErrorMessage(response, t('settings.systemTaskStartFailed'), { closedCodesOnly: true }));
                return null;
            }
            const result = REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1['remote_hosts.tunnel.stop'].parse(response.result);
            if (result.status !== 'task_started') throw new Error(result.status === 'unavailable' ? result.reason : result.status);
            if (!execution.isCurrent()) return null;
            const taskId = result.taskId;
            setBridgeUnavailable(false);
            setStopErrorMessage(null);
            setStopTaskId(taskId);
            handledStopTaskIdRef.current = null;
            return taskId;
        } catch (error) {
            if (!execution.isCurrent()) return null;
            const unavailable = isSystemTaskBridgeUnavailableError(error);
            setBridgeUnavailable(unavailable);
            setStopErrorMessage(unavailable
                ? t('settings.systemTaskBridgeUnavailable')
                : t('settings.systemTaskStartFailed'));
            return null;
        }
    }, [isUnavailable, execution.executeForPresentation, execution.isCurrent]);

    React.useEffect(() => {
        if (isUnavailable || !execution.ready) {
            return;
        }
        if (autoRefreshRequestedRef.current) {
            return;
        }
        autoRefreshRequestedRef.current = true;
        void refreshTunnels().catch(() => {});
    }, [isUnavailable, execution.ready, refreshTunnels]);

    React.useEffect(() => {
        const nextTunnels = readSshTunnelList(listSnapshot?.result ?? null);
        if (nextTunnels) {
            setTunnels(nextTunnels);
        }
    }, [listSnapshot]);

    React.useEffect(() => {
        if (!stopSnapshot?.result || handledStopTaskIdRef.current === stopSnapshot.taskId) {
            return;
        }

        handledStopTaskIdRef.current = stopSnapshot.taskId;
        if (!stopSnapshot.result.ok) {
            setStopErrorMessage(resolveSystemTaskFailureMessage({ code: stopSnapshot.result.error.code })
                ?? t('errors.operationFailed'));
            return;
        }

        void refreshTunnels().catch(() => {});
    }, [refreshTunnels, stopSnapshot]);

    const activeTaskSnapshot = React.useMemo<SystemTaskRunState | null>(() => {
        const snapshot = stopSnapshot?.result ? null : stopSnapshot ?? (listSnapshot?.result ? null : listSnapshot);
        return snapshot ?? null;
    }, [listSnapshot, stopSnapshot]);

    return {
        activeTaskSnapshot,
        isUnavailable,
        stopErrorMessage,
        refreshTunnels,
        stopTunnel,
        tunnels,
        approval: execution.approval,
    };
}
