import { useViewportClass } from '@/utils/platform/useViewportClass';

/** Compact viewports stack action-settings controls instead of pairing them beside row copy. */
export function useActionSettingsNarrowLayout(): boolean {
    return useViewportClass() === 'compact';
}
