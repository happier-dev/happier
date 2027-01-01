import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { normalizeMachineFileSystemPath } from '@/sync/domains/fileSystem/normalizeFileSystemPath';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';

type NewSessionLaunchScopeMachineMetadata = Readonly<{
    homeDir?: unknown;
    platform?: unknown;
}> | null | undefined;

export function normalizeLaunchScopePart(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function readMachineMetadataString(
    metadata: NewSessionLaunchScopeMachineMetadata,
    key: 'homeDir' | 'platform',
): string | null {
    const value = metadata?.[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeNewSessionLaunchPath(
    selectedPath: string,
    machineMetadata: NewSessionLaunchScopeMachineMetadata,
): string {
    const path = readWorkspacePathSpellingV1(selectedPath) ?? '';
    const homeDir = readMachineMetadataString(machineMetadata, 'homeDir');
    const platform = readMachineMetadataString(machineMetadata, 'platform');
    const expandedPath = homeDir ? resolveAbsolutePath(path, homeDir) : path;
    return normalizeMachineFileSystemPath(expandedPath, { platform }) ?? path;
}

export function buildNewSessionLaunchScopeKey(params: Readonly<{
    machineId: string | null;
    serverId: string | null;
    selectedPath: string;
    directoryKind?: SessionDirectoryIntentV1['kind'];
    selectedMachineMetadata?: NewSessionLaunchScopeMachineMetadata;
    selectedProfileId: string | null;
}>): string {
    return [
        `machine:${normalizeLaunchScopePart(params.machineId)}`,
        `server:${normalizeLaunchScopePart(params.serverId)}`,
        params.directoryKind && params.directoryKind !== 'path'
            ? `directory:${params.directoryKind}`
            : `path:${normalizeNewSessionLaunchPath(params.selectedPath, params.selectedMachineMetadata)}`,
        `profile:${normalizeLaunchScopePart(params.selectedProfileId)}`,
    ].join('|');
}
