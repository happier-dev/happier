import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';

import { createMachineFixture, createMachineMetadataFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { InboxModelProvider, useInboxModel } from '@/hooks/inbox/useInboxModel';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { InboxContent } from './InboxContent';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

afterEach(() => standardCleanup());

function Updates() {
    return <InboxContent model={useInboxModel()} view="updates" />;
}

it('says once in Updates that the encryption upgrade waits for old Machines, opens the first one, and drops the line with the last', async () => {
    let waitingFor = ['old-laptop', 'attic-server'];
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://upgrade-line.test', accountId: 'owner',
        currentAccount: true, accountMode: 'e2ee', credentials: { token: createServedHomeAccountToken('owner', true),
            secret: Buffer.alloc(32, 7).toString('base64url') } }],
        route: request => request.path === ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1
            ? Response.json({ signIns: [], legacySignIns: 'possible', upgradeBlockingMachineIds: waitingFor }) : undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    store.getState().applyMachines([['old-laptop', 'Old laptop'], ['attic-server', 'Attic server']].map(([id, displayName]) => createMachineFixture({
        id: id!, kind: 'persistent', active: false, metadata: createMachineMetadataFixture({ displayName: displayName! }),
    })), true, { sourceServerId: serverId });
    const screen = await renderScreen(<InboxModelProvider><Updates /></InboxModelProvider>);
    const line = () => screen.findByTestId('inbox.encryption-upgrade');
    // The Home announces a removed or newly paired Machine; the open page follows without a reload.
    const settleWith = async (ids: string[]) => {
        waitingFor = ids;
        await act(async () => publishHomeAccountChange(serverId, ['old-laptop'], { feedPageConsumed: true, changeKinds: ['machine'] }));
    };
    try {
        await vi.waitFor(() => expect(line()).not.toBeNull());
        expect(screen.getTextContent(line()!)).toContain(t('settingsAccount.deviceSignIns.encryptionUpgradeWaitingForMore', { name: 'Old laptop', count: 1 }));
        const push = vi.mocked((await import('expo-router')).router.push);
        push.mockClear();
        await screen.pressByTestIdAsync('inbox.encryption-upgrade');
        expect(push).toHaveBeenCalledExactlyOnceWith(`/machines/old-laptop?serverId=${encodeURIComponent(serverId)}`);

        await settleWith(['attic-server']);
        await vi.waitFor(() => expect(screen.getTextContent(line()!)).toContain('Attic server'));
        expect(screen.getTextContent(line()!)).not.toContain('Old laptop');

        await settleWith([]);
        await vi.waitFor(() => expect(line()).toBeNull());
    } finally {
        await screen.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});
