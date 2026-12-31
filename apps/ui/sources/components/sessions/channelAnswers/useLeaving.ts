import * as React from 'react';
import { Easing, useSharedValue, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';

import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/** What happened longer ago is drawn where it ended: a row that scrolls back into view never plays again. */
const JUST_NOW_MS = 5_000;
const LEAVING = { duration: 420, easing: Easing.bezier(0.2, 0.7, 0.2, 1) };

/** 0 lying still, 1 on its way out. It moves only for the person who sees it happen. */
export function useLeaving(leaves: boolean, atMs: number | null): SharedValue<number> {
    const [plays] = React.useState(() => leaves && atMs !== null && Date.now() - atMs < JUST_NOW_MS && !readReducedMotionPreference());
    const progress = useSharedValue(leaves && !plays ? 1 : 0);
    React.useEffect(() => { if (plays) progress.value = withDelay(150, withTiming(1, LEAVING)); }, [plays, progress]);
    return progress;
}
