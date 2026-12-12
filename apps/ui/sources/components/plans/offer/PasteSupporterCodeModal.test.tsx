import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import type { CustomModalChromeConfig } from '@/modal';
import { refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';

import { PasteSupporterCodeModal } from './PasteSupporterCodeModal';

const CODE = 'ab12'.repeat(8);
const facts = { number: 9, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null };
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('PasteSupporterCodeModal', () => {
    const homes = createHomeGovernanceHarness();
    const originalPlatform = Platform.OS;
    let disposeAccount: (() => void) | undefined;
    let lookups: string[] = [];
    let stored: unknown[] = [];

    beforeEach(async () => {
        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        installHomeGovernanceBoundaries(homes);
        const accountId = 'supporter-import-account';
        const serverId = await homes.addHome({
            name: 'Self-hosted', serverUrl: 'https://self-hosted.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        disposeAccount = binding.dispose;
        const cloudId = await homes.addHome({ name: 'Cloud lookup', serverUrl: 'https://api.happier.dev', accountId: null, active: false });
        homes.answer(serverId, 'GET /v1/account/plan', { body: {
            plan: null,
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null },
            usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter: { active: false, since: null, number: null, recurringSince: null },
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: null, portalUrl: null, billingReference: 'supporter_code' },
        } });
        lookups = [];
        stored = [];
        homes.answer(cloudId, 'POST /v1/supporter/lookup', { select: input => {
            const { code } = input as { code: string };
            lookups.push(code);
            return code === CODE ? { body: facts } : { body: { error: 'not_found' }, status: 404 };
        } });
        homes.answer(serverId, 'PUT /v1/account/supporter', { select: input => {
            stored.push(input);
            return { body: { record: { ...facts, code: CODE } } };
        } });
        await refreshAccountPlan();
    });
    afterEach(async () => {
        Platform.OS = originalPlatform;
        disposeAccount?.();
        disposeAccount = undefined;
        await homes.reset();
    });

    it('applies a pasted code and closes, and says why a wrong one cannot apply without leaving the field', async () => {
        const onClose = vi.fn();
        let chrome: CustomModalChromeConfig | null = null;
        const screen = await renderScreen(<PasteSupporterCodeModal onClose={onClose} setChrome={(next) => { chrome = next; }} />);
        const field = () => screen.root.find((node) => node.props.testID === 'paste-supporter-code-input' && typeof node.props.onChangeText === 'function');
        // The footer's Apply lives in the card chrome the modal host draws.
        const pressApply = async () => {
            const footer = await renderScreen(<>{(chrome as { footer?: React.ReactNode } | null)?.footer}</>);
            await footer.pressByTestIdAsync('paste-supporter-code-apply');
            await flush();
        };

        await act(async () => { field().props.onChangeText('not a code'); });
        await pressApply();
        expect(field().props.error).toBeTruthy();
        expect(lookups).toEqual([]);
        expect(onClose).not.toHaveBeenCalled();

        const unknownCode = 'cd34'.repeat(8);
        await act(async () => { field().props.onChangeText(unknownCode); });
        await pressApply();
        expect(field().props.error).toBeTruthy();
        expect(lookups).toEqual([unknownCode]);
        expect(stored).toEqual([]);
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => { field().props.onChangeText(CODE); });
        await pressApply();
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(stored).toEqual([{ code: CODE, facts }]);
    });
});
