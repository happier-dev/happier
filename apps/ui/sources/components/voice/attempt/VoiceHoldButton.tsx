import * as React from 'react';
import { Platform, View } from 'react-native';
import type { HappierPressableProps } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import type { VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readHostActivelyFocused, useHostActivelyFocusedEffect } from '@/utils/runtime/useHostActivelyViewed';

const isActivationKey = (key: string | undefined): boolean => key === 'Enter' || key === ' ' || key === 'Spacebar';

type VoiceHoldPressProps = Pick<HappierPressableProps, 'onPress' | 'onPressIn' | 'onPressOut' | 'onFocusChange' | 'onKeyDown' | 'onLongPress'>;
type VoiceHoldProps = Readonly<{
    testID: string;
    onPress: () => void;
    isActivelyFocused?: boolean;
    /** Omitted until the device preference opts in; the owner may decline admission. */
    beginHoldToTalk?: () => VoiceHeldInput | null;
    /** A host that swaps this control when a call starts keeps it until the hold ends. */
    onHoldChange?: (holding: boolean) => void;
}>;

export function VoiceHoldButton({ beginHoldToTalk, isActivelyFocused, onHoldChange, onPress, testID, ...button }:
    VoiceHoldProps & Omit<React.ComponentProps<typeof IconButton>, keyof VoiceHoldPressProps | 'testID' | 'icon' | 'iconName'>
    & Readonly<{ icon: React.ReactNode }>,
): React.ReactElement {
    return (
        <VoiceHoldControl testID={testID} onPress={onPress} beginHoldToTalk={beginHoldToTalk}
            isActivelyFocused={isActivelyFocused} onHoldChange={onHoldChange}>
            {(press) => <IconButton {...button} testID={testID} {...press} />}
        </VoiceHoldControl>
    );
}

/** One tap and hold gesture shared by Voice marks with different pressable chrome. */
export function VoiceHoldControl({ beginHoldToTalk, isActivelyFocused, onHoldChange, onPress, testID, children }:
    VoiceHoldProps & Readonly<{ children: (press: VoiceHoldPressProps) => React.ReactElement }>,
): React.ReactElement {
    const heldInput = React.useRef<VoiceHeldInput | null>(null);
    const secondaryGesture = React.useRef(false);
    const moved = React.useRef(false);
    const mouse = React.useRef<Readonly<{ id: number; mark: HTMLElement; place: DOMRect }> | null>(null);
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
        if (moved.current || heldInput.current || (isActivelyFocused ?? readHostActivelyFocused()) === false) return;
        heldInput.current = beginHoldToTalk?.() ?? null;
        if (!heldInput.current) return;
        // The call's own words change beside the mark and may move it. The hold stays with the place that was pressed.
        mouse.current?.mark.setPointerCapture(mouse.current.id);
        onHoldChange?.(true);
    }, [beginHoldToTalk, isActivelyFocused, onHoldChange]);
    // A held key repeats: that is the keyboard's press and hold. A single key press stays the ordinary press.
    const onKeyDown = React.useCallback((key: string, event: unknown) => {
        if (key === 'Escape' && heldInput.current) { cancel(); return true; }
        const { repeat, nativeEvent } = event as Readonly<{ repeat?: boolean; nativeEvent?: Readonly<{ repeat?: boolean }> }>;
        if (!beginHoldToTalk || !isActivationKey(key) || (repeat ?? nativeEvent?.repeat) !== true) return false;
        if (!secondaryGesture.current) hold();
        return true;
    }, [beginHoldToTalk, cancel, hold]);
    // Availability admits the next gesture. The current one belongs to its held handle.
    const cancelOnUnmount = React.useEffectEvent(cancel);
    React.useEffect(() => () => cancelOnUnmount(), []);
    React.useEffect(() => { if (isActivelyFocused === false) cancel(); }, [cancel, isActivelyFocused]);
    useHostActivelyFocusedEffect((focused) => {
        if (isActivelyFocused === undefined && !focused) cancel();
    }, [cancel, isActivelyFocused]);
    const control = children({
        onPress: () => { if (!secondaryGesture.current) onPress(); },
        onPressIn: () => { secondaryGesture.current = false; moved.current = false; },
        onPressOut: (event) => {
            const native = event?.nativeEvent;
            // Native Pressability deactivates outside its region while the same finger is still down.
            if (Platform.OS !== 'web' && native && typeof native === 'object'
                && 'identifier' in native && 'touches' in native && Array.isArray(native.touches)) {
                const touches: readonly unknown[] = native.touches;
                if (touches.some(touch => touch !== null && typeof touch === 'object'
                    && 'identifier' in touch && touch.identifier === native.identifier)) {
                    cancel();
                    return;
                }
            }
            const type = event && 'type' in event && typeof event.type === 'string' ? event.type
                : native && typeof native === 'object' && 'type' in native && typeof native.type === 'string' ? native.type : null;
            if (type && ['touchmove', 'mousemove', 'pointermove', 'touchcancel', 'pointercancel', 'responderterminate'].includes(type.toLowerCase())) cancel();
        },
        onFocusChange: (focused) => { if (!focused) cancel(); },
        onKeyDown,
        onLongPress: beginHoldToTalk ? hold : undefined,
    });
    // Successful release is distinct from press-out (which also fires for cancellation).
    // The host handle, not this gesture adapter, owns currentness and exactly one commit.
    return (
        <View testID={`${testID}-gesture`} onTouchEnd={release} onTouchCancel={cancel}
            onPointerUp={release} onPointerCancel={cancel} onPointerLeave={cancel}
            {...(Platform.OS === 'web' ? {
                onPointerDown: ({ nativeEvent, currentTarget }: React.PointerEvent<HTMLElement>) => {
                    mouse.current = nativeEvent.pointerType === 'mouse'
                        ? { id: nativeEvent.pointerId, mark: currentTarget, place: currentTarget.getBoundingClientRect() } : null;
                },
                onPointerMove: ({ nativeEvent: { clientX: x, clientY: y } }: React.PointerEvent<HTMLElement>) => {
                    const place = mouse.current?.place;
                    if (heldInput.current && place && (x < place.left || x > place.right || y < place.top || y > place.bottom)) cancel();
                },
                onKeyUp: (event: Readonly<{ key?: string; nativeEvent?: Readonly<{ key?: string }> }>) => {
                    if (isActivationKey(event.key ?? event.nativeEvent?.key)) release();
                },
            } as object : null)}>
            {control}
        </View>
    );
}
