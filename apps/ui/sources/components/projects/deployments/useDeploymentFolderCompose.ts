import { isPathNotFoundErrorMessage } from '@/components/ui/pathPicker/PathSelectionList';
import { useMachineFolderListing } from '@/hooks/machine/useMachineFolderListing';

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
    typedPath: string | null;
}>): Readonly<{ foundPath: string | null; missingFile: string | null }> {
    const parts = input.typedPath?.split('/').filter((part) => part !== '' && part !== '.') ?? [];
    // A path that leaves the folder isn't in this listing; the deploy refuses it with its own reason.
    const readable = input.typedPath === null || (parts.length > 0 && !parts.includes('..') && !input.typedPath.startsWith('/'));
    const directory = input.folderPath === null || !readable ? null
        : [input.folderPath.replace(/[\\/]+$/, ''), ...parts.slice(0, -1)].join('/') || '/';
    const listing = useMachineFolderListing({ serverId: input.serverId, machineId: input.machineId, path: directory });
    if (!listing || (!listing.ok && !isPathNotFoundErrorMessage(listing.error))) return { foundPath: null, missingFile: null };
    const files = new Set(listing.ok ? listing.entries.filter((entry) => entry.type === 'file').map((entry) => entry.name) : []);
    const wanted = parts.length > 0 ? [parts[parts.length - 1]!] : COMPOSE_FILE_NAMES;
    const found = wanted.find((name) => files.has(name));
    if (found) return { foundPath: input.typedPath ?? found, missingFile: null };
    return { foundPath: null, missingFile: listing.ok && listing.truncated ? null : input.typedPath ?? COMPOSE_FILE_NAMES[0] };
}
