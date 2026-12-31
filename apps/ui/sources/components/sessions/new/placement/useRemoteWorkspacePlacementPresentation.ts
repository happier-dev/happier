import * as React from 'react';
import {
    isManagedOpaquePresetMachineV1,
    type ManagedMachineFullV1,
    type ManagedMachineV1,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';

import type { ManagedProjectPlacementModel } from '@/components/sessions/new/hooks/screenModel/useNewSessionProjectFilesPlacement';
import { describeManagedProvisionerKind } from '@/components/settings/machines/managed/managedProvisionerKind';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import type { IconName } from '@/components/ui/icons/Icon';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ProjectFilesOptionId } from '@/sync/domains/machines/projectFiles/projectFilesOptions';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useProjectAccountWorkspaceRef } from '@/sync/domains/workspaces/projectAccountRows';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { readSessionPathName } from '@/utils/sessions/formatPathRelativeToHome';

import {
    formatRemoteWorkspaceChipLabel,
    type RemoteWorkspaceOutcomeProps,
    type RemoteWorkspaceWherePopoverProps,
} from './remoteWorkspacePlacementPresentation';

const SSH_PROVISIONER_PLUGIN_ID = 'happier.machine.ssh';
const CODER_PROVISIONER_PLUGIN_ID = 'happier.machine.coder';
const EMPTY_SERVER_IDS: readonly string[] = Object.freeze([]);
const EMPTY_MANAGED_ROWS: readonly ManagedMachineV1[] = Object.freeze([]);
const EMPTY_PRESENTATION: Readonly<{
    chipLabel: null;
    outcome: null;
    popover: null;
}> = Object.freeze({
    chipLabel: null,
    outcome: null,
    popover: null,
});

/**
 * Resolves the canonical remote-workspace Where presentation (chip label, focused popover props,
 * and outcome line props) from the existing managed-machine, provisioner, and project-checkout owners.
 */
export function useRemoteWorkspacePlacementPresentation(
    managedProjectPlacement: ManagedProjectPlacementModel | undefined,
    controllerDisplayName: string | null | undefined,
    copyDestinationName?: string | null,
): Readonly<{
    chipLabel: string | null;
    outcome: RemoteWorkspaceOutcomeProps | null;
    popover: RemoteWorkspaceWherePopoverProps | null;
}> {
    const workspace = managedProjectPlacement?.workspace;
    const hasPlacement = Boolean(managedProjectPlacement && workspace);
    const serverId = workspace?.serverId ?? null;
    const managedId = workspace?.managedId ?? null;
    const workspaceId = workspace?.workspaceId ?? null;
    const rootPath = workspace?.rootPath ?? null;
    const controllerMachineId = workspace?.controller.machineId ?? null;
    const selected = managedProjectPlacement?.selected ?? null;
    const agent = managedProjectPlacement?.agent ?? 'workspace';
    const controllerAgent = managedProjectPlacement?.controllerAgent;
    const copyOptionId = managedProjectPlacement?.copyOptionId ?? null;
    const gitClone = managedProjectPlacement?.projectFiles?.kind === 'git_clone'
        ? managedProjectPlacement.projectFiles
        : undefined;
    const gitCloneRepo = gitClone?.source?.repository.nameWithOwner ?? null;
    const gitCloneBranch = gitClone?.branch ?? null;
    const normalizedControllerDisplayName = hasPlacement ? (controllerDisplayName?.trim() || null) : null;

    const serverIds = React.useMemo(
        () => (serverId ? [serverId] : EMPTY_SERVER_IDS),
        [serverId],
    );
    const inventory = useManagedMachineInventory(serverIds, managedId ?? undefined);
    const managedRow = React.useMemo(() => {
        if (!serverId || !managedId) return undefined;
        const profileId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
        const rows = inventory.machinesByServerId[serverId] ?? inventory.machinesByServerId[profileId] ?? EMPTY_MANAGED_ROWS;
        return rows.find((row) => row.id === managedId);
    }, [inventory.machinesByServerId, managedId, serverId]);
    const fullMachine: ManagedMachineFullV1 | null = managedRow && !isManagedOpaquePresetMachineV1(managedRow)
        ? managedRow
        : null;
    const enrolledMachineLabel = useServerScopedMachineLabel(serverId, managedRow?.enrolledMachineId ?? null);
    const launchName = fullMachine?.launch.name.trim() || null;
    const workspaceName = enrolledMachineLabel ?? launchName;
    const providerPluginId = fullMachine?.launch.provider.pluginId ?? null;
    const providerLocalId = fullMachine?.launch.provider.localId ?? null;
    const isSsh = providerPluginId === SSH_PROVISIONER_PLUGIN_ID;
    const workspaceRef = useProjectAccountWorkspaceRef(workspaceId, serverId ?? undefined);
    const workspaceRefLabel = workspaceRef?.label ?? null;
    const workspaceRefRepo = workspaceRef?.repositoryIdentity?.repository ?? null;

    const onSelectInPlace = useEventCallback(() => {
        managedProjectPlacement?.select('in_place');
    });
    const onSelectCopyOption = useEventCallback((optionId: ProjectFilesOptionId) => {
        managedProjectPlacement?.selectCopyOption(optionId);
    });
    const onSelectAgent = useEventCallback((next: 'workspace' | 'controller') => {
        managedProjectPlacement?.selectAgent(next);
    });

    return React.useMemo(() => {
        if (!hasPlacement || !rootPath || !controllerMachineId || !selected) {
            return EMPTY_PRESENTATION;
        }
        const controllerName = normalizedControllerDisplayName || controllerMachineId;
        const projectName = workspaceRefLabel?.trim() || readSessionPathName(rootPath) || rootPath;
        const providerGlyph: IconName = isSsh ? 'hard-drives' : 'terminal';
        const providerTitle = !isSsh && providerPluginId && providerLocalId
            ? describeManagedProvisionerKind({ pluginId: providerPluginId, localId: providerLocalId })?.provider
                ?? (providerPluginId === CODER_PROVISIONER_PLUGIN_ID ? 'Coder' : null)
            : null;
        const gitRepository = gitCloneRepo ?? workspaceRefRepo ?? null;
        const gitBranch = gitCloneBranch;

        const placeName = copyDestinationName?.trim() || controllerName;
        const chipLabel = formatRemoteWorkspaceChipLabel({
            workspaceName,
            controllerName: placeName,
            placement: selected,
            copyOptionId,
        });
        const outcome: RemoteWorkspaceOutcomeProps = {
            workspaceName,
            controllerName: placeName,
            rootPath,
            providerTitle,
            providerPluginId,
            isSsh,
            providerGlyph,
            placement: selected,
            agent,
            onSelectAgent,
            controllerAgent,
            copyOptionId,
            gitRepository,
            gitBranch,
        };
        const popover: RemoteWorkspaceWherePopoverProps = {
            workspaceName,
            projectName,
            controllerName,
            rootPath,
            providerTitle,
            providerPluginId,
            isSsh,
            providerGlyph,
            gitRepository,
            gitBranch,
            selected,
            copyOptionId,
            onSelectInPlace,
            onSelectCopyOption,
        };
        return { chipLabel, outcome, popover };
    }, [
        agent,
        controllerMachineId,
        controllerAgent,
        copyDestinationName,
        copyOptionId,
        gitCloneBranch,
        gitCloneRepo,
        hasPlacement,
        isSsh,
        normalizedControllerDisplayName,
        onSelectAgent,
        onSelectCopyOption,
        onSelectInPlace,
        providerLocalId,
        providerPluginId,
        rootPath,
        selected,
        workspaceName,
        workspaceRefLabel,
        workspaceRefRepo,
    ]);
}
