import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

const platformState = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios',
    deviceType: 'tablet' as 'phone' | 'tablet',
}));

vi.mock('react-native', async () => {
    const actual = await vi.importActual<typeof import('react-native')>('react-native');
    return {
        ...actual,
        Platform: new Proxy(actual.Platform, {
            get(target, prop, receiver) {
                if (prop === 'OS') return platformState.os;
                return Reflect.get(target, prop, receiver);
            },
        }),
        useWindowDimensions: () => ({ width: 1280, height: 800, scale: 1, fontScale: 1 }),
    };
});

vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => platformState.deviceType,
}));

vi.mock('react-native-reanimated', async () => {
    const ReactMod = await import('react');
    return {
        __esModule: true,
        default: {
            View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                ReactMod.createElement('AnimatedView', props, props.children),
        },
        useSharedValue: <T,>(initial: T) => {
            const ref = ReactMod.useRef({ value: initial });
            return ref.current;
        },
        useAnimatedStyle: (factory: () => unknown) => factory(),
    };
});

vi.mock('@/components/appShell/workspace/currentRouteLocation', () => ({
    normalizeCurrentRouteHref: (href: string) => href,
    useCurrentRouteHref: () => '/session/s1',
}));

vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', () => ({
    useReportSessionCockpitComposerChromeHeight: () => () => {},
}));

vi.mock('@/modal/ModalDialogHost', () => ({
    ModalDialogHost: (props: Readonly<{ modal: { id: string } }>) => React.createElement('MockModalDialog', { testID: `modal-${props.modal.id}` }),
}));

import { ModalProvider } from '@/modal/ModalProvider';
import { Modal } from '@/modal/ModalManager';
import { ComposerKeyboardScaffold } from './ComposerKeyboardScaffold.web';
import { useComposerKeyboardLayout } from './ComposerKeyboardContext';
import { useSessionSwitcherInputEnabled } from '@/components/navigation/mobile/chrome/lateralSwipe/useSessionSwitcherInputEnabled';

describe('W71 Item 8 (fork-rewind-4): Modal open/update/close must not re-render ComposerKeyboardScaffold or desktop SessionSwitcher', () => {
    beforeEach(() => {
        platformState.os = 'web';
        platformState.deviceType = 'tablet';
    });

    afterEach(async () => {
        await act(async () => {
            Modal.hideAll();
        });
    });

    it('opening, updating, stacking, and closing modals causes 0 ComposerKeyboardScaffold/composer/desktop-switcher re-renders while updating isKeyboardLiftSuppressed', async () => {
        let composerRenders = 0;
        let switcherRenders = 0;
        let latestSuppressedSharedValue: { value: boolean } | null = null;

        const CountedComposer = React.memo(function CountedComposer() {
            composerRenders += 1;
            const layout = useComposerKeyboardLayout();
            latestSuppressedSharedValue = layout?.isKeyboardLiftSuppressed ?? null;
            return React.createElement('View', { testID: 'counted-composer' });
        });

        const CountedSwitcherProbe = React.memo(function CountedSwitcherProbe() {
            switcherRenders += 1;
            const enabled = useSessionSwitcherInputEnabled();
            return React.createElement('View', { testID: 'counted-switcher', accessibilityLabel: String(enabled) });
        });

        const StableContent = React.memo(function StableContent() {
            return React.createElement('View', { testID: 'stable-content' });
        });

        const StableTree = React.memo(function StableTree() {
            return (
                <>
                    <CountedSwitcherProbe />
                    <ComposerKeyboardScaffold
                        mode="session"
                        composer={<CountedComposer />}
                    >
                        <StableContent />
                    </ComposerKeyboardScaffold>
                </>
            );
        });

        await renderScreen(
            <ModalProvider>
                <StableTree />
            </ModalProvider>,
        );

        expect(latestSuppressedSharedValue).not.toBeNull();
        expect(latestSuppressedSharedValue!.value).toBe(false);
        const baselineComposerRenders = composerRenders;
        const baselineSwitcherRenders = switcherRenders;

        const DummyModal = () => React.createElement('View');
        let firstId = '';
        let secondId = '';

        await act(async () => {
            firstId = Modal.show({ component: DummyModal, props: { step: 1 } });
        });
        expect(latestSuppressedSharedValue!.value).toBe(true);

        await act(async () => {
            Modal.update(firstId, { step: 2 });
        });
        expect(latestSuppressedSharedValue!.value).toBe(true);

        await act(async () => {
            secondId = Modal.show({ component: DummyModal, props: { stacked: true } });
        });
        expect(latestSuppressedSharedValue!.value).toBe(true);

        await act(async () => {
            Modal.hide(secondId);
        });
        expect(latestSuppressedSharedValue!.value).toBe(true);

        await act(async () => {
            Modal.hide(firstId);
        });
        expect(latestSuppressedSharedValue!.value).toBe(false);

        const extraComposerRenders = composerRenders - baselineComposerRenders;
        const extraSwitcherRenders = switcherRenders - baselineSwitcherRenders;
        console.info('W71_MODAL_RENDER_COST', JSON.stringify({ extraComposerRenders, extraSwitcherRenders }));

        expect(extraComposerRenders).toBe(0);
        expect(extraSwitcherRenders).toBe(0);
    });
});
