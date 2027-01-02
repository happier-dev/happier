import * as React from 'react';
import { Dimensions, useWindowDimensions, type View } from 'react-native';

import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { measureInWindow } from '@/components/ui/popover/measure';

const ArtifactWorkHeightContext = React.createContext<number | null>(null);
/** A place with a height of its own, such as one of two versions beside each other. */
export const ArtifactWorkHeightProvider = ArtifactWorkHeightContext.Provider;

/**
 * How much of the window a page, a file or a long table takes in the scrolling Artifact page before it scrolls by itself.
 * On a phone it leaves out what the bottom bar covers, so the row of actions under it is free at rest.
 */
export function useArtifactWorkHeight(): number {
    const most = Math.round(useWindowDimensions().height * 0.75);
    const covered = useFloatingChromeClearance();
    const given = React.useContext(ArtifactWorkHeightContext);
    if (given !== null) return given;
    return covered > 0 ? most - covered : Math.max(560, most);
}

/** A hosted page keeps its own controls at its bottom edge, so it ends inside the window, on a phone above the bar, without scrolling first. */
export function artifactFrameHeight({ most, windowHeight, covered, top }: Readonly<{
    most: number; windowHeight: number; covered: number; top: number | null;
}>): number {
    return top !== null ? Math.min(most, Math.max(320, Math.round(windowHeight - covered - top - 12))) : most;
}

export function useArtifactFrame(most: number) {
    const ref = React.useRef<View>(null);
    const [stands, setStands] = React.useState<Readonly<{ width: number; top: number }> | null>(null);
    const windowHeight = useWindowDimensions().height;
    const covered = useFloatingChromeClearance();
    // Where the page stands when it opens, and again once the window has another width (a turned phone), where the head
    // above it takes other room; scrolling later doesn't resize it.
    const onLayout = React.useCallback(() => {
        const { width } = Dimensions.get('window');
        void measureInWindow(ref.current).then(rect => { if (rect) setStands(now => now?.width === width ? now : { width, top: rect.y }); });
    }, []);
    return { ref, onLayout, height: artifactFrameHeight({ most, windowHeight, covered, top: stands?.top ?? null }) };
}
