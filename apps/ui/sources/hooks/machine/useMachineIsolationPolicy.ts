import * as React from 'react';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { MACHINE_ISOLATION_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineIsolationActionIdsV1';
import { MachineIsolationMutationResultV1Schema, type MachineIsolationMutationV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { proposeMachineIsolationOutcome, readPresentedMachineIsolationPolicy, type MachineIsolationPresentationV1 } from '@/sync/domains/machines/machineIsolationPolicy';
import type { Machine } from '@/sync/domains/state/storageTypes';

/** Reuses the authoring owner's opened snapshot; no Action, metadata read or authorization. */
export function useMachineIsolationProposedOutcome(snapshot: MachineIsolationPresentationV1,
    workKind: keyof MachineIsolationPolicyV1['workKinds'], override?: 'directly') {
    return React.useMemo(() => proposeMachineIsolationOutcome(snapshot, workKind, override), [snapshot, workKind, override]);
}

/** Security's data owner: synced policy reads and the existing metadata CAS Action. No acquisition. */
export function useMachineIsolationPolicy(input: Readonly<{ serverId: string; machine: Machine | null }>) {
    const snapshot = React.useMemo(() => readPresentedMachineIsolationPolicy(input.machine), [input.machine]);
    const execution = useMountedActionExecution(input.serverId);
    const { executeForPresentation } = execution;
    const targetKey = JSON.stringify([execution.binding?.scope, input.machine?.id]);
    const [pending, setPending] = React.useState<Readonly<{
        targetKey: string; policy: MachineIsolationPolicyV1; metadataVersion: number | null;
    }> | null>(null);
    const pendingForTarget = pending?.targetKey === targetKey ? pending : null;
    const syncedVersion = snapshot.status === 'ready' ? snapshot.metadataVersion : null;
    const caughtUp = pendingForTarget?.metadataVersion != null && syncedVersion != null
        && syncedVersion >= pendingForTarget.metadataVersion;
    const currentPending = caughtUp ? null : pendingForTarget;
    React.useEffect(() => {
        if (caughtUp) setPending(previous => previous === pendingForTarget ? null : previous);
    }, [caughtUp, pendingForTarget]);

    const preparePolicySave = React.useCallback((policy: MachineIsolationPolicyV1): MachineIsolationMutationV1 | null => {
        if (snapshot.status !== 'ready') return null;
        const expected = currentPending?.metadataVersion != null
            ? { policy: currentPending.policy, metadataVersion: currentPending.metadataVersion } : snapshot;
        return { expectedMetadataVersion: expected.metadataVersion, expectedPolicy: expected.policy, policy };
    }, [currentPending, snapshot]);

    const savePolicy = React.useCallback(async (mutation: MachineIsolationMutationV1) => {
        if (snapshot.status !== 'ready' || !input.machine) return null;
        setPending({ targetKey, policy: mutation.policy, metadataVersion: null });
        const result = await executeForPresentation(MACHINE_ISOLATION_SET_ACTION_ID_V1, {
            serverId: input.serverId, machineId: input.machine.id, ...mutation,
        }).catch(error => {
            setPending(previous => previous?.targetKey === targetKey ? null : previous);
            throw error;
        });
        const parsed = result?.ok ? MachineIsolationMutationResultV1Schema.safeParse(result.result) : null;
        if (parsed?.success && 'policy' in parsed.data) {
            const settled = { targetKey, policy: parsed.data.policy, metadataVersion: parsed.data.metadataVersion };
            setPending(previous => previous?.targetKey === targetKey ? settled : previous);
        } else setPending(previous => previous?.targetKey === targetKey ? null : previous);
        return result ? { result, status: parsed?.success ? parsed.data.status : null } : null;
    }, [snapshot.status, input.machine, input.serverId, targetKey, executeForPresentation]);

    return { snapshot, policy: snapshot.status === 'ready' ? currentPending?.policy ?? snapshot.policy : null,
        saving: currentPending !== null && currentPending.metadataVersion === null, preparePolicySave, savePolicy, targetKey };
}
