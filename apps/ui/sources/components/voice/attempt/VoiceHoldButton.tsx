import * as React from 'react';
import { Platform, View } from 'react-native';
import type { HappierPressableProps } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import type { VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readHostActivelyFocused, useHostActivelyFocusedEffect } from '@/utils/runtime/useHostActivelyViewed';

const isActivationKey = (key: string | undefined): boolean => key === 'Enter' || key === ' ' || key === 'Spacebar';

function isOutsideMark({ clientX, clientY }: PointerEvent, { left, right, top, bottom }: DOMRect): boolean {
    return clientX < left || clientX > right || clientY < top || clientY > bottom;
}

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
    const webPointer = React.useRef<Readonly<{ id: number; type: string; mark: HTMLElement; place: DOMRect }> | null>(null);
    const cancel = React.useCallback(() => {
        webPointer.current = null;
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
        const pointer = webPointer.current;
        if (pointer?.type === 'mouse') pointer.mark.setPointerCapture(pointer.id);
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
    const cancelWebPointer = ({ nativeEvent }: React.PointerEvent<HTMLElement>) => {
        if (webPointer.current?.id === nativeEvent.pointerId) cancel();
    };
    const control = children({
        onPress: () => { if (!secondaryGesture.current) onPress(); },
        onPressIn: () => { secondaryGesture.current = false; moved.current = false; },
        onPressOut: Platform.OS === 'web' ? undefined : (event) => {
            const native = event?.nativeEvent;
            // Native Pressability deactivates outside its region while the same finger is still down.
            if (native && typeof native === 'object'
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
        <View testID={`${testID}-gesture`}
            {...(Platform.OS === 'web' ? {
                onPointerDown: ({ nativeEvent, currentTarget }: React.PointerEvent<HTMLElement>) => {
                    if (!beginHoldToTalk || webPointer.current || heldInput.current) return;
                    // The call can move the mark while held. Keep the place that was pressed.
                    webPointer.current = {
                        id: nativeEvent.pointerId,
                        type: nativeEvent.pointerType,
                        mark: currentTarget,
                        place: currentTarget.getBoundingClientRect(),
                    };
                },
                onPointerMove: ({ nativeEvent }: React.PointerEvent<HTMLElement>) => {
                    const pointer = webPointer.current;
                    if (heldInput.current && pointer?.type === 'mouse' && pointer.id === nativeEvent.pointerId
                        && isOutsideMark(nativeEvent, pointer.place)) cancel();
                },
                onPointerUp: ({ nativeEvent }: React.PointerEvent<HTMLElement>) => {
                    const pointer = webPointer.current;
                    if (pointer?.id !== nativeEvent.pointerId) return;
                    webPointer.current = null;
                    if (!heldInput.current) return;
                    // Implicit touch capture can deliver this event to the mark from outside it.
                    if (isOutsideMark(nativeEvent, pointer.place)) cancel();
                    else release();
                },
                onPointerCancel: cancelWebPointer,
                onPointerLeave: cancelWebPointer,
                onKeyUp: (event: Readonly<{ key?: string; nativeEvent?: Readonly<{ key?: string }> }>) => {
                    if (!webPointer.current && isActivationKey(event.key ?? event.nativeEvent?.key)) release();
                },
            } as object : {
                onTouchEnd: release, onTouchCancel: cancel,
                onPointerUp: release, onPointerCancel: cancel, onPointerLeave: cancel,
            })}>
            {control}
        </View>
    );
}
