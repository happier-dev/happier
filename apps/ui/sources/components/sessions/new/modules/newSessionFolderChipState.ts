import { normalizeWorkspaceRootPathV1, readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';

import type { AgentInputFolderChipState } from '@/components/sessions/agentInput/definitions/AgentInputFolderChip';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';

/** The chosen folder is the one this Dev Container reported as its project's. */
function isReportedProjectFolder(params: Readonly<{
    directoryKind: SessionDirectoryIntentV1['kind']; selectedPath: string;
    devcontainerWorkspaceFolder?: string | null; machineHomeDir?: string | null;
}>): boolean {
    const reported = normalizeWorkspaceRootPathV1(params.devcontainerWorkspaceFolder);
    return params.directoryKind === 'path' && Boolean(params.selectedPath) && reported !== null
        && normalizeWorkspaceRootPathV1(resolveAbsolutePath(params.selectedPath, params.machineHomeDir ?? undefined)) === reported;
}

/** The folder list offers a Dev Container's own project folder: one still to be created, or one that reported its folder. */
export function resolveContainerProjectFolderChoice(params: Readonly<{
    createsDevcontainer: boolean; directoryKind: SessionDirectoryIntentV1['kind']; selectedPath: string;
    devcontainerWorkspaceFolder?: string | null; machineHomeDir?: string | null;
}>): Readonly<{ selected: boolean }> | undefined {
    if (!params.createsDevcontainer && !params.devcontainerWorkspaceFolder) return undefined;
    return { selected: params.directoryKind === 'devcontainerWorkspace' || isReportedProjectFolder(params) };
}

/**
 * The new-session composer's folder chip, from the directory-intent owner and the machine's
 * availability. A folder intent can wait for a Machine selection or for the selected Machine's
 * folder to resolve. An unavailable machine keeps showing the current value and its reason.
 */
export function resolveNewSessionFolderChipState(params: Readonly<{
    directoryKind: SessionDirectoryIntentV1['kind'];
    devcontainerWorkspaceFolder?: string | null;
    /** The effective folder (`''` while none is resolved, or with no folder). */
    selectedPath: string;
    /** Presentation only while the current folder resolves; never launch intent. */
    lastKnownPath?: string | null;
    machineHomeDir?: string | null;
    /** A local Machine still needs to be selected before the folder can resolve. */
    machineRequired?: boolean;
    /** The machine's own reason when it cannot start a session now, else null. */
    machineUnavailableReason: string | null;
    /** The directory owner's reason when a folder is needed or its read has failed. */
    missingFolderReason?: string | null;
    /** The directory owner says deliberate launch will prepare this requester. */
    launchPreparable?: boolean;
    /** The folder on another Machine whose copy this start brings along; the start itself then has no folder. */
    copiedFolder?: string;
    /** What a computer that is created for this session brings along: a repository, a folder, or nothing yet. */
    broughtCode?: Readonly<{ repository?: string; folder?: string }>;
}>): AgentInputFolderChipState {
    const { repository, folder } = params.broughtCode ?? {};
    if (repository) return { kind: 'code', repository };
    if (folder) return { kind: 'folder', path: folder };
    const selectedPath = readWorkspacePathSpellingV1(params.selectedPath) ?? '';
    const homeDir = params.machineHomeDir ?? undefined;
    const path = formatSessionPath(selectedPath, homeDir);
    const reported = normalizeWorkspaceRootPathV1(params.devcontainerWorkspaceFolder);
    const matchesReportedFolder = isReportedProjectFolder({ ...params, selectedPath });
    const projectFolderPath = matchesReportedFolder ? path
        : params.directoryKind === 'devcontainerWorkspace' && reported ? formatSessionPath(reported, homeDir) : '';
    const copiedFolder = params.copiedFolder && params.directoryKind === 'managed'
        ? { kind: 'folder' as const, path: params.copiedFolder, copied: true as const } : null;
    const projectFolder = params.directoryKind === 'devcontainerWorkspace' || matchesReportedFolder
        ? { kind: 'project_folder' as const, ...(projectFolderPath ? { path: projectFolderPath } : {}) }
        : null;
    if (params.broughtCode && !projectFolder && !path) return { kind: 'none' };
    const lastKnownPath = formatSessionPath(readWorkspacePathSpellingV1(params.lastKnownPath) ?? '', params.machineHomeDir ?? undefined);
    if (params.machineUnavailableReason !== null) {
        const displayedPath = path || lastKnownPath;
        return {
            kind: 'machine_unavailable',
            label: projectFolder ?? copiedFolder ?? (params.directoryKind === 'managed' || !displayedPath ? { kind: 'none' } : { kind: 'folder', path: displayedPath }),
            reason: params.machineUnavailableReason,
        };
    }
    if (params.directoryKind === 'managed') return copiedFolder ?? { kind: 'none' };
    if (projectFolder) return projectFolder;
    if (params.launchPreparable) return { kind: 'launch_preparable' };
    if (!path && params.missingFolderReason) return { kind: 'failed', reason: params.missingFolderReason };
    if (!path && params.machineRequired) return { kind: 'machine_required' };
    return path ? { kind: 'folder', path } : { kind: 'resolving',
        lastKnownPath: lastKnownPath || null };
}
