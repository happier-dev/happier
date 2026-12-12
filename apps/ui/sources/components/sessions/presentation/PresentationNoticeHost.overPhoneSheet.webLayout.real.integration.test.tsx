// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    const dimensions = () => ({ width: 390, height: 844, scale: 1, fontScale: 1 });
    return { ...native, Dimensions: { get: dimensions,
        addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) }, useWindowDimensions: dimensions };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Skia is a native drawing boundary; its web hosts keep the stage's canvases real DOM elements.
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-keyboard-controller', async () => ({
    KeyboardAvoidingView: (await import('react-native-web')).View,
}));
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-safe-area-context')),
    useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
installWebLayoutBridge();

const { ModalProvider } = await import('@/modal/ModalProvider');
const { Modal } = await import('@/modal/ModalManager');
const { PersonalizeFlowSheet } = await import('@/components/onboarding/personalize/PersonalizeFlowView');
const { PresentationNoticeHost } = await import('./PresentationNoticeHost');
const { publishPresentationNotice, retirePresentationNotice } = await import('./presentationNotices');

afterEach(() => retirePresentationNotice());

function Body() {
    return <View style={{ height: 240 }} />;
}

const options = { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) };

async function showNotice() {
    await act(async () => {
        publishPresentationNotice({ key: 'rail', message: 'Machines is on your rail now', severity: 'info', sticky: true });
    });
}

/**
 * The notice docks at the bottom of the window while a dialog is in front. A phone's bottom sheet owns that edge and its
 * footer carries the primary, so the dock must stand above the footer, not over it.
 */
it('keeps a phone sheet footer clear of the notice and pressable', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => {
            Modal.show({ component: Body, closeOnBackdrop: true, chrome: {
                kind: 'card', title: 'Personalize', testID: 'sheet', phonePresentation: 'sheet',
                scrollHost: 'bounded',
                footer: <View style={{ flexDirection: 'row', gap: 12 }}>
                    <View testID="skip" accessibilityRole="button" tabIndex={0} style={{ flex: 1, height: 44 }} />
                    <View testID="next" accessibilityRole="button" tabIndex={0} style={{ flex: 1, height: 44 }} />
                </View>,
            } });
        });
        await showNotice();
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const footer = layout.rect('modal-card-footer');
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(notice.bottom, 'the notice ends above the footer').toBeLessThanOrEqual(footer.top);
        expect(notice.top, 'and stays inside the window').toBeGreaterThanOrEqual(0);
        expect(layout.rect('skip').receivesPointer).toBe(true);
        expect(layout.rect('next').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** Personalize Happier draws its own Skip and Next rail in the sheet's content, not in the card's footer slot. */
it('keeps the Personalize sheet rail clear of the notice and pressable', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function PersonalizeSheet(props: Readonly<{ onClose: () => void }>) {
        return <View style={{ flex: 1, minHeight: 0 }}><PersonalizeFlowSheet onClose={props.onClose} /></View>;
    }
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => {
            Modal.show({ component: PersonalizeSheet, closeOnBackdrop: true, chrome: {
                kind: 'card', header: 'none', title: 'Personalize Happier', phonePresentation: 'sheet',
                scrollHost: 'body', testID: 'personalize-sheet.modal',
            } });
        });
        await showNotice();
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const rail = layout.rect('personalize-sheet-config-actions');
        expect(rail.height, 'the Skip and Next rail is on screen').toBeGreaterThan(0);
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(notice.bottom, 'the notice ends above the rail').toBeLessThanOrEqual(rail.top);
        expect(layout.rect('personalize-sheet-config-skip').receivesPointer).toBe(true);
        expect(layout.rect('personalize-sheet-config-primary').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
