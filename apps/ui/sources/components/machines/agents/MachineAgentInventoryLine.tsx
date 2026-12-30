import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { formatMachineAgentStatus } from './machineAgentCopy';
import { resolveMachineAgentStatus, type resolveMachineAgentInventoryPresentation } from './machineAgentPresentation';

export function MachineAgentInventoryLine(props: Readonly<{
    line: NonNullable<ReturnType<typeof resolveMachineAgentInventoryPresentation>['line']>;
    status: MachineAgentsSnapshot['status'];
    failure: MachineAgentsSnapshot['failure'];
    onCheckAgain: () => void;
    testID: string;
}>) {
    const testID = `${props.testID}.${props.line}`;
    switch (props.line) {
        case 'loading':
            return <SurfaceStateCard testID={testID} size="line" kind="loading" title={t('machineAgents.checking')} />;
        case 'empty':
            return <SurfaceStateCard testID={testID} size="line" kind="empty" title={t('machineAgents.emptyInstalled')} />;
        case 'offline':
        case 'error':
            return <SurfaceStateCard
                testID={testID}
                size="line"
                kind={props.status === 'error' ? 'error' : 'unavailable'}
                title={props.line === 'offline'
                    ? t('machineAgents.offlineUnknown')
                    : formatMachineAgentStatus(resolveMachineAgentStatus(null, undefined, props.status, props.failure))}
                action={{ label: t('machineAgents.checkAgain'), onPress: props.onCheckAgain }}
            />;
    }
}
