import * as React from 'react';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { projectDefinitionInspectionKey } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import { resolveWorkspaceRefDisplayNames } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { usePresentedProjectPicker } from '@/components/projects/useProjectPickerOptions';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useProjectOrganizations, useWorkspaceRefs } from '@/sync/domains/state/storage';

export type AccountCheckout = Readonly<{
    key: string;
    workspace: WorkspaceAddressV1;
    /** The name of its Project, and the key that its other checkouts share. */
    project: string;
    projectKey: string;
}>;

/** The Account's checkouts on its computers, of the Projects it lists. */
export function useAccountCheckouts(serverId: string): Readonly<{
    checkouts: readonly AccountCheckout[];
    status: ReturnType<typeof usePresentedProjectPicker>['status'];
}> {
    const { projects, status } = usePresentedProjectPicker(true);
    const workspaceRefs = useWorkspaceRefs();
    const organizations = useProjectOrganizations();
    const checkouts = React.useMemo(() => {
        const names = new Map(projects.map(({ projectKey, label }) => [projectKey, label]));
        return projectProjectListV1({ serverId, workspaceRefs: workspaceRefs ?? [], organizations, listing: 'listed',
            normalizeServerId: resolveServerProfileScopeIdForIdentifier }).items.flatMap(({ ref, project: { projectKey } }): AccountCheckout[] => {
            if (isManagedWorkspaceRefV2(ref)) return [];
            const workspace = workspaceAddressFromRefV1(ref);
            return [{ key: projectDefinitionInspectionKey(workspace), workspace, project: names.get(projectKey) ?? projectKey, projectKey }];
        });
    }, [serverId, projects, workspaceRefs, organizations]);
    return { checkouts, status };
}

/** Names a checkout by its address; one the Account no longer has reads as its folder. */
export function useCheckoutName(enabled = true): (address: WorkspaceAddressV1) => string {
    const workspaceRefs = useWorkspaceRefs(enabled);
    return React.useMemo(() => {
        const refs = workspaceRefs ?? [];
        const names = resolveWorkspaceRefDisplayNames(refs);
        return ({ serverId, workspaceId, rootPath }) => names[refs.findIndex(ref => ref.id === workspaceId
            && areServerProfileIdentifiersEquivalent(ref.serverId, serverId))] ?? rootPath;
    }, [workspaceRefs]);
}
