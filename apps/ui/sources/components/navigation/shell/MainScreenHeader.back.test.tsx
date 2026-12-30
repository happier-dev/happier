import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

const route = vi.hoisted(() => ({ pathname: '/', device: 'phone' as 'phone' | 'desktop' }));
const router = createExpoRouterMock({ pathname: () => route.pathname, router: { canGoBack: () => false } });
installSettingsViewCommonModuleMocks({ storage: 'real', router: () => router.module });
vi.mock('@/hooks/server/useFeatureDecision', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/hooks/server/useFeatureDecision')>(),
    ...(await import('@/dev/testkit/mocks/serverFeatureDecisions')).createServerFeatureDecisionMock(id => id === 'deployments'),
}));
// The window size is the environment adapter.
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useDeviceType: () => route.device,
}));
const { storage } = await import('@/sync/domains/state/storageStore');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { MainScreenHeader } = await import('./MainScreenHeader');
await import('./PhoneMainTabLine');
const previous = storage.getState();
afterEach(() => { route.device = 'phone'; standardCleanup(); storage.setState(previous, true); });

const renderHead = async (pathname: string) => {
    route.pathname = pathname;
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><MainScreenHeader title="Page" /></InjectedAuthProvider>);
    await flushHookEffects();
    return screen;
};
const place = (id: string, placement: 'pinned' | 'overflow') => act(() => {
    storage.setState({ localSettings: { ...storage.getState().localSettings,
        navigationSurfacePlacementsV1: { phoneLauncher: { orderedIds: [], placements: { [id]: placement } } } } });
});

it.each(['/monitoring', '/reviews', '/projects/deployments', '/boards', '/plugins', '/machines'])('leads back from %s, opened from More on a phone', async (pathname) => {
    const screen = await renderHead(pathname);
    expect(screen.findHostByTestId('main-tab-nav-row')).not.toBeNull();
    await screen.pressByTestIdAsync('main-screen:back');
    expect(router.spies.replace).toHaveBeenLastCalledWith('/');
});

it('leaves the way around to the bar for a page kept there, and to the wide window', async () => {
    const screen = await renderHead('/monitoring');
    place('monitoring', 'pinned');
    expect(screen.findHostByTestId('main-screen:back')).toBeNull();
    await screen.unmount();
    route.device = 'desktop';
    expect((await renderHead('/reviews')).findHostByTestId('main-screen:back')).toBeNull();
});

it('gives a main tab a Back only once it waits in More, and My work never', async () => {
    const projects = await renderHead('/projects');
    expect(projects.findHostByTestId('main-tab-nav-row')).not.toBeNull();
    expect(projects.findHostByTestId('main-screen:back')).toBeNull();
    place('tab:projects', 'overflow');
    expect(projects.findHostByTestId('main-screen:back')).not.toBeNull();
    await projects.unmount();
    place('tab:sessions', 'overflow');
    expect((await renderHead('/')).findHostByTestId('main-screen:back')).toBeNull();
});
