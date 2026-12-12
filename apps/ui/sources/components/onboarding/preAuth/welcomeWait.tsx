import * as React from 'react';
import { Animated, Easing, Platform } from 'react-native';

import type { HomeArrival } from '@/components/hub/homeArrival';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/** A door whose words carry the wait for Home. */
export type WelcomeWait = Readonly<{
    actionId: string;
    arrival: Extract<HomeArrival, { phase: 'waiting' | 'failed' }>;
    /** Home is ready: the words stay as they are and leave with the page. */
    leaving: boolean;
}>;

/** `own`: the door's words. `working`: what it is doing. `slow`: still working. `failed`: it can be tried again. */
export type WelcomeWaitStage = 'own' | 'working' | 'slow' | 'failed';

/** A Home that is ready sooner never changes the door's words. */
const WORKING_AFTER_MS = 400;
const SLOW_AFTER_MS = 4000;
const SWAP_MS = 180;

export function useWelcomeWaitStage(wait: WelcomeWait | null): WelcomeWaitStage {
    const arrival = wait?.arrival ?? null;
    const leaving = wait?.leaving === true;
    const startedAt = arrival?.phase === 'waiting' ? arrival.startedAt : null;
    const retried = arrival?.phase === 'waiting' && arrival.retried;
    const [reached, setReached] = React.useState<Readonly<{ startedAt: number; stage: 'working' | 'slow' }> | null>(null);
    React.useEffect(() => {
        if (startedAt === null || leaving) return;
        const at = (stage: 'working' | 'slow', ms: number) =>
            setTimeout(() => setReached({ startedAt, stage }), Math.max(0, startedAt + ms - performance.now()));
        const working = at('working', WORKING_AFTER_MS);
        const slow = at('slow', SLOW_AFTER_MS);
        return () => { clearTimeout(working); clearTimeout(slow); };
    }, [leaving, startedAt]);
    if (arrival?.phase === 'failed') return 'failed';
    if (startedAt === null) return 'own';
    const stage = reached?.startedAt === startedAt ? reached.stage : 'own';
    return stage === 'own' && retried ? 'working' : stage;
}

/** Changes one line of a door: the old words go before the new ones come. Outside a wait the words just change. */
export function WelcomeWaitText({ value, waiting, children }: Readonly<{
    value: string;
    waiting: boolean;
    children: (text: string) => React.ReactNode;
}>) {
    const reducedMotion = useReducedMotionPreference();
    const animated = waiting && !reducedMotion;
    const [shown, setShown] = React.useState(value);
    const [opacity] = React.useState(() => new Animated.Value(1));
    if (!animated && shown !== value) setShown(value);
    React.useEffect(() => {
        if (!animated) {
            opacity.setValue(1);
            return;
        }
        const step = Animated.timing(opacity, {
            toValue: shown === value ? 1 : 0, duration: SWAP_MS / 2, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== 'web',
        });
        step.start(({ finished }) => { if (finished) setShown(value); });
        return () => step.stop();
    }, [animated, opacity, shown, value]);
    return <Animated.View style={{ opacity }}>{children(animated ? shown : value)}</Animated.View>;
}
