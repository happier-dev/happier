import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    ensureMachineAgentInstallJobs, readAgentInstallJob, subscribeAgentInstallJob,
    type AgentInstallJobTarget, type AgentInstallJobStartOptions,
} from './installJobStore';
import type { AgentInstallJobIntent } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { AgentInstallJobRpcError } from './api';
import { withAgentInstallJobFailureFeedback } from './installJobActionFeedback';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

export function useAgentInstallJob({ serverId, machineId, agentId, definitionId }: Omit<AgentInstallJobTarget, 'accountId'>) {
    const presented = useLayoutPresentationActive();
    const { binding, execute, isCurrent } = useMountedActionExecution(serverId);
    const { push } = useRouter();
    const target = React.useMemo(() => binding?.isCurrent() ? { ...binding.scope, machineId, agentId, definitionId } : null, [binding, machineId, agentId, definitionId]);
    const subscribe = React.useCallback((listener: () => void) => presented && target ? subscribeAgentInstallJob(target, listener) : () => {}, [presented, target]);
    const read = React.useCallback(() => target && binding?.isCurrent() ? readAgentInstallJob(target) : null, [binding, target]);
    const job = React.useSyncExternalStore(subscribe, read, read);
    React.useEffect(() => {
        if (!presented || !target || !machineId) return;
        const controller = new AbortController();
        void ensureMachineAgentInstallJobs(target, { signal: controller.signal }).catch(() => {});
        return () => controller.abort();
    }, [target, machineId, presented]);
    /**
     * Start from the setup form. The form is the designed review of what installs where (owner
     * 2026-11-08: the pane's Install is the confirmation), so it dispatches as confirmed; a bare
     * control such as the engine rail's install glyph keeps the Action's own confirmation.
     */
    const start = React.useCallback((intent: AgentInstallJobIntent, options?: Pick<AgentInstallJobStartOptions, 'force'>) => {
        if (!target || !binding?.isCurrent()) return Promise.reject(new AgentInstallJobRpcError('scope_retired'));
        return withAgentInstallJobFailureFeedback(execute(intent === 'uninstall' ? 'machines.agents.uninstall' : 'machines.agents.install', {
            machineId, agentId, ...(definitionId === undefined ? {} : { definitionId }),
            ...(intent === 'uninstall' ? {} : { intent, ...options }),
        }, { confirmed: true }), isCurrent, push);
    }, [agentId, binding, definitionId, execute, isCurrent, machineId, push, target]);
    const cancel = React.useCallback(() => {
        if (!target || !binding?.isCurrent()) return Promise.reject(new AgentInstallJobRpcError('scope_retired'));
        const current = readAgentInstallJob(target);
        return current && !current.outcome
            ? withAgentInstallJobFailureFeedback(execute('machines.agents.install.cancel', { machineId, jobId: current.jobId }), isCurrent, push)
            : Promise.resolve();
    }, [binding, execute, isCurrent, machineId, push, target]);
    const refresh = React.useCallback(() => target && binding?.isCurrent()
        ? ensureMachineAgentInstallJobs(target)
        : Promise.reject(new AgentInstallJobRpcError('scope_retired')), [binding, target]);
    return { job, start, cancel, refresh };
}
