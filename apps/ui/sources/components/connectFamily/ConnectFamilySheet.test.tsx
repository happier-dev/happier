import * as React from 'react';
import { Animated, PanResponder, StyleSheet, View, type GestureResponderEvent, type PanResponderGestureState } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { usePageBarFoldsChrome } from '@/components/navigation/mobile/chrome/pageBarChromeFold';

// The window is the platform boundary: each case sets the size the sheet is judged at.
const windowSize = vi.hoisted(() => ({ width: 390, height: 667 }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (options: Record<string, unknown>) => options?.web ?? options?.default },
        useWindowDimensions: () => ({ ...windowSize, scale: 1, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const { ConnectFamilySheet } = await import('./ConnectFamilySheet');

afterEach(standardCleanup);

const CHOICES = Array.from({ length: 12 }, (_, index) => `choice-${index}`);

it('gives a phone question the bottom edge until it leaves', async () => {
    Object.assign(windowSize, { width: 390, height: 844 });
    function Dock() {
        return usePageBarFoldsChrome() ? null : <View testID="nav-dock" />;
    }
    const app = await renderScreen(<Dock />);
    expect(app.findByTestId('nav-dock')).not.toBeNull();
    const question = await renderScreen(
        <ConnectFamilySheet end="link" phase="ready" title="Connect an assistant?"
            footer={<View testID="answer" />} />,
    );
    try {
        expect(question.findByTestId('answer')).not.toBeNull();
        expect(app.findByTestId('nav-dock')).toBeNull();
    } finally {
        await question.unmount();
    }
    expect(app.findByTestId('nav-dock')).not.toBeNull();
});

// A body the frame only clips cuts its last choices off a short screen with no way to reach them.
it.each([
    { name: 'a short phone', width: 390, height: 667 },
    { name: 'a wide window', width: 1440, height: 900 },
])('scrolls long names and many choices above a pinned answer on $name', async ({ width, height }) => {
    Object.assign(windowSize, { width, height });
    const app = 'Research assistant for the Kovač Studio client projects';
    const screen = await renderScreen(
        <ConnectFamilySheet
            testID="question"
            end="link"
            phase="ready"
            captions={[
                { name: 'Mira Kovač', says: 'Choose what it can do' },
                { name: 'Kovač Studio — Client Projects', says: 'Checks every request against your settings' },
                { name: app, says: 'Asks to use your Home' },
            ]}
            title={`Connect ${app}?`}
            footer={<View testID="answer" />}
        >
            {CHOICES.map((id) => <View key={id} testID={id} />)}
        </ConnectFamilySheet>,
    );
    const scroller = screen.findByTestId('modal-card-body-scroll');
    expect(scroller).not.toBeNull();
    expect(scroller?.props.scrollEnabled).toBe(true);
    const holds = (testID: string) => scroller!.findAll((node) => node.props.testID === testID).length > 0;
    expect(CHOICES.filter((id) => !holds(id))).toEqual([]);
    expect(screen.findByTestId('answer')).not.toBeNull();
    expect(holds('answer')).toBe(false);
    // The app chooses its own name, so its question scrolls with the choices rather than pushing them out of sight.
    expect(screen.findByTestId('question-title')).not.toBeNull();
    expect(holds('question-title')).toBe(true);
});

// A phone's question carries the App's sheet handle (labs first-open connect, mcp-connect), and dragging it down answers as
// its Close does. While the answer runs, or when the Close goes on to a next step in the same sheet, the sheet settles
// back; a question with no Close has no handle.
it.each([
    { name: 'closes a waiting question', phase: 'ready', width: 390, closable: true, handle: true, closes: 1, rest: 240 },
    { name: 'leaves a running answer alone', phase: 'running', width: 390, closable: true, handle: true, closes: 0, rest: 0 },
    { name: 'comes back up with the next step', phase: 'ready', width: 390, closable: true, stays: true, handle: true, closes: 1, rest: 0 },
    { name: 'is not offered without a Close', phase: 'ready', width: 390, closable: false, handle: false, closes: 0, rest: 0 },
    { name: 'is not offered on a wide window', phase: 'ready', width: 1440, closable: true, handle: false, closes: 0, rest: 0 },
])('dragging the sheet down $name', async ({ phase, width, closable, stays, handle, closes, rest }) => {
    setReducedMotionPreferenceOverride(true);
    Object.assign(windowSize, { width, height: 844 });
    // PanResponder is the native input boundary; capture its handlers, keeping the sheet's own logic real.
    const create = vi.spyOn(PanResponder, 'create');
    const onClose = vi.fn(() => (stays ? false as const : undefined));
    try {
        const screen = await renderScreen(<ConnectFamilySheet testID="question" end="link" phase={phase as 'ready' | 'running'} title="Open the Session?"
            footer={<View testID="answer" />} onClose={closable ? onClose : undefined} />);
        expect(screen.findByTestId('question.grabber') !== null).toBe(handle);
        const event = {} as GestureResponderEvent;
        const gesture: PanResponderGestureState = {
            stateID: 1, moveX: 0, moveY: 0, x0: 0, y0: 0,
            dx: 0, dy: 240, vx: 0, vy: 1, numberActiveTouches: 1, _accountsForMovesUpTo: 0,
        };
        const responder = create.mock.calls.map(([config]) => config)
            .find((config) => config.onMoveShouldSetPanResponder?.(event, gesture));
        await act(async () => {
            responder?.onPanResponderMove?.(event, gesture);
            responder?.onPanResponderRelease?.(event, gesture);
        });
        expect(onClose).toHaveBeenCalledTimes(closes);
        const offset = (StyleSheet.flatten(screen.findHostByTestId('question')!.props.style)?.transform as
            Array<{ translateY?: { __getValue(): number } }> | undefined)?.at(-1)?.translateY;
        // Without a handle nothing moves the frame, so it carries no offset at all.
        if (handle) expect(offset).toBeInstanceOf(Animated.Value);
        expect(offset?.__getValue() ?? 0).toBe(rest);
    } finally {
        setReducedMotionPreferenceOverride(null);
        create.mockRestore();
    }
});

// Every state of the family's sheet ends in the same planet (labs); a low window keeps its height for the question.
it.each([
    { name: 'a phone', width: 390, height: 844, planet: true },
    { name: 'a wide window', width: 1440, height: 900, planet: true },
    { name: 'a phone on its side', width: 844, height: 390, planet: false },
])('ends in the planet with and without an answer on $name: $planet', async ({ width, height, planet }) => {
    Object.assign(windowSize, { width, height });
    for (const footer of [<View key="answer" testID="answer" />, undefined]) {
        const screen = await renderScreen(<ConnectFamilySheet testID="question" end="link" phase="ready" title="Connect?" footer={footer} />);
        expect(screen.findByTestId('connect-family-planet') !== null).toBe(planet);
        expect(screen.findByTestId('answer') !== null).toBe(footer !== undefined);
        await screen.unmount();
    }
});
