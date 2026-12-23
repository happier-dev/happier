import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { crewRoute, crewSettingsHref } from './crewCollectionRoutes';
import { openCrewBrowseModal } from './openCrewBrowseModal';
import { useCrewSettingsCollection } from './useCrewCollection';
import { useOpenCrewDraft } from './useOpenCrewDraft';

/** Opens Browse for the Home these crews are on, or null until its Account is known. */
export function useBrowseCrews(): (() => void) | null {
    const router = useRouter();
    const openDraft = useOpenCrewDraft();
    const catalog = useCrewSettingsCollection();
    if (!catalog?.binding) return null;
    const { binding, items, serverId } = catalog;
    return () => {
        openCrewBrowseModal({
            binding, saved: items,
            onMakeOwn: draft => { openDraft(draft, binding.scope); },
            onOpen: crewId => router.push(crewSettingsHref(crewRoute(crewId), serverId)),
        });
    };
}
