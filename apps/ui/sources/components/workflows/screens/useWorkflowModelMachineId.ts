import * as React from 'react';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';

import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

const NO_HOMES: readonly string[] = [];
const sameReachability = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left.length === right.length && left.every((summary, index) => summary.reachability === right[index]?.reachability);

/**
 * The computer whose Agents and models a Workflow's steps choose from. On a saved cloud computer that is one of its own
 * that is awake, or null, which reads the Account's catalog; never the person's own computer the project was opened on.
 */
export function useWorkflowModelMachineId(serverId: string | null, machineId: string | null,
    placement: WorkflowProjectTargetV1['sessionPlacement'] | undefined): string | null {
    const presetId = placement?.kind === 'preset' ? placement.presetId : null;
    const homes = React.useMemo(() => presetId !== null && serverId ? [serverId] : NO_HOMES, [presetId, serverId]);
    const { machinesByServerId } = useManagedMachineInventory(homes);
    const rows = presetId !== null && serverId ? machinesByServerId[serverId] : undefined;
    const presetMachineIds = React.useMemo(() => rows?.flatMap(row =>
        row.preset?.id === presetId && row.enrolledMachineId ? [row.enrolledMachineId] : []) ?? [], [presetId, rows]);
    const presence = useMachinePresenceSummaries(serverId, presetMachineIds, undefined, sameReachability);
    if (presetId === null) return machineId;
    const awake = presence.findIndex(summary => summary.reachability === 'reachable');
    return awake === -1 ? null : presetMachineIds[awake] ?? null;
}
