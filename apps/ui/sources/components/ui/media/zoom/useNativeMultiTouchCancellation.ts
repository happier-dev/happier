import { useMemo } from 'react';
import { Platform } from 'react-native';
import { Gesture, State } from 'react-native-gesture-handler';

/** Cancel descendant presses at the second finger, before a pinch needs to travel far enough to activate. */
export function useNativeMultiTouchCancellation(enabled: boolean) {
    return useMemo(() => {
        if (!enabled || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return null;
        return Gesture.Manual().withTestId('media-native-multitouch').cancelsTouchesInView(true)
            .onTouchesDown((event, manager) => {
                'worklet';
                if (event.numberOfTouches >= 2) manager.activate();
            })
            .onTouchesUp((event, manager) => {
                'worklet';
                if (event.numberOfTouches !== 0) return;
                if (event.state === State.ACTIVE) manager.end();
                else manager.fail();
            })
            .onTouchesCancelled((_event, manager) => {
                'worklet';
                manager.fail();
            });
    }, [enabled]);
}
