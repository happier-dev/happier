import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, waitForTestEvent, type RenderScreenResult } from '@/dev/testkit';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import { resolveVoiceAttemptControl } from '@/components/voice/attempt/resolveVoiceAttemptControl';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import type { VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { t } from '@/text';

const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));
const routerMock = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import('@/dev/testkit/mocks/router')['createExpoRouterMock']>,
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    routerMock.current = createExpoRouterMock({ pathname: () => '/' });
    return routerMock.current.module;
});

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' }, {
            useWindowDimensions: () => viewport,
            Dimensions: { get: () => ({ ...viewport, scale: 1, fontScale: 1 }) },
        });
    },
});

// The primary pointer is a platform fact: a mouse or trackpad hovers, a finger does not.
const pointer = vi.hoisted(() => ({ hoverCapable: undefined as boolean | undefined }));
vi.mock('@/utils/platform/webMobileHeuristics', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/webMobileHeuristics')>();
    return { ...actual, useHoverCapablePrimaryPointer: () => { const measured = actual.useHoverCapablePrimaryPointer(); return pointer.hoverCapable ?? measured; } };
});

// Safe-area measurements come from the device SDK; overlay and glance policy remain real.
vi.mock('react-native-safe-area-context', async () => {
    const { createContext } = await import('react');
    const insets = { top: 24, right: 0, bottom: 34, left: 0 };
    return {
        SafeAreaInsetsContext: createContext(insets),
        useSafeAreaInsets: () => insets,
        initialWindowMetrics: null,
    };
});

// Collect the real UI graph after installing platform mocks, before timing interactions.
const { VoiceGlanceOverlay } = await import('./VoiceGlancePopover');
const { VoiceBrowserWorkView } = await import('./VoiceBrowserWorkCard');
const { SheetDismissProvider } = await import('@/modal/components/card/sheetDragDismiss');

/**
 * D2 (qa-4-design-5): on a phone the Voice glance is the lab's sheet (grabber, the glance's own
 * Voice header, the 64 pt hero and the control row) instead of an anchored popover the composer
 * shows through; desktop keeps the anchored popover. Same glance, same attempt handlers.
 */

function liveAttempt(): VoiceAttemptControlProjection {
    const control = resolveVoiceAttemptControl({
        surfaceState: 'listening', tone: 'active', status: 'connected', sessionId: 'voice-1',
        canStop: true, muted: false, capturing: true, startAdmitted: true, hasRecovery: false,
    });
    return {
        ...control,
        statusWord: 'Listening',
        statusLabel: 'Listening',
        elapsedStartedAt: null,
        canHoldToTalk: false,
        beginHoldToTalk: () => null,
        openConversationSessionAddress: null,
        canOpenConversation: false,
        primaryActionLabel: 'End Voice',
        primaryActionHint: null,
        recoveryLabel: null,
        recoveryIcon: null,
        micStateLabel: 'Microphone active',
        captionLabel: '',
        onPrimaryAction: vi.fn(),
        onToggle: vi.fn(),
        onToggleMute: vi.fn(),
        onRecover: vi.fn(),
        openConversationSessionId: null,
        onOpenConversation: vi.fn(),
    };
}

function surface(voice: VoiceAttemptControlProjection): VoiceSurfaceViewModel {
    return {
        attemptControl: voice,
        activityFeedEnabled: true,
        canBargeIn: true,
        canCancelTurn: false,
        canOpenConversation: false,
        controlsDisabled: false,
        controlsLoading: false,
        delegatedWork: null,
        expanded: true,
        isMicCaptureActive: true,
        micStateLabel: 'Microphone active',
        mode: 'listening',
        muteLabel: 'Mute microphone',
        providerLabel: 'Local voice',
        startStopLabel: 'End Voice',
        status: 'connected',
        subtitle: null,
        targetLabel: null,
        toggleActivityLabel: 'Toggle voice activity',
        transcriptEntries: [],
        variant: 'sidebar',
        visibleTranscriptEntries: [],
        onBargeIn: vi.fn(),
        onCancelTurn: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenDelegatedSession: vi.fn(),
        onToggleExpanded: vi.fn(),
    };
}

let screen: RenderScreenResult | null = null;
afterEach(async () => {
    await screen?.unmount();
    screen = null;
    viewport.width = 390;
    viewport.height = 844;
    pointer.hoverCapable = undefined;
});

async function renderOverlay(
    model: VoiceSurfaceViewModel,
    onRequestClose: () => void,
    opener?: React.RefObject<View | null>,
) {
    const anchorRef = opener ?? React.createRef<View>();
    const rendered = await renderScreen(<>
        {opener ? null : <View ref={anchorRef} testID="anchor" />}
        <VoiceGlanceOverlay model={model} anchorRef={anchorRef} placement="top" onRequestClose={onRequestClose} />
    </>);
    // The real glance body is lazy (0db98425e66). Both layouts must reach its
    // painted host before asserting header or control presence and absence.
    await act(async () => { await import('./VoiceGlance'); });
    await waitForTestEvent(rendered.subscribe,
        () => expect(rendered.findHostByTestId('voice-glance-popover')).not.toBeNull());
    return rendered;
}

describe('Voice glance presentation', () => {
    it('presents the glance as a phone sheet with one header, its collapse and the shared controls', async () => {
        const voice = liveAttempt();
        const model = surface(voice);
        const onClose = vi.fn();
        screen = await renderOverlay(model, onClose);

        const dialog = screen.findAll((node) => node.props?.role === 'dialog')[0];
        expect(dialog?.props.accessibilityLabel).toBe(t('voicePresence.title'));
        // The glance's own header is the sheet's header: no second title band or close button.
        expect(screen.findByTestId('popover-sheet.close')).toBeNull();
        expect(screen.findAll((node) => typeof node.type === 'string' && node.props?.children === t('voicePresence.title'))).toHaveLength(1);

        await screen.pressByTestIdAsync('voice-glance-popover-transport-mute');
        expect(voice.onToggleMute).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('voice-glance-popover-transport-end');
        expect(voice.onToggle).toHaveBeenCalledTimes(1);

        await screen.pressByTestIdAsync('voice-glance-popover-collapse');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps the anchored popover on a wide layout', async () => {
        viewport.width = 1440;
        viewport.height = 900;
        screen = await renderOverlay(surface(liveAttempt()), vi.fn());

        expect(screen.findAll((node) => node.props?.role === 'dialog')).toHaveLength(0);
        expect(screen.findByTestId('voice-glance-popover-collapse')).toBeNull();
    });

    it('keeps End and the field in sight while what stands above them scrolls', async () => {
        viewport.width = 1440;
        viewport.height = 900;
        const voice = liveAttempt();
        screen = await renderOverlay(surface(voice), vi.fn());
        const scrolls = (testID: string) => {
            let node = screen!.findHostByTestId(testID);
            expect(node).not.toBeNull();
            for (node = node!.parent; node; node = node.parent) if (typeof node.props?.onScroll === 'function') return true;
            return false;
        };
        expect(scrolls('voice-glance-popover-settings')).toBe(true);
        expect(scrolls('voice-glance-popover-transport-end')).toBe(false);
        expect(scrolls('voice-glance-popover-composer')).toBe(false);
        await screen.pressByTestIdAsync('voice-glance-popover-transport-end');
        expect(voice.onToggle).toHaveBeenCalledTimes(1);
    });

    it('answers a form on one line in the phone sheet', async () => {
        const nothing = async () => {};
        screen = await renderScreen(<SheetDismissProvider onDismiss={() => {}} isBottomSheet>
            <VoiceBrowserWorkView canApproveBySpeech={false} onStop={() => {}}
                work={{ pause: () => true, resume: async () => true, takeOver: nothing, handBack: nothing, decide: async () => ({ ok: true, result: null }) }}
                state={{ steps: [], phase: 'review', hold: null, messages: [], review: {
                    id: 'review', changed: false, spoken: false, form: {
                        destination: 'https://mail.example.test/', control: 'Send', fields: [{ label: 'To', value: 'nora@example.test' }],
                    },
                } }} />
        </SheetDismissProvider>);
        const answers = screen.findHostByTestId('voice-browser-work-review')!;
        expect(StyleSheet.flatten(answers.props.style).flexDirection).toBe('row');
        for (const answer of ['cancel', 'edit', 'send']) {
            expect(answers.findAll(node => node.props?.testID === `voice-browser-work-${answer}`).length).toBeGreaterThan(0);
        }
    });

    it.each([
        { layout: 'phone sheet', width: 390, height: 844 },
        { layout: 'anchored popover', width: 1440, height: 900 },
    ])('leads from the live $layout to Voice settings and leaves the conversation running', async ({ width, height }) => {
        viewport.width = width;
        viewport.height = height;
        const voice = liveAttempt();
        const onClose = vi.fn();
        screen = await renderOverlay(surface(voice), onClose);
        const push = routerMock.current!.spies.push!;
        push.mockClear();

        const gear = screen.findHostByTestId('voice-glance-popover-settings');
        expect(gear?.props.accessibilityLabel).toBe(t('voicePresence.settings'));
        await screen.pressByTestIdAsync('voice-glance-popover-settings');

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(push.mock.calls).toEqual([[SETTINGS_ROUTES.voice]]);
        // Opening settings is navigation: it never ends, mutes or restarts the attempt it came from.
        expect(voice.onToggle).not.toHaveBeenCalled();
        expect(voice.onToggleMute).not.toHaveBeenCalled();
        expect(voice.onPrimaryAction).not.toHaveBeenCalled();
    });

    it('keeps the settings gear in sight beside a mouse, not only while the pointer is over the glance', async () => {
        viewport.width = 1440;
        viewport.height = 900;
        pointer.hoverCapable = true;
        screen = await renderOverlay(surface(liveAttempt()), vi.fn());

        let node = screen.findHostByTestId('voice-glance-popover-settings');
        expect(node).not.toBeNull();
        const glance = screen.findHostByTestId('voice-glance-popover.hover');
        expect(glance).not.toBeNull();
        for (; node && node !== glance; node = node.parent) {
            const style = StyleSheet.flatten(node.props.style);
            expect(style?.opacity).not.toBe(0);
            // Out of the header's flow it would stand over a long Session title and its clock.
            expect(style?.position).not.toBe('absolute');
        }
    });

    it('splits the space between the sheet\'s gear and its collapse, so neither takes the other\'s taps', async () => {
        screen = await renderOverlay(surface(liveAttempt()), vi.fn());
        const reach = (testID: string) => {
            const host = screen!.findHostByTestId(testID)!;
            act(() => { host.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 28, height: 28 } } }); });
            return screen!.findHostByTestId(testID)!.props.hitSlop as Readonly<{ left: number; right: number }>;
        };
        let row = screen.findHostByTestId('voice-glance-popover-settings')!.parent;
        const collapse = screen.findHostByTestId('voice-glance-popover-collapse')!;
        while (row && row.findAll((node) => node === collapse).length === 0) row = row.parent;
        const gap = Number(StyleSheet.flatten(row?.props.style)?.gap ?? 0);

        const between = reach('voice-glance-popover-settings').right + reach('voice-glance-popover-collapse').left;
        expect(between).toBeGreaterThan(0);
        expect(between).toBeLessThanOrEqual(gap);
    });

    it('gives focus back to the control that opened the glance before the gear leaves', async () => {
        viewport.width = 1440;
        viewport.height = 900;
        const focus = vi.fn();
        const opener = { current: {
            focus,
            measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(1200, 8, 120, 28),
        } as unknown as View };
        screen = await renderOverlay(surface(liveAttempt()), vi.fn(), opener);
        focus.mockClear();

        await screen.pressByTestIdAsync('voice-glance-popover-settings');
        expect(focus).toHaveBeenCalledTimes(1);
    });
});
