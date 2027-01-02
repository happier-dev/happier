import React from 'react';
import { ScrollView, StyleSheet as ReactNativeStyleSheet, Text, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import type { CustomModalInjectedProps } from '../types';
import { BaseModal } from './BaseModal';

const reactActEnvironment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};

reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

const nativePlatform = vi.hoisted(() => ({ os: 'android' as 'android' | 'ios' }));

const nativeBackState = vi.hoisted(() => {
    const hardwareBackPressHandlers = new Set<() => boolean>();

    return {
        addEventListener: vi.fn((eventName: string, handler: () => boolean) => {
            if (eventName !== 'hardwareBackPress') {
                return { remove: () => {} };
            }

            hardwareBackPressHandlers.add(handler);
            return {
                remove: () => {
                    hardwareBackPressHandlers.delete(handler);
                },
            };
        }),
        pressHardwareBack: () => [...hardwareBackPressHandlers].reverse().some(handler => handler()),
    };
});

function flattenStyleProp(styleProp: unknown): Record<string, unknown> {
    const flattened = ReactNativeStyleSheet.flatten(styleProp as never);
    if (!flattened || typeof flattened !== 'object') return {};
    return flattened as Record<string, unknown>;
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    // Native ScrollView advertises its orientation even when disabled; model this OS adapter contract.
    const context = React.createContext<{ horizontal: boolean } | null>(null);
    const NativeScrollView = Object.assign(React.forwardRef((props: React.PropsWithChildren<Record<string, unknown>>, ref) =>
        React.createElement('ScrollView', { ...props, ref },
            React.createElement(context.Provider, { value: { horizontal: false } }, props.children))), { Context: context });
    return createReactNativeWebMock({
        ScrollView: NativeScrollView,
        Platform: {
            get OS() { return nativePlatform.os; },
            select: (options: Record<string, unknown>) => options?.[nativePlatform.os] ?? options?.native ?? options?.default,
        },
        BackHandler: nativeBackState,
    });
});
vi.mock('react-native-safe-area-context', async () => {
    const { createSafeAreaContextMock } = await import('@/dev/testkit/mocks/safeAreaContext');
    const boundary = await createSafeAreaContextMock();
    return { ...boundary, initialWindowMetrics: {
        insets: { top: 24, bottom: 16, left: 10, right: 12 },
        frame: { x: 0, y: 0, width: 0, height: 0 },
    } };
});

// The native keyboard-controller is the system boundary; keep the modal's real keyboard policy.
vi.mock('react-native-keyboard-controller', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-keyboard-controller')>(),
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('NativeKeyboardAvoidingView', props, props.children),
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                overlay: {
                    scrimWizard: 'rgba(0,0,0,0.5)',
                },
            },
        },
    });
});

describe('BaseModal (native)', () => {
    it('stacks three bottom-sheet footer actions even when the sheet cannot be dragged closed', async () => {
        const { ModalCardFooterActions } = await import('./card/ModalCardFooterActions');
        const { useSheetDismiss } = await import('./card/sheetDragDismiss');
        function Footer() {
            const dismiss = useSheetDismiss();
            return <ModalCardFooterActions>
                <View testID="footer-action"><Text>{dismiss ? 'Drag closes' : 'Drag disabled'}</Text></View>
                <View testID="footer-secondary" />
                <View testID="footer-primary" />
            </ModalCardFooterActions>;
        }
        const onClose = vi.fn();
        const screen = await renderScreen(<BaseModal visible placement="bottom" closeOnBackdrop={false} onClose={onClose}>
            <Footer />
        </BaseModal>);
        try {
            expect(screen.getTextContent()).toContain('Drag disabled');
            await screen.pressByTestIdAsync('modal-scrim-target');
            expect(onClose).not.toHaveBeenCalled();
            let layout = screen.findHostByTestId('footer-action')?.parent;
            while (layout && flattenStyleProp(layout.props.style).flexDirection === undefined) layout = layout.parent;
            expect(flattenStyleProp(layout?.props.style).flexDirection).toBe('column');
        } finally { await screen.unmount(); }
    });
    it.each(['body', 'overlay'] as const)('advertises only the actual %s scroll owner to native virtualized children', async (scrollHost) => {
        const context = (ScrollView as typeof ScrollView & { Context: React.Context<{ horizontal: boolean } | null> }).Context;
        function CatalogProbe() {
            return React.createElement('CatalogProbe', { scrollContext: React.useContext(context) });
        }
        const screen = await renderScreen(<BaseModal visible scrollHost={scrollHost}><CatalogProbe /></BaseModal>);
        expect(screen.findByType('CatalogProbe').props.scrollContext).toEqual(scrollHost === 'body' ? null : { horizontal: false });
    });
    it.each([['center', 0], ['fullscreen', 16]] as const)('reports the rendered %s viewport without reserving its safe area twice', async (placement, bottomInset) => {
        nativePlatform.os = 'ios';
        const { useModalContentViewport } = await import('../context/ModalBoundaryContext');
        function ViewportProbe() {
            const viewport = useModalContentViewport();
            return <Text>{viewport ? `${viewport.width}x${viewport.height}; bottom=${viewport.bottomInset}` : 'unmeasured'}</Text>;
        }
        const screen = await renderScreen(<BaseModal visible placement={placement}><ViewportProbe /></BaseModal>);
        const scroll = screen.findAll(node => node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
        act(() => scroll.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 440, height: 860 } } }));
        expect(screen.getTextContent()).toContain(`440x860; bottom=${bottomInset}`);
        act(() => scroll.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 440, height: 480 } } }));
        expect(screen.getTextContent()).toContain(`440x480; bottom=${bottomInset}`);
    });
    it.each(['android', 'ios'] as const)('closes from a scrim tap that native hit-testing can reach on %s', async (platform) => {
        nativePlatform.os = platform;
        const onClose = vi.fn();
        const screen = await renderScreen(<BaseModal visible placement="bottom" closeOnBackdrop onClose={onClose}><View /></BaseModal>);
        // The scroll host fills the screen above the visual scrim, so the tap target outside the card must live inside it.
        const scroll = screen.findAll(node => node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
        const scrimTargets = scroll.findAll(node => node.props.testID === 'modal-scrim-target', { deep: false });
        expect(scrimTargets).toHaveLength(1);
        act(() => scrimTargets[0].props.onPress());
        expect(onClose).toHaveBeenCalledOnce();
    });
    it('leaves a vertical drag on a fitting sheet to its grabber instead of an iOS rubber-band bounce', async () => {
        nativePlatform.os = 'ios';
        const screen = await renderScreen(<BaseModal visible placement="bottom" closeOnBackdrop onClose={() => {}}><View /></BaseModal>);
        const scroll = screen.findAll(node => node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
        // UIScrollView claims every vertical pan while it may bounce, cancelling the sheet's drag-to-dismiss.
        expect(scroll.props.alwaysBounceVertical).toBe(false);
    });
    it('keeps native Back and dialog custody without a motion frame for a stage', async () => {
        const { OverlayMotionFrame } = await import('@/components/ui/overlays/motion/overlayMotion');
        const onClose = vi.fn();
        const screen = await renderScreen(<BaseModal visible motion="none" placement="fullscreen" showBackdrop={false} onClose={onClose}><View /></BaseModal>);
        expect(screen.findAllByType(OverlayMotionFrame)).toHaveLength(0);
        expect(screen.findAll(node => node.props.role === 'dialog').length).toBeGreaterThan(0);
        expect(nativeBackState.pressHardwareBack()).toBe(true);
        expect(onClose).toHaveBeenCalledOnce();
    });
    beforeEach(() => { nativePlatform.os = 'android'; });
    it('gives a nested picker hardware Back before stepping back in the flow, then closes the first step', async () => {
        const { CustomModal } = await import('./CustomModal');
        const { useModalCardChrome } = await import('./card/useModalCardChrome');
        const { Popover } = await import('@/components/ui/popover');
        const close = vi.fn();
        const pickerClose = vi.fn();
        const anchor = { kind: 'rect' as const, rect: { left: 80, top: 80, width: 32, height: 24 } };
        function Flow(props: CustomModalInjectedProps) {
            const [later, setLater] = React.useState(true);
            const [picker, setPicker] = React.useState(true);
            useModalCardChrome(props.setChrome, React.useMemo(() => ({
                kind: 'card', header: 'question', phonePresentation: 'sheet',
                back: later ? { onPress: () => setLater(false) } : undefined,
            }), [later]));
            return <>
                <Text>{later ? 'Later step' : 'First step'}</Text>
                <Popover anchor={anchor} open={picker} phonePresentation="panel" backdrop={false}
                    onRequestClose={() => { pickerClose(); setPicker(false); }}>
                    {() => <Text>Picker</Text>}
                </Popover>
            </>;
        }
        const screen = await renderScreen(<CustomModal config={{ id: 'back-flow', type: 'custom', component: Flow }} visible onClose={close} />);
        try {
            act(() => { expect(nativeBackState.pressHardwareBack()).toBe(true); });
            expect(pickerClose).toHaveBeenCalledOnce();
            expect(screen.getTextContent()).toContain('Later step');
            expect(close).not.toHaveBeenCalled();
            act(() => { expect(nativeBackState.pressHardwareBack()).toBe(true); });
            expect(screen.getTextContent()).toContain('First step');
            expect(close).not.toHaveBeenCalled();
            act(() => { expect(nativeBackState.pressHardwareBack()).toBe(true); });
            expect(close).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
        }
    });
    it.each(['android', 'ios'] as const)('retains input custody while its own chrome changes scroll owner on %s', async (platform) => {
        nativePlatform.os = platform;
        const { CustomModal } = await import('./CustomModal');
        const { useModalCardChrome } = await import('./card/useModalCardChrome');
        const retired = vi.fn();
        function InputBody(props: CustomModalInjectedProps) {
            const [draft, setDraft] = React.useState('saved');
            const [card, setCard] = React.useState(true);
            React.useEffect(() => retired, []);
            useModalCardChrome(props.setChrome, React.useMemo(() => card ? {
                kind: 'card' as const, title: 'Inputs', scrollHost: 'body' as const, bodyScroll: 'auto' as const,
            } : null, [card]));
            return React.createElement('InputBody', { value: draft, onChangeText: setDraft, onChromeChange: setCard });
        }
        const screen = await renderScreen(<CustomModal config={{ id: 'input-modal', type: 'custom', component: InputBody }}
            visible onClose={() => {}} />);
        expect(retired).not.toHaveBeenCalled();
        act(() => screen.findByType('InputBody').props.onChangeText('entered'));
        act(() => screen.findByType('InputBody').props.onChromeChange(false));
        expect(screen.findByType('InputBody').props.value).toBe('entered');
        expect(retired).not.toHaveBeenCalled();
        act(() => screen.findByType('InputBody').props.onChromeChange(true));
        expect(screen.findByType('InputBody').props.value).toBe('entered');
        expect(retired).not.toHaveBeenCalled();
        await screen.unmount();
        expect(retired).toHaveBeenCalledOnce();
    });
    it('exposes a named modal-isolated dialog surface', async () => {

        const screen = await renderScreen(
            React.createElement(BaseModal, {
                visible: true,
                accessibilityLabel: 'Move session',
                children: React.createElement('Child'),
            }),
        );

        const modalSurface = screen.findAll((node) => node.props?.role === 'dialog')?.[0];
        expect(modalSurface?.props.accessibilityLabel).toBe('Move session');
        expect(modalSurface?.props.accessibilityViewIsModal).toBe(true);
    });

    it.each([['android', 120], ['android', 1200], ['ios', 120], ['ios', 1200]] as const)(
        'bottom-aligns a %s %i px phone sheet inside its keyboard-resized scroll viewport', async (platform, height) => {
        nativePlatform.os = platform;
        const screen = await renderScreen(
            <BaseModal visible placement="bottom"><View style={{ height }} /></BaseModal>,
        );
        const keyboard = screen.findByType(KeyboardAvoidingView);
        expect(keyboard.props.enabled).toBe(true);
        const scroll = screen.findAll((node) => node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
        // flexGrow retains the viewport for short sheets; overflow remains owned by this ScrollView.
        expect(flattenStyleProp(scroll.props.contentContainerStyle)).toMatchObject({ flexGrow: 1, justifyContent: 'flex-end' });
        expect(scroll.props.centerContent).toBe(false);
        expect(flattenStyleProp(scroll.props.style).flex).toBe(1);
    });

    it('keeps the bottom sheet inside the rotated Android window after the keyboard closes', async () => {
        nativePlatform.os = 'android';
        const screen = await renderScreen(
            <BaseModal visible placement="bottom" scrollHost="body"><View /></BaseModal>,
        );
        try {
            const frame = screen.findByType(KeyboardAvoidingView);
            const scroll = screen.findAll((node) =>
                node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
            expect(flattenStyleProp(scroll.props.contentContainerStyle).justifyContent).toBe('flex-end');

            // Pixel heights from the Android repro. Replaying a retained explicit height
            // reproduces the oversized native frame; padding reserves the keyboard's
            // space inside the parent window rather than setting a frame height.
            const measurements = [
                { window: 2400, keyboard: 883, explicitHeight: 1517, sheet: 1200, closeBottom: 150 },
                { window: 1080, keyboard: 686, explicitHeight: 1714, sheet: 541, closeBottom: 150 },
                { window: 1080, keyboard: 0, explicitHeight: 2400, sheet: 541, closeBottom: 150 },
            ];
            const visibleClose = measurements.map((measurement) => {
                const availableHeight = measurement.window - measurement.keyboard;
                const frameBottom = frame.props.behavior === 'height' ? measurement.explicitHeight : availableHeight;
                const sheetTop = frameBottom - Math.min(measurement.sheet, frameBottom);
                return sheetTop + measurement.closeBottom <= availableHeight;
            });
            expect(visibleClose).toEqual([true, true, true]);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps centered cards centered instead of applying sheet placement to every modal', async () => {
        const screen = await renderScreen(<BaseModal visible><View style={{ height: 120 }} /></BaseModal>);
        const scroll = screen.findAll((node) => node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
        expect(flattenStyleProp(scroll.props.contentContainerStyle).justifyContent).toBe('center');
    });

    it('keeps the sheet header above the keyboard when its window-based cap exceeds the rotated viewport', async () => {
        nativePlatform.os = 'android';
        const { ModalCardFrame } = await import('./card/ModalCardFrame');
        const portrait = { width: 1080, height: 1381, cap: 2264 };
        const withKeyboard = { width: 2400, height: 258, cap: 938 };
        const withoutKeyboard = { width: 2128, height: 1006, cap: 938 };
        const pxPerDp = 2.625;
        const modal = (cap: number) => (
            <BaseModal visible placement="bottom" scrollHost="body">
                <ModalCardFrame
                    testID="profile-sheet"
                    presentation="sheet"
                    scrollHost="bounded"
                    bodyScroll="auto"
                    title="Details"
                    onClose={() => {}}
                    style={{ maxHeight: cap / pxPerDp }}
                >
                    <View />
                </ModalCardFrame>
            </BaseModal>
        );
        const screen = await renderScreen(modal(portrait.cap));
        try {
            for (const { width, height, cap } of [portrait, withKeyboard, withoutKeyboard]) {
                await screen.update(modal(cap));
                const viewport = screen.findAllByType(ScrollView).find(scroll => scroll.props.scrollEnabled === false)!;
                act(() => viewport.props.onLayout({ nativeEvent: {
                    layout: { x: 0, y: 0, width: width / pxPerDp, height: height / pxPerDp },
                } }));
                const sheet = screen.findByTestId('profile-sheet')!;
                expect.soft(flattenStyleProp(sheet.props.style).maxHeight).toBeCloseTo(Math.min(cap, height) / pxPerDp);
            }
            expect(screen.findHostByTestId('modal-card-body-scroll')!.props.scrollEnabled).toBe(true);
        } finally {
            await screen.unmount();
        }
    });

    it('bottom-aligns a bounded sheet while leaving its body as the sole scroll owner', async () => {
        const screen = await renderScreen(<BaseModal visible placement="bottom" scrollHost="body"><View /></BaseModal>);
        expect(screen.findAll((node) => node.props.keyboardShouldPersistTaps === 'handled')
            .every(node => node.props.scrollEnabled === false)).toBe(true);
        const scroll = screen.findAll((node) => node.props.keyboardShouldPersistTaps === 'handled' && 'contentContainerStyle' in node.props)[0];
        expect(flattenStyleProp(scroll.props.contentContainerStyle)).toMatchObject({ flexGrow: 1, justifyContent: 'flex-end' });
    });

    it('provides a modal-local overlay portal for popovers opened inside the native modal', async () => {
        const { useOverlayPortal } = await import('@/components/ui/popover');

        function Child() {
            const portal = useOverlayPortal();
            React.useEffect(() => {
                portal?.setPortalNode('inside-modal', React.createElement('PortalChild', { testID: 'inside-modal-popover' }));
                return () => portal?.removePortalNode('inside-modal');
            }, [portal]);
            return React.createElement('Child');
        }

        const screen = await renderScreen(
            React.createElement(BaseModal, {
                visible: true,
                children: React.createElement(Child),
            }),
        );

        expect(screen.findByTestId('inside-modal-popover')).toBeTruthy();
    });

    it('consumes Android hardware Back through the shared dismissal surface', async () => {
        const onClose = vi.fn();

        await renderScreen(
            React.createElement(BaseModal, {
                visible: true,
                onClose,
                children: React.createElement('Child'),
            }),
        );

        expect(nativeBackState.pressHardwareBack()).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('leaves the bounded modal body as the only enabled scroll owner', async () => {

        const screen = await renderScreen(
            React.createElement(BaseModal, {
                visible: true,
                scrollHost: 'body',
                children: React.createElement('Child'),
            }),
        );

        expect(screen.findAllByType('ScrollView').every(node => node.props.scrollEnabled === false)).toBe(true);
    });
});
