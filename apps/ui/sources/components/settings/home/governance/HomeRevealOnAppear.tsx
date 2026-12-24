import * as React from 'react';
import { View } from 'react-native';

import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/**
 * Brings what it holds into view once, when it appears: a card that answers a press made elsewhere on the page, or the
 * Save that an edit further up just made necessary. What it already shows can change without moving the page.
 */
export function HomeRevealOnAppear(props: Readonly<{ testID: string; /** Move no further than it takes, with room below it. */ nearest?: boolean; children: React.ReactNode }>) {
    const hostRef = React.useRef<View>(null);
    const scrollSource = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    const reveal = React.useRef(() => revealInScrollSource(hostRef.current, scrollSource, { reducedMotion, nearest: props.nearest }));
    React.useEffect(() => { reveal.current(); }, []);
    return <View ref={hostRef} testID={`${props.testID}.host`} collapsable={false} style={props.nearest ? { paddingBottom: 16 } : undefined}>{props.children}</View>;
}
