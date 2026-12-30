import { useWindowDimensions } from 'react-native';

import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';

/**
 * How much of the window a page, a file or a long table takes in the scrolling Artifact page before it scrolls by itself.
 * On a phone it leaves out what the bottom bar covers, so the row of actions under it is free at rest.
 */
export function useArtifactWorkHeight(): number {
    const most = Math.round(useWindowDimensions().height * 0.75);
    const covered = useFloatingChromeClearance();
    return covered > 0 ? most - covered : Math.max(560, most);
}
