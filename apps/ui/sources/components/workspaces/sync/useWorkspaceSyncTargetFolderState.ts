import { isPathNotFoundErrorMessage } from '@/components/ui/pathPicker/PathSelectionList';
import { useMachineFolderListing } from '@/hooks/machine/useMachineFolderListing';

/** What the chosen destination folder holds on its machine; `unknown` until the machine answers. */
export type WorkspaceSyncTargetFolderState = 'unknown' | 'missing' | 'empty' | 'nonempty';

/**
 * Reads the destination folder through the same machine file-browser owner the path picker uses, so
 * "Use existing folder" can be refused before the daemon would refuse it. An answer that is not a
 * clear missing/empty/non-empty verdict stays `unknown` and never blocks the person.
 */
export function useWorkspaceSyncTargetFolderState(input: Readonly<{
    machineId: string | null;
    serverId: string;
    path: string | null;
}>): WorkspaceSyncTargetFolderState {
    const listing = useMachineFolderListing(input);
    if (!listing) return 'unknown';
    if (!listing.ok) return isPathNotFoundErrorMessage(listing.error) ? 'missing' : 'unknown';
    return listing.entries.length === 0 && !listing.truncated ? 'empty' : 'nonempty';
}
