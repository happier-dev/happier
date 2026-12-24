import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const expoRouterMock = createExpoRouterMock({
    router: {
        push: vi.fn(),
    },
});

vi.mock('expo-router', () => expoRouterMock.module);
// The add-machine choices depend on the platform (browser vs desktop app); these routes are web.
const viewport = vi.hoisted(() => ({ width: 800, height: 600, scale: 2, fontScale: 1 }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Dimensions: { get: () => viewport } });
});

const isDesktopHostMock = vi.fn();
// Only the desktop-host answer this suite steers is replaced. The rest of the platform boundary
// stays real, so a module reached later through this screen's import graph still finds it.
vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => isDesktopHostMock(),
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

// Prepare both real route modules after platform/navigation boundaries are installed.
const AddMachineRoute = (await import('@/app/(app)/settings/machines/add')).default;
const ThisComputerSetupRoute = (await import('@/app/(app)/settings/machines/this-computer')).default;

describe('Machines settings routes', () => {
    beforeEach(() => {
        viewport.width = 800;
        viewport.height = 600;
        expoRouterMock.resetParams();
        expoRouterMock.spies.push.mockClear();
    });

    it('keeps every connection path usable on a phone and pushes the chosen SSH form', async () => {
        viewport.width = 390;
        viewport.height = 844;
        isDesktopHostMock.mockReturnValue(false);
        // The form needs a Home the other computer can reach.
        await homes.reset();
        await homes.addHome({ name: 'Studio', serverUrl: 'https://machine-routes.example', serverIdentityId: 'srv_machine_routes', accountId: 'owner' });
        const screen = await renderScreen(React.createElement(AddMachineRoute));
        for (const id of ['thisComputer', 'ssh', 'anotherComputer']) {
            const choice = screen.findByTestId(`settings.machines.draft.form.way.${id}`);
            expect(choice).not.toBeNull();
            expect(choice?.props.disabled).not.toBe(true);
        }
        await screen.pressByTestIdAsync('settings.machines.draft.form.way.ssh');
        expect(expoRouterMock.spies.push.mock.lastCall?.[0]).toBe('/settings/machines/add?path=ssh');
        // The navigator opens the pushed route with its selected way in the URL.
        await act(async () => { expoRouterMock.module.router.setParams({ path: 'ssh' }); });
        const { readMachineAddFlowDraft } = await import('@/components/machines/add/machineAddFlowStore');
        expect(readMachineAddFlowDraft().path).toBe('ssh');
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings.machines.draft.form.pane.ssh-sshHostInput')).not.toBeNull());
    });

    it('offers this computer and SSH in the add-machine draft on desktop', async () => {
        isDesktopHostMock.mockReturnValue(true);
        const screen = await renderScreen(React.createElement(AddMachineRoute));

        expect(screen.findByTestId('settings.machines.draft.form.choice:ssh')).toBeTruthy();
        expect(screen.findByTestId('settings.machines.draft.form.choice:thisComputer')).toBeTruthy();
    });

    it('hosts the Connect a machine flow on a wide page: the ways are choice rows and the primary names the result', async () => {
        viewport.width = 1440;
        viewport.height = 900;
        isDesktopHostMock.mockReturnValue(true);
        const screen = await renderScreen(React.createElement(AddMachineRoute));
        for (const id of ['thisComputer', 'ssh', 'anotherComputer']) {
            expect(screen.findByTestId(`settings.machines.draft.form.choice:${id}`)).not.toBeNull();
        }
        await screen.pressByTestIdAsync('settings.machines.draft.form.choice:ssh');
        const { updateMachineAddFlowDraft } = await import('@/components/machines/add/machineAddFlowStore');
        await act(async () => updateMachineAddFlowDraft((draft) => ({ ...draft, sshDraft: { ...draft.sshDraft, host: 'build.fathom.dev' } })));
        const { t } = await import('@/text');
        const primary = screen.findAllByTestId('settings.machines.draft.form.primary').find((node) => typeof node.props.title === 'string');
        expect(primary?.props.title).toBe(t('addFlows.connectHost', { host: 'build.fathom.dev' }));
        // The page header keeps the way out (Discard), so the first step has no Back of its own.
        expect(screen.findByTestId('settings.machines.draft.form.back')).toBeNull();
        expect(screen.findByTestId('settings.machines.draft.discard')).not.toBeNull();
    });

    it('renders a setup wizard launcher for this-computer route on desktop', async () => {
        isDesktopHostMock.mockReturnValue(true);
        const screen = await renderScreen(React.createElement(ThisComputerSetupRoute));

        expect(screen.tree.findByProps({ testID: 'settings.machineSetup.openSetupWizard' })).toBeTruthy();
    });

    it('offers this computer and the SSH setup wizard on the add-machine route on web', async () => {
        isDesktopHostMock.mockReturnValue(false);
        const screen = await renderScreen(React.createElement(AddMachineRoute));

        expect(screen.findByTestId('settings.machines.draft.form.choice:thisComputer')).toBeTruthy();
        expect(screen.findByTestId('settings.machines.draft.form.choice:ssh')).toBeTruthy();
    });

    it('renders a setup wizard launcher for this-computer route on web', async () => {
        isDesktopHostMock.mockReturnValue(false);
        const screen = await renderScreen(React.createElement(ThisComputerSetupRoute));

        expect(screen.tree.findByProps({ testID: 'settings.machineSetup.openSetupWizard' })).toBeTruthy();
    });
});
