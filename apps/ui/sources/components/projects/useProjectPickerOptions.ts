import * as React from 'react';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { buildProjectGroupDisplayIndex, projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime, useProjectOrganizations, useWorkspaceRefs } from '@/sync/domains/state/storage';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { useAddressedProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type ProjectPickerOption = QualifiedProjectKeyV1 & Readonly<{ label: string; disabled?: boolean }>;

/** Project choices use the same projection and names as Projects. */
export function projectPickerOptions(input: Pick<Parameters<typeof projectProjectListV1>[0],
    'serverId' | 'workspaceRefs' | 'organizations' | 'machineId'>): readonly ProjectPickerOption[] {
    const { serverId, workspaceRefs, organizations, machineId } = input;
    if (!serverId) return [];
    const { projectGroups, items } = projectProjectListV1({
        serverId, workspaceRefs, organizations, machineId,
        normalizeServerId: resolveServerProfileScopeIdForIdentifier,
    });
    const onMachine = machineId === undefined ? null : new Set(items.map(item => item.project.projectKey));
    const displays = buildProjectGroupDisplayIndex(workspaceRefs, organizations);
    return projectGroups.flatMap(group => group.items.length > 0 && (onMachine === null || onMachine.has(group.projectKey.projectKey))
        ? [{ serverId, projectKey: group.projectKey.projectKey,
            label: displays.get(projectGroupIdentityKey(group.projectKey))?.title ?? group.projectKey.projectKey }]
        : []);
}

export function useProjectPickerOptions(enabled = true, addressedServerId?: string | null): readonly ProjectPickerOption[] {
    const activeServerId = String(useActiveServerSnapshot(enabled).serverId ?? '').trim();
    const foreignHome = enabled && addressedServerId && !areServerProfileIdentifiersEquivalent(addressedServerId, activeServerId)
        ? addressedServerId : null;
    const workspaceRefs = useWorkspaceRefs(enabled && foreignHome === null);
    const organizations = useProjectOrganizations(enabled && foreignHome === null);
    const { binding } = useServerCredentialAccountScopeBinding(foreignHome);
    const { result } = useAddressedProjectCheckoutCensus(binding);
    const addressedRows = result?.snapshot;
    return React.useMemo(() => projectPickerOptions(foreignHome === null
        ? { serverId: activeServerId, workspaceRefs: workspaceRefs ?? [], organizations }
        : { serverId: foreignHome, workspaceRefs: addressedRows?.workspaceRefs ?? [], organizations: addressedRows?.organizations ?? [] }
    ), [activeServerId, addressedRows, foreignHome, organizations, workspaceRefs]);
}

/** An opened picker joins the Account's existing initial census and observes its readiness. */
export function usePresentedProjectPicker(presented: boolean, enabled = true) {
    const projects = useProjectPickerOptions(enabled);
    const lifetime = useActiveServerAccountScopeLifetime(presented);
    const status = useProjectAccountRows(rows => {
        if (isProjectAccountRowsCensusComplete(rows)) return 'ready';
        if (rows?.status === 'error' || rows?.status === 'locked' || rows?.status === 'refused') return 'unavailable';
        return 'loading';
    }, presented);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        fireAndForget(getSyncSingleton().projectAccountRowsOwnerFor(lifetime.scope)?.then(owner => owner.read()), { tag: 'ProjectPicker.census' });
    }, [lifetime]);
    return { projects, status };
}
