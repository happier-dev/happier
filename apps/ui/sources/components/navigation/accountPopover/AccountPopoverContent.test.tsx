import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installAccountCommonModuleMocks } from '@/components/account/accountTestHelpers';
import { resolveHomeConnectionSummary } from '@/components/navigation/connectionStatus/resolveHomeConnectionSummary';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { ALL_HOMES_SELECTION_TARGET_ID } from '@/sync/domains/server/selection/allHomesSelectionTarget';
import { listServerSelectionTargets } from '@/sync/domains/server/selection/serverSelectionResolver';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { AccountPopoverContent } from './AccountPopoverContent';

installAccountCommonModuleMocks();

// Mount the menu at the portal boundary without requiring native window measurement.
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({});
});

describe('AccountPopoverContent pairing entry', () => {
    beforeEach(() => {
        standardCleanup();
        vi.clearAllMocks();
        // Account-service discovery is an HTTP boundary; the real entry policy still runs.
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 404 }));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('visibly distinguishes an unnamed peer while keeping each Home health subtitle', async () => {
        const servers: ServerProfile[] = ['home-a', 'home-b'].map((id) => ({
            id, name: `${id}.example.test`, serverUrl: `https://${id}.example.test`,
            createdAt: 0, updatedAt: 0, lastUsedAt: 0,
        }));
        const screen = await renderScreen(<AccountPopoverContent
            step="root" onStepChange={() => {}}
            servers={servers} targets={listServerSelectionTargets({ serverProfiles: servers, groupProfiles: [] })}
            activeGroupId={null} activeServerId="home-a" displayServerId="home-a"
            displayServerProfile={servers[0]!} displayHomeLabel="settingsAccount.thisHomeTitle" pendingServerId={null}
            homeSummary={resolveHomeConnectionSummary({ healthKind: 'healthy' })}
            machineSummary={{ kind: 'unknown' }} showsMachineGuidance={false}
            runtimeOrigin={null} homeCarrier={null}
            switchServer={async () => 'switched'} onRetry={async () => {}} retryBusy={false}
            onRestore={() => {}} onAddHome={() => {}} onManageHomes={() => {}} onOpenSettings={() => {}}
            onClose={() => {}} renderDetails={() => null}
        />);
        const rows = screen.findAllByType(SelectableRow)
            .filter((row) => ['connection-popover-home-server-home-a', 'connection-popover-home-server-home-b'].includes(row.props.testID));
        expect(rows.map((row) => row.props.title)).toEqual([
            'settingsAccount.thisHomeTitle', 'https://home-b.example.test',
        ]);
        expect(rows.every((row) => Boolean(row.props.subtitle))).toBe(true);
    });

    it('offers Retry for the displayed Home only when a switch is no longer pending', async () => {
        const servers: ServerProfile[] = ['home-a', 'home-b'].map((id) => ({
            id, name: id, serverUrl: `https://${id}.example.test`, createdAt: 0, updatedAt: 0, lastUsedAt: 0,
        }));
        const retry = vi.fn(async () => {});
        const render = (pendingServerId: string | null) => <AccountPopoverContent
            step="root" onStepChange={() => {}}
            servers={servers} targets={listServerSelectionTargets({ serverProfiles: servers, groupProfiles: [] })}
            activeGroupId={null} activeServerId="home-a" displayServerId="home-a"
            displayServerProfile={servers[0]!} displayHomeLabel="Home A" pendingServerId={pendingServerId}
            homeSummary={resolveHomeConnectionSummary({ healthKind: 'server_unreachable' })}
            machineSummary={{ kind: 'unknown' }} showsMachineGuidance={false}
            runtimeOrigin={null} homeCarrier={null}
            switchServer={async () => 'switched'} onRetry={retry} retryBusy={false}
            onRestore={() => {}} onAddHome={() => {}} onManageHomes={() => {}} onOpenSettings={() => {}}
            onClose={() => {}} renderDetails={() => null}
        />;
        const screen = await renderScreen(render('home-b'));
        const retryId = 'connection-popover-home-server-home-a-fix';
        expect(screen.findHostByTestId(retryId)).toBeNull();
        await screen.update(render(null));
        await screen.pressByTestIdAsync(retryId);
        expect(retry).toHaveBeenCalledOnce();
    });

    it.each([
        { view: 'one Home', activeGroupId: null, selected: ['connection-popover-home-server-home-a'] },
        { view: 'All Homes', activeGroupId: ALL_HOMES_SELECTION_TARGET_ID, selected: [`connection-popover-home-group-${ALL_HOMES_SELECTION_TARGET_ID}`] },
    ])('marks only the chosen view while showing $view', async ({ activeGroupId, selected }) => {
        const servers: ServerProfile[] = ['home-a', 'home-b'].map((id) => ({
            id, name: id, serverUrl: `https://${id}.example.test`, createdAt: 0, updatedAt: 0, lastUsedAt: 0,
        }));
        const screen = await renderScreen(<AccountPopoverContent
            step="root" onStepChange={() => {}}
            servers={servers} targets={listServerSelectionTargets({ serverProfiles: servers,
                groupProfiles: [{ id: ALL_HOMES_SELECTION_TARGET_ID, name: 'All Homes', serverIds: ['home-a', 'home-b'] }] })}
            activeGroupId={activeGroupId} activeServerId="home-a" displayServerId="home-a"
            displayServerProfile={servers[0]!} displayHomeLabel="home-a" pendingServerId={null}
            homeSummary={resolveHomeConnectionSummary({ healthKind: 'healthy' })}
            machineSummary={{ kind: 'unknown' }} showsMachineGuidance={false}
            runtimeOrigin={null} homeCarrier={null}
            switchServer={async () => 'switched'} onRetry={async () => {}} retryBusy={false}
            onRestore={() => {}} onAddHome={() => {}} onManageHomes={() => {}} onOpenSettings={() => {}}
            onClose={() => {}} renderDetails={() => null}
        />);
        expect(screen.findAllByType(SelectableRow)
            .filter((row) => String(row.props.testID).startsWith('connection-popover-home-') && row.props.selected)
            .map((row) => row.props.testID)).toEqual(selected);
    });

    it('opens the account settings from the identity row of a Home without a sign-in service', async () => {
        const onOpenSettings = vi.fn();
        const screen = await renderScreen(<AccountPopoverContent
            step="root" onStepChange={() => {}}
            servers={[]} targets={[]} activeGroupId={null}
            activeServerId="home-a" displayServerId="home-a" displayServerProfile={null}
            displayHomeLabel="Home A" pendingServerId={null}
            homeSummary={resolveHomeConnectionSummary({ healthKind: 'healthy' })}
            machineSummary={{ kind: 'unknown' }} showsMachineGuidance={false}
            runtimeOrigin={null} homeCarrier={null}
            switchServer={async () => 'switched'} onRetry={async () => {}} retryBusy={false}
            onRestore={() => {}} onAddHome={() => {}} onManageHomes={() => {}} onOpenSettings={onOpenSettings}
            onClose={() => {}} renderDetails={() => null}
        />);

        await screen.pressByTestIdAsync('connection-popover-identity');

        expect(onOpenSettings).toHaveBeenCalledWith('/settings/account');
    });

    async function renderOtherHome() {
        const onClose = vi.fn();
        const screen = await renderScreen(<AccountPopoverContent
            step="root" onStepChange={() => {}}
            servers={[]} targets={[]} activeGroupId={null}
            activeServerId="home-a" displayServerId="home-b" displayServerProfile={null}
            displayHomeLabel="Home B" pendingServerId={null}
            homeSummary={resolveHomeConnectionSummary({ healthKind: 'healthy' })}
            machineSummary={{ kind: 'unknown' }} showsMachineGuidance={false}
            runtimeOrigin={null} homeCarrier={null}
            switchServer={async () => 'switched'} onRetry={async () => {}} retryBusy={false}
            onRestore={() => {}} onAddHome={() => {}} onManageHomes={() => {}} onOpenSettings={() => {}}
            onClose={onClose} renderDetails={() => null}
        />);

        return { screen, onClose };
    }

    it('opens the displayed Home’s pairing code directly on a computer', async () => {
        const { Modal } = await import('@/modal');
        const { screen, onClose } = await renderOtherHome();
        await screen.pressByTestIdAsync('connection-popover-add-device');

        expect(onClose).toHaveBeenCalled();
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            props: { purpose: 'phone', targetProfileId: 'home-b' },
        }));
        expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(Modal.show).mock.invocationCallOrder[0]);
    });

    it('lets a phone scan the new device’s code or show one for the displayed Home', async () => {
        vi.stubGlobal('navigator', { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' });
        const { Modal } = await import('@/modal');
        const { router } = await import('expo-router');
        const { screen, onClose } = await renderOtherHome();
        await screen.pressByTestIdAsync('connection-popover-add-device');
        expect(Modal.show).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-link-new-device')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-account-link-new-device');
        await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith('/scan/account'));
        expect(onClose).toHaveBeenCalled();
        expect(Modal.show).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('connection-popover-add-device');
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-show-qr')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-account-show-qr');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            props: { purpose: 'phone', targetProfileId: 'home-b' },
        })));
    });
});
