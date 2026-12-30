import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

// Modal presentation is the platform boundary; what the page asks it to show is the public behaviour.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const { Modal } = await import('@/modal');
const { MachinePageHeader } = await import('./MachinePageHeader');
const { MachinePagePresenceProvider } = await import('./machinePagePresence');
const { MachineWorkingCountsProvider } = await import('../work/machineWorkingCounts');

afterEach(() => standardCleanup());

it('says that the encryption upgrade waits for this Machine, offers both ways out, and stops once the Home no longer waits', async () => {
    let waitingFor = ['old-laptop'];
    const secret = Buffer.alloc(32, 7).toString('base64url');
    const { createServedHomeAccountToken } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://upgrade-waits.test', accountId: 'owner',
        currentAccount: true, accountMode: 'e2ee', credentials: { token: createServedHomeAccountToken('owner', true), secret } }],
        route: request => request.path === ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1
            ? Response.json({ signIns: [], legacySignIns: 'possible', upgradeBlockingMachineIds: waitingFor }) : undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const access = { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'e2ee', accessState: 'ready' } as const;
    const oldLaptop = createMachineFixture({ id: 'old-laptop', active: false, activeAt: 1_000, isShared: false, access });
    const studio = createMachineFixture({ id: 'studio', active: false, activeAt: 1_000, isShared: false, access });
    store.getState().applyMachines([oldLaptop, studio], true, { sourceServerId: serverId });
    const header = (machine: typeof oldLaptop) => <MachineWorkingCountsProvider>
        <MachinePagePresenceProvider serverId={serverId} machineId={machine.id}>
            <MachinePageHeader target={{ machineId: machine.id, requestedServerId: serverId, serverId, activeServerId: serverId, machine,
                machineName: 'Old laptop', machineSentenceName: 'Old laptop', isServerSwitching: false, isHydratingMachine: false, switchReady: true }}
                managedIdentity={null} renaming={false} onRename={() => {}} />
        </MachinePagePresenceProvider>
    </MachineWorkingCountsProvider>;
    const sentence = t('settingsAccount.deviceSignIns.encryptionUpgradeWaitingForMachine');
    const screen = await renderScreen(header(oldLaptop));
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(sentence));
        expect(screen.findByTestId('machine-detail-remove')).not.toBeNull();
        await screen.pressByTestIdAsync('machine-detail-pair-again');
        expect(Modal.alert).toHaveBeenCalledWith(t('machineDetailPage.pairAgain.action'), expect.stringContaining('auth login'));

        // The Home announces the removed or newly paired Machine; the open page follows without a reload.
        waitingFor = [];
        await act(async () => publishHomeAccountChange(serverId, ['old-laptop'], { feedPageConsumed: true, changeKinds: ['machine'] }));
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(sentence));
        expect(screen.findByTestId('machine-detail-remove')).toBeNull();
        expect(screen.findByTestId('machine-detail-pair-again')).toBeNull();

        // Another computer that holds the upgrade says nothing on this one's page.
        waitingFor = ['old-laptop'];
        await act(async () => publishHomeAccountChange(serverId, ['old-laptop'], { feedPageConsumed: true, changeKinds: ['machine'] }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(sentence));
        await screen.update(header(studio));
        expect(screen.getTextContent()).not.toContain(sentence);
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});
