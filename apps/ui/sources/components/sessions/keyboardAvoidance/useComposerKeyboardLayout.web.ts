import * as React from 'react';
import { useWindowDimensions } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { getWebKeyboardHeightSnapshot, subscribeWebKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import {
    resolveAvailablePanelHeight,
    resolveComposerBottomOffset,
    resolveKeyboardHeightWithinScaffold,
} from './composerKeyboardGeometry';
import type { ModalKeyboardLiftStore } from '@/modal/ModalProvider';
import type { ComposerKeyboardLayout } from './ComposerKeyboardContext';
import type { ComposerKeyboardLayoutOptions } from './useComposerKeyboardLayout.native';

export type WebComposerKeyboardLayoutOptions = ComposerKeyboardLayoutOptions & Readonly<{
    keyboardLiftSuppressedStore?: ModalKeyboardLiftStore | null;
}>;

export function useComposerKeyboardLayout(options: WebComposerKeyboardLayoutOptions = {}): ComposerKeyboardLayout {
    const dimensions = useWindowDimensions();
    const safeAreaBottom = options.safeAreaBottom ?? 0;
    const headerHeight = options.headerHeight ?? 0;
    const availablePanelMaxHeight = typeof options.availablePanelMaxHeight === 'number' && Number.isFinite(options.availablePanelMaxHeight)
        ? Math.max(0, options.availablePanelMaxHeight)
        : undefined;
    const explicitKeyboardLiftSuppressed = options.keyboardLiftSuppressed === true;
    const keyboardLiftSuppressedStore = options.keyboardLiftSuppressedStore ?? null;
    const readKeyboardLiftSuppressed = React.useCallback(
        () => explicitKeyboardLiftSuppressed || keyboardLiftSuppressedStore?.getSnapshot() === true,
        [explicitKeyboardLiftSuppressed, keyboardLiftSuppressedStore],
    );
    const layoutBottomInset = typeof options.layoutBottomInset === 'number' && Number.isFinite(options.layoutBottomInset)
        ? Math.max(0, options.layoutBottomInset)
        : 0;
    const availablePanelHeight = useSharedValue(0);
    const bottomInset = useSharedValue(resolveComposerBottomOffset({ keyboardHeight: 0, safeAreaBottom }));
    const composerHeight = useSharedValue(0);
    const isKeyboardLiftSuppressed = useSharedValue(readKeyboardLiftSuppressed());
    const keyboardHeightForInset = useSharedValue(0);
    const keyboardHeightLive = useSharedValue(0);
    const keyboardProgress = useSharedValue(0);
    const listBottomInset = useSharedValue(0);
    const availablePanelHeightSubscribersRef = React.useRef(new Set<(height: number) => void>());
    const keyboardHeightSnapshotRef = React.useRef(0);
    const keyboardHeightSubscribersRef = React.useRef(new Set<(height: number) => void>());
    const listBottomInsetSubscribersRef = React.useRef(new Set<(height: number) => void>());

    const notifyAvailablePanelHeight = React.useCallback((height: number) => {
        for (const listener of availablePanelHeightSubscribersRef.current) {
            listener(height);
        }
    }, []);

    const subscribeAvailablePanelHeight = React.useCallback((listener: (height: number) => void) => {
        availablePanelHeightSubscribersRef.current.add(listener);
        listener(availablePanelHeight.value);
        return () => {
            availablePanelHeightSubscribersRef.current.delete(listener);
        };
    }, [availablePanelHeight]);

    const notifyKeyboardHeight = React.useCallback((height: number) => {
        const nextHeight = typeof height === 'number' && Number.isFinite(height) ? Math.max(0, Math.trunc(height)) : 0;
        if (keyboardHeightSnapshotRef.current === nextHeight) return;
        keyboardHeightSnapshotRef.current = nextHeight;
        for (const listener of keyboardHeightSubscribersRef.current) {
            listener(nextHeight);
        }
    }, []);

    const getKeyboardHeight = React.useCallback(() => keyboardHeightSnapshotRef.current, []);

    const subscribeKeyboardHeight = React.useCallback((listener: (height: number) => void) => {
        keyboardHeightSubscribersRef.current.add(listener);
        listener(keyboardHeightSnapshotRef.current);
        return () => {
            keyboardHeightSubscribersRef.current.delete(listener);
        };
    }, []);

    const notifyListBottomInset = React.useCallback((height: number) => {
        for (const listener of listBottomInsetSubscribersRef.current) {
            listener(height);
        }
    }, []);

    const subscribeListBottomInset = React.useCallback((listener: (height: number) => void) => {
        listBottomInsetSubscribersRef.current.add(listener);
        listener(listBottomInset.value);
        return () => {
            listBottomInsetSubscribersRef.current.delete(listener);
        };
    }, [listBottomInset]);

    const recompute = React.useCallback((keyboardHeight: number) => {
        const suppressed = readKeyboardLiftSuppressed();
        const effectiveKeyboardHeight = suppressed ? 0 : keyboardHeight;
        isKeyboardLiftSuppressed.value = suppressed;
        keyboardHeightLive.value = keyboardHeight;
        keyboardHeightForInset.value = keyboardHeight;
        keyboardProgress.value = keyboardHeight > 0 ? 1 : 0;
        notifyKeyboardHeight(effectiveKeyboardHeight);
        // The scaffold already clears the bottom chrome the keyboard covers (same rule as native).
        bottomInset.value = resolveComposerBottomOffset({
            keyboardHeight: resolveKeyboardHeightWithinScaffold(effectiveKeyboardHeight, layoutBottomInset),
            safeAreaBottom,
        });
        listBottomInset.value = 0;
        notifyListBottomInset(0);
        availablePanelHeight.value = resolveAvailablePanelHeight({
            viewportHeight: dimensions.height,
            headerHeight,
            keyboardHeight: effectiveKeyboardHeight,
            maxHeight: availablePanelMaxHeight,
            safeAreaBottom,
        });
        notifyAvailablePanelHeight(availablePanelHeight.value);
    }, [
        availablePanelHeight,
        availablePanelMaxHeight,
        bottomInset,
        dimensions.height,
        headerHeight,
        isKeyboardLiftSuppressed,
        keyboardHeightForInset,
        keyboardHeightLive,
        readKeyboardLiftSuppressed,
        keyboardProgress,
        layoutBottomInset,
        listBottomInset,
        notifyAvailablePanelHeight,
        notifyKeyboardHeight,
        notifyListBottomInset,
        safeAreaBottom,
    ]);

    React.useEffect(() => {
        const update = () => recompute(getWebKeyboardHeightSnapshot());
        const unsubscribeKeyboard = subscribeWebKeyboardHeight(update);
        const unsubscribeModal = keyboardLiftSuppressedStore?.subscribe(update);
        update();
        return () => {
            unsubscribeModal?.();
            unsubscribeKeyboard();
        };
    }, [keyboardLiftSuppressedStore, recompute]);

    const setComposerMeasuredHeight = React.useCallback((height: number) => {
        const nextHeight = typeof height === 'number' && Number.isFinite(height) ? Math.max(0, Math.round(height)) : 0;
        if (composerHeight.value === nextHeight) return;
        composerHeight.value = nextHeight;
        recompute(keyboardHeightForInset.value);
    }, [composerHeight, keyboardHeightForInset, recompute]);

    const retainKeyboardLift = React.useCallback(() => () => {}, []);

    return React.useMemo(() => ({
        availablePanelHeight,
        bottomInset,
        composerHeight,
        getKeyboardHeight,
        isKeyboardLiftSuppressed,
        keyboardHeightForInset,
        keyboardHeightLive,
        keyboardProgress,
        layoutBottomInset,
        listBottomInset,
        retainKeyboardLift,
        setComposerMeasuredHeight,
        subscribeAvailablePanelHeight,
        subscribeKeyboardHeight,
        subscribeListBottomInset,
    }), [
        availablePanelHeight,
        bottomInset,
        composerHeight,
        getKeyboardHeight,
        isKeyboardLiftSuppressed,
        keyboardHeightForInset,
        keyboardHeightLive,
        keyboardProgress,
        layoutBottomInset,
        listBottomInset,
        retainKeyboardLift,
        setComposerMeasuredHeight,
        subscribeAvailablePanelHeight,
        subscribeKeyboardHeight,
        subscribeListBottomInset,
    ]);
}
