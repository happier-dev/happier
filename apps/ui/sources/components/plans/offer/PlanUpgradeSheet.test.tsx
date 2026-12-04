import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';

import { buildPlanLadder } from '../planSurfaceCopy';
import { PlanUpgradeSheet } from './PlanUpgradeSheet';
import type { CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';

vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: async () => true }));

const limits = (overrides: Partial<AccountLimitsV1>): AccountLimitsV1 => ({
    sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 50, artifactStorageBytes: null, ...overrides,
});
const plan = (id: string, name: string, amountMinor: number, overrides: Partial<AccountLimitsV1>): PlanDefinitionV1 => ({
    id, name, limits: limits(overrides), prices: [{ interval: 'month', amountMinor, currency: 'usd' }],
});
const ladder = (currentPlanId: string | null) => buildPlanLadder({
    baseLimits: limits({}),
    plans: [plan('plus', 'Plus', 699, { sessionRetentionDays: 365 }), plan('pro', 'Pro · Always-On', 1900, { sessionRetentionDays: 365, includedManagedServers: 3 })],
    currentPlanId,
});

async function open(currentPlanId: string | null, onConfirm = vi.fn(async (): Promise<CheckoutOpenResult> => 'opened'), onClose = vi.fn()) {
    const columns = ladder(currentPlanId);
    const current = columns.find((column) => column.current)!;
    const target = columns.find((column) => column.id === 'pro')!;
    const screen = await renderScreen(
        <ModalChromeHost>{(setChrome) => (
            <PlanUpgradeSheet setChrome={setChrome} onClose={onClose} current={current} target={target} billedBy={null} onConfirm={onConfirm} />
        )}</ModalChromeHost>,
    );
    return { screen, onConfirm, onClose };
}

describe('PlanUpgradeSheet', () => {
    it('compares Now with the plan, states a first plan as due today, and opens checkout from its one primary', async () => {
        const { screen, onConfirm, onClose } = await open(null);
        expect(screen.findHostByTestId('plan-upgrade-fact-servers')).not.toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-custody')).not.toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-due-today')).not.toBeNull();
        expect(screen.findAllByTestId('purchase-legal-terms').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('states what a switch replaces instead of an amount it cannot know, and keeps the sheet open with the reason when checkout fails', async () => {
        const onConfirm = vi.fn(async (): Promise<CheckoutOpenResult> => 'failed');
        const { screen, onClose } = await open('plus', onConfirm);
        expect(screen.findHostByTestId('plan-upgrade-due-today')).toBeNull();
        expect(screen.getTextContent()).toContain('Replaces Plus ($6.99/mo) from today.');
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-confirm'); });
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('Couldn’t open the checkout page.');
    });
});
