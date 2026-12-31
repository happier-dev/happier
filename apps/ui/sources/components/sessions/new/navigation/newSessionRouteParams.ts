import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
export { readNewSessionRouteParams, type NewSessionRouteDto } from '@/components/appShell/workspace/promptLinkParams';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

function buildNewSessionContextRouteParams(params: Readonly<{
    dataId?: string | null;
    draftId?: string | null;
    targetServerId?: string | null;
}>): Readonly<{
    dataId?: string;
    draftId?: string;
    spawnServerId?: string;
}> {
    return {
        ...(params.dataId ? { dataId: params.dataId } : {}),
        ...(params.draftId ? { draftId: params.draftId } : {}),
        ...(params.targetServerId ? { spawnServerId: params.targetServerId } : {}),
    };
}

export function buildNewSessionLaunchRouteParams(params: Readonly<{
    draftId: string;
    directory?: string | null;
    /** `managed`: the Session starts without a folder, also when another one was used last. */
    directoryKind?: Exclude<SessionDirectoryIntentV1['kind'], 'path'> | null;
    machineId?: string | null;
    targetServerId?: string | null;
    worktree?: string | null;
    /** The Section a "New session here" entry starts in: entry context, stored only with the first authored edit. */
    sectionId?: string | null;
}>): Readonly<{
    draftId: string;
    directory?: string;
    directoryKind?: Exclude<SessionDirectoryIntentV1['kind'], 'path'>;
    machineId?: string;
    spawnServerId?: string;
    worktree?: string;
    sectionId?: string;
}> {
    return {
        draftId: params.draftId,
        ...(params.machineId ? { machineId: params.machineId } : {}),
        ...(params.directory ? { directory: params.directory } : {}),
        ...(params.directoryKind ? { directoryKind: params.directoryKind } : {}),
        ...(params.worktree ? { worktree: params.worktree } : {}),
        ...(params.targetServerId ? { spawnServerId: params.targetServerId } : {}),
        ...(params.sectionId ? { sectionId: params.sectionId } : {}),
    };
}

/** "New session here" in a folder starts where that folder's Sessions work: its checkout, or no folder in a machine's Chats. */
export function buildNewSessionInFolderRouteParams(params: Readonly<{
    draftId: string;
    folder: Pick<Extract<SessionListIndexItem, { type: 'header' }>,
        'folderId' | 'folderWorkspace' | 'serverId' | 'workspace' | 'workspaceScopeHint'>;
}>): ReturnType<typeof buildNewSessionLaunchRouteParams> {
    const { draftId, folder } = params;
    const workspace = folder.folderWorkspace ?? folder.workspace;
    const managed = workspace?.t === 'managedSessions' ? workspace : null;
    const checkout = workspace?.t === 'workspaceScope' ? workspace : managed ? null : folder.workspaceScopeHint;
    return buildNewSessionLaunchRouteParams({
        draftId, targetServerId: folder.serverId, sectionId: folder.folderId,
        machineId: checkout?.machineId ?? managed?.machineId, directory: checkout?.rootPath,
        directoryKind: managed ? 'managed' : null,
    });
}

export function buildSecretRequirementRouteParams(params: Readonly<{
    dataId?: string | null;
    draftId?: string | null;
    selectedMachineId: string | null;
    targetServerId: string | null;
}>): Readonly<{
    dataId?: string;
    draftId?: string;
    machineId?: string;
    spawnServerId?: string;
}> {
    return {
        ...buildNewSessionContextRouteParams(params),
        ...(params.selectedMachineId ? { machineId: params.selectedMachineId } : {}),
    };
}

export function buildMachinePickerRouteParams(params: Readonly<{
    dataId?: string | null;
    draftId?: string | null;
    machinePoolId?: string | null;
    selectedMachineId: string | null;
    targetServerId: string | null;
}>): Readonly<{
    dataId?: string;
    draftId?: string;
    machinePoolId?: string;
    selectedId?: string;
    spawnServerId?: string;
}> {
    return {
        ...buildNewSessionContextRouteParams(params),
        ...(params.machinePoolId ? { machinePoolId: params.machinePoolId } : {}),
        ...(params.selectedMachineId ? { selectedId: params.selectedMachineId } : {}),
    };
}

export function buildServerPickerRouteParams(params: Readonly<{
    dataId?: string | null;
    draftId?: string | null;
    targetServerId: string | null;
}>): Readonly<{
    dataId?: string;
    draftId?: string;
    selectedId?: string;
}> {
    return {
        ...buildNewSessionContextRouteParams(params),
        ...(params.targetServerId ? { selectedId: params.targetServerId } : {}),
    };
}

export function buildProfilePickerRouteParams(params: Readonly<{
    dataId?: string | null;
    draftId?: string | null;
    selectedProfileId: string | null;
    selectedMachineId: string | null;
    targetServerId: string | null;
}>): Readonly<{
    dataId?: string;
    draftId?: string;
    selectedId?: string;
    machineId?: string;
    spawnServerId?: string;
}> {
    return {
        ...buildNewSessionContextRouteParams(params),
        ...(params.selectedProfileId ? { selectedId: params.selectedProfileId } : {}),
        ...(params.selectedMachineId ? { machineId: params.selectedMachineId } : {}),
    };
}
