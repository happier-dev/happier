import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit/render/renderScreen';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { PET_COMPANION_POSITION_DEFAULT, petCompanionPositionState } from '@/sync/domains/pets/companionPosition/companionPosition';
import { storage } from '@/sync/domains/state/storageStore';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { ComposerKeyboardScaffold } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold.web';
import {
    SessionCockpitChromeRegistryProvider,
    useSessionCockpitBottomChromeHeightSetter,
    useSessionCockpitTranscriptBottomClearance,
    useSessionCockpitPageFloatingCover,
    useSessionCockpitPetRect,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
// Collect the production graphs before the interaction budget starts. Neither owner is mocked.
import { PetAppShellCompanionMount as WebPetMount } from './PetAppShellCompanionMount';
import { PetAppShellCompanionMount as NativePetMount } from './PetAppShellCompanionMount.native';

const host = vi.hoisted(() => ({ os: 'ios' as 'ios' | 'web', width: 390, height: 844 }));

// Physical platform, viewport and lifecycle facts are the external React Native boundary.
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Platform: {
            get OS() { return host.os; },
            select: <T,>(options: { ios?: T; web?: T; native?: T; default?: T }) =>
                host.os === 'web' ? options.web ?? options.default : options.ios ?? options.native ?? options.default,
        },
        useWindowDimensions: () => ({ width: host.width, height: host.height, scale: 1, fontScale: 1 }),
        Dimensions: { get: () => ({ width: host.width, height: host.height, scale: 1, fontScale: 1 }) },
        AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    });
});

vi.mock('react-native-safe-area-context', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-safe-area-context')>(),
    useSafeAreaInsets: () => ({ top: 59, right: 0, bottom: 34, left: 0 }),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('expo-haptics', () => ({
    ImpactFeedbackStyle: { Light: 'light' },
    impactAsync: async () => {},
}));

function PetRectProbe() {
    const selected = useSelectedPetPackage();
    const rect = useSessionCockpitPetRect();
    return <>
        <View testID="measured-pet-selection" accessibilityValue={{ text: JSON.stringify(selected) }} />
        <View testID="measured-pet-rect" accessibilityValue={{ text: JSON.stringify(rect) }} />
    </>;
}

function PageCoverProbe() {
    return <View testID="measured-page-cover" accessibilityValue={{ now: useSessionCockpitPageFloatingCover() }} />;
}

function TranscriptRoomProbe() {
    return <View testID="measured-transcript-room" accessibilityValue={{ now: useSessionCockpitTranscriptBottomClearance() }} />;
}

/**
 * The web pet over a page with a real composer: the browser's measurement of the composer band is the boundary.
 * `layOut` is what a layout pass reports (a draft growing, a hidden screen), at rest unless a keyboard lifts it.
 */
async function renderPetOverComposer(input: Readonly<{ width: number; height: number; band: FrameRect; keyboard?: number }>) {
    host.os = 'web';
    host.width = input.width;
    host.height = input.height;
    let band = input.band;
    const keyboard = input.keyboard ?? 0;
    const visualViewport = Object.assign(new EventTarget(), {
        width: input.width, height: input.height - keyboard, offsetTop: 0 });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: input.width, innerHeight: input.height, visualViewport,
        matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: () => {}, removeEventListener: () => {} }) }));
    if (keyboard > 0) {
        vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: { tagName: 'TEXTAREA' } }));
    }
    const scene = (composer: boolean) => <SessionCockpitChromeRegistryProvider>
        {composer ? <ComposerKeyboardScaffold mode="session" testID="page" composerTestID="composer" composer={<View />}><View /></ComposerKeyboardScaffold> : null}
        <WebPetMount /><PetRectProbe /><TranscriptRoomProbe />
    </SessionCockpitChromeRegistryProvider>;
    const screen = await renderScreen(scene(true), {
        createNodeMock: (element) => (element.props as { testID?: string }).testID === 'composer'
            ? { measureInWindow: (report: (x: number, y: number, width: number, height: number) => void) => report(band.x, band.y, band.width, band.height) }
            : null,
    });
    const layOut = async (next: FrameRect) => {
        band = next;
        // The composer stands inside its page, so a layout pass gives both a size.
        for (const box of ['page', 'composer']) {
            await act(async () => { screen.findByTestId(box)!.props.onLayout({ nativeEvent: { layout: { width: next.width, height: next.height } } }); });
        }
    };
    await layOut(band);
    const pet = () => readRect(screen)!;
    class TestPointerEvent extends Event {
        clientX: number; clientY: number; screenX: number; screenY: number;
        constructor(type: string, init: { clientX: number; clientY: number }) {
            super(type);
            this.clientX = this.screenX = init.clientX;
            this.clientY = this.screenY = init.clientY;
        }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const dragBy = async (deltaX: number, deltaY: number) => {
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('pet-app-shell-companion-hitbox'), 'onPointerDown', {
                button: 0, clientX: 300, clientY: 600, screenX: 300, screenY: 600,
                target: { closest: (selector: string) => selector.includes('data-pet-mascot') ? {} : null },
                preventDefault: () => {}, stopPropagation: () => {},
            });
            window.dispatchEvent(new TestPointerEvent('pointermove', { clientX: 300 + deltaX, clientY: 600 + deltaY }));
            window.dispatchEvent(new TestPointerEvent('pointerup', { clientX: 300 + deltaX, clientY: 600 + deltaY }));
        });
    };
    return { screen, layOut, pet, scene, dragBy,
        room: () => screen.findByTestId('measured-transcript-room')!.props.accessibilityValue.now as number };
}

function readRect(screen: Awaited<ReturnType<typeof renderScreen>>): FrameRect | null {
    return JSON.parse(screen.findByTestId('measured-pet-rect')!.props.accessibilityValue.text);
}

function expectEnabledBuiltIn(screen: Awaited<ReturnType<typeof renderScreen>>) {
    expect(JSON.parse(screen.findByTestId('measured-pet-selection')!.props.accessibilityValue.text)).toEqual({
        enabled: true, source: { kind: 'builtIn', petId: 'milo' }, fallback: null,
    });
}

const initialStorageState = storage.getState();

beforeEach(async () => {
    petCompanionPositionState.set('mobile-app-shell', PET_COMPANION_POSITION_DEFAULT);
    host.os = 'ios';
    host.width = 390;
    host.height = 844;
    await upsertAndActivateServer({ serverUrl: 'https://measured-pet-home', scope: 'tab' });
    resetServerFeaturesClientForTests();
    // A genuine Home response feeds the real feature owner; companion is client-represented.
    primeServerFeaturesSnapshot({ snapshot: {
        status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
    } });
    storage.setState({
        settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, 'pets.companion': true },
            petsEnabled: true, petsSelectedPetRef: { kind: 'builtIn', petId: 'milo' },
        },
        localSettings: { ...localSettingsDefaults },
        isDataReady: true,
        sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
        sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
        sessionMessages: {}, sessionPending: {}, accountPetsById: {}, localPetSourcesBySourceKey: {},
    });
});

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    petCompanionPositionState.remove('mobile-app-shell');
    storage.setState(initialStorageState, true);
    resetServerFeaturesClientForTests();
    vi.unstubAllGlobals();
});

describe('PetAppShellCompanionMount.native', () => {
    it('publishes its settled measured rectangle without feeding pointer samples to the shell', async () => {
        const screen = await renderScreen(<SessionCockpitChromeRegistryProvider>
            <NativePetMount /><PetRectProbe />
        </SessionCockpitChromeRegistryProvider>);
        try {
            expectEnabledBuiltIn(screen);
            const resting = readRect(screen)!;
            expect(resting.width).toBe(92);
            expect(resting.x).toBeCloseTo(236.68, 2);
            const preferences = storage.getState().localSettings;
            const writes = vi.spyOn(getPersistenceStorage(), 'set');
            const positionWrites = () => writes.mock.calls.filter(([key]) => key === 'ui-state:pet-companion-position-v1:mobile-app-shell');
            const gesture = screen.root.findByType('GestureDetector').props.gesture;
            await act(async () => {
                gesture.__handlers.onBegin({ absoluteX: 120, absoluteY: 200 });
                gesture.__handlers.onUpdate({ translationX: -999, translationY: 999 });
            });
            expect(readRect(screen)).toEqual(resting);
            expect(positionWrites()).toHaveLength(0);
            await act(async () => {
                gesture.__handlers.onEnd({ translationX: -999, translationY: 999, velocityX: 0, velocityY: 0 }, true);
            });
            expect(readRect(screen)!.x).toBeLessThan(resting.x);
            expect(readRect(screen)!.y).toBeGreaterThan(resting.y);
            expect(petCompanionPositionState.read('mobile-app-shell')?.normalizedX).toBe(0);
            expect(positionWrites()).toHaveLength(1);
            expect(storage.getState().localSettings).toBe(preferences);
            expect(writes.mock.calls.filter(([key]) => key === 'local-settings')).toHaveLength(0);
            await act(async () => {
                petCompanionPositionState.set('mobile-app-shell', {
                    schemaVersion: 1, surface: 'mobile-app-shell', normalizedX: 1, normalizedY: 0, lastViewport: null,
                });
            });
            const restoredStyle = StyleSheet.flatten(screen.findByTestId('pet-app-shell-companion-root')!.props.style);
            expect(readRect(screen)!.x).toBeCloseTo(restoredStyle.transform[0].translateX, 6);
            expect(readRect(screen)!.y).toBeCloseTo(restoredStyle.transform[1].translateY, 6);
            const restored = readRect(screen)!;
            const resumedGesture = screen.root.findByType('GestureDetector').props.gesture;
            await act(async () => {
                resumedGesture.__handlers.onBegin({ absoluteX: restored.x + 5, absoluteY: restored.y + 5 });
                resumedGesture.__handlers.onUpdate({ translationX: -20, translationY: 30 });
            });
            expect(readRect(screen)).toEqual(restored);
            await act(async () => {
                // RNGH2 sends active cancellation through onEnd(event, false), then onFinalize.
                const event = { translationX: -20, translationY: 30, velocityX: 0, velocityY: 0 };
                resumedGesture.__handlers.onEnd(event, false);
                resumedGesture.__handlers.onFinalize(event, false);
            });
            const cancelledStyle = StyleSheet.flatten(screen.findByTestId('pet-app-shell-companion-root')!.props.style);
            expect(readRect(screen)!.x).toBeLessThan(restored.x);
            expect(readRect(screen)!.y).toBeGreaterThan(restored.y);
            expect(readRect(screen)!.x).toBeCloseTo(cancelledStyle.transform[0].translateX, 6);
            expect(readRect(screen)!.y).toBeCloseTo(cancelledStyle.transform[1].translateY, 6);
            expect(petCompanionPositionState.read('mobile-app-shell')?.normalizedX).toBeLessThan(1);
            await act(async () => {
                storage.setState((state) => ({ settings: { ...state.settings,
                    featureToggles: { ...state.settings.featureToggles, 'pets.companion': false },
                } }));
            });
            expect(readRect(screen)).toBeNull();
            expect(JSON.parse(screen.findByTestId('measured-pet-selection')!.props.accessibilityValue.text)).toEqual({
                enabled: false, source: null,
                fallback: { reason: 'companion_feature_disabled', shouldPersist: false },
            });
        } finally { await screen.unmount(); }
    });
});

describe('PetAppShellCompanionMount', () => {
    it('keeps web drag movement bounded to the app shell viewport', async () => {
        host.os = 'web';
        host.width = 320;
        host.height = 260;
        class TestPointerEvent extends Event {
            clientX: number;
            clientY: number;
            screenX: number;
            screenY: number;
            constructor(type: string, init: { clientX: number; clientY: number }) {
                super(type);
                this.clientX = this.screenX = init.clientX;
                this.clientY = this.screenY = init.clientY;
            }
        }
        const fakeWindow = Object.assign(new EventTarget(), { innerWidth: 320, innerHeight: 260 });
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('PointerEvent', TestPointerEvent);
        const scene = (visible: boolean) => <SessionCockpitChromeRegistryProvider>
            {visible ? <WebPetMount /> : null}<PetRectProbe />
        </SessionCockpitChromeRegistryProvider>;
        const screen = await renderScreen(scene(true));
        try {
            expectEnabledBuiltIn(screen);
            const resting = readRect(screen)!;
            expect(resting).toEqual(expect.objectContaining({ x: 204, width: 92 }));
            expect(resting.y).toBeCloseTo(136.3333, 3);
            expect(resting.height).toBeCloseTo(99.6667, 3);
            await act(async () => {
                invokeTestInstanceHandler(screen.findByTestId('pet-app-shell-companion-hitbox'), 'onPointerDown', {
                    button: 0, clientX: 220, clientY: 180, screenX: 220, screenY: 180,
                    target: { closest: (selector: string) => selector.includes('data-pet-mascot') ? {} : null },
                    preventDefault: () => {}, stopPropagation: () => {},
                });
                fakeWindow.dispatchEvent(new TestPointerEvent('pointermove', { clientX: -200, clientY: -200 }));
            });
            const rootStyle = StyleSheet.flatten(screen.findByTestId('pet-app-shell-companion-root')!.props.style);
            expect(rootStyle.transform).toEqual([{ translateX: -180 }, { translateY: -112.33333333333333 }]);
            expect(screen.findByTestId('pet-companion-state')!.props['data-pet-state']).toBe('running-left');
            expect(readRect(screen)).toEqual(resting);
            await act(async () => {
                fakeWindow.dispatchEvent(new TestPointerEvent('pointerup', { clientX: -200, clientY: -200 }));
            });
            expect(readRect(screen)!.x).toBeCloseTo(24, 6);
            expect(readRect(screen)!.y).toBeCloseTo(24, 6);
            await screen.update(scene(false));
            expect(readRect(screen)).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('stands on the composer so Send stays free, follows a growing draft and goes back when the composer leaves', async () => {
        const band = { x: 0, y: 664, width: 390, height: 118 };
        const { screen, layOut, pet, room, scene } = await renderPetOverComposer({ width: 390, height: 844, band });
        try {
            expectEnabledBuiltIn(screen);
            expect(pet().y + pet().height).toBeCloseTo(band.y, 3);
            expect(pet().x).toBeCloseTo(390 - 24 - 92, 3);
            const drawn = StyleSheet.flatten(screen.findByTestId('pet-app-shell-companion-root')!.props.style).transform;
            expect(drawn[1].translateY).toBeCloseTo(band.y - (844 - 24), 3);
            // The transcript can bring its last row out from under the pet.
            expect(room()).toBe(Math.round(pet().height));

            await layOut({ x: 0, y: 420, width: 390, height: 362 });
            expect(pet().y + pet().height).toBeCloseTo(420, 3);

            await screen.update(scene(false));
            expect(pet().y + pet().height).toBeCloseTo(844 - 24, 3);
        } finally { await screen.unmount(); }
    });

    it("keeps one room on a phone: known before a Session's composer is measured, and unchanged by moving the pet", async () => {
        host.os = 'web';
        host.width = 390;
        host.height = 844;
        vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 390, innerHeight: 844 }));
        const screen = await renderScreen(<SessionCockpitChromeRegistryProvider>
            <WebPetMount /><PetRectProbe /><TranscriptRoomProbe />
        </SessionCockpitChromeRegistryProvider>);
        try {
            expectEnabledBuiltIn(screen);
            expect(screen.findByTestId('measured-transcript-room')!.props.accessibilityValue.now).toBe(Math.round(readRect(screen)!.height));
        } finally { await screen.unmount(); }
        const { screen: open, room, pet, dragBy } = await renderPetOverComposer({ width: 390, height: 844, band: { x: 0, y: 664, width: 390, height: 118 } });
        try {
            const kept = room();
            expect(kept).toBe(Math.round(pet().height));
            await dragBy(-100, -200);
            expect(room()).toBe(kept);
        } finally { await open.unmount(); }
    });

    it('keeps its corner beside a centred composer and lifts where the composer reaches it', async () => {
        const wide = await renderPetOverComposer({ width: 1440, height: 900, band: { x: 0, y: 700, width: 1440, height: 160 } });
        try {
            expect(wide.pet().y + wide.pet().height).toBeCloseTo(900 - 24, 3);
            expect(wide.room()).toBe(0);
        } finally { await wide.screen.unmount(); }
        const narrow = await renderPetOverComposer({ width: 900, height: 900, band: { x: 0, y: 700, width: 900, height: 160 } });
        try {
            expect(narrow.pet().y + narrow.pet().height).toBeCloseTo(700, 3);
        } finally { await narrow.screen.unmount(); }
    });

    it("stands above a phone's bottom bar and its New button, and the page keeps room up to the pet", async () => {
        host.os = 'web';
        host.width = 390;
        host.height = 844;
        vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 390, innerHeight: 844 }));
        function BottomBar(props: Readonly<{ height: number }>) {
            const setHeight = useSessionCockpitBottomChromeHeightSetter();
            React.useLayoutEffect(() => { setHeight(props.height); }, [props.height, setHeight]);
            return null;
        }
        const scene = (height: number) => <SessionCockpitChromeRegistryProvider>
            <BottomBar height={height} /><WebPetMount /><PetRectProbe /><PageCoverProbe />
        </SessionCockpitChromeRegistryProvider>;
        const screen = await renderScreen(scene(60));
        try {
            const pet = readRect(screen)!;
            expect(pet.y + pet.height).toBeCloseTo(844 - 60, 3);
            expect(screen.findByTestId('measured-page-cover')!.props.accessibilityValue.now).toBe(Math.round(844 - pet.y));
            await screen.update(scene(0));
            expect(readRect(screen)!.y + readRect(screen)!.height).toBeCloseTo(844 - 24, 3);
        } finally { await screen.unmount(); }
    });

    it('stays off a long draft that an open keyboard lifts', async () => {
        // Measured lifted onto the keyboard, 144..544: at rest the same draft reaches from 444 down.
        const { screen, pet } = await renderPetOverComposer({ width: 390, height: 844, keyboard: 300,
            band: { x: 0, y: 144, width: 390, height: 400 } });
        try {
            const clear = pet().y + pet().height <= 144.001 || pet().y >= 543.999;
            expect({ clear, pet: pet() }).toMatchObject({ clear: true });
        } finally { await screen.unmount(); }
    });

    it('puts a pet dropped on the composer beside it, and drags on from where it is seen', async () => {
        const band = { x: 0, y: 664, width: 390, height: 118 };
        const { screen, pet, dragBy } = await renderPetOverComposer({ width: 390, height: 844, band });
        try {
            const start = pet();
            await dragBy(-100, -200);
            expect(pet().x).toBeCloseTo(start.x - 100, 3);
            expect(pet().y).toBeCloseTo(start.y - 200, 3);
            await dragBy(0, 230);
            expect(pet().y + pet().height).toBeCloseTo(band.y, 3);
        } finally { await screen.unmount(); }
    });

    it('keeps a phone-width page clear of the resting pet, and reserves nothing on a wide layout', async () => {
        host.os = 'web';
        const cover = async (width: number, height: number) => {
            host.width = width;
            host.height = height;
            vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: width, innerHeight: height }));
            const screen = await renderScreen(<SessionCockpitChromeRegistryProvider>
                <WebPetMount /><PetRectProbe /><PageCoverProbe />
            </SessionCockpitChromeRegistryProvider>);
            try {
                expectEnabledBuiltIn(screen);
                return { cover: screen.findByTestId('measured-page-cover')!.props.accessibilityValue.now as number, rect: readRect(screen)! };
            } finally { await screen.unmount(); }
        };
        const phone = await cover(390, 844);
        // The page keeps room from its bottom edge up to the pet's top.
        expect(phone.cover).toBe(Math.round(844 - phone.rect.y));
        expect((await cover(1440, 900)).cover).toBe(0);
    });
});
