import * as React from 'react';
import { Platform, View } from 'react-native';

import { IconButton } from '@/components/ui/buttons/IconButton';
import type { VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';
import { fireAndForget } from '@/utils/system/fireAndForget';

const isActivationKey = (key: string | undefined): boolean => key === 'Enter' || key === ' ' || key === 'Spacebar';

/**
 * A Voice mark that taps and, once the device preference opts in, holds to talk: finger, pointer or a
 * held key. Every placement uses this one gesture, so holding means the same wherever the mark stands.
 */
export function VoiceHoldButton({ beginHoldToTalk, isActivelyFocused, onHoldChange, onPress, testID, ...button }: Readonly<
    Omit<React.ComponentProps<typeof IconButton>, 'testID' | 'icon' | 'iconName' | 'onPress' | 'onPressIn' | 'onPressOut' | 'onFocusChange' | 'onKeyDown' | 'onLongPress'> & {
        testID: string;
        icon: React.ReactNode;
        onPress: () => void;
        isActivelyFocused?: boolean;
        /** Omitted until the device preference opts in; the owner may decline admission. */
        beginHoldToTalk?: () => VoiceHeldInput | null;
        /** A host that swaps this control when a call starts keeps it until the hold ends. */
        onHoldChange?: (holding: boolean) => void;
    }
>): React.ReactElement {
    const heldInput = React.useRef<VoiceHeldInput | null>(null);
    const secondaryGesture = React.useRef(false);
    const moved = React.useRef(false);
    const cancel = React.useCallback(() => {
        moved.current = true;
        const held = heldInput.current;
        heldInput.current = null;
        if (!held) return;
        fireAndForget(held.cancel(), { tag: 'VoiceHoldButton.cancelHold' });
        onHoldChange?.(false);
    }, [onHoldChange]);
    const release = React.useCallback(() => {
        const held = heldInput.current;
        heldInput.current = null;
        if (!held) return;
        fireAndForget(held.release(), { tag: 'VoiceHoldButton.releaseHold' });
        onHoldChange?.(false);
    }, [onHoldChange]);
    const hold = React.useCallback(() => {
        secondaryGesture.current = true;
        if (moved.current || heldInput.current || isActivelyFocused === false) return;
        heldInput.current = beginHoldToTalk?.() ?? null;
        if (heldInput.current) onHoldChange?.(true);
    }, [beginHoldToTalk, isActivelyFocused, onHoldChange]);
    // A held key repeats: that is the keyboard's press and hold. A single key press stays the ordinary press.
    const onKeyDown = React.useCallback((key: string, event: unknown) => {
        if (key === 'Escape' && heldInput.current) { cancel(); return true; }
        const { repeat, nativeEvent } = event as Readonly<{ repeat?: boolean; nativeEvent?: Readonly<{ repeat?: boolean }> }>;
        if (!isActivationKey(key) || (repeat ?? nativeEvent?.repeat) !== true) return false;
        if (!secondaryGesture.current) hold();
        return true;
    }, [cancel, hold]);
    React.useEffect(() => cancel, [cancel, beginHoldToTalk]);
    React.useEffect(() => { if (isActivelyFocused === false) cancel(); }, [cancel, isActivelyFocused]);
    const control = (
        <IconButton
            {...button}
            testID={testID}
            onPress={() => { if (!secondaryGesture.current) onPress(); }}
            onPressIn={() => { secondaryGesture.current = false; moved.current = false; }}
            onPressOut={(event) => {
                const native = event?.nativeEvent;
                const type = event && 'type' in event && typeof event.type === 'string' ? event.type
                    : native && typeof native === 'object' && 'type' in native && typeof native.type === 'string' ? native.type : null;
                // Native Pressability owns the press rectangle. Its move/cancel
                // deactivation cancels; ordinary release is handled below.
                if (type && ['touchmove', 'mousemove', 'pointermove', 'touchcancel', 'pointercancel', 'responderterminate'].includes(type.toLowerCase())) cancel();
            }}
            onFocusChange={(focused) => { if (!focused) cancel(); }}
            onKeyDown={beginHoldToTalk ? onKeyDown : undefined}
            onLongPress={beginHoldToTalk ? hold : undefined}
        />
    );
    // Successful release is distinct from press-out (which also fires for cancellation).
    // The host handle, not this gesture adapter, owns currentness and exactly one commit.
    return beginHoldToTalk ? (
        <View testID={`${testID}-gesture`} onTouchEnd={release} onTouchCancel={cancel}
            onPointerUp={release} onPointerCancel={cancel} onPointerLeave={cancel}
            {...(Platform.OS === 'web' ? { onKeyUp: (event: Readonly<{ key?: string; nativeEvent?: Readonly<{ key?: string }> }>) => {
                if (isActivationKey(event.key ?? event.nativeEvent?.key)) release();
            } } : null)}>
            {control}
        </View>
    ) : control;
}
