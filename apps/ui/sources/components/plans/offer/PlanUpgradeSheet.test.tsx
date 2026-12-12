import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { t } from '@/text';

import { buildPlanLadder } from '../planSurfaceCopy';
import { PlanUpgradeSheet } from './PlanUpgradeSheet';
import type { CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';
import type { PlanResetRedeemOutcome } from '@/sync/ops/plans/planResetRedeem';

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
            <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={onClose} current={current} target={target} billedBy={null} onConfirm={onConfirm} />
        )}</ModalChromeHost>,
    );
    return { screen, onConfirm, onClose };
}

const checkout = { checkAgain: vi.fn(async (): Promise<string | null> => null), cancel: vi.fn() };

describe('PlanUpgradeSheet', () => {
    // Plans are bought with a price on the web (hosted checkout); the native cases set their platform themselves.
    const platformOS = Platform.OS;
    beforeEach(() => { Platform.OS = 'web'; });
    afterEach(() => { Platform.OS = platformOS; });

    it('compares Now with the plan, states a first plan as due today, and opens checkout from its one primary', async () => {
        const { screen, onConfirm, onClose } = await open(null);
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-servers')).not.toBeNull();
        // Free and Pro keep the same subagent history and pins here: under "What changes" neither is listed.
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-pins')).toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-subagents')).toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-custody')).not.toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-due-today')).not.toBeNull();
        expect(screen.findAllByTestId('purchase-legal-terms').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledTimes(1);

        // The checkout is open in the browser: the same sheet waits for it, with what will be paid and a way to ask.
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.findHostByTestId('plan-upgrade-changes')).toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-receipt')).not.toBeNull();
        checkout.checkAgain.mockResolvedValueOnce('Couldn’t check.');
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-check-again'); });
        expect(screen.findHostByTestId('plan-upgrade-error')).not.toBeNull();
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-check-again'); });
        expect(checkout.checkAgain).toHaveBeenCalledTimes(2);
        expect(screen.findHostByTestId('plan-upgrade-error')).toBeNull();
        await screen.pressByTestIdAsync('plan-upgrade-not-now');
        expect(checkout.cancel).toHaveBeenCalledTimes(1);
    });

    it('says Beta full where the primary stood for a full plan and never opens its checkout', async () => {
        const columns = ladder(null);
        const current = columns.find((column) => column.current)!;
        const target = { ...columns.find((column) => column.id === 'pro')!, full: true };
        const onConfirm = vi.fn(async (): Promise<CheckoutOpenResult> => 'opened');
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => (
                <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={vi.fn()} current={current} target={target} billedBy={null} onConfirm={onConfirm} />
            )}</ModalChromeHost>,
        );
        expect(screen.findAllByTestId('plan-upgrade-confirm')).toHaveLength(0);
        expect(screen.findHostByTestId('plan-upgrade-full')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('planSurface.planFull'));
        expect(onConfirm).not.toHaveBeenCalled();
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

    it('shows the signed-in billing estimate in its own currency', async () => {
        const columns = ladder('plus');
        const billing = { loadSwitchEstimate: async () => ({ amountMinor: 321, currency: 'eur' }) };
        const screen = await renderScreen(
            <PlanUpgradeSheet checkout={checkout} current={columns.find((column) => column.current)!} target={columns.find((column) => column.id === 'pro')!}
                {...billing} billedBy="Polar" onClose={vi.fn()} onConfirm={async () => 'opened'} />,
        );
        await act(async () => { await Promise.resolve(); });
        expect(screen.findHostByTestId('plan-upgrade-due-today')).not.toBeNull();
        expect(screen.getTextContent()).toContain('€3.21');
        expect(screen.getTextContent()).toContain('Estimated before tax');
    });

    it.each(['ios', 'android'] as const)('compares the plans and opens the store checkout without a web price on %s', async (os) => {
        const platformOS = Platform.OS;
        Platform.OS = os;
        try {
            for (const currentPlanId of [null, 'plus']) {
                const { screen, onConfirm } = await open(currentPlanId);
                expect(screen.findHostByTestId('plan-upgrade-changes-fact-servers')).not.toBeNull();
                expect(screen.findHostByTestId('plan-upgrade-prices')).toBeNull();
                expect(screen.findHostByTestId('plan-upgrade-due-today')).toBeNull();
                const titles = screen.root.findAll((node) => node.props.testID === 'plan-upgrade-confirm' && typeof node.props.title === 'string')
                    .map((node) => node.props.title as string);
                expect(titles.length).toBeGreaterThan(0);
                expect(`${screen.getTextContent()} ${titles.join(' ')}`).not.toMatch(/\$/);
                await screen.pressByTestIdAsync('plan-upgrade-confirm');
                expect(onConfirm).toHaveBeenCalledTimes(1);
                await screen.unmount();
            }
        } finally {
            Platform.OS = platformOS;
        }
    });

    it('keeps the limits beyond the printed facts behind "Compare all features", opened in place', async () => {
        const columns = buildPlanLadder({
            baseLimits: limits({ registeredPersistentMachinesMax: 15, concurrentInteractiveRuns: 30 }),
            plans: [plan('pro', 'Pro · Always-On', 1900, { sessionRetentionDays: 365, includedManagedServers: 3, registeredPersistentMachinesMax: 50, concurrentInteractiveRuns: 250 })],
            currentPlanId: null,
        });
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => (
                <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={vi.fn()} current={columns[0]!} target={columns[1]!} billedBy={null}
                    onConfirm={async (): Promise<CheckoutOpenResult> => 'opened'} />
            )}</ModalChromeHost>,
        );
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-history')).not.toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-machines')).toBeNull();
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-changes-compare-toggle'); });
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-machines')).not.toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-agents')).not.toBeNull();
        expect(screen.findHostByTestId('plan-upgrade-changes-fact-pins')).toBeNull();
    });

    describe('Use a reset', () => {
        const resets = [
            { grantId: 'grant-1', meter: 'hosted_ingress_events', amount: 25_000, claimExpiresAt: '2027-01-31T00:00:00.000Z' },
            { grantId: 'grant-2', meter: 'hosted_ingress_events', amount: 25_000, claimExpiresAt: '2027-02-28T00:00:00.000Z' },
        ];
        async function openReset(onRedeem: (grantId: string) => Promise<PlanResetRedeemOutcome>, onClose = vi.fn()) {
            const chrome: { title?: unknown } = {};
            const screen = await renderScreen(
                <ModalChromeHost onChrome={(next) => { chrome.title = next && 'title' in next ? next.title : undefined; }}>{(setChrome) => (
                    <PlanUpgradeSheet setChrome={setChrome} onClose={onClose} mode="reset" planName="Pro"
                        meter={{ metric: 'hosted_ingress_events', used: 25_000, baseLimit: 25_000, granted: 0, limit: 25_000, remaining: 0 }}
                        expiresAt="2027-01-01T00:00:00.000Z" resets={resets} onRedeem={onRedeem} />
                )}</ModalChromeHost>,
            );
            return { screen, onClose, chrome };
        }

        it('says what one reset adds until when at no charge, and uses the soonest-to-lapse reset once', async () => {
            const onRedeem = vi.fn(async (): Promise<PlanResetRedeemOutcome> => ({
                kind: 'applied', meter: 'hosted_ingress_events', amount: 25_000, expiresAt: '2027-01-01T00:00:00.000Z' }));
            const { screen, onClose, chrome } = await openReset(onRedeem);
            const content = screen.getTextContent();
            expect(chrome.title).toBe('You’ve used this month’s inbound events');
            expect(content).toContain('Pro includes 25,000 a month. A reset adds another 25,000 until Dec 31, at no charge.');
            expect(content).toContain('+25,000');
            expect(content).toContain('Use a reset · 2 left');
            expect(screen.findHostByTestId('plan-reset-once')).not.toBeNull();
            // No purchase, so no legal terms on any platform.
            expect(screen.findAllByTestId('purchase-legal-terms')).toHaveLength(0);
            await act(async () => { await screen.pressByTestIdAsync('plan-reset-confirm'); });
            expect(onRedeem.mock.calls).toEqual([['grant-1']]);
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it('keeps the sheet open and says nothing was spent when the reset does not apply', async () => {
            const { screen, onClose } = await openReset(async () => ({ kind: 'refused', code: 'reset_token_expired' }));
            await act(async () => { await screen.pressByTestIdAsync('plan-reset-confirm'); });
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getTextContent()).toContain('The reset didn’t apply, so it wasn’t spent. Try again.');
        });

        it('stops loading and offers the retry when the reset cannot be asked, and the next press asks again', async () => {
            const onRedeem = vi.fn<(grantId: string) => Promise<PlanResetRedeemOutcome>>()
                .mockRejectedValueOnce(new Error('Home unreachable'))
                .mockResolvedValueOnce({ kind: 'applied', meter: 'hosted_ingress_events', amount: 25_000, expiresAt: '2027-01-01T00:00:00.000Z' });
            const { screen, onClose } = await openReset(onRedeem);

            await act(async () => { await screen.pressByTestIdAsync('plan-reset-confirm'); });

            expect(screen.findAllByTestId('plan-reset-confirm').some((node) => node.props.loading === true)).toBe(false);
            expect(screen.getTextContent()).toContain('The reset didn’t apply, so it wasn’t spent. Try again.');
            expect(onClose).not.toHaveBeenCalled();

            await act(async () => { await screen.pressByTestIdAsync('plan-reset-confirm'); });

            expect(onRedeem.mock.calls).toEqual([['grant-1'], ['grant-1']]);
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });
});
