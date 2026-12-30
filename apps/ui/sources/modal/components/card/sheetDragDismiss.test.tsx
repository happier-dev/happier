import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { Animated, Dimensions, PanResponder, StyleSheet, TextInput, type GestureResponderEvent, type LayoutChangeEvent, type PanResponderGestureState } from 'react-native';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { CustomModal } from '../CustomModal';
import { ModalCardFrame } from './ModalCardFrame';
import { resolveSheetDragRelease, SheetDismissProvider, useSheetDrag } from './sheetDragDismiss';

import { installModalComponentCommonModuleMocks } from '../modalComponentTestHelpers';

installModalComponentCommonModuleMocks({
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }),
});

afterEach(() => standardCleanup());

/**
 * A bottom sheet dismisses by dragging it down (lab `widget-add` A2p): far enough, or flung, it
 * closes; otherwise it settles back. The grabber shows only where the sheet can be dismissed.
 */
describe('sheet drag to dismiss', () => {
    it('leaves a tap to the close button and preserves drag, cancel, and dismiss at the responder boundary', async () => {
        // PanResponder is the native input boundary; capture its handlers, keeping sheet logic real.
        const create = vi.spyOn(PanResponder, 'create');
        const dismiss = vi.fn();
        const hook = await renderHook(() => useSheetDrag(dismiss));
        const handlers = create.mock.calls.at(-1)![0];
        const gesture: PanResponderGestureState = {
            stateID: 1, moveX: 0, moveY: 0, x0: 0, y0: 0,
            dx: 0, dy: 0, vx: 0, vy: 0, numberActiveTouches: 1, _accountsForMovesUpTo: 0,
        };
        // Only geometry/gesture state is consumed; the OS supplies the remaining synthetic-event fields.
        const event = {} as GestureResponderEvent;
        hook.getCurrent().onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } } as LayoutChangeEvent);
        try {
            expect(handlers.onStartShouldSetPanResponder?.(event, gesture)).toBe(false);
            expect(handlers.onMoveShouldSetPanResponder?.(event, { ...gesture, dx: 30, dy: 10 })).toBe(false);
            expect(handlers.onMoveShouldSetPanResponder?.(event, { ...gesture, dy: 60 })).toBe(true);
            await act(async () => {
                handlers.onPanResponderMove?.(event, { ...gesture, dy: 60 });
                handlers.onPanResponderRelease?.(event, { ...gesture, dy: 60 });
            });
            expect(dismiss).not.toHaveBeenCalled();
            await act(async () => {
                handlers.onPanResponderMove?.(event, { ...gesture, dy: 240 });
                handlers.onPanResponderTerminate?.(event, gesture);
            });
            expect(dismiss).not.toHaveBeenCalled();
            await act(async () => {
                handlers.onPanResponderMove?.(event, { ...gesture, dy: 240 });
                handlers.onPanResponderRelease?.(event, { ...gesture, dy: 240 });
            });
            expect(dismiss).toHaveBeenCalledOnce();
        } finally {
            await hook.unmount();
            create.mockRestore();
        }
    });

    it.each([false, true])('restores a guarded phone sheet after a refused swipe (reduced motion: %s)', async (reducedMotion) => {
        setReducedMotionPreferenceOverride(reducedMotion);
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const create = vi.spyOn(PanResponder, 'create');
        // Complete the platform animation in the renderer, which has no native animation driver.
        const timing = vi.spyOn(Animated, 'timing').mockImplementation((value, options) => ({
            start: callback => {
                if (typeof options.toValue === 'number' && value instanceof Animated.Value) value.setValue(options.toValue);
                callback?.({ finished: true });
            },
            stop: () => {},
            reset: () => {},
        }));
        const close = vi.fn();
        const guard = vi.fn<() => Promise<boolean>>()
            .mockResolvedValueOnce(false)
            .mockRejectedValueOnce(new Error('Dismissal unavailable'))
            .mockResolvedValueOnce(true);
        function Draft() {
            const [value, setValue] = React.useState('');
            return <TextInput testID="credential-draft" value={value} onChangeText={setValue} />;
        }

        try {
            const screen = await renderScreen(<CustomModal
                config={{ id: 'phone-sheet', type: 'custom', component: Draft, onDismissRequest: guard,
                    chrome: { kind: 'card', title: 'Credential', phonePresentation: 'sheet', testID: 'credential-sheet' } }}
                visible onClose={close}
            />);
            await act(async () => screen.changeTextByTestId('credential-draft', 'Unsaved value'));
            expect(screen.findByTestId('credential-sheet.grabber')).not.toBeNull();
            const frame = screen.findHostByTestId('credential-sheet')!;
            const offset = (StyleSheet.flatten(frame.props.style)?.transform as
                Array<{ translateY?: { __getValue(): number } }> | undefined)?.at(-1)?.translateY;
            expect(offset).toBeInstanceOf(Animated.Value);
            const readOffset = () => offset!.__getValue();
            const event = {} as GestureResponderEvent;
            const gesture: PanResponderGestureState = {
                stateID: 1, moveX: 0, moveY: 0, x0: 0, y0: 0,
                dx: 0, dy: 240, vx: 0, vy: 1, numberActiveTouches: 1, _accountsForMovesUpTo: 0,
            };
            const responder = create.mock.calls.map(([config]) => config)
                .find(config => config.onMoveShouldSetPanResponder?.(event, gesture));
            expect(responder).toBeDefined();
            const swipe = () => act(async () => {
                responder!.onPanResponderMove?.(event, gesture);
                expect(readOffset()).toBe(240);
                responder!.onPanResponderRelease?.(event, gesture);
            });

            for (let refusal = 0; refusal < 2; refusal++) {
                await swipe();
                expect(readOffset()).toBe(0);
                expect(screen.findByTestId('credential-draft')?.props.value).toBe('Unsaved value');
                expect(close).not.toHaveBeenCalled();
            }
            await swipe();
            expect(close).toHaveBeenCalledOnce();
        } finally {
            timing.mockRestore();
            create.mockRestore();
            dimensions.mockRestore();
            setReducedMotionPreferenceOverride(null);
        }
    });

    it('dismisses past a third of the sheet or on a downward fling, and settles back otherwise', async () => {
        const sheet = 600;
        expect(resolveSheetDragRelease({ translationY: 60, velocityY: 0.1, sheetHeightPx: sheet })).toBe('settle');
        expect(resolveSheetDragRelease({ translationY: 199, velocityY: 0, sheetHeightPx: sheet })).toBe('settle');
        expect(resolveSheetDragRelease({ translationY: 201, velocityY: 0, sheetHeightPx: sheet })).toBe('dismiss');
        // A quick downward flick closes a short drag; an upward one never does.
        expect(resolveSheetDragRelease({ translationY: 40, velocityY: 0.9, sheetHeightPx: sheet })).toBe('dismiss');
        expect(resolveSheetDragRelease({ translationY: 220, velocityY: -0.9, sheetHeightPx: sheet })).toBe('settle');
        // Dragging up does not lift the sheet past its rest.
        expect(resolveSheetDragRelease({ translationY: -80, velocityY: 0, sheetHeightPx: sheet })).toBe('settle');
    });

    it('takes a phone flow sheet down from its scrolling head while the body is at its top, and scrolls once it is not', async () => {
        // PanResponder is the native input boundary; capture its handlers, keeping the frame and sheet logic real.
        const create = vi.spyOn(PanResponder, 'create');
        const dismiss = vi.fn();
        try {
            const screen = await renderScreen(
                <SheetDismissProvider isBottomSheet onDismiss={dismiss}>
                    <ModalCardFrame title="Connect Research assistant?" subtitle="Approve only if you just started this."
                        header="question" presentation="sheet" bodyScroll="auto" onClose={vi.fn()} testID="flow">
                        {React.createElement('Child')}
                    </ModalCardFrame>
                </SheetDismissProvider>,
            );
            expect(screen.findByTestId('flow.head-drag')).not.toBeNull();
            const gesture: PanResponderGestureState = {
                stateID: 1, moveX: 0, moveY: 0, x0: 0, y0: 0,
                dx: 0, dy: 0, vx: 0, vy: 0, numberActiveTouches: 1, _accountsForMovesUpTo: 0,
            };
            const event = {} as GestureResponderEvent;
            // The head's drag is the one that leaves an upward drag to the scroll.
            const head = create.mock.calls.map(call => call[0]).find(config =>
                config.onMoveShouldSetPanResponder?.(event, { ...gesture, dy: -60 }) === false
                && config.onMoveShouldSetPanResponder?.(event, { ...gesture, dy: 60 }) === true);
            expect(head).toBeDefined();
            const place = () => {
                const scroll = screen.findByTestId('modal-card-body-scroll')!;
                return [StyleSheet.flatten(scroll.props.style)?.marginTop ?? 0, StyleSheet.flatten(scroll.props.contentContainerStyle)?.marginTop ?? 0];
            };
            // At rest the head's words stand beside the pinned controls.
            expect(place()[0]).toBe(0);

            await act(async () => {
                screen.findByTestId('modal-card-body-scroll')!.props.onScroll({ nativeEvent: {
                    contentOffset: { x: 0, y: 200 }, layoutMeasurement: { width: 390, height: 400 }, contentSize: { width: 390, height: 1200 },
                } });
            });
            // Scrolled: a downward drag on the head scrolls back up instead.
            expect(head!.onMoveShouldSetPanResponder?.(event, { ...gesture, dy: 60 })).toBe(false);
            // The body's viewport now starts below the controls, and its content has not moved on the screen.
            const [viewportTop, contentTop] = place();
            expect(viewportTop).toBeGreaterThanOrEqual(24);
            expect(viewportTop! + contentTop!).toBe(0);

            await act(async () => {
                screen.findByTestId('modal-card-body-scroll')!.props.onScroll({ nativeEvent: {
                    contentOffset: { x: 0, y: 0 }, layoutMeasurement: { width: 390, height: 400 }, contentSize: { width: 390, height: 1200 },
                } });
            });
            expect(head!.onMoveShouldSetPanResponder?.(event, { ...gesture, dy: 60 })).toBe(true);
            await act(async () => {
                head!.onPanResponderMove?.(event, { ...gesture, dy: 240 });
                head!.onPanResponderRelease?.(event, { ...gesture, dy: 240, vy: 1 });
            });
            expect(dismiss).toHaveBeenCalledOnce();
        } finally {
            create.mockRestore();
        }
    });

    it('draws the grabber on a dismissible sheet only', async () => {
        const dismiss = vi.fn();
        const dismissible = await renderScreen(
            <SheetDismissProvider isBottomSheet onDismiss={dismiss}>
                <ModalCardFrame title="Add to Home" header="none" presentation="sheet" testID="sheet">{React.createElement('Child')}</ModalCardFrame>
            </SheetDismissProvider>,
        );
        const grabber = dismissible.findByTestId('sheet.grabber');
        expect(grabber).not.toBeNull();
        expect(grabber!.props.accessibilityRole).toBeUndefined();
        expect(grabber!.props.accessible).toBe(false);
        standardCleanup();

        const fixed = await renderScreen(
            <ModalCardFrame title="Add to Home" header="none" presentation="sheet" testID="sheet">{React.createElement('Child')}</ModalCardFrame>,
        );
        expect(fixed.findByTestId('sheet.grabber')).toBeNull();
        standardCleanup();

        const card = await renderScreen(
            <SheetDismissProvider isBottomSheet={false} onDismiss={dismiss}>
                <ModalCardFrame title="Add to Home" presentation="card" testID="card">{React.createElement('Child')}</ModalCardFrame>
            </SheetDismissProvider>,
        );
        expect(card.findByTestId('card.grabber')).toBeNull();
    });
});
