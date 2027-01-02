import * as React from 'react';
import { Platform, View, type GestureResponderEvent } from 'react-native';
import type { HappierPressableProps } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import type { VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readHostActivelyFocused, useHostActivelyFocusedEffect } from '@/utils/runtime/useHostActivelyViewed';

const isActivationKey = (key: string | undefined): boolean => key === 'Enter' || key === ' ' || key === 'Spacebar';

type MarkBounds = Readonly<{ left: number; right: number; top: number; bottom: number }>;

function isOutsideMark(x: number, y: number, { left, right, top, bottom }: MarkBounds): boolean {
    return x < left || x > right || y < top || y > bottom;
}

function readTouchIdentifier(touch: unknown): string | undefined {
    if (!touch || typeof touch !== 'object' || !('identifier' in touch)) return undefined;
    const { identifier } = touch;
    return typeof identifier === 'string' || typeof identifier === 'number' ? String(identifier) : undefined;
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
    const nativeMark = React.useRef<View>(null);
    const nativeTouch = React.useRef<{ id: string; place?: MarkBounds } | null>(null);
    const webPointer = React.useRef<Readonly<{ id: number; type: string; mark: HTMLElement; place: DOMRect }> | null>(null);
    const cancel = React.useCallback(() => {
        webPointer.current = null;
        nativeTouch.current = null;
        moved.current = true;
        const held = heldInput.current;
        heldInput.current = null;
        if (!held) return;
        fireAndForget(held.cancel(), { tag: 'VoiceHoldButton.cancelHold' });
        onHoldChange?.(false);
    }, [onHoldChange]);
    const release = React.useCallback(() => {
        nativeTouch.current = null;
        const held = heldInput.current;
        heldInput.current = null;
        if (!held) return;
        fireAndForget(held.release(), { tag: 'VoiceHoldButton.releaseHold' });
        onHoldChange?.(false);
    }, [onHoldChange]);
    const hold = React.useCallback((nativeTouchId?: string) => {
        secondaryGesture.current = true;
        if (moved.current || heldInput.current || (isActivelyFocused ?? readHostActivelyFocused()) === false) return;
        heldInput.current = beginHoldToTalk?.() ?? null;
        if (!heldInput.current) return;
        if (nativeTouchId !== undefined) {
            const touch: NonNullable<typeof nativeTouch.current> = { id: nativeTouchId };
            nativeTouch.current = touch;
            nativeMark.current?.measure((_x, _y, width, height, left, top) => {
                touch.place = { left, right: left + width, top, bottom: top + height };
            });
        }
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
            const touch = nativeTouch.current;
            const native = event?.nativeEvent;
            if (!touch || !native || typeof native !== 'object'
                || !('touches' in native) || !Array.isArray(native.touches)
                || !('changedTouches' in native) || !Array.isArray(native.changedTouches)) return;
            // Pressability checks the first active contact on a move. A different
            // contact can deactivate it without moving or ending the held finger.
            if (readTouchIdentifier(native.touches[0]) === touch.id
                && native.changedTouches.some((changed: unknown) => readTouchIdentifier(changed) === touch.id)) cancel();
        },
        onFocusChange: (focused) => { if (!focused) cancel(); },
        onKeyDown,
        onLongPress: beginHoldToTalk ? (event) => {
            if (Platform.OS === 'web') hold();
            else {
                const id = readTouchIdentifier(event?.nativeEvent);
                if (id !== undefined) hold(id);
            }
        } : undefined,
    });
    const onNativeTouch = (event: GestureResponderEvent, phase: 'move' | 'end' | 'cancel') => {
        const owner = nativeTouch.current;
        const touch = owner && event.nativeEvent.changedTouches.find(changed => readTouchIdentifier(changed) === owner.id);
        if (!owner || !touch) return;
        // The responder can remain active until every contact on the mark ends.
        // Raw touch events carry the particular contact that moved or ended.
        if (phase === 'cancel' || (owner.place && isOutsideMark(touch.pageX, touch.pageY, owner.place))) cancel();
        else if (phase === 'end') release();
    };
    // Successful release is distinct from press-out (which also fires for cancellation).
    // The host handle, not this gesture adapter, owns currentness and exactly one commit.
    return (
        <View ref={Platform.OS === 'web' ? undefined : nativeMark} testID={`${testID}-gesture`}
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
                        && isOutsideMark(nativeEvent.clientX, nativeEvent.clientY, pointer.place)) cancel();
                },
                onPointerUp: ({ nativeEvent }: React.PointerEvent<HTMLElement>) => {
                    const pointer = webPointer.current;
                    if (pointer?.id !== nativeEvent.pointerId) return;
                    webPointer.current = null;
                    if (!heldInput.current) return;
                    // Implicit touch capture can deliver this event to the mark from outside it.
                    if (isOutsideMark(nativeEvent.clientX, nativeEvent.clientY, pointer.place)) cancel();
                    else release();
                },
                onPointerCancel: cancelWebPointer,
                onPointerLeave: cancelWebPointer,
                onKeyUp: (event: Readonly<{ key?: string; nativeEvent?: Readonly<{ key?: string }> }>) => {
                    if (!webPointer.current && isActivationKey(event.key ?? event.nativeEvent?.key)) release();
                },
            } as object : {
                onTouchMove: (event: GestureResponderEvent) => onNativeTouch(event, 'move'),
                onTouchEnd: (event: GestureResponderEvent) => onNativeTouch(event, 'end'),
                onTouchCancel: (event: GestureResponderEvent) => onNativeTouch(event, 'cancel'),
            })}>
            {control}
        </View>
    );
}
