import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';

installApprovalCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
    storage: () => vi.importActual('@/sync/domains/state/storage'),
    text: () => vi.importActual('@/text'),
});

const { createMachineFixture, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { buildSessionOrganizationServerKey } = await import('@/sync/domains/session/organization/keys');
const { storage } = await import('@/sync/domains/state/storage');
const { CreateSessionReviewSpecimen } = await import('./CreateSessionReviewSpecimen');
const { ModalProvider } = await import('@/modal');
const account = createProviderSettingsAccountHarness();

afterEach(async () => { await standardCleanup(); await account.reset(); });

it('keeps the active Home tag inventory intact while reviewing and after cancelling the Create Session specimen', async () => {
    const machine = createMachineFixture({ id: 'real-machine', storageMode: 'plain' });
    const { serverId } = await account.restore({ machines: [machine], currentAccount: true });
    const realKey = buildSessionOrganizationServerKey(serverId, 'real-tag');
    const fixtureKey = buildSessionOrganizationServerKey(serverId, 'tag_dev-create-review');
    storage.setState({ sessionOrganizationTagsByTagKey: { [realKey]: {
        tagId: 'real-tag', tagKey: 'real-tag', sortKey: 'real-tag',
        display: { t: 'plain', v: { label: 'Real tag' } },
        displayState: { status: 'available', value: { label: 'Real tag' } },
        archivedAt: null, createdAt: 1, updatedAt: 1,
    } } });
    expect(Object.keys(storage.getState().machines)).toContain(machine.id);
    const screen = await renderScreen(<ModalProvider />);
    await screen.update(<ModalProvider><CreateSessionReviewSpecimen /></ModalProvider>);
    const cancel = 'actions.confirmation-review.decision-reject';
    await vi.waitFor(() => expect(screen.findByTestId(cancel)).not.toBeNull());
    expect(screen.getTextContent()).toContain('Needs review');
    expect(Object.keys(storage.getState().sessionOrganizationTagsByTagKey)).toEqual([realKey]);
    await screen.pressByTestIdAsync(cancel);
    expect(storage.getState().sessionOrganizationTagsByTagKey[realKey]?.tagId).toBe('real-tag');
    expect(Boolean(storage.getState().sessionOrganizationTagsByTagKey[fixtureKey])).toBe(false);
});
