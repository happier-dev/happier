import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { CurrentRouteLocationProvider, type CurrentRouteLocation } from '@/components/appShell/workspace/currentRouteLocation';
import { ModalRoutePresentationContext } from './context/ModalRoutePresentationContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (options: any) => options.web ?? options.default },
    });
});

let deviceTypeReads = 0;
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return {
        ...actual,
        useDeviceType: () => {
            deviceTypeReads += 1;
            return 'tablet';
        },
    };
});

vi.mock('./components/CustomModal', async () => {
    const React = await import('react');
    return {
        CustomModal: ({ config, onClose, visible, onExited }: React.ComponentProps<
            typeof import('./components/CustomModal').CustomModal
        >) => {
            React.useEffect(() => {
                if (!visible) onExited?.();
            }, [visible, onExited]);
            return React.createElement(config.component, { ...(config.props ?? {}), onClose });
        },
    };
});

// Collect the provider graph before the behavior-test deadline starts.
const modalProviderMod = await import('./ModalProvider');
const modalManagerMod = await import('./ModalManager');

describe('ModalProvider idle route stability cost contract', () => {
    afterEach(() => {
        modalManagerMod.Modal.setFunctions(() => 'noop', () => {}, () => {});
        deviceTypeReads = 0;
    });

    it('renders ModalProvider 0 times across 20 route navigations when no modal has an active departure, while preserving departure suspension', async () => {
        const { ModalProvider } = modalProviderMod;
        const { Modal } = modalManagerMod;

        let setRoute!: (next: CurrentRouteLocation) => void;
        let triggerWillNavigate: ((href: string) => void) | null = null;
        const observedSuspended: Array<boolean | undefined> = [];

        function DepartingModal() {
            const presentation = React.useContext(ModalRoutePresentationContext)!;
            observedSuspended.push(presentation.suspended);
            triggerWillNavigate = presentation.willNavigate;
            return React.createElement('DepartingModal', { suspended: presentation.suspended });
        }

        function Harness() {
            const [location, setLocation] = React.useState<CurrentRouteLocation>({ pathname: '/session/s0', params: {} });
            setRoute = setLocation;
            const modalTree = React.useMemo(
                () => (
                    <ModalProvider>
                        {React.createElement('AppRoot')}
                    </ModalProvider>
                ),
                [],
            );
            return (
                <CurrentRouteLocationProvider value={location}>
                    {modalTree}
                </CurrentRouteLocationProvider>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            // Reset count after initial mount.
            deviceTypeReads = 0;

            // 20 route navigations while 0 modals are open must cause 0 ModalProvider renders.
            for (let i = 1; i <= 20; i += 1) {
                await act(async () => {
                    setRoute({ pathname: `/session/s${i}`, params: {} });
                });
            }
            expect(deviceTypeReads).toBe(0);

            // Open a modal, verify departure suspension still reacts accurately to route changes.
            let firstModalId = '';
            await act(async () => {
                firstModalId = Modal.show({ component: DepartingModal });
            });
            expect(observedSuspended.at(-1)).toBe(false);
            expect(triggerWillNavigate).toBeTypeOf('function');

            // Route change WITHOUT a departure does not force extra idle work.
            await act(async () => {
                triggerWillNavigate!('/settings/usage');
            });
            await act(async () => {
                setRoute({ pathname: '/settings/usage', params: {} });
            });
            expect(observedSuspended.at(-1)).toBe(true);

            // Returning to the origin route unsuspends the modal.
            await act(async () => {
                setRoute({ pathname: '/session/s20', params: {} });
            });
            expect(observedSuspended.at(-1)).toBe(false);

            // After a page was opened by its address, the router leaves that page's parameters on every
            // later page. The dialog still steps aside for the page its link opened, and comes back.
            await act(async () => {
                triggerWillNavigate!('/friends?tab=requests');
            });
            await act(async () => {
                setRoute({ pathname: '/friends', params: { tab: 'requests', workspaceRefId: 'p1' } });
            });
            expect(observedSuspended.at(-1)).toBe(true);
            await act(async () => {
                setRoute({ pathname: '/session/s20', params: {} });
            });
            expect(observedSuspended.at(-1)).toBe(false);

            await act(async () => Modal.hide(firstModalId));
            await act(async () => setRoute({ pathname: '/session/other', params: {} }));
            await act(async () => { Modal.show({ component: DepartingModal }); });
            expect(observedSuspended.at(-1)).toBe(false);
            await act(async () => triggerWillNavigate!('/friends?tab=requests'));
            await act(async () => setRoute({ pathname: '/friends', params: { tab: 'requests' } }));
            expect(observedSuspended.at(-1)).toBe(true);
            await act(async () => setRoute({ pathname: '/session/other', params: {} }));
            expect(observedSuspended.at(-1)).toBe(false);
        } finally {
            await screen.unmount();
        }
    });
});
