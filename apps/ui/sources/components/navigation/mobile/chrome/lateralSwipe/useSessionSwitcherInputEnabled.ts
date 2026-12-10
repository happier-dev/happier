import * as React from 'react';
import { Keyboard, Platform } from 'react-native';

import { useModalKeyboardLiftSuppressed } from '@/modal/ModalProvider';
import { useDeviceType } from '@/utils/platform/responsive';

let sharedKeyboardVisible = false;
const keyboardListeners = new Set<() => void>();
let nativeKeyboardSubscriptions: readonly Readonly<{ remove: () => void }>[] | null = null;

function notifyKeyboardListeners(): void {
    for (const listener of keyboardListeners) {
        listener();
    }
}

function attachSharedKeyboardListeners(): void {
    if (nativeKeyboardSubscriptions !== null) return;
    const shown = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => {
        if (sharedKeyboardVisible) return;
        sharedKeyboardVisible = true;
        notifyKeyboardListeners();
    });
    const hidden = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => {
        if (!sharedKeyboardVisible) return;
        sharedKeyboardVisible = false;
        notifyKeyboardListeners();
    });
    nativeKeyboardSubscriptions = [shown, hidden];
}

function detachSharedKeyboardListeners(): void {
    if (nativeKeyboardSubscriptions === null) return;
    for (const subscription of nativeKeyboardSubscriptions) {
        subscription.remove();
    }
    nativeKeyboardSubscriptions = null;
    sharedKeyboardVisible = false;
}

function subscribeSharedKeyboardVisibility(listener: () => void): () => void {
    keyboardListeners.add(listener);
    if (keyboardListeners.size === 1) {
        attachSharedKeyboardListeners();
    }
    return () => {
        keyboardListeners.delete(listener);
        if (keyboardListeners.size === 0) {
            detachSharedKeyboardListeners();
        }
    };
}

function readSharedKeyboardVisibility(): boolean {
    return sharedKeyboardVisible;
}

const subscribeNoop = () => () => {};
const readFalse = () => false;

/** Both bar presenters yield Session gestures while text or a modal owns the phone. */
export function useSessionSwitcherInputEnabled(): boolean {
    const deviceType = useDeviceType();
    const eligible = Platform.OS !== 'web' && deviceType === 'phone';
    const modalOwnsInput = useModalKeyboardLiftSuppressed(eligible);
    const keyboardVisible = React.useSyncExternalStore(
        eligible ? subscribeSharedKeyboardVisibility : subscribeNoop,
        eligible ? readSharedKeyboardVisibility : readFalse,
        readFalse,
    );
    return eligible && !keyboardVisible && !modalOwnsInput;
}
