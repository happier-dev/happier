import { ProjectNativeFilePathV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { isPathNotFoundErrorMessage } from '@/components/ui/pathPicker/PathSelectionList';
import { useMachineFolderListing } from '@/hooks/machine/useMachineFolderListing';
import { joinMachinePath } from '@/utils/path/machinePath';
import { normalizeRelativeLocalPath } from '@/utils/path/resolvePathRelativeToRoot';

/** The names Docker Compose finds by itself, in its own order. */
const COMPOSE_FILE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'] as const;

/**
 * Whether the chosen folder holds the Compose file a deploy needs, from the folder's own listing. With no path typed,
 * the file Compose would find is offered. An unanswered, refused or cut-off listing says nothing: deploying decides.
 */
export function useDeploymentFolderCompose(input: Readonly<{
    serverId: string | null;
    machineId: string | null;
    folderPath: string | null;
    folderSelection?: object | null;
    typedPath: string | null;
}>): Readonly<{ foundPath: string | null; missingFile: string | null }> {
    const relative = input.typedPath === null ? null : normalizeRelativeLocalPath(input.typedPath);
    const parts = relative?.split('/').filter((part) => part !== '' && part !== '.') ?? [];
    // The deploy owns refusal. The folder listing only answers for a contained file.
    const readable = relative === null || (parts.length > 0 && ProjectNativeFilePathV1Schema.safeParse(relative).success);
    const directory = input.folderPath === null || !readable ? null
        : parts.slice(0, -1).reduce(joinMachinePath, input.folderPath);
    const listing = useMachineFolderListing({ serverId: input.serverId, machineId: input.machineId, path: directory, selection: input.folderSelection });
    if (!listing || (!listing.ok && !isPathNotFoundErrorMessage(listing.error))) return { foundPath: null, missingFile: null };
    const files = new Set(listing.ok ? listing.entries.filter((entry) => entry.type === 'file').map((entry) => entry.name) : []);
    const wanted = parts.length > 0 ? [parts[parts.length - 1]!] : COMPOSE_FILE_NAMES;
    const found = wanted.find((name) => files.has(name));
    if (found) return { foundPath: input.typedPath ?? found, missingFile: null };
    return { foundPath: null, missingFile: listing.ok && listing.truncated ? null : input.typedPath ?? COMPOSE_FILE_NAMES[0] };
}
