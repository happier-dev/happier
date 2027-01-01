import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { accountDisplayProfileFixture, homeGovernanceProjectionFixture, homePlansFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerBoundary = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }));

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => routerBoundary,
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

const device = vi.hoisted(() => ({ phone: false }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return { ...actual, useDeviceType: () => device.phone ? 'phone' : actual.useDeviceType() };
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { Modal } = await import('@/modal');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { createServerAccountScope } = await import('@/sync/domains/scope/serverAccountScope');

// Import the real screens at collection, after the boundaries: a cold import inside a test body can outlast it.
const { HomeAdministrationBillingScreen } = await import('./HomeAdministrationBillingScreen');
const { HomeBillingDistributeResetsSheet } = await import('./HomeBillingDistributeResetsSheet');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const QUEUE_PATH = '/v1/home/billing/queue/list';
/** The Home's public plans: how the queue's plans are named. */
const PLANS_PATH = '/v1/plans';
const RESYNC_PATH = '/v1/home/billing/resync';
const PREVIEW_PATH = '/v1/home/billing/bulk/preview';
const APPLY_PATH = '/v1/home/billing/bulk/apply';

type Reason = 'provider_recovery' | 'duplicate_subscriptions' | 'past_due' | 'cancelling' | 'vault_lapsed' | 'grace' | 'near_limit';

const health = (overrides: Record<string, unknown> = {}) => ({
    lastVerifiedAt: '2026-12-05T09:10:00.000Z', statuses: ['active'], livePlanSubscriptionCount: 1,
    pastDue: false, cancelling: false, cancelAt: null, ...overrides,
});
const queueRow = (accountId: string, name: string, issueReasons: Reason[], overrides: Record<string, unknown> = {}) => ({
    accountId, homeRole: 'member', status: 'active', profile: accountDisplayProfileFixture(name),
    planId: 'pro', source: 'polar',
    provider: { state: 'verified', polar: health(), revenueCat: null },
    vault: { state: 'none', lapsedAt: null },
    graceEndsAt: null,
    issueReasons,
    ...overrides,
});

async function addHome(options: Readonly<{ plans: boolean; paid?: boolean; owner?: boolean }>): Promise<string> {
    const home = await harness.addHome({
        name: 'Happier Cloud', serverUrl: 'https://cloud.example', accountId: 'account-ada', plansEnabled: options.plans,
        // A Home that sells plans unless the case says it only has limits to show.
        paidPlansEnabled: options.paid ?? options.plans,
    });
    const projection = homeGovernanceProjectionFixture();
    harness.answer(home, GOVERNANCE_PATH, {
        body: options.owner === false
            ? { ...projection, viewer: { ...projection.viewer, homeRole: 'admin' },
                capabilities: { ...projection.capabilities, manageHomeSettings: false } }
            : projection,
    });
    harness.answer(home, PLANS_PATH, { body: homePlansFixture() });
    return home;
}

async function renderBilling(serverId: string, options?: Parameters<typeof renderScreen>[1]) {
    resetHomeGovernanceEngineForTests();
    return renderScreen(<HomeAdministrationBillingScreen serverId={serverId} />, options);
}

const ids = (screen: Awaited<ReturnType<typeof renderScreen>>) => collectRenderedTestIds(screen.tree.toJSON());

beforeEach(async () => {
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
    routerBoundary.push.mockReset();
});

afterEach(() => {
    standardCleanup();
    device.phone = false;
    vi.restoreAllMocks();
});

describe('HomeAdministrationBillingScreen', () => {
    it('reads plan names only when the queue has rows that use them', async () => {
        const home = await addHome({ plans: true });
        const freeRow = queueRow('gia', 'Gia Moretti', ['near_limit'], { planId: null, source: null });
        const paidRow = queueRow('pia', 'Pia Lund', ['past_due']);
        const plans = homePlansFixture();
        harness.answer(home, PLANS_PATH, {
            body: { ...plans, plans: plans.plans.map((plan) => plan.id === paidRow.planId
                ? { ...plan, name: 'Company Plan' } : plan) },
        });
        let items: readonly unknown[] = [];
        harness.answer(home, QUEUE_PATH, { select: () => ({ body: { items, nextCursor: null } }) });
        harness.answer(home, RESYNC_PATH, { body: { attempted: 0, changed: 0, failed: 0, recoveryNeeded: 0 } });

        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-empty'));
        const emptyReads = harness.requestsFor(PLANS_PATH).length;

        items = [freeRow];
        await screen.pressByTestIdAsync('home-billing-resync-all');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:gia'));
        const freeReads = harness.requestsFor(PLANS_PATH).length;

        items = [freeRow, paidRow];
        await screen.pressByTestIdAsync('home-billing-resync-all');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:pia'));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Company Plan'));
        expect(harness.requestsFor(PLANS_PATH)).toHaveLength(1);
        expect([emptyReads, freeReads]).toEqual([0, 0]);
    });

    it('filters the provider-recovery queue and keeps Resync all available after it clears', async () => {
        const home = await addHome({ plans: true });
        const recovery = queueRow('rui', 'Rui Costa', ['provider_recovery']);
        const grace = queueRow('gia', 'Gia Moretti', ['grace']);
        let reconciled = false;
        harness.answer(home, QUEUE_PATH, { select: (input) => {
            const filtered = (input as { issue?: Reason }).issue === 'provider_recovery';
            const items = filtered ? (reconciled ? [] : [recovery]) : (reconciled ? [grace] : [recovery, grace]);
            return { body: { items, nextCursor: null } };
        } });
        harness.answer(home, RESYNC_PATH, { select: () => {
            reconciled = true;
            return { body: { attempted: 1, changed: 1, failed: 0, recoveryNeeded: 0 } };
        } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:gia'));

        await screen.pressByTestIdAsync('home-billing-filter:provider_recovery');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:rui'));
        expect(ids(screen)).not.toContain('home-billing-row:gia');
        expect(harness.requestsFor(QUEUE_PATH).at(-1)?.input).toMatchObject({ issue: 'provider_recovery' });

        await screen.pressByTestIdAsync('home-billing-resync-all');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-empty'));
        expect(ids(screen)).toContain('home-billing-resync-all');
        expect(harness.requestsFor(RESYNC_PATH).map((request) => request.input)).toEqual([{ queue: true }]);
        await screen.pressByTestIdAsync('home-billing-filter:all');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:gia'));
        expect(ids(screen)).not.toContain('home-billing-row:rui');
    });

    it('shows on a phone that Resync all is still working', async () => {
        device.phone = true;
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [], nextCursor: null } });
        let finish = () => {};
        const answered = new Promise<void>((resolve) => { finish = resolve; });
        harness.answer(home, RESYNC_PATH, { respondAfter: answered, body: { attempted: 0, changed: 0, failed: 0, recoveryNeeded: 0 } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-empty-resync-all'));
        const busy = () => screen.findByTestId('home-billing-empty-resync-all')?.props.accessibilityState?.busy === true;
        expect(busy()).toBe(false);

        await act(async () => { screen.pressByTestId('home-billing-empty-resync-all'); });
        await waitForHomeGovernance(() => expect(harness.requestsFor(RESYNC_PATH)).toHaveLength(1));
        const whileWorking = busy();
        await act(async () => { finish(); });
        await waitForHomeGovernance(() => expect(busy()).toBe(false));
        expect(whileWorking).toBe(true);
    });

    it('puts each account in the section of its most urgent reason, most urgent section first', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [
            queueRow('gia', 'Gia Moretti', ['grace'], { graceEndsAt: Date.parse('2027-03-03T00:00:00Z') }),
            queueRow('dan', 'Dan Reyes', ['past_due', 'duplicate_subscriptions'], { provider: { state: 'verified', polar: health({ livePlanSubscriptionCount: 2 }), revenueCat: null } }),
            queueRow('pia', 'Pia Lund', ['past_due']),
        ], nextCursor: null } });

        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:dan'));

        expect(harness.requestsFor(QUEUE_PATH).map((request) => request.input)).toEqual([{ issuesOnly: true, includeCounts: true }]);
        const sections = ids(screen).filter((id) => id.startsWith('home-billing-section:'));
        expect(sections).toEqual([
            'home-billing-section:duplicate_subscriptions',
            'home-billing-section:past_due',
            'home-billing-section:grace',
        ]);
        const order = ids(screen).filter((id) => id.startsWith('home-billing-row:'));
        expect(order).toEqual(['home-billing-row:dan', 'home-billing-row:pia', 'home-billing-row:gia']);
        expect(screen.getTextContent()).toContain('homeGovernance.billing.queue.liveSubscriptions(count=2)');
        expect(ids(screen)).toContain('home-billing-resync:pia');
        expect(ids(screen)).not.toContain('home-billing-resync:gia');
    });

    it('reads the queue once when the page opens again for the same Account', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [queueRow('pia', 'Pia Lund', ['past_due'])], nextCursor: null } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:pia'));
        expect(harness.requestsFor(QUEUE_PATH)).toHaveLength(1);
        await act(async () => screen.tree.unmount());

        // The return visit shows the Home's last answer under the Account's own lifetime before this reader binds.
        const reopened = await renderScreen(<HomeAdministrationBillingScreen serverId={home} />);
        await waitForHomeGovernance(() => expect(ids(reopened)).toContain('home-billing-row:pia'));
        await act(async () => { await Promise.resolve(); });
        expect(harness.requestsFor(QUEUE_PATH)).toHaveLength(2);
    });

    it('asks for the issue counts once per queue load and keeps the chips across filter switches', async () => {
        const home = await addHome({ plans: true });
        const rui = queueRow('rui', 'Rui Costa', ['provider_recovery']);
        const gia = queueRow('gia', 'Gia Moretti', ['grace']);
        const counts = { all: 37, resyncable: 9, byIssue: { provider_recovery: 21, duplicate_subscriptions: 4, past_due: 3,
            cancelling: 2, vault_lapsed: 1, grace: 5, near_limit: 6, quota_unavailable: 0 } };
        harness.answer(home, QUEUE_PATH, { select: (input) => {
            const { issue, includeCounts } = input as { issue?: Reason; includeCounts?: boolean };
            const items = issue === 'provider_recovery' ? [rui] : issue === 'grace' ? [gia] : issue ? [] : [rui, gia];
            return { body: { items, nextCursor: null, ...(includeCounts ? { counts } : {}) } };
        } });
        harness.answer(home, RESYNC_PATH, { body: { attempted: 0, changed: 0, failed: 0, recoveryNeeded: 0 } });
        const counted = () => harness.requestsFor(QUEUE_PATH).filter((request) => (request.input as { includeCounts?: boolean }).includeCounts);
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:gia'));
        expect(screen.getTextContent()).toContain('37');

        for (const [id, row] of [['provider_recovery', 'rui'], ['grace', 'gia'], ['near_limit', null]] as const) {
            await screen.pressByTestIdAsync(`home-billing-filter:${id}`);
            await waitForHomeGovernance(() => expect(harness.requestsFor(QUEUE_PATH).at(-1)?.input).toMatchObject({ issue: id }));
            if (row) await waitForHomeGovernance(() => expect(ids(screen)).toContain(`home-billing-row:${row}`));
            else await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-empty'));
            // The chips still show every issue's number, read once with the first page.
            expect(screen.getTextContent()).toContain('37');
            expect(screen.getTextContent()).toContain('21');
        }
        expect(harness.requestsFor(QUEUE_PATH)).toHaveLength(4);
        expect(counted()).toHaveLength(1);

        // A reload is a new queue load: it asks again.
        await screen.pressByTestIdAsync('home-billing-filter:all');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:gia'));
        await screen.pressByTestIdAsync('home-billing-resync-all');
        await waitForHomeGovernance(() => expect(counted()).toHaveLength(2));
    });

    it('resyncs one account and reads the queue again', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [queueRow('pia', 'Pia Lund', ['past_due'])], nextCursor: null } });
        harness.answer(home, RESYNC_PATH, { body: { changed: true } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-resync:pia'));

        harness.answer(home, QUEUE_PATH, { body: { items: [], nextCursor: null } });
        await act(async () => { screen.pressByTestId('home-billing-resync:pia'); });

        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-empty'));
        // Nobody is left to filter; asking the provider about everyone is still one press away.
        expect(ids(screen).filter((id) => id.startsWith('home-billing-filter'))).toEqual([]);
        expect(ids(screen)).toContain('home-billing-resync-all');
        expect(harness.requestsFor(RESYNC_PATH).map((request) => request.input)).toEqual([{ accountId: 'pia' }]);
        expect(harness.requestsFor(QUEUE_PATH)).toHaveLength(2);
    });

    it('resyncs the selected account from its narrow row menu and refreshes the queue', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [
            queueRow('pia', 'Pia Lund', ['past_due']), queueRow('rui', 'Rui Silva', ['past_due']),
        ], nextCursor: null } });
        harness.answer(home, RESYNC_PATH, { body: { changed: true } });
        const screen = await renderBilling(home, {
            createNodeMock: () => ({
                getBoundingClientRect: () => ({ x: 200, y: 100, width: 32, height: 32, top: 100, left: 200, right: 232, bottom: 132 }),
                measureInWindow: (measure: (x: number, y: number, width: number, height: number) => void) => measure(200, 100, 32, 32),
            }),
        });
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-resync:rui'));

        // Measure the queue column, which can be narrow even in a wide window.
        const queue = screen.root.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function'
            && node.findAll(child => child.props.testID === 'home-billing-filter:all').length > 0
            && node.findAll(child => child.props.testID === 'home-billing-resync:rui').length > 0).at(-1)!;
        await act(async () => queue.props.onLayout({ nativeEvent: { layout: { width: 360 } } }));
        expect(ids(screen)).not.toContain('home-billing-resync:rui');

        harness.answer(home, QUEUE_PATH, { body: { items: [queueRow('pia', 'Pia Lund', ['past_due'])], nextCursor: null } });
        await screen.pressByTestIdAsync('home-billing-row-more:rui');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-resync:rui'));
        await screen.pressByTestIdAsync('home-billing-resync:rui');
        await waitForHomeGovernance(() => expect(ids(screen)).not.toContain('home-billing-row:rui'));
        expect(ids(screen)).toContain('home-billing-row:pia');
        expect(harness.requestsFor(RESYNC_PATH).map(request => request.input)).toEqual([{ accountId: 'rui' }]);
        expect(harness.requestsFor(QUEUE_PATH)).toHaveLength(2);
    });

    it('marks rows the providers could not confirm with when they last did', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [
            queueRow('rui', 'Rui Costa', ['provider_recovery'], { provider: { state: 'recovery_needed', polar: health(), revenueCat: null } }),
        ], nextCursor: null } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:rui'));

        expect(ids(screen)).toContain('home-billing-stale');
        // The banner owns the cause; the row says only when the provider last answered, once.
        const text = screen.getTextContent();
        expect(text.match(/homeGovernance\.billing\.queue\.asOf\(time=/g)).toHaveLength(1);
        const state = screen.tree.root.findAll((node) => node.props.testID === 'home-billing-state:rui'
            && typeof node.props.children === 'string')[0]!;
        expect(state.props.children).toMatch(/asOf\(time=/);
    });

    it('prints no state for a row the provider has never confirmed: its section says the cause, and Resync stays', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [
            queueRow('rui', 'Rui Costa', ['provider_recovery'], { provider: { state: 'recovery_needed', polar: null, revenueCat: null } }),
        ], nextCursor: null } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-row:rui'));

        expect(ids(screen)).toContain('home-billing-section:provider_recovery');
        expect(ids(screen)).not.toContain('home-billing-state:rui');
        expect(screen.getTextContent()).not.toMatch(/homeGovernance\.billing\.queue\.asOf\(/);
        expect(ids(screen)).toContain('home-billing-resync:rui');
    });

    it('keeps the queue it last read, with when, while the Home cannot answer', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [
            queueRow('rui', 'Rui Costa', ['provider_recovery'], { provider: { state: 'recovery_needed', polar: health(), revenueCat: null } }),
        ], nextCursor: null } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-stale-retry'));

        harness.answer(home, QUEUE_PATH, { status: 502, body: { error: 'bad gateway' } });
        await act(async () => { screen.pressByTestId('home-billing-stale-retry'); });

        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-offline'));
        expect(ids(screen)).toContain('home-billing-row:rui');
        expect(screen.getTextContent()).toMatch(/homeGovernance\.billing\.queue\.asOfTitle\(time=/);
    });

    it('withdraws the queue it last read when the Home refuses this Account', async () => {
        const home = await addHome({ plans: true });
        harness.answer(home, QUEUE_PATH, { body: { items: [
            queueRow('rui', 'Rui Costa', ['provider_recovery'], { provider: { state: 'recovery_needed', polar: health(), revenueCat: null } }),
        ], nextCursor: null } });
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-stale-retry'));

        harness.answer(home, QUEUE_PATH, { status: 403, body: { error: 'home_governance_forbidden' } });
        await act(async () => { screen.pressByTestId('home-billing-stale-retry'); });

        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-failed'));
        expect(ids(screen)).not.toContain('home-billing-row:rui');
        expect(ids(screen)).not.toContain('home-billing-offline');
    });

    it.each([
        ['an admin who does not own the Home', { plans: true, owner: false }, 'home-billing-forbidden'],
        ['a Home that sells no plans', { plans: false }, 'home-billing-unavailable'],
        ['a Self-Hosted Home with limits to show and nothing to sell', { plans: true, paid: false }, 'home-billing-unavailable'],
    ] as const)('asks nothing about billing for %s', async (_label, options, state) => {
        const home = await addHome(options);
        const screen = await renderBilling(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain(state));
        expect(harness.requestsFor(QUEUE_PATH)).toHaveLength(0);
        expect(harness.requestsFor(PLANS_PATH)).toHaveLength(0);
    });
});

describe('Distribute resets', () => {
    /** A refused press is said beside the button, where no scrolling can hide it. */
    const expectRefusalInFooter = async (setChrome: ReturnType<typeof vi.fn>) => {
        await waitForHomeGovernance(() => expect(setChrome.mock.calls.at(-1)?.[0]?.footer.props.status).toBeTruthy());
        const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0]?.footer);
        expect(ids(footer)).toContain('home-billing-bulk-message');
        await footer.unmount();
    };

    it('dismisses the near-limit reset without applying or reading the plan catalog', async () => {
        const home = await addHome({ plans: true });
        const scope = createServerAccountScope(home, 'account-ada')!;
        await harness.requireUiApproval(home, 'home.billing.bulk.apply');
        harness.answer(home, PREVIEW_PATH, { body: { matchCount: 312 } });
        const onClose = vi.fn();
        const setChrome = vi.fn();
        const screen = await renderScreen(
            <HomeBillingDistributeResetsSheet scope={scope} filter={{ nearLimit: true }} onViewActivity={vi.fn()}
                onClose={onClose} setChrome={setChrome} />,
        );
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.billing.bulk.matchCount(count=312)'));
        const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0]?.footer);
        await act(async () => { footer.findByTestId('home-billing-bulk-cancel')!.props.onPress(); });
        expect(onClose).toHaveBeenCalledOnce();
        expect(harness.requestsFor(PLANS_PATH)).toHaveLength(0);
        expect(harness.requestsFor(APPLY_PATH)).toHaveLength(0);
    });

    it.each(['continue', 'change amount'] as const)('handles an interrupted reset on reopening (%s)', async (choice) => {
        const home = await addHome({ plans: true });
        const scope = createServerAccountScope(home, 'account-ada')!;
        await harness.requireUiApproval(home, 'home.billing.bulk.apply');
        type Reset = { batchId: string; grant: { meter: string; amount: number }; note?: string };
        let interrupted: Reset | undefined;
        const completed = new Set<string>();
        harness.answer(home, PREVIEW_PATH, { select: () => ({ body: {
            matchCount: 312,
            ...(interrupted && !completed.has(interrupted.batchId) ? { unfinished: {
                batchId: interrupted.batchId, amount: interrupted.grant.amount, note: interrupted.note,
            } } : {}),
        } }) });
        harness.answer(home, APPLY_PATH, { select: (input) => {
            const reset = input as Reset;
            if (!interrupted) {
                interrupted = reset;
                return { status: 503, body: { error: 'unavailable' } };
            }
            if (!completed.has(reset.batchId) && reset.batchId === interrupted.batchId) {
                completed.add(reset.batchId);
                return { status: 503, body: { error: 'unavailable' } };
            }
            return { body: { batchId: reset.batchId, affectedCount: 312 } };
        } });
        const onClose = vi.fn();
        const setChrome = vi.fn();
        const open = () => renderScreen(
            <HomeBillingDistributeResetsSheet scope={scope} filter={{ nearLimit: true }} onViewActivity={vi.fn()}
                onClose={onClose} setChrome={setChrome} />,
        );
        const field = (screen: Awaited<ReturnType<typeof open>>, name: 'amount' | 'note') =>
            screen.tree.findAll((node) => node.props?.testID === `home-billing-bulk-${name}`
                && typeof node.props?.onChangeText === 'function')[0]!;
        const pressFooter = async (action: 'apply' | 'cancel') => {
            const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0]?.footer);
            await act(async () => { footer.findByTestId(`home-billing-bulk-${action}`)!.props.onPress(); });
            await footer.unmount();
        };

        const first = await open();
        await waitForHomeGovernance(() => expect(first.getTextContent()).toContain('homeGovernance.billing.bulk.matchCount(count=312)'));
        await act(async () => {
            field(first, 'amount').props.onChangeText('2');
            field(first, 'note').props.onChangeText('Outage recovery');
        });
        await pressFooter('apply');
        await expectRefusalInFooter(setChrome);
        expect(interrupted).toMatchObject({ grant: { amount: 2 }, note: 'Outage recovery' });
        await pressFooter('cancel');
        expect(onClose).toHaveBeenCalledOnce();
        await first.unmount();

        const reopened = await open();
        await waitForHomeGovernance(() => expect(field(reopened, 'amount').props.value).toBe('2'));
        expect(field(reopened, 'note').props.value).toBe('Outage recovery');
        expect(ids(reopened)).toContain('home-billing-bulk-unfinished');
        if (choice === 'change amount') {
            await act(async () => { field(reopened, 'amount').props.onChangeText('3'); });
            expect(ids(reopened)).not.toContain('home-billing-bulk-unfinished');
            expect(reopened.getTextContent()).toContain('homeGovernance.billing.bulk.unfinishedNew(amount=2)');
            await pressFooter('apply');
            await waitForHomeGovernance(() => expect(ids(reopened)).toContain('home-billing-bulk-result'));
            const next = harness.requestsFor(APPLY_PATH).at(-1)?.input as Reset;
            expect(next.grant.amount).toBe(3);
            expect(next.batchId).not.toBe(interrupted!.batchId);
        } else {
            await pressFooter('apply');
            await expectRefusalInFooter(setChrome);
            await pressFooter('apply');
            await waitForHomeGovernance(() => expect(ids(reopened)).toContain('home-billing-bulk-result'));
            expect(harness.requestsFor(APPLY_PATH).map(request => request.input)).toEqual([
                interrupted, interrupted, interrupted,
            ]);
        }
        await reopened.unmount();
    });

    it('counts who the filter matches, then applies once per reset with one batch id across a retry', async () => {
        const home = await addHome({ plans: true });
        const scope = createServerAccountScope(home, 'account-ada')!;
        harness.answer(home, PREVIEW_PATH, { body: { matchCount: 312 } });
        await harness.requireUiApproval(home, 'home.billing.bulk.apply');
        const confirmation = vi.mocked(Modal.confirm);
        confirmation.mockClear();
        const showModal = vi.mocked(Modal.show);
        showModal.mockClear();
        let applies = 0;
        harness.answer(home, APPLY_PATH, { select: (input) => {
            applies += 1;
            return applies === 1
                ? { status: 503, body: { error: 'unavailable' } }
                : { body: { batchId: (input as { batchId: string }).batchId, affectedCount: 312 } };
        } });
        const setChrome = vi.fn();
        const screen = await renderScreen(
            <HomeBillingDistributeResetsSheet scope={scope} filter={{ planId: 'pro', nearLimit: true }} onViewActivity={vi.fn()}
                onClose={vi.fn()} setChrome={setChrome} />,
        );
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.billing.bulk.matchCount(count=312)'));
        expect(harness.requestsFor(PREVIEW_PATH).at(-1)?.input).toMatchObject({ filter: { planId: 'pro', nearLimit: true } });
        expect(harness.requestsFor(PLANS_PATH)).toHaveLength(1);

        // The amount field as a person types into it (the shared field's own text callback).
        const amountField = screen.tree.findAll((node) => node.props?.testID === 'home-billing-bulk-amount'
            && typeof node.props?.onChangeText === 'function')[0]!;
        await act(async () => { amountField.props.onChangeText('2'); });
        const pressApply = async () => {
            const footer = setChrome.mock.calls.at(-1)?.[0]?.footer as React.ReactElement;
            const footerScreen = await renderScreen(footer);
            await act(async () => { footerScreen.findByTestId('home-billing-bulk-apply')?.props.onPress(); });
            await footerScreen.unmount();
        };
        expect(harness.requestsFor(APPLY_PATH)).toHaveLength(0);
        await pressApply();
        await expectRefusalInFooter(setChrome);
        expect(harness.requestsFor(APPLY_PATH)).toHaveLength(1);
        expect(confirmation).not.toHaveBeenCalled();
        expect(showModal).not.toHaveBeenCalled();
        await pressApply();
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-billing-bulk-result'));
        // The result is a receipt of what everyone got, in the sheet.
        expect(ids(screen)).toContain('home-billing-bulk-result-facts');
        expect(screen.getTextContent()).toContain('+2');

        const sent = harness.requestsFor(APPLY_PATH).map((request) => request.input as { batchId: string; filter: unknown; grant: unknown });
        expect(sent).toHaveLength(2);
        expect(sent[0]).toMatchObject({ filter: { planId: 'pro', nearLimit: true }, grant: { meter: expect.any(String), amount: expect.any(Number) } });
        expect(sent[1]!.batchId).toBe(sent[0]!.batchId);
        await screen.unmount();
    });
});
