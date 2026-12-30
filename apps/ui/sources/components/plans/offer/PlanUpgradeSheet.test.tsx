import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { Modal } from '@/modal';
import { SheetDismissProvider } from '@/modal/components/card/sheetDragDismiss';
import type { CustomModalChromeConfig } from '@/modal/types';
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
            <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={onClose} current={current} target={target} billedBy={null}
                intent={Platform.OS === 'web' && currentPlanId ? 'change' : 'purchase'} onConfirm={onConfirm} />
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

    it('keeps how it bills and the legal links beside the button on a phone sheet, before and during checkout', async () => {
        const columns = ladder(null);
        const published: { chrome: CustomModalChromeConfig | null } = { chrome: null };
        const screen = await renderScreen(
            <SheetDismissProvider isBottomSheet onDismiss={null}>
                <ModalChromeHost onChrome={(chrome) => { published.chrome = chrome; }}>{(setChrome) => (
                    <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={vi.fn()} billedBy={null} intent="purchase" onConfirm={async () => 'opened'}
                        current={columns.find((column) => column.current)!} target={columns.find((column) => column.id === 'pro')!} />
                )}</ModalChromeHost>
            </SheetDismissProvider>,
        );
        // The sheet's body scrolls under its footer, so only the footer is always in view.
        const footerLegalLinks = async () => {
            const chrome = published.chrome;
            const footer = await renderScreen(<SheetDismissProvider isBottomSheet onDismiss={null}>{chrome?.kind === 'card' ? chrome.footer : null}</SheetDismissProvider>);
            const found = ['purchase-legal-terms', 'purchase-legal-privacy'].map((id) => footer.findAllByTestId(id).length > 0);
            await footer.unmount();
            return found;
        };
        expect(await footerLegalLinks()).toEqual([true, true]);
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-confirm'); });
        expect(screen.findHostByTestId('plan-upgrade-check-again')).not.toBeNull();
        expect(await footerLegalLinks()).toEqual([true, true]);
        await screen.unmount();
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

    it.each([
        ['plan_ending', 'planSurface.planEnding'],
        ['plan_changed', 'planInterval.planChanged'],
    ] as const)('closes the confirmation after %s', async (outcome, message) => {
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const { screen, onClose } = await open('plus', vi.fn(async (): Promise<CheckoutOpenResult> => outcome));
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(alert).toHaveBeenCalledWith(t(message));
        alert.mockRestore();
        await screen.unmount();
    });

    it('announces when Plus fills after the applicant opens the checkout sheet', async () => {
        const columns = ladder(null);
        const current = columns.find((column) => column.current)!;
        const target = columns.find((column) => column.id === 'plus')!;
        const onClose = vi.fn();
        const published: { chrome: Parameters<NonNullable<React.ComponentProps<typeof ModalChromeHost>['onChrome']>>[0] } = { chrome: null };
        const screen = await renderScreen(
            <ModalChromeHost onChrome={(chrome) => { published.chrome = chrome; }}>{(setChrome) => (
                <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={onClose} current={current} target={target}
                    billedBy="Polar" intent="purchase" onConfirm={async () => 'plan_capacity_reached'} />
            )}</ModalChromeHost>,
        );

        await screen.pressByTestIdAsync('plan-upgrade-confirm');

        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain(t('planSurface.planFullRefusal'));
        expect(screen.findHostByTestId('plan-upgrade-error')?.props).toMatchObject({
            accessibilityRole: 'alert',
            accessibilityLiveRegion: 'polite',
        });
        // The body scrolls, so the refusal stands in the footer beside the button that was pressed.
        const chrome = published.chrome;
        const footer = await renderScreen(<SheetDismissProvider isBottomSheet onDismiss={null}>{chrome?.kind === 'card' ? chrome.footer : null}</SheetDismissProvider>);
        expect(footer.findHostByTestId('plan-upgrade-error')).not.toBeNull();
        await footer.unmount();
        await screen.unmount();
    });

    it('shows the signed-in billing estimate in its own currency', async () => {
        const columns = ladder('plus');
        const billing = { loadSwitchEstimate: async () => ({ amountMinor: 321, currency: 'eur' }) };
        const screen = await renderScreen(
            <PlanUpgradeSheet checkout={checkout} current={columns.find((column) => column.current)!} target={columns.find((column) => column.id === 'pro')!}
                {...billing} billedBy="Polar" intent="change" onClose={vi.fn()} onConfirm={async () => 'opened'} />,
        );
        await act(async () => { await Promise.resolve(); });
        expect(screen.findHostByTestId('plan-upgrade-due-today')).not.toBeNull();
        expect(screen.getTextContent()).toContain('€3.21');
        expect(screen.getTextContent()).toContain('Due today, before tax');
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

    it.each(['ios', 'android'] as const)('quotes only the actual Store amount for a paid upgrade on %s', async (os) => {
        Platform.OS = os;
        const columns = ladder('plus');
        const screen = await renderScreen(
            <PlanUpgradeSheet checkout={checkout} current={columns.find((column) => column.current)!} target={columns.find((column) => column.id === 'pro')!}
                intent="purchase" loadStorePrice={async () => 'CA$23.99'} billedBy={os === 'ios' ? 'App Store' : 'Google Play'}
                onClose={vi.fn()} onConfirm={async () => 'opened'} />,
        );
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('CA$23.99'));
            expect(screen.getTextContent()).not.toContain('$6.99');
            expect(screen.getTextContent()).not.toContain('from today');
        } finally { await screen.unmount(); }
    });

    it('keeps the limits beyond the printed facts behind "Compare all features", opened in place', async () => {
        const columns = buildPlanLadder({
            baseLimits: limits({ registeredPersistentMachinesMax: 15, concurrentInteractiveRuns: 30 }),
            plans: [plan('pro', 'Pro · Always-On', 1900, { sessionRetentionDays: 365, includedManagedServers: 3, registeredPersistentMachinesMax: 50, concurrentInteractiveRuns: 250 })],
            currentPlanId: null,
        });
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => (
                <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={vi.fn()} current={columns[0]!} target={columns[1]!} billedBy={null} intent="purchase"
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

        it('explains why a stale reset offer is refused while the Team pays for the usage', async () => {
            const { screen, onClose } = await openReset(async () => ({ kind: 'refused', code: 'reset_meter_team_paid' }));
            await act(async () => { await screen.pressByTestIdAsync('plan-reset-confirm'); });
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getTextContent()).toContain('Your Team pays for this usage.');
            expect(screen.getTextContent()).toContain('Your reset is still available for personal usage');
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

describe('PlanUpgradeSheet billing period', () => {
    const platformOS = Platform.OS;
    beforeEach(() => { Platform.OS = 'web'; });
    afterEach(() => { Platform.OS = platformOS; });

    const year = { interval: 'year', amountMinor: 6900, currency: 'usd' } as const;
    const columns = (currentPlanId: string | null) => ladder(currentPlanId).map((column) => column.id === 'plus' ? { ...column, yearlyPrice: year } : column);
    type Estimate = NonNullable<Awaited<ReturnType<NonNullable<Extract<React.ComponentProps<typeof PlanUpgradeSheet>, { current: unknown }>['loadSwitchEstimate']>>>>;
    async function openWith(currentPlanId: string | null, targetId: string, extra: Partial<Extract<React.ComponentProps<typeof PlanUpgradeSheet>, { current: unknown }>> = {}) {
        const ladderColumns = columns(currentPlanId);
        const onConfirm = vi.fn(async (): Promise<CheckoutOpenResult | 'changed'> => 'changed');
        const onClose = vi.fn();
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => (
                <PlanUpgradeSheet checkout={checkout} setChrome={setChrome} onClose={onClose} billedBy="Polar" intent={currentPlanId ? 'change' : 'purchase'} onConfirm={onConfirm}
                    current={ladderColumns.find((column) => column.current)!} target={ladderColumns.find((column) => column.id === targetId)!} {...extra} />
            )}</ModalChromeHost>,
        );
        await act(async () => { await Promise.resolve(); });
        return { screen, onConfirm, onClose };
    }
    const primary = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
        screen.root.findAll((node) => node.props.testID === 'plan-upgrade-confirm' && typeof node.props.title === 'string')[0]!.props;

    it('buys the period chosen in the sheet, starting from the one the page showed', async () => {
        const { screen, onConfirm } = await openWith(null, 'plus', { interval: 'year' });
        expect(screen.getTextContent()).toContain('$69');
        expect(primary(screen).title).toBe('Upgrade · $69/yr');
        await screen.pressByTestIdAsync('plan-upgrade-interval:month');
        expect(primary(screen).title).toBe('Upgrade · $6.99/mo');
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledWith('month');
        await screen.unmount();
    });

    it('uses the Home’s first charge in review and pending and keeps the recurring price separate', async () => {
        const loadCheckoutPrice = vi.fn(async () => ({ amountMinor: 350, currency: 'usd' }));
        const { screen } = await openWith(null, 'plus', { loadCheckoutPrice, onConfirm: async () => 'opened' });

        expect(primary(screen).title).toBe('Upgrade to Plus · $3.50');
        expect(screen.getTextContent()).toContain('$3.50');
        expect(screen.getTextContent()).toContain('$6.99');
        await screen.pressByTestIdAsync('plan-upgrade-interval:year');
        expect(primary(screen).title).toBe('Upgrade · $69/yr');
        expect(screen.getTextContent()).not.toContain('$3.50');
        await screen.pressByTestIdAsync('plan-upgrade-interval:month');
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-confirm'); });
        expect(screen.getTextContent()).toContain('$3.50');
        expect(screen.getTextContent()).toContain('$6.99');
        await screen.unmount();
    });

    it('keeps the normal price and explains a claimed friend discount when the Home cannot quote it', async () => {
        const { screen } = await openWith(null, 'plus', {
            loadCheckoutPrice: async () => ({ friendDiscountAtCheckout: true }),
            onConfirm: async () => 'opened',
        });
        expect(primary(screen).title).toBe('Upgrade · $6.99/mo');
        expect(screen.getTextContent()).toContain('Your friend discount is applied at checkout.');
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(screen.getTextContent()).toContain('Your friend discount is applied at checkout.');
        await screen.unmount();
    });

    it('asks for no period where the plan has one price', async () => {
        const { screen, onConfirm } = await openWith(null, 'pro', { interval: 'year' });
        expect(screen.findAllByTestId('plan-upgrade-interval:year')).toHaveLength(0);
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledWith('month');
        await screen.unmount();
    });

    it('says until when a dearer plan is charged today, and what every month costs after that', async () => {
        const { screen } = await openWith('plus', 'pro', {
            periodEnds: 'Jan 2, 2027', loadSwitchEstimate: async () => ({ amountMinor: 840, currency: 'usd' }),
        });
        expect(screen.getTextContent()).toContain('$8.40');
        expect(screen.getTextContent()).toContain('Prorated to Jan 2, 2027, then $19 every month.');
        await screen.unmount();
    });

    it('moves a plan to yearly only after showing what it costs today', async () => {
        let answer: (value: Estimate | null) => void = () => {};
        const loadSwitchEstimate = vi.fn(() => new Promise<Estimate | null>((resolve) => { answer = resolve; }));
        const { screen, onConfirm } = await openWith('plus', 'plus', { interval: 'year', billedInterval: 'month', loadSwitchEstimate });
        expect(loadSwitchEstimate).toHaveBeenCalledWith('year', expect.anything());
        expect(screen.findHostByTestId('plan-upgrade-changes')).toBeNull();
        expect(primary(screen).disabled).toBe(true);
        await act(async () => { answer({ amountMinor: 6_201, currency: 'usd' }); });
        expect(screen.getTextContent()).toContain('$62.01');
        expect(primary(screen).disabled).toBeFalsy();
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledWith('year');
        await screen.unmount();
    });

    it('moves a plan back to monthly from the day its year ends, with nothing to pay today', async () => {
        const { screen } = await openWith('plus', 'plus', {
            interval: 'month', billedInterval: 'year',
            loadSwitchEstimate: async () => ({ amountMinor: 0, currency: 'usd', startsAt: '2027-12-12T12:00:00.000Z' }),
        });
        const text = screen.getTextContent();
        expect(text).toContain('$0');
        expect(text).toMatch(/You keep yearly until .*2027/);
        expect(text).toMatch(/Then \$6\.99 every month from .*2027/);
        await screen.unmount();
    });

    it('does not describe an unavailable yearly price using the old plan’s monthly offer', async () => {
        const { screen } = await openWith('plus', 'pro', {
            current: ladder('plus').find((column) => column.current)!,
            interval: 'month', billedInterval: 'year',
            loadSwitchEstimate: async () => ({ amountMinor: 1240, currency: 'usd' }),
        });
        expect(screen.getTextContent()).toContain('$12.40');
        expect(screen.getTextContent()).not.toContain('$6.99/yr');
        await screen.unmount();
    });

    it('says a dearer plan is charged today when the amount is unknown, and that an ending plan renews again', async () => {
        let answer: (value: Estimate | null) => void = () => {};
        const loadSwitchEstimate = () => new Promise<Estimate | null>((resolve) => { answer = resolve; });
        const { screen, onConfirm } = await openWith('plus', 'pro', { loadSwitchEstimate, ending: true });
        expect(primary(screen).disabled).toBe(true);
        await act(async () => { answer(null); });
        expect(primary(screen).disabled).toBeFalsy();
        expect(screen.getTextContent()).toContain('charged today');
        expect(screen.getTextContent()).toContain('renews again');
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledWith('month', undefined, true);
        await screen.unmount();
    });

    it('cannot change the period when the price effect is unknown, and asks again on request', async () => {
        const loadSwitchEstimate = vi.fn(async (): Promise<Estimate | null> => null);
        const { screen, onConfirm } = await openWith('plus', 'plus', { interval: 'year', billedInterval: 'month', loadSwitchEstimate });
        expect(screen.findHostByTestId('plan-upgrade-error')).not.toBeNull();
        expect(screen.findAllByTestId('plan-upgrade-confirm')).toHaveLength(0);
        loadSwitchEstimate.mockResolvedValueOnce({ amountMinor: 6_201, currency: 'usd' });
        await act(async () => { await screen.pressByTestIdAsync('plan-upgrade-estimate-retry'); });
        expect(screen.findHostByTestId('plan-upgrade-error')).toBeNull();
        await screen.pressByTestIdAsync('plan-upgrade-confirm');
        expect(onConfirm).toHaveBeenCalledTimes(1);
        await screen.unmount();
    });
});
