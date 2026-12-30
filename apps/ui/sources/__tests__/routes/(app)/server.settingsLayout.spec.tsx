import * as React from 'react';
import { act } from 'react-test-renderer';
import type { DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

// Locale is an environment boundary; these contracts exercise routes/commands, not translation loading.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

const route = createExpoRouterMock();
vi.mock('expo-router', () => route.module);

beforeEach(() => {
    route.resetParams();
    route.spies.replace.mockClear();
});
afterEach(standardCleanup);

// Transform the real route graph during collection, outside the per-interaction test budget.
const Screen = (await import('@/app/(app)/server')).default;
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');

async function renderServerRoute(credentials: React.ComponentProps<typeof InjectedAuthProvider>['credentials'] = null) {
    return renderScreen(<InjectedAuthProvider credentials={credentials}><Screen /></InjectedAuthProvider>);
}

describe('/server legacy entry', () => {
    it('opens the Homes collection', async () => {
        await renderServerRoute();
        expect(route.spies.replace).toHaveBeenCalledWith({ pathname: '/settings/server' });
    });

    it('forwards a signed-out Home address into the welcome connection step', async () => {
        route.module.router.setParams({ url: 'https://company.example.test', auto: '1', source: 'notification' });
        await renderServerRoute();
        expect(route.spies.replace).toHaveBeenCalledWith('/?step=home&server=https%3A%2F%2Fcompany.example.test');
    });

    it('opens Add a Home with the link\'s address when a signed-in device launches cold on the link', async () => {
        let open: ReturnType<typeof useModal>['state']['modals'] = [];
        function OpenDialogs() {
            open = useModal().state.modals;
            return null;
        }
        route.module.router.setParams({ url: 'https://company.example.test' });
        // The app's order (`app/_layout`): the Account, the dialog host and the link's route all mount in one commit,
        // so neither the Account nor the host has run its effects when the route forwards.
        await renderScreen(
            <InjectedAuthProvider credentials={{ token: 'signed-in-token', secret: 'secret' }}>
                <ModalProvider><OpenDialogs /><Screen /></ModalProvider>
            </InjectedAuthProvider>,
        );
        expect(route.spies.replace).toHaveBeenCalledWith('/settings/server');
        expect(open).toMatchObject([{ visible: true, props: { initialAddress: 'https://company.example.test' } }]);
    });

    it('preserves an explicitly empty group seed in the new-group draft', async () => {
        route.module.router.setParams({ groupEditor: '1', groupServerIds: '[]' });
        await renderServerRoute();
        expect(route.spies.replace).toHaveBeenCalledWith({
            pathname: '/settings/server/groups/draft/new',
            params: { groupServerIds: '[]' },
        });
    });

    it.each(['back', 'authenticated'] as const)('returns to the same scoped file after %s', async exit => {
        const { useConfidentialHomeSignIn } = await import('@/components/approvals/ConfidentialEntryNotice');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { HomeRecoveryAuthenticationFlow } = await import('@/components/account/auth/HomeRecoveryAuthenticationFlow');
        const { renderHook } = await import('@/dev/testkit');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const focusedHome = getActiveServerSnapshot();
        expect(focusedHome.serverId).not.toBe('home-b');
        const push = vi.fn<DestinationNavigation['push']>();
        const notice = await renderHook(() => useConfidentialHomeSignIn('home-b'), {
            wrapper: ({ children }) => (
                <DestinationInstanceContext.Provider value={{
                    tabId: 'invoking-file',
                    ref: { kind: 'session', params: { id: 'recover-me', serverId: 'home-b', path: 'src/hello.ts' } },
                    pathname: '/session/recover-me/file',
                    focused: true,
                    visible: true,
                    isFocused: () => true,
                    navigation: { push, replace: vi.fn(), back() {} },
                }}>
                    {children}
                </DestinationInstanceContext.Provider>
            ),
        });
        const action = notice.getCurrent();
        if (!action) throw new Error('Expected the Home recovery action');
        await act(async () => { action.onPress(); });
        const href = push.mock.calls[0]?.[0];
        expect(href).toMatchObject({ pathname: '/server', params: { recoveryProfile: 'home-b' } });
        if (!href || typeof href === 'string' || !href.params) throw new Error('Expected the Home recovery route');
        const { recoveryProfile, recoveryReturnTo } = href.params;
        if (typeof recoveryProfile !== 'string' || typeof recoveryReturnTo !== 'string') {
            throw new Error('Expected the Home recovery profile and return address');
        }
        route.module.router.setParams({ recoveryProfile, recoveryReturnTo });

        const screen = await renderServerRoute();
        if (exit === 'back') {
            await screen.pressByTestIdAsync('home-recovery-authentication-target-unavailable-action');
        } else {
            const flow = screen.findByType(HomeRecoveryAuthenticationFlow);
            await act(async () => { await flow.props.onAuthenticated(); });
        }
        expect(route.spies.replace).toHaveBeenLastCalledWith('/session/recover-me/file?serverId=home-b&path=src%2Fhello.ts');
        expect(getActiveServerSnapshot()).toEqual(focusedHome);
    });

    it('keeps exact Home recovery outside Settings and returns to its caller even for a missing target', async () => {
        route.module.router.setParams({ recoveryProfile: 'missing-home', recoveryReturnTo: '/session/s1' });
        const screen = await renderServerRoute();
        expect(route.spies.replace).not.toHaveBeenCalled();
        expect(screen.findByTestId('home-recovery-authentication-target-unavailable')).not.toBeNull();
        await screen.pressByTestIdAsync('home-recovery-authentication-target-unavailable-action');
        expect(route.spies.replace).toHaveBeenCalledWith('/session/s1');
    });
});
