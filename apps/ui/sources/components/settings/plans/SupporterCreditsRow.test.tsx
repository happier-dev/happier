import * as React from 'react';
import { act } from 'react-test-renderer';
import { SUPPORTER_PROFILE_PATH_V1 } from '@happier-dev/protocol/plans/supporterV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

// The Home's HTTP and the Account credential are the boundary; the supporter profile Actions, the
// account binding and the row stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { SupporterCreditsRow } = await import('./SupporterCreditsRow');

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('SupporterCreditsRow', () => {
    beforeEach(async () => { await homes.reset(); });
    afterEach(() => standardCleanup());

    it('keeps the public name visible when withdrawal fails and lets the supporter retry', async () => {
        const accountId = 'supporter-account';
        const serverId = await homes.addHome({
            name: 'Supporter Home', serverUrl: 'https://supporter-home.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ serverId, accountId });
        let publicName: string | null = 'Ada Lovelace';
        let fail = true;
        for (const method of ['GET', 'PATCH']) {
            homes.answer(serverId, `${method} ${SUPPORTER_PROFILE_PATH_V1}`, {
                status: 404, body: { error: 'Not found', path: SUPPORTER_PROFILE_PATH_V1, method },
            });
        }
        homes.answer(serverId, '/v1/account/supporter', { select: () => ({ body: {
            record: { number: 1, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null, code: 'a'.repeat(32), publicName },
        } }) });
        homes.answer(serverId, 'PATCH /v1/supporter/profile', { select: () => {
            if (fail) return { status: 503, body: { error: 'unavailable' } };
            publicName = null;
            return { body: { ok: true } };
        } });
        const screen = await renderScreen(<SupporterCreditsRow />);
        const toggle = () => screen.root.find((node) => node.props.testID === 'plan-supporter-credits-switch' && typeof node.props.onValueChange === 'function');
        await vi.waitFor(() => expect(toggle().props.value).toBe(true));

        await act(async () => { toggle().props.onValueChange(false); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('planSurface.creditsOptInSaveFailed')));
        expect(publicName).toBe('Ada Lovelace');
        expect(toggle().props.value).toBe(true);

        fail = false;
        await act(async () => { toggle().props.onValueChange(false); });
        await vi.waitFor(() => expect(toggle().props.value).toBe(false));
        expect(publicName).toBeNull();
        expect(screen.findAllByTestId('plan-supporter-credits-name')).toHaveLength(0);
        await screen.unmount();
        binding.dispose();
    });

    it('lets a supporter appear in the credits and on the wall under a name they choose, and leave again', async () => {
        const serverId = await homes.addHome({
            name: 'Supporter Home', serverUrl: 'https://supporter-home.test', accountId: 'supporter-account',
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        // The plan page is open on this signed-in Account.
        const binding = await activateStorageAccountScope({ serverId, accountId: 'supporter-account' });
        let publicName: string | null = null;
        let label = false;
        homes.answer(serverId, SUPPORTER_PROFILE_PATH_V1, { select: () => ({ body: { publicName, label } }) });
        const patches: unknown[] = [];
        homes.answer(serverId, `PATCH ${SUPPORTER_PROFILE_PATH_V1}`, { select: (input) => {
            patches.push(input);
            if (input && typeof input === 'object') {
                if ('publicName' in input) publicName = input.publicName as string | null;
                if ('label' in input) label = input.label === true;
            }
            return { body: { ok: true } };
        } });

        const screen = await renderScreen(<SupporterCreditsRow />);
        await flush();
        const toggle = () => screen.root.find((node) => node.props.testID === 'plan-supporter-credits-switch' && typeof node.props.onValueChange === 'function');
        await vi.waitFor(() => expect(toggle().props.disabled).toBe(false));
        expect(toggle().props.value).toBe(false);
        expect(screen.findAllByTestId('plan-supporter-github-label-switch')).toHaveLength(0);
        expect(screen.findAllByTestId('plan-supporter-credits-name')).toHaveLength(0);

        await act(async () => { toggle().props.onValueChange(true); });
        const input = () => screen.root.find((node) => node.props.testID === 'plan-supporter-credits-name' && typeof node.props.onChangeText === 'function');
        await act(async () => { input().props.onChangeText('  Ada Lovelace  '); });
        await act(async () => { input().props.onSubmitEditing(); });
        // A name only: links on the wall are kept for company sponsorships, so any old one is cleared.
        await vi.waitFor(() => expect(patches).toEqual([{ publicName: 'Ada Lovelace', publicLink: null }]));

        await act(async () => { toggle().props.onValueChange(false); });
        await vi.waitFor(() => expect(patches.at(-1)).toEqual({ publicName: null, publicLink: null }));
        await screen.unmount();

        // Someone already on the wall opens the row with their name in place.
        publicName = 'Ada Lovelace';
        label = true;
        const again = await renderScreen(<SupporterCreditsRow />);
        await vi.waitFor(() => expect(again.root.find((node) => node.props.testID === 'plan-supporter-credits-switch' && typeof node.props.onValueChange === 'function').props.value).toBe(true));
        expect(again.root.find((node) => node.props.testID === 'plan-supporter-credits-name' && typeof node.props.onChangeText === 'function').props.value).toBe('Ada Lovelace');
        const labelSwitch = () => again.root.find((node) =>
            node.props.testID === 'plan-supporter-github-label-switch' && typeof node.props.onValueChange === 'function');
        expect(labelSwitch().props.value).toBe(true);
        await act(async () => { labelSwitch().props.onValueChange(false); });
        await vi.waitFor(() => expect(again.findAllByTestId('plan-supporter-github-label-switch')).toHaveLength(0));
        expect(patches.at(-1)).toEqual({ label: false });
        expect(label).toBe(false);
        expect(again.root.find((node) => node.props.testID === 'plan-supporter-credits-name' && typeof node.props.onChangeText === 'function').props.value).toBe('Ada Lovelace');
        await again.unmount();
        binding.dispose();
    });
});
