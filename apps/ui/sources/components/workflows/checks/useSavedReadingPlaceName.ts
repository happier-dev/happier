import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import type { SavedReadingPlace } from '@/components/workflows/triggers/useSavedDataViews';

/** "Shop, live · /prices": where a saved number is counted. Its line is there before the name is, so nothing below it moves. */
export function useSavedReadingPlaceName(serverId: string, place: SavedReadingPlace | null): string | undefined {
    const { name, settled } = useEnvironmentName(serverId, place?.environmentId ?? null);
    return [name, place?.page].filter(Boolean).join(' · ') || (place && !settled ? '\u00a0' : undefined);
}
