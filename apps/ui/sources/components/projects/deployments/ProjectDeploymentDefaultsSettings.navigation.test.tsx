// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot, setActiveServer } from '@/sync/domains/server/serverRuntime';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
const { Modal } = await import('@/modal');

it('opens notification Settings on the addressed Project Home before its Account lifetime loads', async () => {
    const previous = getActiveServerSnapshot();
    const webLocks = installWebLockManagerMock();
    try {
        const homes = await serveActionHomes({
            homes: [
                { key: 'project', serverUrl: 'https://project-defaults-home.example', accountId: 'project-account', currentAccount: true },
                { key: 'active', serverUrl: 'https://project-defaults-active.example', accountId: 'active-account', currentAccount: true },
            ],
            route: () => undefined,
        });
        try {
            const { project, active } = homes.homes;
            expect(getActiveServerSnapshot().serverId).toBe(active.id);
            const opened: string[] = [];
            router.spies.push.mockImplementation(() => { opened.push(getActiveServerSnapshot().serverId); });
            const screen = await renderScreen(<ProjectDeploymentDefaultsSettings lifetime={null} serverId={project.id} sourceId="source-app"
                demand={{ mounted: true, visible: true, focused: false }} />);
            try {
                await screen.pressByTestIdAsync('deployment-defaults.notifications');
                expect(Modal.alert).not.toHaveBeenCalled();
                expect(router.spies.push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.notifications);
                expect(opened).toEqual([project.id]);
            } finally {
                await screen.unmount();
            }
        } finally {
            await homes.dispose();
            await setActiveServer({ serverId: previous.serverId, scope: 'device' });
            router.spies.push.mockReset();
        }
    } finally {
        webLocks.restore();
    }
});
