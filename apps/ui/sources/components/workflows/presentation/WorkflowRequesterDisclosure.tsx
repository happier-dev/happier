import * as React from 'react';
import {
    RequesterDisclosureContent,
    type RequesterDisclosureModel,
} from '@/components/machines/managed/RequesterDisclosure';
import { readRequesterSignIn } from '@/components/machines/managed/requesterDisclosureNotice';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { useActiveServerAccountScope, useServerScopedMachine } from '@/sync/domains/state/storage';
import { readMachineNameBesideOwner } from '@/utils/sessions/machineDisplayNames';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

type WorkflowRequesterDisclosureProps = Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    retention: 'run' | 'trigger';
    allowRestrictedSchedule?: boolean;
}>;

type WorkflowRequesterDisclosureModel = RequesterDisclosureModel & Readonly<{
    machineId: string;
    custodianAccountId: string;
}>;

const selectCustodian = (machine: Machine | null) => machine?.access?.custodian ?? null;
const selectAccessClass = (machine: Machine | null) => machine?.accessClass;

/** The access this person has on a computer the App already knows. */
export function useWorkflowMachineAccessClass(serverId: string | null | undefined, machineId: string | null | undefined) {
    return useServerScopedMachine(serverId, machineId, selectAccessClass);
}

/**
 * Presents the selected Machine's admitted ownership facts; admission remains with the Action owner.
 * A non-null model is the one "runs on someone else's Machine" fact: surfaces that otherwise say the
 * work runs on the person's own machines read it here rather than deciding placement again.
 */
export function useWorkflowRequesterDisclosure(props: WorkflowRequesterDisclosureProps): WorkflowRequesterDisclosureModel | null {
    const lifetime = useWorkflowAccountLifetime(props.accountLifetime);
    const activeScope = useActiveServerAccountScope(props.serverId === null ? undefined : props.serverId);
    const scope = lifetime === undefined ? activeScope : lifetime?.scope ?? null;
    const serverId = scope?.serverId ?? props.serverId;
    const custodian = useServerScopedMachine(serverId, props.machineId, selectCustodian);
    const signIn = readRequesterSignIn(useServerScopedMachine(serverId, props.machineId, selectAccessClass),
        props.allowRestrictedSchedule ? 'keptSchedule' : props.retention);
    const machineLabel = useServerScopedMachine(serverId, props.machineId, readMachineNameBesideOwner);
    const serverIdentityId = resolvePortableServerIdentityForRoutingId(serverId);
    return React.useMemo<WorkflowRequesterDisclosureModel | null>(() => scope && custodian && custodian.accountId !== scope.accountId && props.machineId
        ? { machineId: props.machineId, custodianAccountId: custodian.accountId, owner: custodian.displayName || null, machine: machineLabel || props.machineId,
            ...(serverIdentityId ? { machineKey: { serverIdentityId, machineId: props.machineId } } : {}),
            signIn, retention: props.retention }
        : null, [custodian, machineLabel, props.machineId, props.retention, scope, serverIdentityId, signIn]);
}

export function WorkflowRequesterDisclosure(props: WorkflowRequesterDisclosureProps): React.ReactElement | null {
    const model = useWorkflowRequesterDisclosure(props);
    return <WorkflowRequesterDisclosureView model={model} />;
}

export function WorkflowRequesterDisclosureView(props: Readonly<{ model: RequesterDisclosureModel | null }>): React.ReactElement | null {
    return props.model ? <RequesterDisclosureContent model={props.model} /> : null;
}
