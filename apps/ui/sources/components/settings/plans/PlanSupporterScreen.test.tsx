import * as React from 'react';
import { ServerRetentionCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/serverRetentionCapabilities';
import { retentionFeatures } from '@/dev/testkit/fixtures/retentionFeatures';

import { SUPPORTER_RING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { Dimensions, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BACKUP_VAULT_CHECKOUT_EMAIL_PATH, type AccountPlanResponseV1, type PlanDefinitionV1 } from '@happier-dev/protocol';
import { SESSION_RETENTION_SUMMARY_PATH_V1 } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import { BILLING_PLAN_CANCEL_PATH_V1, BILLING_PLAN_CHANGE_PATH_V1, BillingPlanChangeInputV1Schema, SERVER_MONITOR_ADD_ON_PACK_SIZE } from '@happier-dev/protocol/plans/accountPlanV1';
import { SUPPORTER_PROFILE_PATH_V1 } from '@happier-dev/protocol/plans/supporterV1';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { AccountAvatar } from '@/components/account/AccountAvatar';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { useResolvedSettingsPageCatalog } from '@/components/settings/catalog/runtime/useResolvedSettingsPageCatalog';
import { resolveCompactAppDestinations, resolveDestinationRefFromHref } from '@/components/appShell/destinations/compactAppDestinationCatalog';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { CreditsScreen } from '@/components/settings/credits/CreditsScreen';
import { createDeferred, renderHook, renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storage';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { formatBackupVaultSubscription, formatMinorAmount, formatPlanDate, formatStorageBytes } from '@/components/plans/planSurfaceCopy';
import { getAccountPlanEntry, invalidateAccountPlan, refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { resetLeavingSessionsResourceForTests } from '@/sync/domains/session/retention/leavingSessionsResource';
import { loadEffectiveHomeViewState, updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, setActiveServer, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { SUPPORTER_PASS_STYLE_IDS } from '@/sync/domains/settings/registry/local/supporterPassStyleSetting';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { PlanHistoryBody, PlanHistorySection } from './PlanHistorySection';
import { t } from '@/text';
import { FINANCES_URL, readCostsCovered } from '@/sync/api/supporters/readCostsCovered';
import { PlanSupporterScreen } from './PlanSupporterScreen';

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});
// The modal host and the system browser are the boundaries: the thank-you opens as a modal, and a
// plan checkout opens in the browser.
const modal = vi.hoisted(() => ({ alert: null as null | import('vitest').Mock, show: null as null | { mock: { calls: Array<[{ component: React.ComponentType<Record<string, unknown>>; props?: Record<string, unknown> }]> } }, hide: null as null | import('vitest').Mock,
    confirm: null as null | import('vitest').Mock }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const mock = createModalModuleMock();
    modal.alert = mock.spies.alert as never;
    modal.show = mock.spies.show as never;
    modal.hide = mock.spies.hide as never;
    modal.confirm = mock.spies.confirm as never;
    return mock.module;
});
const openBrowser = vi.hoisted(() => vi.fn(async (_url: string) => true));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: openBrowser }));


const limits = (sessions: number | null, subagents: number | null, pins: number | null) => ({
    sessionRetentionDays: sessions,
    subagentRetentionDays: subagents,
    toolOutputRetentionDays: null,
    pinnedSessions: pins,
    artifactStorageBytes: null,
});
const price = (amountMinor: number) => ({ interval: 'month' as const, amountMinor, currency: 'usd', checkoutUrl: 'https://buy.example.test/x' });

function freeOnCloud(plans: AccountPlanResponseV1['offers'] extends infer O ? O extends { plans: infer P } ? P : never : never): AccountPlanResponseV1 {
    return {
        plan: null,
        limits: limits(60, 7, 50),
        usage: { pinnedSessions: 31, artifactStorageBytes: null },
        supporter: { active: false, since: null, number: null, recurringSince: null },
        supporterRing: false,
        offers: {
            plans,
            baseLimits: limits(60, 7, 50),
            graceDays: 90,
            teams: null,
            supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd', presets: { monthly: [300, 500], once: [1000] } },
            portalUrl: null,
        },
    };
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
/** The page's pass blocks and its settings group, top to bottom, as painted. */
const blockOrder = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
    const ids = ['plan-member-block', 'plan-supporter-block', 'supporter-offer-block', 'plan-contributor-block', 'plan-supporter-ring'];
    const painted = ids.flatMap((id) => screen.findAllHostsByTestId(id).map((node) => ({ id, node })));
    const all = screen.root.findAll(() => true);
    return painted.sort((a, b) => all.indexOf(a.node) - all.indexOf(b.node)).map(({ id }) => id)
        .filter((id, index, list) => list.indexOf(id) === index);
};
/** The Contributor block's resolved layout direction. */
const contributorDirection = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
    Object.assign({}, ...[screen.findHostByTestId('plan-contributor-block')?.props.style].flat(Infinity).filter(Boolean)).flexDirection;
/** How many pass style pickers the page shows. */
const stylePickers = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllHostsByTestId(`supporter-pass-style:${SUPPORTER_PASS_STYLE_IDS[0]}`).length;
const texts = (root: { findAll: (predicate: (node: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ props: { children?: unknown } }> }) =>
    root.findAll((node) => node.type === 'Text').map((node) => node.props.children).flat(Infinity).filter((value) => typeof value === 'string').join(' | ');

/** Presses the one Backup Vault row and hosts the sheet it opens, footer included. */
async function openVaultSheet(screen: Awaited<ReturnType<typeof renderScreen>>, onClose = () => {}) {
    const opened = modal.show!.mock.calls.length;
    await screen.pressByTestIdAsync('plan-add-on-vault');
    const call = modal.show!.mock.calls[opened];
    if (!call) throw new Error('the Backup Vault row opened no sheet');
    const [{ component: Sheet, props }] = call;
    return renderScreen(<ModalChromeHost>{(setChrome) => <Sheet {...props} setChrome={setChrome} onClose={onClose} />}</ModalChromeHost>);
}

function publishPlansFeatures(serverId: string, paid: boolean, supporter = true, retention = false) {
    const features = createRootLayoutFeaturesResponse({
        features: { plans: { enabled: true, paid: { enabled: paid } }, supporter: { enabled: supporter } },
    });
    if (retention) {
        features.capabilities.retention = ServerRetentionCapabilitiesSchema.parse(retentionFeatures(Date.now(), 60).capabilities.retention);
    }
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    return features;
}

describe('PlanSupporterScreen', () => {
    let respond: () => Response | Promise<Response>;
    let leaving: () => Response;
    let summary: () => Response;
    let planReads = 0;
    let lastPlanPath = '';

    it('does not request a plan from Dev Purchases when the Home hides Plans and Supporter', async () => {
        const { default: PurchasesDevScreen } = await import('@/app/(app)/dev/purchases');
        const { serverId } = getActiveServerSnapshot();
        const features = createRootLayoutFeaturesResponse({
            features: { plans: { enabled: false }, supporter: { enabled: false } },
        });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        respond = () => new Response('{}', { status: 404 });

        const screen = await renderScreen(<PurchasesDevScreen />);
        try {
            await flush();
            expect(planReads).toBe(0);
            expect(screen.getTextContent()).not.toContain('Refresh Purchases');
            expect(screen.getTextContent()).not.toContain('No active paid plan');
        } finally {
            await screen.unmount();
        }
    });

    it('does not count a history-only Plan as current in Dev Purchases', async () => {
        const { default: PurchasesDevScreen } = await import('@/app/(app)/dev/purchases');
        const base = freeOnCloud([]);
        const paid = { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 0, 12), renews: true, graceEndsAt: null, overdue: false } as const;
        respond = () => Response.json({ ...base, plan: paid });
        const screen = await renderScreen(<PurchasesDevScreen />);
        const item = (title: string) => screen.findAllByType(Item).find(node => node.props.title === title);
        try {
            await vi.waitFor(() => expect(item('Plan')?.props.detail).toBe('Plus'));
            await pressTestInstanceAsync(item('Log Offerings'), 'Log Offerings');
            expect(item('Current Plan')?.props.detail).toBe('Plus');
            respond = () => Response.json({ ...base, plan: { ...paid, renews: false, graceEndsAt: Date.UTC(2027, 2, 1) } });
            await pressTestInstanceAsync(item('Refresh Purchases'), 'Refresh Purchases');
            await vi.waitFor(() => expect(getAccountPlanEntry().data?.plan?.graceEndsAt).toBe(Date.UTC(2027, 2, 1)));
            expect(item('Plan')?.props.detail).toBe('Free');
            expect(item('Current Plan')?.props.detail).toBe('None');
        } finally {
            await screen.unmount();
        }
    });

    it.each([404, 503])('distinguishes a cold Dev Purchases failure (%s) from a ready Free plan and permits retry', async (status) => {
        const { default: PurchasesDevScreen } = await import('@/app/(app)/dev/purchases');
        respond = () => new Response('{}', { status });
        const screen = await renderScreen(<PurchasesDevScreen />);
        try {
            await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe(status === 404 ? 'unavailable' : 'error'));
            expect(screen.getTextContent()).not.toContain('No active paid plan');
            expect(screen.getTextContent()).not.toContain('Inactive');
            respond = () => Response.json(freeOnCloud([]));
            const refresh = screen.findAllByType(Item).find(node => node.props.title === 'Refresh Purchases');
            await pressTestInstanceAsync(refresh, 'Refresh Purchases');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('No active paid plan'));
            expect(screen.getTextContent()).toContain('Free');
            expect(planReads).toBe(2);
        } finally {
            await screen.unmount();
        }
    });

    it.each([true, false])('uses plans.paid=%s for the ladder on a custom Home URL', async (paid) => {
        await upsertAndActivateServer({ serverUrl: 'https://qa-plans.example.test' });
        publishPlansFeatures(getActiveServerSnapshot().serverId, paid);
        // Keep offers identical so the paid decision, rather than a local price scan, decides.
        respond = () => Response.json(freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] }]));
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await vi.waitFor(() => expect(planReads).toBeGreaterThan(0));
        await flush();
        expect(texts(screen.root as never)).toContain(paid ? 'You’re on ' : 'Support Happier');
        expect(screen.findAllHostsByTestId('plan-ladder').length > 0).toBe(paid);
        expect(screen.findAllHostsByTestId('plan-funding-entry').length > 0).toBe(paid);
        await screen.unmount();
        const catalog = await renderHook(() => useResolvedSettingsPageCatalog());
        try {
            expect(catalog.getCurrent().search(t('planSurface.funding.title'))
                .some(result => result.route === SETTINGS_ROUTES.planFunding)).toBe(paid);
        } finally {
            await catalog.unmount();
        }
    });

    it.each([true, false])('waits on the focused Home before opening or forwarding a Funding deep link (paid=%s)', async (paid) => {
        const { WorkspaceRouteBody } = await import('@/app/(app)/settings/plan/funded');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const selectedHome = await homes.addHome({ name: 'Selected Home', serverUrl: 'https://selected-funding.example.test' });
        const pendingHome = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused-funding.example.test' });
        publishPlansFeatures(selectedHome, true);
        const previousView = loadEffectiveHomeViewState();
        const previousActive = getActiveServerSnapshot().serverId;
        const answer = createDeferred<void>();
        const features = createRootLayoutFeaturesResponse({
            features: { plans: { enabled: true, paid: { enabled: paid } }, supporter: { enabled: true } },
        });
        const deferredFeatures = { respondAfter: answer.promise, body: features };
        homes.answer(pendingHome, '/v1/features', deferredFeatures);
        homes.answer(pendingHome, '/v1/features/authenticated', deferredFeatures);
        homes.answer(pendingHome, '/v1/account/plan', { body: freeOnCloud([]) });
        const replace = vi.fn();
        const selection = await updateEffectiveHomeViewState(state => ({
            ...state, activeTargetKind: 'server', activeTargetId: selectedHome,
        }), { scope: 'device' });
        await setActiveServer({ serverId: pendingHome });
        const screen = await renderScreen(
            <DestinationInstanceContext.Provider value={{
                tabId: 'funding', ref: { kind: 'settings', params: { pageId: 'planFunding' } }, pathname: SETTINGS_ROUTES.planFunding,
                focused: true, visible: true, isFocused: () => true,
                navigation: { replace, push: () => {}, back: () => {} },
            }}>
                <WorkspaceRouteBody />
            </DestinationInstanceContext.Provider>,
        );
        try {
            const featureReads = () => homes.requests.filter(request => request.serverId === pendingHome
                && (request.path === '/v1/features' || request.path === '/v1/features/authenticated'));
            await vi.waitFor(() => expect(featureReads()).toHaveLength(1));
            expect(replace).not.toHaveBeenCalled();
            expect(screen.findByTestId('plan-funding-screen')).toBeNull();

            await act(async () => answer.resolve());
            if (paid) {
                await vi.waitFor(() => expect(screen.findByTestId('plan-funding-screen')).not.toBeNull());
                expect(replace).not.toHaveBeenCalled();
            } else {
                await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(SETTINGS_ROUTES.plan));
            }
            expect(featureReads()).toHaveLength(1);
        } finally {
            answer.resolve();
            await screen.unmount();
            await setActiveServer({ serverId: previousActive });
            await updateEffectiveHomeViewState(() => previousView ?? { ...selection, activeTargetKind: null, activeTargetId: null }, { scope: 'device' });
            await homes.reset();
        }
    });

    it.each([false, true])('opens Account Storage directly from the neutral Plans header on a base-only Home (phone=%s)', async (phone) => {
        await upsertAndActivateServer({ serverUrl: 'https://qa-plans.example.test' });
        const { serverId } = getActiveServerSnapshot();
        publishPlansFeatures(serverId, false, false);
        const base = freeOnCloud([]);
        respond = () => Response.json({
            ...base,
            offers: { ...base.offers!, supporter: null },
        });
        const { WorkspaceRouteBody: PlansRoute } = await import('@/app/(app)/settings/plan');
        const push = vi.fn();
        const screen = await renderScreen(
            <DestinationInstanceHost
                tabId="plans"
                ref={{ kind: 'settings', params: { pageId: 'plan' } }}
                pathname={SETTINGS_ROUTES.plan}
                focused visible phone={phone}
                navigation={{ push, replace: () => {}, back: () => {} }}
            >
                <PlansRoute />
            </DestinationInstanceHost>,
        );
        try {
            await vi.waitFor(() => expect(planReads).toBe(1));
            expect(screen.getTextContent()).toContain(t('planSurface.titlePlans'));
            expect(screen.getTextContent()).not.toContain(t('planSurface.titleSupport'));
            expect(screen.findByTestId('plan-ladder')).toBeNull();
            expect(screen.findByTestId('page-header-actions.trigger')).toBeNull();
            await screen.pressByTestIdAsync('plan-account-storage');
            expect(push.mock.calls.map(([href]) => href)).toEqual([SETTINGS_ROUTES.storage]);
        } finally {
            await screen.unmount();
        }
    });

    it.each([61, null])('shows only history facts on a base-only Home with a file limit and unlimited retention (pin limit=%s)', async (pinLimit) => {
        await upsertAndActivateServer({ serverUrl: 'https://qa-plans.example.test' });
        publishPlansFeatures(getActiveServerSnapshot().serverId, false);
        const base = freeOnCloud([]);
        const configured = { ...limits(null, null, pinLimit), artifactStorageBytes: 2_000_000_000 };
        respond = () => Response.json({
            ...base,
            limits: configured,
            usage: { artifactStorageBytes: 1_000_000_000, pinnedSessions: 31 },
            offers: { ...base.offers!, baseLimits: configured, supporter: null },
        });
        let retentionReads = 0;
        leaving = summary = () => {
            retentionReads += 1;
            return new Response('{}', { status: 404 });
        };
        const screen = await renderScreen(<PlanHistorySection />);
        await vi.waitFor(() => expect(planReads).toBe(1));
        await flush();
        const shown = screen.getTextContent();
        // The page's Artifact limit row states stored files; with no pin limit either, the card leaves with its heading.
        expect(shown).not.toMatch(/\b[12]\sGB\b/);
        expect(screen.findAllHostsByTestId('plan-history-stats')).toHaveLength(pinLimit === null ? 0 : 1);
        expect(shown.includes(t('planSurface.selfHistoryTitle'))).toBe(pinLimit !== null);
        if (pinLimit !== null) expect(shown).toContain(String(pinLimit));
        expect(screen.findAllHostsByTestId('plan-export-everything').length).toBeGreaterThan(0);
        expect(retentionReads).toBe(0);
        expect(planReads).toBe(1);
        expect(lastPlanPath).toBe('/v1/account/plan');
        await screen.unmount();
    });

    it.each(['off', 'allowed'] as const)('uses the Account Action policy (%s) when the thank-you enables the Supporter ring', async (policy) => {
        const { SupporterThanksForAccount } = await import('@/components/plans/offer/SupporterThanks');
        const { settleFirstSupporterRing } = await import('@/sync/domains/purchases/settleFirstSupporterRing');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const accountId = 'supporter-thanks-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Supporter Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true, paidPlansEnabled: true,
            credentials: { token: createServedHomeAccountToken(accountId, true) },
        });
        const previousScopes = { profileScope: storage.getState().profileScope, settingsScope: storage.getState().settingsScope };
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { body: {
            ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null },
        } });
        const ringRequests: unknown[] = [];
        homes.answer(serverId, 'PUT /v1/account/supporter/ring', { select: input => {
            ringRequests.push(input);
            return { body: { visible: true, hasPublishedPublicProfile: true } };
        } });
        try {
            await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', policy);
            const scope = captureActiveServerAccountScopeLifetime();
            if (!scope) throw new Error('Expected the signed Supporter Home');
            // The ring is written once the Account plan shows the pass number, as after a real purchase.
            await refreshAccountPlan();
            const ringSettlement = settleFirstSupporterRing(createDefaultActionExecutor(), scope, true);
            const screen = await renderScreen(<SupporterThanksForAccount editionLabel="Supporter" profileName={null} onClose={() => {}} scope={scope} ringSettlement={ringSettlement} />);
            try {
                if (policy === 'off') {
                    await vi.waitFor(() => expect(
                        ringRequests.length > 0 || screen.getTextContent().includes(t('planSurface.ringFailed')),
                    ).toBe(true));
                    expect(ringRequests).toEqual([]);
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('planSurface.ringFailed')));
                } else {
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('planSurface.thanksPublicProfileRingHint')));
                    expect(ringRequests).toEqual([{ visible: true, includePublicProfile: true }]);
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            await homes.reset();
            storage.setState(previousScopes);
        }
    });

    it('honors the Account Action policy before changing the Supporter ring', async () => {
        const accountId = 'supporter-ring-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Supporter Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true, paidPlansEnabled: true,
            credentials: { token: createServedHomeAccountToken(accountId, true) },
        });
        const previousScopes = { profileScope: storage.getState().profileScope, settingsScope: storage.getState().settingsScope };
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { body: {
            ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null },
        } });
        const ringRequests: unknown[] = [];
        homes.answer(serverId, 'PUT /v1/account/supporter/ring', { select: input => {
            ringRequests.push(input);
            return { body: { visible: true } };
        } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-supporter-ring')).toBeTruthy());
            await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', 'off');
            await screen.pressByTestIdAsync('plan-supporter-ring');
            expect(ringRequests).toEqual([]);

            await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', 'allowed');
            await screen.pressByTestIdAsync('plan-supporter-ring');
            await vi.waitFor(() => expect(ringRequests).toEqual([{ visible: true }]));
            await screen.unmount();
        } finally {
            await homes.reset();
            storage.setState(previousScopes);
        }
    });

    it('updates both Supporter ring switches and the avatar from Account Profile without re-reading Plan', async () => {
        const { SupporterThanksForAccount } = await import('@/components/plans/offer/SupporterThanks');
        const accountId = 'supporter-ring-profile-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Supporter Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true, paidPlansEnabled: true,
            credentials: { token: createServedHomeAccountToken(accountId, true) },
        });
        const binding = await activateStorageAccountScope({ serverId, accountId });
        const previousProfile = storage.getState().profile;
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        let planReads = 0;
        homes.answer(serverId, '/v1/account/plan', { select: () => {
            planReads += 1;
            return { body: {
                ...freeOnCloud([]),
                supporter: { active: true, since: 1, number: 7, recurringSince: null },
            } };
        } });
        homes.answer(serverId, 'PUT /v1/account/supporter/ring', {
            body: { visible: true, hasPublishedPublicProfile: false },
        });
        try {
            await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', 'allowed');
            storage.setState({ profile: { ...previousProfile, supporterRingVisible: false } });
            const scope = captureActiveServerAccountScopeLifetime();
            if (!scope) throw new Error('Expected the signed Supporter Home');
            const screen = await renderScreen(
                <>
                    <AccountAvatar id={accountId} size={24} />
                    <PlanSupporterScreen plans supporter />
                    <SupporterThanksForAccount editionLabel="Supporter" profileName={null} onClose={() => {}} scope={scope} />
                </>,
            );
            try {
                const switches = () => screen.root.findAllByType(Switch)
                    .filter(node => node.props.testID === 'plan-supporter-ring-switch')
                    .map(node => node.props.value);
                await vi.waitFor(() => expect(switches()).toEqual([false, false]));
                expect(screen.findByTestId('account-avatar-supporter-ring')).toBeNull();

                await act(async () => {
                    storage.setState({ profile: { ...previousProfile, supporterRingVisible: true } });
                });
                expect(screen.findByTestId('account-avatar-supporter-ring')).toBeTruthy();
                expect(switches()).toEqual([true, true]);

                await act(async () => {
                    storage.setState({ profile: { ...previousProfile, supporterRingVisible: false } });
                });
                expect(switches()).toEqual([false, false]);
                expect(screen.findByTestId('account-avatar-supporter-ring')).toBeNull();
                expect(planReads).toBe(1);
            } finally {
                await screen.unmount();
            }
        } finally {
            storage.setState({ profile: previousProfile });
            binding.dispose();
            await homes.reset();
        }
    });

    it.each([true, false])('reveals the Credits search result for a Supporter (%s) without eagerly reading the Cloud profile', async (isSupporter) => {
        const accountId = 'cloud-credits-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Happier Cloud', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true, paidPlansEnabled: true,
            credentials: { token: createServedHomeAccountToken(accountId, true) },
        });
        const binding = await activateStorageAccountScope({ serverId, accountId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const plan = freeOnCloud([]);
        let planReads = 0;
        let profileReads = 0;
        homes.answer(serverId, '/v1/account/plan', { select: () => {
            planReads += 1;
            return { body: {
                ...plan, offers: { ...plan.offers!, billingReference: 'account' },
                supporter: isSupporter ? { active: true, since: 1, number: 7, recurringSince: null } : plan.supporter,
            } };
        } });
        homes.answer(serverId, `GET ${SUPPORTER_PROFILE_PATH_V1}`, { select: () => {
            profileReads += 1;
            return { body: { publicName: 'Ada Mercer', label: false } };
        } });
        const writes: unknown[] = [];
        homes.answer(serverId, `PATCH ${SUPPORTER_PROFILE_PATH_V1}`, { select: input => {
            writes.push(input);
            return { body: { ok: true } };
        } });
        try {
            const catalog = await renderHook(() => useResolvedSettingsPageCatalog());
            const route = () => catalog.getCurrent().search(t('planSurface.creditsOptInTitle'))
                .find(candidate => candidate.setting?.anchor === 'plan.supporterCredits')?.route;
            let href: string;
            try {
                await vi.waitFor(() => expect(catalog.getCurrent().presentationStatus).toBe('ready'));
                expect(route()).toBe('/settings/plan?setting=plan.supporterCredits');
                href = route()!;
            } finally {
                await catalog.unmount();
            }
            const destinations = resolveCompactAppDestinations({ pages: [], builtins: {
                externalSessions: false, inbox: false, workflows: false, friends: false,
            } });
            const destination = resolveDestinationRefFromHref(destinations, href);
            if (!destination) throw new Error('Expected the published Credits setting destination');
            const screen = await renderScreen(
                <DestinationInstanceContext.Provider value={{
                    tabId: 'plans', ref: destination, pathname: '/settings/plan',
                    focused: true, visible: true, isFocused: () => true, stackOwned: true,
                }}>
                    <PlanSupporterScreen plans supporter />
                </DestinationInstanceContext.Provider>,
            );
            try {
                if (!isSupporter) {
                    await vi.waitFor(() => expect(planReads).toBe(1));
                    expect(screen.findByTestId('plan-supporter-credits')).toBeNull();
                    expect(screen.findByTestId('plan-supporter-perks-availability')).toBeTruthy();
                    await vi.waitFor(() => expect(screen.findHostByTestId('setting-reveal.plan.supporterPerks')).toBeTruthy());
                    expect(profileReads).toBe(0);
                    const beforeOffer = modal.show!.mock.calls.length;
                    await screen.pressByTestIdAsync('plan-supporter-perks-availability');
                    expect(modal.show!.mock.calls).toHaveLength(beforeOffer + 1);
                    return;
                }
                await vi.waitFor(() => expect(screen.findByTestId('plan-supporter-credits')).toBeTruthy());
                await flush();
                expect(screen.findHostByTestId('setting-reveal.plan.supporterCredits')).toBeTruthy();
                expect({ planReads, profileReads }).toEqual({ planReads: 1, profileReads: 0 });
                expect(screen.findAllByTestId('plan-supporter-credits-switch')).toHaveLength(0);

                await screen.pressByTestIdAsync('plan-supporter-credits');
                const toggle = () => screen.root.find((node) => node.props.testID === 'plan-supporter-credits-switch'
                    && typeof node.props.onValueChange === 'function');
                await vi.waitFor(() => expect(toggle().props.value).toBe(true));
                const name = screen.root.find((node) => node.props.testID === 'plan-supporter-credits-name'
                    && typeof node.props.onChangeText === 'function');
                expect(name.props.value).toBe('Ada Mercer');
                expect({ planReads, profileReads }).toEqual({ planReads: 1, profileReads: 1 });

                await act(async () => { toggle().props.onValueChange(false); });
                await vi.waitFor(() => expect(toggle().props.value).toBe(false));
                expect(writes).toEqual([{ publicName: null, publicLink: null }]);
                expect(screen.findAllByTestId('plan-supporter-credits-name')).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it('refreshes an invalidated Plans quota only when the retained pane is presented again', async () => {
        respond = () => Response.json(freeOnCloud([]));
        const page = (presented: boolean) => (
            <DestinationInstanceHost
                tabId="plans"
                ref={{ kind: 'settings', params: { pageId: 'plan' } }}
                pathname={SETTINGS_ROUTES.plan}
                focused={false}
                visible={presented}
                stackOwned
            >
                <PlanSupporterScreen plans supporter={false} />
            </DestinationInstanceHost>
        );
        const screen = await renderScreen(page(true));
        try {
            await vi.waitFor(() => expect(planReads).toBe(1));
            await screen.update(page(false));
            await act(async () => invalidateAccountPlan());
            await flush();
            expect(planReads).toBe(1);

            await screen.update(page(true));
            await vi.waitFor(() => expect(planReads).toBe(2));
        } finally {
            await screen.unmount();
        }
    });

    const platformOS = Platform.OS;
    let offerAccountBinding: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;

    async function bindOfferAccount() {
        offerAccountBinding = await activateStorageAccountScope({
            serverId: getActiveServerSnapshot().serverId,
            accountId: 'plans-offer-account',
        });
    }

    beforeEach(async () => {
        // Hosted checkout is the web and desktop path; that is where the plan buttons exist.
        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        resetLeavingSessionsResourceForTests();
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        const features = publishPlansFeatures(getActiveServerSnapshot().serverId, true);
        planReads = 0;
        lastPlanPath = '';
        leaving = () => new Response('{}', { status: 404 });
        summary = () => new Response('{}', { status: 404 });
        setRuntimeFetch(async (input) => {
            if (String(input).endsWith('/v1/features')) return Response.json(features);
            if (String(input).replace(/\?.*$/, '').endsWith('/v1/account/plan')) {
                planReads += 1;
                const url = new URL(String(input));
                lastPlanPath = url.pathname + url.search;
                return respond();
            }
            if (String(input).includes('/v2/sessions/leaving')) return leaving();
            if (String(input).includes('/v2/sessions/retention-summary')) return summary();
            return new Response('{}', { status: 200 });
        });
    });

    afterEach(() => {
        offerAccountBinding?.dispose();
        offerAccountBinding = undefined;
        Platform.OS = platformOS;
        resetRuntimeFetch();
    });

    it('honors a stored Backup Vault offer dismissal for its exact checkout', async () => {
        const accountId = 'vault-offer-dismissal-account';
        const checkoutId = '8e6d11a5-a9e1-4f2c-8d55-300a20f21746';
        const otherCheckout = '8e6d11a5-a9e1-4f2c-8d55-300a20f21747';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Checkout Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { body: freeOnCloud([]) });
        const reads: string[] = [];
        for (const id of [checkoutId, otherCheckout]) {
            homes.answer(serverId, BACKUP_VAULT_CHECKOUT_EMAIL_PATH.replace(':checkoutId', id), { select: () => {
                reads.push(id);
                return { body: { email: null } };
            } });
        }
        const key = `ui-state:plan-offer-dismissals-v1:vault-checkout-email-offered:${serverAccountScopedResourceKey({ accountId, serverId }, checkoutId)}`;
        getPersistenceStorage().set(key, 'true');
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} vaultCheckoutId={checkoutId} />);
            await flush();
            await screen.update(<PlanSupporterScreen plans supporter={false} vaultCheckoutId={otherCheckout} />);
            await vi.waitFor(() => expect(reads).toContain(otherCheckout));
            expect(reads).toEqual([otherCheckout]);
            await screen.unmount();
        } finally {
            getPersistenceStorage().delete(key);
            binding.dispose();
        }
    });

    it.each(['play', 'polar', 'vault'] as const)('opens both billed destinations on the web with %s and App Store', async (second) => {
        const accountId = 'multiple-bills';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const plan = freeOnCloud([]);
        const period = { endsAt: Date.now() + 86_400_000, renews: true, overdue: false };
        plan.plan = { ...period, id: 'pro', name: 'Pro', via: 'account', source: second === 'polar' ? 'polar' : 'app_store', graceEndsAt: null };
        plan.personalSubscriptions = [
            { ...period, id: 'plus', name: 'Plus', source: 'app_store' },
            ...(second === 'vault' ? [] : [{ ...period, id: 'entry', name: 'Entry', source: second }]),
        ];
        plan.offers = { ...plan.offers!, billingReference: 'account' };
        homes.answer(serverId, 'GET /v1/account/plan', { body: {
            ...plan,
            ...(second === 'vault' ? { backupVaultSubscription: { storageBytes: 100_000_000_000, endsAt: period.endsAt, renews: true } } : {}),
        } });
        const portal = 'https://billing.example.test/personal-portal';
        homes.answer(serverId, 'POST /v1/billing/portal', { body: { url: portal } });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        let sheet: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await vi.waitFor(() => expect(screen.findByTestId('plan-member-name')).toBeTruthy());
            openBrowser.mockClear();
            await screen.pressByTestIdAsync(second === 'polar' ? 'plan-manage-personal-app_store-plus' : 'plan-manage');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenLastCalledWith('https://apps.apple.com/account/subscriptions'));
            if (second === 'vault') {
                sheet = await openVaultSheet(screen);
                await sheet.pressByTestIdAsync('plan-manage-vault');
            } else await screen.pressByTestIdAsync(second === 'play' ? 'plan-manage-personal-play-entry' : 'plan-manage');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenLastCalledWith(
                second === 'play' ? 'https://play.google.com/store/account/subscriptions' : portal,
            ));
            expect(openBrowser).toHaveBeenCalledTimes(2);
            if (second === 'vault') expect(screen.getTextContent())
                .toContain(t('planSurface.planRenewsOn', { date: formatPlanDate(period.endsAt) }));
        } finally {
            await sheet?.unmount();
            await screen.unmount();
            binding.dispose();
            await homes.reset();
        }
    });

    it.each([
        [{ status: 'changed' }, 'vaultChangeChanged'],
        [{ status: 'unchanged' }, 'vaultChangeUnchanged'],
        [{ status: 'changed', vaultChange: 'resumed' }, 'vaultChangeResumed'],
        [{ status: 'changed', vaultChange: 'scheduled' }, 'vaultChangeScheduled'],
    ] as const)('leads a Vault-only payer to web billing and says what a new size did: %j', async (answer, copy) => {
        const accountId = 'vault-only';
        const offerId = 'backup_vault:vault_100gb';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const free = freeOnCloud([]);
        const endsAt = Date.now() + 86_400_000;
        const replacesSubscription = 'vaultChange' in answer && answer.vaultChange === 'resumed';
        let subscriptionId = 'vaultChange' in answer ? 'sub_vault_shown' : undefined;
        homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: {
            ...free,
            backupVaultSubscription: { storageBytes: 500_000_000_000, endsAt, renews: false,
                ...(subscriptionId && { subscriptionId }) },
            offers: { ...free.offers!, billingReference: 'account',
                backupVault: [{ offerId, storageBytes: 100_000_000_000, amountMinor: 600, currency: 'usd', region: 'eu-central-003' },
                    { offerId: 'backup_vault:vault_1tb', storageBytes: 1_000_000_000_000, amountMinor: 2900, currency: 'usd', region: 'eu-central-003' }] },
        } }) });
        const portal = 'https://billing.example.test/personal-portal';
        homes.answer(serverId, 'POST /v1/billing/portal', { body: { url: portal } });
        homes.answer(serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'polar_subscription_active' } });
        homes.answer(serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { select: () => {
            if (replacesSubscription && subscriptionId === 'sub_vault_shown') {
                subscriptionId = 'sub_vault_replacement';
                return { status: 409, body: { error: 'plan_changed' } };
            }
            return { body: answer };
        } });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        let sheet: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatStorageBytes(500_000_000_000)));
            expect(screen.findByTestId('plan-manage-billing')).toBeNull();
            sheet = await openVaultSheet(screen);
            // The size held and its end stand before any other size is chosen, and nothing can be pressed for it yet.
            expect(sheet.getTextContent()).toContain(t('planSurface.planEndsLine', { date: formatPlanDate(endsAt) }));
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            openBrowser.mockClear();
            await sheet.pressByTestIdAsync('plan-manage-vault');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledExactlyOnceWith(portal));
            modal.confirm!.mockResolvedValueOnce(true);
            modal.alert!.mockClear();
            await sheet.pressByTestIdAsync(`backup-vault-size:${offerId}`);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            if (replacesSubscription) {
                await vi.waitFor(() => expect(sheet!.getTextContent()).toContain(t('planInterval.planChanged')));
                expect(modal.alert).not.toHaveBeenCalled();
                expect(homes.requestsFor(BILLING_PLAN_CHANGE_PATH_V1)).toHaveLength(1);
                modal.confirm!.mockResolvedValueOnce(true);
                await sheet.pressByTestIdAsync('backup-vault-confirm');
            }
            await vi.waitFor(() => expect(modal.alert!.mock.calls)
                .toEqual([[t('planSurface.addOnVaultTitle'), t(`planSurface.${copy}`)]]));
            expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(0);
            // The confirmation says that an ending subscription renews again; the Home gets that yes.
            expect(modal.confirm!.mock.lastCall?.[1]).toContain(t('planSurface.vaultChangeNote'));
            expect(homes.requestsFor(BILLING_PLAN_CHANGE_PATH_V1).map(({ input }) => input))
                .toEqual([
                    { offerId, renewalShown: true, ...('vaultChange' in answer ? { vaultSubscriptionId: 'sub_vault_shown' } : {}) },
                    ...(replacesSubscription ? [{ offerId, renewalShown: true, vaultSubscriptionId: 'sub_vault_replacement' }] : []),
                ]);
        } finally {
            await sheet?.unmount();
            await screen.unmount();
            binding.dispose();
            await homes.reset();
        }
    });

    it('dismisses an unconfirmed Vault resize only after the requested size appears and keeps a portal failure', async () => {
        const accountId = 'vault-resize-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const free = freeOnCloud([]);
        const offerId = 'backup_vault:vault_500gb';
        const targetBytes = 500_000_000_000;
        let subscription = {
            subscriptionId: 'sub_vault_resize', storageBytes: 100_000_000_000,
            endsAt: Date.UTC(2027, 0, 15), renews: true,
        };
        homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: {
            ...free, backupVaultSubscription: subscription,
            offers: { ...free.offers, billingReference: 'account', backupVault: [
                { offerId: 'backup_vault:vault_100gb', storageBytes: 100_000_000_000, amountMinor: 500, currency: 'usd' },
                { offerId, storageBytes: targetBytes, amountMinor: 1500, currency: 'usd' },
            ] },
        } }) });
        homes.answer(serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'polar_subscription_active' } });
        homes.answer(serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { status: 503, body: { error: 'plan_change_unconfirmed' } });
        homes.answer(serverId, 'POST /v1/billing/portal', { status: 503, body: { error: 'provider_unavailable' } });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        let sheet: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatBackupVaultSubscription(subscription)));
            sheet = await openVaultSheet(screen);
            modal.confirm!.mockResolvedValueOnce(true);
            await sheet.pressByTestIdAsync(`backup-vault-size:${offerId}`);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(sheet?.getTextContent()).toContain(t('planSurface.planChangeUnconfirmed')));
            expect(homes.requestsFor(BILLING_PLAN_CHANGE_PATH_V1).map(({ input }) => input)).toEqual([
                { offerId, renewalShown: true, vaultSubscriptionId: subscription.subscriptionId },
            ]);

            subscription = { ...subscription, endsAt: Date.UTC(2027, 1, 15) };
            await act(async () => { await refreshAccountPlan(); });
            expect(sheet.getTextContent()).toContain(formatBackupVaultSubscription(subscription));
            expect(sheet.findByTestId('backup-vault-error')).toBeTruthy();
            expect(sheet.findByTestId('backup-vault-confirm')).toBeTruthy();

            subscription = { ...subscription, storageBytes: targetBytes };
            await act(async () => { await refreshAccountPlan(); });
            expect(sheet.getTextContent()).toContain(formatBackupVaultSubscription(subscription));
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            expect.soft(sheet.findByTestId('backup-vault-error')).toBeNull();

            await sheet.pressByTestIdAsync('plan-manage-vault');
            await vi.waitFor(() => expect(sheet?.getTextContent()).toContain(t('planSurface.manageOpenFailed')));
            subscription = { ...subscription, storageBytes: 100_000_000_000 };
            await act(async () => { await refreshAccountPlan(); });
            expect(sheet.getTextContent()).toContain(formatBackupVaultSubscription(subscription));
            expect(sheet.getTextContent()).toContain(t('planSurface.manageOpenFailed'));
        } finally {
            await sheet?.unmount();
            await screen.unmount();
            binding.dispose();
            await homes.reset();
        }
    });

    it('says the planned smaller Vault size and takes it back by keeping the present one', async () => {
        const accountId = 'vault-planned-size';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const free = freeOnCloud([]);
        const small = { offerId: 'backup_vault:vault_100gb', storageBytes: 100_000_000_000, amountMinor: 500, currency: 'usd' };
        const large = { offerId: 'backup_vault:vault_500gb', storageBytes: 500_000_000_000, amountMinor: 1500, currency: 'usd' };
        const endsAt = Date.UTC(2027, 0, 30);
        const renewing = { subscriptionId: 'sub_vault_planned', storageBytes: large.storageBytes, endsAt, renews: true };
        let subscription: NonNullable<AccountPlanResponseV1['backupVaultSubscription']> = renewing;
        homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: {
            ...free, backupVaultSubscription: subscription,
            offers: { ...free.offers, billingReference: 'account', backupVault: [small, large] },
        } }) });
        homes.answer(serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'polar_subscription_active' } });
        let unconfirmed = true;
        const ending = { ...renewing, renews: false };
        const plannedSize = { nextStorageLimitBytes: small.storageBytes };
        let endsBeforeChange = false;
        let sizeChangesBeforeKeep = false;
        const dismissal = createDeferred<boolean>();
        const confirmation = createDeferred<boolean>();
        homes.answer(serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { select: (input) => {
            if (unconfirmed) return { status: 503, body: { error: 'plan_change_unconfirmed' } };
            if (sizeChangesBeforeKeep) {
                subscription = { ...renewing, storageBytes: small.storageBytes };
                return { status: 409, body: { error: 'plan_changed' } };
            }
            if (endsBeforeChange) {
                endsBeforeChange = false;
                subscription = ending;
            }
            if (subscription.renews === false) {
                if (!BillingPlanChangeInputV1Schema.parse(input).renewalShown) {
                    return { status: 409, body: { error: 'plan_ending' } };
                }
                subscription = renewing;
                return { body: { status: 'changed', vaultChange: 'resumed' } };
            }
            subscription = renewing;
            return { body: { status: 'changed' } };
        } });
        const line = t('planSurface.vaultSheet.plannedLine', {
            size: formatStorageBytes(small.storageBytes), date: formatPlanDate(endsAt), current: formatStorageBytes(large.storageBytes),
        });
        const publish = async (next: typeof subscription) => {
            subscription = next;
            await act(async () => { await refreshAccountPlan(); });
        };
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        let sheet: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const row = () => screen.getTextContent(screen.findByTestId('plan-add-on-vault')!);
            await vi.waitFor(() => expect(row()).toContain(formatBackupVaultSubscription(renewing)));
            sheet = await openVaultSheet(screen);
            expect(sheet.getTextContent()).not.toContain(t('planSurface.vaultSheet.planned'));
            // A smaller size the Home could not confirm yet is settled once the plan carries it as planned.
            modal.confirm!.mockResolvedValueOnce(true);
            await sheet.pressByTestIdAsync(`backup-vault-size:${small.offerId}`);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(sheet?.findByTestId('backup-vault-error')).toBeTruthy());

            await publish({ ...renewing, nextStorageLimitBytes: small.storageBytes });
            expect(row()).toContain(line);
            expect(sheet.getTextContent()).toContain(line);
            expect(sheet.findByTestId('backup-vault-error')).toBeNull();
            expect(sheet.getTextContent(sheet.findByTestId(`backup-vault-size:${small.offerId}`)!)).toContain(t('planSurface.vaultSheet.planned'));
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();

            const keep = t('planSurface.vaultSheet.keepSize', { size: formatStorageBytes(large.storageBytes) });
            await sheet.pressByTestIdAsync(`backup-vault-size:${large.offerId}`);
            expect(sheet.getTextContent()).toContain(keep);
            await sheet.pressByTestIdAsync(`backup-vault-size:${small.offerId}`);
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();

            const confirmations = modal.confirm!.mock.calls.length;
            modal.alert!.mockClear();
            await sheet.pressByTestIdAsync(`backup-vault-size:${large.offerId}`);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(sheet?.findByTestId('backup-vault-error')).toBeTruthy());
            unconfirmed = false;
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(sheet?.getTextContent()).toContain(formatBackupVaultSubscription(renewing)));
            expect(row()).toContain(formatBackupVaultSubscription(renewing));
            expect(sheet.getTextContent()).not.toContain(line);
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            expect(modal.confirm!.mock.calls).toHaveLength(confirmations);
            expect(modal.alert).not.toHaveBeenCalled();
            const requests = () => homes.requestsFor(BILLING_PLAN_CHANGE_PATH_V1).map(({ input }) => input);
            const keepInput = { offerId: large.offerId, vaultSubscriptionId: renewing.subscriptionId };
            expect.soft(requests()).toEqual([
                { ...keepInput, offerId: small.offerId, renewalShown: true },
                { ...keepInput, intervalChange: 'keep' },
                { ...keepInput, intervalChange: 'keep' },
            ]);

            await publish({ ...renewing, ...plannedSize });
            await sheet.pressByTestIdAsync(`backup-vault-size:${large.offerId}`);
            expect(sheet.getTextContent()).toContain(keep);
            endsBeforeChange = true;
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(requests()).toHaveLength(4));
            expect.soft(requests().at(-1)).toEqual({ ...keepInput, intervalChange: 'keep' });
            expect(modal.confirm!.mock.calls).toHaveLength(confirmations);
            await vi.waitFor(() => expect(sheet?.getTextContent()).toContain(t('planSurface.planEnding')));
            expect(sheet.getTextContent()).toContain(formatBackupVaultSubscription(ending));
            expect(row()).toContain(formatBackupVaultSubscription(ending));
            expect(sheet.getTextContent()).not.toContain(line);
            expect(sheet.getTextContent()).toContain(t('planSurface.vaultSheet.renew', { price: `${formatMinorAmount(1500, 'usd')}${t('planSurface.perMonthShort')}` }));
            expect(modal.alert).not.toHaveBeenCalled();

            await publish({ ...ending, ...plannedSize });
            modal.confirm!.mockImplementationOnce(() => dismissal.promise);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(modal.confirm!.mock.calls).toHaveLength(confirmations + 1));
            expect(modal.confirm!.mock.lastCall?.[1]).toContain(t('planSurface.vaultChangeNote'));
            expect(requests()).toHaveLength(4);
            await act(async () => dismissal.resolve(false));
            expect(requests()).toHaveLength(4);
            expect(sheet.getTextContent()).toContain(formatBackupVaultSubscription(ending));

            modal.confirm!.mockImplementationOnce(() => confirmation.promise);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(modal.confirm!.mock.calls).toHaveLength(confirmations + 2));
            expect(requests()).toHaveLength(4);
            await act(async () => confirmation.resolve(true));
            await vi.waitFor(() => expect(sheet?.getTextContent()).toContain(formatBackupVaultSubscription(renewing)));
            expect(row()).toContain(formatBackupVaultSubscription(renewing));
            expect(getAccountPlanEntry().data?.backupVaultSubscription).toEqual(renewing);
            expect(requests().slice(4)).toEqual([{ ...keepInput, renewalShown: true }]);
            expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(0);

            await publish({ ...renewing, ...plannedSize });
            await sheet.pressByTestIdAsync(`backup-vault-size:${large.offerId}`);
            sizeChangesBeforeKeep = true;
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(sheet?.findByTestId('backup-vault-error')).toBeTruthy());
            expect.soft(requests().at(-1)).toEqual({ ...keepInput, intervalChange: 'keep' });
            expect(sheet.getTextContent()).toContain(formatBackupVaultSubscription(subscription));
            expect(row()).toContain(formatBackupVaultSubscription(subscription));
            expect(sheet.getTextContent()).not.toContain(line);
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
        } finally {
            dismissal.resolve(false);
            confirmation.resolve(false);
            await sheet?.unmount();
            await screen.unmount();
            binding.dispose();
            await homes.reset();
        }
    });

    it('reviews the current Vault when another device subscribes after Plans opens', async () => {
        const accountId = 'stale-vault-plan';
        const offerId = 'backup_vault:vault_500gb';
        const subscription = { subscriptionId: 'sub_vault_from_second_device', storageBytes: 100_000_000_000,
            endsAt: Date.UTC(2027, 0, 15), renews: false };
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const free = freeOnCloud([]);
        const withoutVault: AccountPlanResponseV1 = { ...free, offers: { ...free.offers!, billingReference: 'account',
            backupVault: [{ offerId, storageBytes: 500_000_000_000, amountMinor: 1500, currency: 'usd', region: 'eu-central-003' }] } };
        let plan = withoutVault;
        homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: plan }) });
        homes.answer(serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'polar_subscription_active' } });
        homes.answer(serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { body: { status: 'changed' } });

        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        const confirmation = createDeferred<boolean>();
        let sheet: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('from $15/mo'));
            sheet = await openVaultSheet(screen);
            expect(sheet.findByTestId('plan-manage-vault')).toBeNull();

            plan = { ...withoutVault, backupVaultSubscription: subscription };
            modal.confirm!.mockClear();
            modal.confirm!.mockImplementationOnce(() => confirmation.promise);
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledOnce());
            const review = modal.confirm!.mock.lastCall?.[1];
            expect.soft(review).toContain(formatStorageBytes(subscription.storageBytes));
            expect.soft(review).toContain(t('planSurface.planEndsLine', { date: formatPlanDate(subscription.endsAt) }));
            expect.soft(sheet.findByTestId('plan-manage-vault')).toBeTruthy();
            expect(homes.requestsFor(BILLING_PLAN_CHANGE_PATH_V1)).toHaveLength(0);

            await act(async () => confirmation.resolve(true));
            await vi.waitFor(() => expect(homes.requestsFor(BILLING_PLAN_CHANGE_PATH_V1).map(({ input }) => input)).toEqual([
                { offerId, renewalShown: true, vaultSubscriptionId: subscription.subscriptionId },
            ]));
        } finally {
            confirmation.resolve(false);
            await sheet?.unmount();
            await screen.unmount();
            binding.dispose();
            await homes.reset();
        }
    });

    it.each([
        'verified email', 'unverified email', 'pending receipt and unverified email', 'settled receipt before Vault publication',
        'failed check before Vault publication', 'refused receipt', 'ended subscription', 'subscription ends before retry',
    ] as const)(
        'checks a returning Backup Vault checkout once with %s',
        async (scenario) => {
            const accountId = 'vault-return-account';
            const checkoutId = '9e6d11a5-a9e1-4f2c-8d55-300a20f21746';
            const email = 'vault@example.test';
            const homes = createHomeGovernanceHarness();
            installHomeGovernanceBoundaries(homes);
            const serverId = await homes.addHome({
                name: 'Checkout Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
                accountEncryptionMode: 'plain', currentAccount: true, active: true,
            });
            const binding = await activateStorageAccountScope({ accountId, serverId });
            const features = publishPlansFeatures(serverId, true);
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            const free = freeOnCloud([]);
            const plan: AccountPlanResponseV1 = { ...free, offers: { ...free.offers!, billingReference: 'account', backupVault: [
                { offerId: 'backup_vault:vault_100gb', storageBytes: 100_000_000_000, amountMinor: 500, currency: 'usd', region: 'eu-central-003' },
            ] } };
            const paidVault = {
                subscriptionId: 'sub_returned_vault', storageBytes: 100_000_000_000,
                endsAt: Date.UTC(2027, 0, 15), renews: true,
            };
            let subscription: AccountPlanResponseV1['backupVaultSubscription'];
            homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: { ...plan, backupVaultSubscription: subscription } }) });
            const mailbox = createDeferred<void>();
            const receipt = createDeferred<void>();
            const emailUnverified = scenario === 'unverified email' || scenario === 'pending receipt and unverified email';
            const emailPath = BACKUP_VAULT_CHECKOUT_EMAIL_PATH.replace(':checkoutId', checkoutId);
            homes.answer(serverId, emailPath, emailUnverified
                ? { body: { email }, respondAfter: mailbox.promise }
                : { status: 404, body: { error: 'checkout_unavailable' } });
            const matchesCheckout = (input: unknown) => !!input && typeof input === 'object' && 'checkoutId' in input
                && input.checkoutId === checkoutId;
            const failedCheck = scenario === 'failed check before Vault publication';
            const endsOnRetry = scenario === 'subscription ends before retry';
            const waitingForVault = scenario === 'pending receipt and unverified email' || scenario === 'settled receipt before Vault publication'
                || failedCheck || endsOnRetry;
            let laterReceipt = false;
            homes.answer(serverId, 'POST /v1/billing/refresh', {
                select: (input) => {
                    if (failedCheck) return { respondAfter: receipt.promise, status: 503, body: { error: 'provider_unavailable' } };
                    if (waitingForVault && !laterReceipt) {
                        return { respondAfter: receipt.promise, body: { ok: true, checkoutReceipt: {
                            status: scenario === 'pending receipt and unverified email' ? 'pending' : 'settled',
                        } } };
                    }
                    if (scenario === 'refused receipt') {
                        return { body: { ok: true, checkoutReceipt: { status: 'refused', reason: 'checkout_failed' } } };
                    }
                    if (scenario === 'ended subscription' || endsOnRetry) {
                        return { body: { ok: true, checkoutReceipt: { status: 'settled' }, backupVaultCheckoutEnded: true } };
                    }
                    if (matchesCheckout(input)) subscription = paidVault;
                    return { body: { ok: true, checkoutReceipt: { status: 'settled' } } };
                },
            });
            const confirmation = createDeferred<boolean>();
            if (emailUnverified) modal.confirm!.mockImplementationOnce(() => confirmation.promise);
            const opened = modal.show!.mock.calls.length;
            const confirmations = modal.confirm!.mock.calls.length;
            let leavePlans = () => {};
            const replace = vi.fn((_href: unknown) => leavePlans());
            function Destination() {
                const [focused, setFocused] = React.useState(true);
                leavePlans = () => setFocused(false);
                return (
                    <DestinationInstanceHost
                        tabId="plans"
                        ref={{ kind: 'settings', params: { pageId: 'plan' } }}
                        pathname={SETTINGS_ROUTES.plan}
                        focused={focused} visible={focused}
                        navigation={{ push: () => {}, replace, back: () => {} }}
                    >
                        <PlanSupporterScreen plans supporter={false} vaultCheckoutId={checkoutId} />
                    </DestinationInstanceHost>
                );
            }
            const screen = await renderScreen(<Destination />);
            let sheet: Awaited<ReturnType<typeof renderScreen>> | undefined;
            try {
                await vi.waitFor(() => expect(homes.requestsFor('/v1/billing/refresh').map(({ input }) => input)).toEqual([{ checkoutId }]));
                if (waitingForVault) {
                    const row = () => screen.findByTestId('plan-add-on-vault');
                    await vi.waitFor(() => expect(row()).toBeTruthy());
                    expect(row()?.props.onPress).toBeUndefined();
                    expect(screen.getTextContent(row()!)).toContain(t('planSurface.vaultSheet.confirming'));
                    expect(screen.getTextContent(row()!)).not.toContain('from $5/mo');
                    expect(modal.show!.mock.calls).toHaveLength(opened);

                    await act(async () => receipt.resolve());
                    await vi.waitFor(() => expect(row()?.props.onPress).toBeTypeOf('function'));
                    expect(screen.getTextContent(row()!)).not.toContain('from $5/mo');
                    expect(modal.show!.mock.calls).toHaveLength(opened);
                    const dismiss = vi.fn();
                    sheet = await openVaultSheet(screen, dismiss);
                    expect(sheet.findByTestId('backup-vault-check-again')).toBeTruthy();
                    expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
                    expect(sheet.getTextContent()).not.toContain('$5/mo');

                    await sheet.pressByTestIdAsync('backup-vault-pending-cancel');
                    expect(dismiss).toHaveBeenCalledOnce();
                    await sheet.unmount();
                    sheet = await openVaultSheet(screen);
                    expect(sheet.findByTestId('backup-vault-check-again')).toBeTruthy();
                    expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
                    expect(homes.requestsFor('/v1/billing/refresh').map(({ input }) => input)).toEqual([{ checkoutId }]);

                    if (!emailUnverified) {
                        laterReceipt = true;
                        if (failedCheck) {
                            expect(sheet.getTextContent()).toContain(t('planSurface.vaultSheet.confirmingLead'));
                            expect(sheet.getTextContent()).toContain(t('planSurface.checkoutUnavailable'));
                        }
                        await sheet.pressByTestIdAsync('backup-vault-check-again');
                        if (failedCheck) {
                            await vi.waitFor(() => expect(sheet?.getTextContent()).toContain(t('planSurface.checkoutUnavailable')));
                            expect(sheet.findByTestId('backup-vault-check-again')).toBeTruthy();
                            subscription = paidVault;
                            await act(async () => { await refreshAccountPlan(); });
                        }
                        if (endsOnRetry) {
                            await vi.waitFor(() => expect(sheet?.findByTestId('backup-vault-confirm')).toBeTruthy());
                            expect(sheet.findByTestId('backup-vault-check-again')).toBeNull();
                            await sheet.unmount();
                            sheet = await openVaultSheet(screen);
                            expect(sheet.findByTestId('backup-vault-confirm')).toBeTruthy();
                        } else {
                            await vi.waitFor(() => expect(sheet?.findByTestId('backup-vault-active')).toBeTruthy());
                            expect(sheet.findByTestId('backup-vault-check-again')).toBeNull();
                            expect(sheet.findByTestId('plan-manage-vault')).toBeTruthy();
                        }
                        expect(sheet.findByTestId('backup-vault-error')).toBeNull();
                    }
                } else if (scenario === 'refused receipt' || scenario === 'ended subscription') {
                    await vi.waitFor(() => expect(screen.findByTestId('plan-add-on-vault')?.props.onPress).toBeTypeOf('function'));
                    sheet = await openVaultSheet(screen);
                    expect(sheet.findByTestId('backup-vault-confirm')).toBeTruthy();
                    expect(sheet.findByTestId('backup-vault-check-again')).toBeNull();
                    if (scenario === 'refused receipt') {
                        expect(sheet.getTextContent()).toContain(t('planSurface.checkoutPaymentIncomplete'));
                    } else {
                        expect(sheet.findByTestId('backup-vault-error')).toBeNull();
                    }
                } else {
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatBackupVaultSubscription(paidVault)));
                    expect(modal.show!.mock.calls).toHaveLength(opened);
                    expect(modal.confirm!.mock.calls).toHaveLength(confirmations);
                    if (emailUnverified) {
                        sheet = await openVaultSheet(screen);
                        expect(sheet.findByTestId('backup-vault-active')).toBeTruthy();
                    } else {
                        expect(homes.requestsFor(emailPath)).toHaveLength(1);
                    }
                }
                if (emailUnverified) {
                    const shown = modal.show!.mock.calls.length;
                    const hidden = modal.hide!.mock.calls.length;
                    await act(async () => mailbox.resolve());
                    await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledWith(
                        t('planSurface.vaultCheckoutEmailOffer', { email }), undefined, expect.anything(),
                    ));
                    expect(modal.show!.mock.calls).toHaveLength(shown);
                    expect(modal.hide!.mock.calls).toHaveLength(hidden);
                    await act(async () => confirmation.resolve(true));
                    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(expect.objectContaining({
                        pathname: SETTINGS_ROUTES.accountSecurity,
                        params: expect.objectContaining({ vaultCheckoutId: checkoutId }),
                    })));
                    expect(modal.hide!.mock.calls.slice(hidden)).toEqual([['modal-id']]);
                }
                const checkedIds = laterReceipt ? [{ checkoutId }, { checkoutId }] : [{ checkoutId }];
                expect(homes.requestsFor('/v1/billing/refresh').map(({ input }) => input)).toEqual(checkedIds);
                expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(0);
            } finally {
                mailbox.resolve();
                receipt.resolve();
                confirmation.resolve(false);
                await sheet?.unmount();
                await screen.unmount();
                binding.dispose();
                await homes.reset();
            }
        },
    );

    it('sells Backup Vault from one row, in the size chosen in its sheet, and shows the Vault once it is paid', async () => {
        const checkoutProducts: unknown[] = [];
        const cloud = freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] }]);
        const previousDeletedAt = '2026-03-15T12:00:00.000Z';
        const backupVault = [{ offerId: 'backup_vault:vault_100gb', storageBytes: 100_000_000_000, amountMinor: 500, currency: 'usd', region: 'eu-central-003' },
            { offerId: 'backup_vault:vault_500gb', storageBytes: 500_000_000_000, amountMinor: 1500, currency: 'usd', region: 'eu-central-003' }];
        const accountId = 'vault-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Checkout Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        let bought: Partial<AccountPlanResponseV1> = {};
        let paid = false;
        homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: {
            ...cloud, backupVaultReplacement: { previousDeletedAt, renewed: false },
            offers: { ...cloud.offers, baseLimits: limits(60, 7, 50), billingReference: 'account', backupVault },
            ...bought,
        } }) });
        homes.answer(serverId, 'POST /v1/billing/refresh', { select: () => ({ body: { ok: true, checkoutReceipt: { status: paid ? 'settled' : 'pending' } } }) });
        homes.answer(serverId, 'POST /v1/billing/checkout', { select: input => {
            checkoutProducts.push(input);
            return { body: { url: 'https://buy.example.test/vault', checkoutId: '9e6d11a5-a9e1-4f2c-8d55-300a20f21746' } };
        } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('from $5/mo'));
            expect(screen.findByTestId('plan-add-on-backup_vault:vault_500gb')).toBeNull();
            expect(screen.findByTestId('plan-star-github')).toBeNull();
            expect(texts(screen.root)).toContain(`Your earlier Vault was deleted on ${formatPlanDate(Date.parse(previousDeletedAt))}. Renewing starts a new, empty Vault.`);
            let sheet = await openVaultSheet(screen);
            expect(sheet.getTextContent()).toContain(`${formatStorageBytes(100_000_000_000)} · B2 eu-central-003`);
            expect(sheet.getTextContent()).toContain('$5/mo');
            await sheet.pressByTestIdAsync('backup-vault-size:backup_vault:vault_500gb');
            expect(sheet.getTextContent()).toContain('$15/mo');
            openBrowser.mockClear();
            await sheet.pressByTestIdAsync('backup-vault-confirm');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledWith('https://buy.example.test/vault'));
            expect(checkoutProducts).toEqual([expect.objectContaining({ product: 'backup_vault:vault_500gb' })]);
            // Waiting for the payment, still unpaid, then the Vault itself.
            await sheet.pressByTestIdAsync('backup-vault-check-again');
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            expect(sheet.findByTestId('backup-vault-active')).toBeNull();
            paid = true;
            await sheet.pressByTestIdAsync('backup-vault-check-again');
            expect(sheet.findByTestId('backup-vault-active')).toBeNull();
            await sheet.pressByTestIdAsync('backup-vault-pending-cancel');
            await sheet.unmount();
            sheet = await openVaultSheet(screen);
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            expect(sheet.findByTestId('backup-vault-check-again')).toBeTruthy();
            await sheet.unmount();
            sheet = await openVaultSheet(screen);
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            expect(checkoutProducts).toHaveLength(1);
            bought = { backupVaultReplacement: undefined, backupVaultSubscription: { subscriptionId: 'sub_vault', storageBytes: 500_000_000_000, endsAt: Date.UTC(2027, 0, 15), renews: true } };
            await sheet.pressByTestIdAsync('backup-vault-check-again');
            await vi.waitFor(() => expect(sheet.findByTestId('backup-vault-active')).toBeTruthy());
            // A renewing Vault offers nothing for the size it has, and a new price for another.
            expect(sheet.findByTestId('backup-vault-confirm')).toBeNull();
            await sheet.pressByTestIdAsync('backup-vault-size:backup_vault:vault_100gb');
            expect(sheet.findByTestId('backup-vault-confirm')).toBeTruthy();
            expect(screen.getTextContent()).not.toContain('from $5/mo');
            await sheet.unmount();
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const actions = createDefaultActionExecutor();
            expect(await actions.execute(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, { offerId: 'voice_pack:75', interval: 'once' },
                { surface: 'ui', serverId, expectedAccountId: accountId })).toMatchObject({
                ok: true, result: { checkoutId: '9e6d11a5-a9e1-4f2c-8d55-300a20f21746' },
            });
            expect(checkoutProducts).toEqual([
                expect.objectContaining({ product: 'backup_vault:vault_500gb' }),
                expect.objectContaining({ product: 'voice_pack:75' }),
            ]);
            await screen.unmount();
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it('copies a Home-issued link and applies an incoming referral only after a press', async () => {
        const senderCode = '11111111-1111-4111-8111-111111111101';
        const friendCode = '11111111-1111-4111-8111-111111111102';
        const link = `https://cloud.happier.dev/settings/plan?via=${senderCode}`;
        const copied: string[] = [];
        const claimed: unknown[] = [];
        const referred = {
            ...freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(90, 30, 100), prices: [price(599)] }]),
            customerReferralsAvailable: true as const,
        };
        let referralRequests = 0;
        const { serverId, serverUrl, generation } = getActiveServerSnapshot();
        const accountId = 'referral-screen-test';
        const previousScope = storage.getState().profileScope;
        const previousSettingsScope = storage.getState().settingsScope;
        const previousCredentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, { token: createServedHomeAccountToken(accountId, true) });
        publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation });
        storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
        installBrowserClipboardBoundary(async value => { copied.push(value); });
        const features = publishPlansFeatures(serverId, true);
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/auth/ping' || url.pathname === '/health') return Response.json({ ok: true });
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(features);
            if (url.pathname === '/v1/account/plan') return Response.json(referred);
            if (url.pathname === '/v1/account/referral-link' && init?.method === 'POST') {
                referralRequests += 1;
                return Response.json({ code: senderCode, url: link });
            }
            if (url.pathname === '/v1/account/referral-code' && init?.method === 'POST') {
                const claim = JSON.parse(String(init.body));
                claimed.push(claim);
                if (claim.referralCode === 'not-approved') return Response.json({ error: 'referral_unavailable' }, { status: 404 });
                return Response.json({ ok: true });
            }
            return Response.json({});
        });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} friendReferral={friendCode} />);
            await flush();
            expect(referralRequests).toBe(0);
            expect(claimed).toEqual([]);
            await screen.pressByTestIdAsync('plan-referral-copy-link');
            await vi.waitFor(() => expect(referralRequests, texts(screen.root as never)).toBe(1));
            await vi.waitFor(() => expect(copied).toEqual([link]));
            await screen.pressByTestIdAsync('plan-referral-apply');
            await vi.waitFor(() => expect(claimed).toEqual([{ referralCode: friendCode }]));
            await screen.unmount();
            const manual = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await flush();
            await act(async () => manual.changeTextByTestId('plan-referral-code', 'not-approved'));
            await manual.pressByTestIdAsync('plan-referral-apply');
            await vi.waitFor(() => expect(texts(manual.root as never)).toContain('This referral link is unavailable.'));
            await act(async () => manual.changeTextByTestId('plan-referral-code', ' approved-partner '));
            expect(claimed).toEqual([{ referralCode: friendCode }, { referralCode: 'not-approved' }]);
            await manual.pressByTestIdAsync('plan-referral-apply');
            await vi.waitFor(() => expect(claimed).toEqual([
                { referralCode: friendCode }, { referralCode: 'not-approved' }, { referralCode: 'approved-partner' },
            ]));
            await manual.unmount();
        } finally {
            storage.setState({ profileScope: previousScope, settingsScope: previousSettingsScope });
            publishAppliedActiveServerRuntimeAvailability(false);
            if (previousCredentials) await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, previousCredentials);
            else await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
        }
    });

    it('draws one column per offered plan with its server numbers, from a single read', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const pro = { id: 'pro', name: 'Pro', limits: limits(365, 90, 1_000), prices: [price(1900)] };
        respond = () => new Response(JSON.stringify(freeOnCloud([plus, pro])), { status: 200 });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        expect(planReads).toBe(1);
        const ctas = screen.root.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('plan-ladder-cta-') && node.props.title !== undefined);
        expect(new Set(ctas.map((node) => node.props.testID))).toEqual(new Set(['plan-ladder-cta-plus', 'plan-ladder-cta-pro']));
        const shown = texts(screen.root as never);
        expect(shown).toContain('$6.99');
        expect(shown).toContain('$19');
        expect(shown).toContain('500');

        const onlyPro = freeOnCloud([pro]);
        resetAccountPlanResourceForTests();
        respond = () => new Response(JSON.stringify(onlyPro), { status: 200 });
        const second = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        const secondCtas = second.root.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('plan-ladder-cta-') && node.props.title !== undefined);
        expect(new Set(secondCtas.map((node) => node.props.testID))).toEqual(new Set(['plan-ladder-cta-pro']));
    });

    it('says a scheduled lower limit from the plan read itself, with no request of its own', async () => {
        const pro = { id: 'pro', name: 'Pro', limits: { ...limits(365, 90, null), includedServerMonitors: 25 }, prices: [price(1900)] };
        const onPro: AccountPlanResponseV1 = {
            ...freeOnCloud([pro]),
            plan: { id: 'pro', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
            limits: { ...pro.limits, serverMonitors: 25 },
            usage: { pinnedSessions: 31, artifactStorageBytes: null, serverMonitors: 11 },
        };
        const requestsFor = async (body: AccountPlanResponseV1) => {
            resetAccountPlanResourceForTests();
            const requests: string[] = [];
            setRuntimeFetch(async (input) => {
                const url = String(input);
                requests.push(url.replace(/^https?:\/\/[^/]+/, ''));
                if (url.replace(/\?.*$/, '').endsWith('/v1/account/plan')) return Response.json(body);
                if (url.includes('/v2/sessions/')) return new Response('{}', { status: 404 });
                return new Response('{}', { status: 200 });
            });
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            await flush();
            await flush();
            return { screen, requests };
        };

        const plain = await requestsFor(onPro);
        expect(plain.requests.filter((url) => url.startsWith('/v1/account/plan')).length).toBeGreaterThan(0);
        expect(plain.screen.findHostByTestId('plan-quota-row-serverMonitors')).toBeTruthy();
        expect(plain.screen.findHostByTestId('plan-quota-note')).toBeNull();
        expect(plain.screen.findHostByTestId('plan-quota-row-serverMonitors:bar:marker')).toBeNull();
        await plain.screen.unmount();

        const lowering = await requestsFor({ ...onPro, upcomingChange: { effectiveAt: '2027-02-01T12:00:00.000Z', changes: [
            { path: 'plans.pro.limits.includedServerMonitors', from: 25, to: 20 },
            { path: 'plans.pro.limits.subagentRetentionDays', from: 90, to: 60 },
        ] } });
        expect(lowering.screen.findHostByTestId('plan-quota-row-serverMonitors:bar:marker')).toBeTruthy();
        expect(lowering.screen.findAllHostsByTestId('plan-quota-note')).toHaveLength(1);
        expect(lowering.requests).toEqual(plain.requests);
    });

    it('shows an error and no plan at all when the first read fails', async () => {
        respond = () => new Response('down', { status: 503 });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        expect(screen.root.findAll((node) => node.props.testID === 'plan-supporter-error').length).toBeGreaterThan(0);
        expect(screen.root.findAll((node) => node.props.testID === 'plan-ladder')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'plan-history-stats')).toHaveLength(0);
        expect(texts(screen.root as never)).not.toMatch(/\bFree\b/);
    });

    it('shows the web-only Backup Vault purchase row on web and omits it from native plans', async () => {
        respond = () => Response.json(freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] }]));
        const web = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        expect(web.findAllByProps({ testID: 'plan-add-on-vault', mode: 'info' }).length).toBeGreaterThan(0);
        expect(web.findAllByTestId('plan-add-on-voice')).toHaveLength(0);
        await web.unmount();

        for (const os of ['ios', 'android'] as const) {
            Platform.OS = os;
            resetAccountPlanResourceForTests();
            const native = await renderScreen(<PlanSupporterScreen plans supporter />);
            await flush();
            expect(native.findAllByTestId('plan-add-on-vault')).toHaveLength(0);
            await native.unmount();
        }
    });

    it('speaks only of supporting Happier where the server offers no plans', async () => {
        const selfHosted = freeOnCloud([]);
        respond = () => new Response(JSON.stringify({ ...selfHosted, offers: { ...selfHosted.offers, baseLimits: null } }), { status: 200 });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        expect(screen.root.findAll((node) => node.props.testID === 'plan-ladder')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'plan-history-stats')).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'supporter-offer-block').length).toBeGreaterThan(0);
        expect(texts(screen.root as never)).toContain('Support Happier');
        // The permanent star row belongs to the supporter offer.
        expect(screen.findByTestId('plan-star-github')).toBeTruthy();
    });

    it('shows completed months under the pass from the existing plan read', async () => {
        const today = new Date();
        const recurringSince = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 7, 1);
        respond = () => Response.json({
            ...freeOnCloud([]),
            supporter: { active: true, since: recurringSince, number: 42, recurringSince },
        });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        expect(texts(screen.root as never)).toContain('Supporting for 7 months');
        expect(planReads).toBe(1);
    });

    it.each([
        { standing: 'renewing', renews: true, graceEndsAt: null, chip: 'Kept' },
        { standing: 'ended', renews: false, graceEndsAt: Date.now() + 5 * 86_400_000, chip: '4 leave on' },
    ])('says on Storage what happens next to the history of a person whose Plus is $standing', async ({ renews, graceEndsAt, chip }) => {
        publishPlansFeatures(getActiveServerSnapshot().serverId, true, true, true);
        const day = 86_400_000;
        const leavesAt = Date.now() + 5 * day;
        respond = () => Response.json({
            ...freeOnCloud([]),
            limits: limits(365, 30, 500),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.now() + (renews ? 20 : -85) * day, renews, graceEndsAt, overdue: false },
        });
        leaving = () => Response.json({
            rule: { retentionDays: 60, noticeDays: 30, floorAt: leavesAt }, count: 4, newestLeavesAt: leavesAt,
            sessions: ['a', 'b', 'c', 'd'].map((id) => ({ id, leavesAt })), nextCursor: null,
        });
        const storage = await renderScreen(<PlanHistoryBody />);
        await flush();
        await flush();
        expect(texts(storage.root.find((node) => node.props.testID === 'plan-history-stats' && String(node.type) === 'View') as never)).toContain(chip);
        await storage.unmount();
    });

    it.each([
        { known: 'failed and may be tried again', endsInDays: 20, copy: 'planSurface.paymentRetrying' },
        { known: 'could not be confirmed', endsInDays: -1, copy: 'planSurface.overdue' },
    ] as const)('says that the last payment $known, and never that the plan ended', async ({ endsInDays, copy }) => {
        publishPlansFeatures(getActiveServerSnapshot().serverId, true, true, true);
        respond = () => Response.json({
            ...freeOnCloud([]),
            limits: limits(365, 30, 500),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.now() + endsInDays * 86_400_000, renews: true, graceEndsAt: null, overdue: true },
        });
        const screen = await renderScreen(<PlanSupporterScreen supporter plans />);
        await flush();
        await flush();
        const shown = screen.getTextContent();
        expect(shown).toContain(t(copy));
        expect(shown).toContain(t('planSurface.manageBilling'));
        expect(shown).toContain(t('planSurface.youreOn', { plan: 'Plus' }));
        expect(shown).not.toContain(t('planSurface.planEnded', { plan: 'Plus' }));
        await screen.unmount();
    });

    it('keeps "Manage billing" on a phone\'s page, where the failed payment names it', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://qa-plans.example.test' });
        publishPlansFeatures(getActiveServerSnapshot().serverId, true);
        respond = () => Response.json({
            ...freeOnCloud([]),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.now() + 20 * 86_400_000, renews: true, graceEndsAt: null, overdue: true },
        });
        const { WorkspaceRouteBody: PlansRoute } = await import('@/app/(app)/settings/plan');
        const screen = await renderScreen(
            <DestinationInstanceHost
                tabId="plans"
                ref={{ kind: 'settings', params: { pageId: 'plan' } }}
                pathname={SETTINGS_ROUTES.plan}
                focused visible phone
                navigation={{ push: () => {}, replace: () => {}, back: () => {} }}
            >
                <PlansRoute />
            </DestinationInstanceHost>,
        );
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('planSurface.paymentRetrying')));
            expect(screen.findByTestId('page-header-actions.trigger')).toBeNull();
            expect(screen.findByTestId('plan-manage-billing')).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('describes custom history limits on Storage without branding the self-hosted server as Cloud', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        respond = () => Response.json(freeOnCloud([]));
        summary = () => Response.json({ rule: null, windowDays: 90, sessions: 12, ticks: [], pinnedOlderThanCutoff: 0 });
        const screen = await renderScreen(<PlanHistoryBody />);
        await flush();

        const shown = texts(screen.root as never);
        expect(shown).toContain('Your history on this server');
        expect(shown).toContain('sessions on this server');
        expect(shown).not.toMatch(/Happier Cloud|\bFree\b/);
        expect(screen.root.findAllByProps({ testID: 'plan-history-stats' }).length).toBeGreaterThan(0);
        // Export and Local history continue that section under its one title, never a second "Your history".
        expect(shown.split(' | ')).not.toContain('Your history');
        expect(screen.root.findAllByProps({ testID: 'plan-export-everything' }).length).toBeGreaterThan(0);
    });

    it('shows only the current Home’s Storage summary when a previous Home answers late', async () => {
        const firstUrl = 'https://storage-first.example.test';
        const secondUrl = 'https://storage-second.example.test';
        const firstReply = createDeferred<Response>();
        const summaryHomes: string[] = [];
        const answer = (sessions: number) => Response.json({
            rule: null, windowDays: 90, sessions, ticks: [], pinnedOlderThanCutoff: 0,
        });

        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/account/plan') return Response.json(freeOnCloud([]));
            if (url.pathname !== SESSION_RETENTION_SUMMARY_PATH_V1) return Response.json({});
            summaryHomes.push(url.origin);
            return url.origin === firstUrl
                ? waitForNetworkResponseForTests(firstReply.promise, init?.signal)
                : answer(923);
        });

        const secondHome = await upsertAndActivateServer({ serverUrl: secondUrl });
        await refreshAccountPlan();
        expect(getAccountPlanEntry().status).toBe('ready');
        await upsertAndActivateServer({ serverUrl: firstUrl });
        await refreshAccountPlan();
        expect(getAccountPlanEntry().status).toBe('ready');

        const screen = await renderScreen(<PlanHistoryBody />);
        try {
            await vi.waitFor(() => expect(summaryHomes).toEqual([firstUrl]));
            await act(async () => {
                await setActiveServer({ serverId: secondHome.id });
                firstReply.resolve(answer(812));
            });
            expect(getActiveServerSnapshot().serverId).toBe(secondHome.id);
            expect(getAccountPlanEntry().data?.limits.sessionRetentionDays).toBe(60);
            await flush();

            expect(texts(screen.root as never).split(' | ')).toContain('923');
            expect(texts(screen.root as never).split(' | ')).not.toContain('812');
            expect(summaryHomes).toEqual([firstUrl, secondUrl]);
        } finally {
            firstReply.resolve(answer(812));
            await screen.unmount();
        }
    });

    it.each([
        { host: 'self-hosted', serverUrl: 'https://self-hosted.example.test', width: 1440, populated: true },
        { host: 'Cloud', serverUrl: HAPPIER_CLOUD_SERVER_URL, width: 1440, populated: true },
        { host: 'self-hosted', serverUrl: 'https://self-hosted.example.test', width: 390, populated: false },
    ])('shows the Storage history cutoff for $host only with records (width $width)', async ({ host, serverUrl, width, populated }) => {
        respond = () => Response.json(freeOnCloud([]));
        await upsertAndActivateServer({ serverUrl });
        await refreshAccountPlan();
        expect(getAccountPlanEntry().status).toBe('ready');
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        const ticks = populated ? [{ atMs: Date.now() - 86_400_000, messages: 2, pinned: false, leaving: false }] : [];
        summary = () => Response.json({
            rule: { retentionDays: 60, noticeDays: 7, floorAt: Date.now() - 86_400_000 * 90 },
            windowDays: 90, sessions: ticks.length, ticks, pinnedOlderThanCutoff: 0,
        });
        try {
            const screen = await renderScreen(<PlanHistoryBody />);
            try {
                await vi.waitFor(() => expect(screen.findHostByTestId('tick-ribbon')).not.toBeNull());
                await act(async () => screen.findHostByTestId('tick-ribbon')!.props.onLayout({ nativeEvent: { layout: { width: width - 80 } } }));
                const shown = screen.getTextContent();
                const cutoff = t('planSurface.ribbonEdge', { days: 60 });
                if (populated) {
                    expect(screen.findAllByTestId('tick-ribbon-edge').length).toBeGreaterThan(0);
                    expect(shown).toContain(host === 'Cloud' ? cutoff : t('planSurface.days', { count: 60 }));
                    if (host === 'self-hosted') expect(shown).not.toContain(cutoff);
                } else {
                    expect(shown).toContain(t('planSurface.ribbonEmpty'));
                    expect(texts(screen.root as never).split(' | ')).not.toContain(t('planSurface.daysShort', { count: 60 }));
                    expect(screen.findAllByTestId('tick-ribbon-edge')).toHaveLength(0);
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            dimensions.mockRestore();
        }
    });

    it('leaves the history card out on a self-hosted server that keeps everything, and keeps export under Your history', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        respond = () => Response.json({ ...freeOnCloud([]), limits: limits(null, null, null) });
        const screen = await renderScreen(<PlanHistoryBody />);
        try {
            await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));

            expect(screen.findAllHostsByTestId('plan-history-stats')).toHaveLength(0);
            expect(screen.findHostByTestId('plan-export-everything')).toBeTruthy();
            expect(texts(screen.root as never).split(' | ')).toContain(t('planSurface.yourHistoryTitle'));
            expect(texts(screen.root as never).split(' | ')).not.toContain(t('planSurface.selfHistoryTitle'));
        } finally {
            await screen.unmount();
        }
    });

    const planWith = (planLimits: AccountPlanResponseV1['limits'], usage: AccountPlanResponseV1['usage']) => () =>
        Response.json({ ...freeOnCloud([]), limits: planLimits, usage });
    it.each([
        ['pins only', planWith(limits(null, null, 5), { pinnedSessions: 0, artifactStorageBytes: null }), 'planSurface.selfHistoryTitle'],
        ['a history period', planWith(limits(60, 7, 50), { pinnedSessions: 3, artifactStorageBytes: null }), 'planSurface.selfHistoryTitle'],
        ['files only', planWith({ ...limits(null, null, null), artifactStorageBytes: 65_536 }, { pinnedSessions: 0, artifactStorageBytes: 4_880 }), 'planSurface.yourHistoryTitle'],
        ['a failed first read', () => new Response('down', { status: 503 }), 'planSurface.yourHistoryTitle'],
    ] as const)('puts Storage history facts and export in one titled section with %s', async (_state, read, heading) => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        respond = read;
        summary = () => Response.json({ rule: null, windowDays: 90, sessions: 12, ticks: [], pinnedOlderThanCutoff: 0 });
        const screen = await renderScreen(<PlanHistoryBody />);
        await vi.waitFor(() => expect(planReads).toBeGreaterThan(0));
        await flush();

        const headings = [t('planSurface.selfHistoryTitle'), t('planSurface.yourHistoryTitle')];
        const shown = screen.findAllByType('Text')
            .map((node) => [node.props.children].flat(Infinity).filter((value) => typeof value === 'string').join(''))
            .filter((text) => headings.includes(text));
        expect(shown).toEqual([t(heading)]);
        const section = screen.root.findAll((node) => node.props.testID === 'plan-your-history')[0]!;
        const inSection = (testID: string) => section.findAll((node) => node.props.testID === testID).length > 0;
        expect(screen.findAllHostsByTestId('plan-history-stats')).toHaveLength(heading === 'planSurface.selfHistoryTitle' ? 1 : 0);
        expect(inSection('plan-history-stats')).toBe(heading === 'planSurface.selfHistoryTitle');
        expect(inSection('plan-export-everything')).toBe(true);
        await screen.unmount();
    });

    it('keeps the same Storage history title while the plan is read and after its card arrives', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        let answer!: (response: Response) => void;
        respond = () => new Promise<Response>((resolve) => { answer = resolve; });
        const screen = await renderScreen(<PlanHistoryBody />);
        await vi.waitFor(() => expect(planReads).toBe(1));
        expect(screen.findAllHostsByTestId('plan-history-stats')).toHaveLength(0);
        expect(texts(screen.root as never).split(' | ')).toContain(t('planSurface.selfHistoryTitle'));

        await act(async () => { answer(planWith(limits(null, null, 5), { pinnedSessions: 0, artifactStorageBytes: null })()); });
        await flush();
        expect(screen.findAllHostsByTestId('plan-history-stats')).toHaveLength(1);
        expect(texts(screen.root as never).split(' | ')).toContain(t('planSurface.selfHistoryTitle'));
        await screen.unmount();
    });

    function retainedStorage(presented: boolean) {
        return (
            <DestinationInstanceHost
                tabId="storage"
                ref={{ kind: 'settings', params: { pageId: 'storage' } }}
                pathname={SETTINGS_ROUTES.storage}
                focused={false}
                visible={presented}
                stackOwned
            >
                <PlanHistoryBody />
            </DestinationInstanceHost>
        );
    }

    it('defers a retained Storage plan invalidation until the page is presented', async () => {
        respond = () => Response.json(freeOnCloud([]));
        const screen = await renderScreen(retainedStorage(true));
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-history-stats')).not.toBeNull());
            const initial = planReads;
            await screen.update(retainedStorage(false));
            await act(async () => invalidateAccountPlan());
            await flush();
            const hidden = planReads - initial;

            await screen.update(retainedStorage(true));
            expect(screen.findHostByTestId('plan-history-stats')).not.toBeNull();
            await flush();
            expect({ initial, hidden, returned: planReads - initial - hidden })
                .toEqual({ initial: 1, hidden: 0, returned: 1 });
        } finally {
            await screen.unmount();
        }
    });

    it('starts the first official Cloud Storage summary on reveal while the plan is pending', async () => {
        const scope = await activateStorageAccountScope({
            accountId: 'cloud-storage-account', serverId: getActiveServerSnapshot().serverId,
        });
        const plan = createDeferred<Response>();
        respond = () => plan.promise;
        let summaryReads = 0;
        summary = () => {
            summaryReads += 1;
            return Response.json({ rule: null, windowDays: 90, sessions: 173, ticks: [], pinnedOlderThanCutoff: 0 });
        };

        const screen = await renderScreen(retainedStorage(false));
        try {
            await flush();
            expect({ planReads, summaryReads }).toEqual({ planReads: 0, summaryReads: 0 });

            await screen.update(retainedStorage(true));
            await vi.waitFor(() => expect(planReads).toBe(1));
            await flush();
            const whilePlanPending = summaryReads;
            expect(screen.findHostByTestId('plan-history-stats')).toBeNull();

            await act(async () => plan.resolve(Response.json(freeOnCloud([]))));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('173'));
            expect({ whilePlanPending, summaryReads }).toEqual({ whilePlanPending: 1, summaryReads: 1 });
        } finally {
            await screen.unmount();
            scope.dispose();
        }
    });

    it('defers the first self-hosted Storage summary when its eligible plan arrives behind a retained page', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        const scope = await activateStorageAccountScope({
            accountId: 'retained-storage-account', serverId: getActiveServerSnapshot().serverId,
        });
        const plan = createDeferred<Response>();
        respond = () => plan.promise;
        let summaryReads = 0;
        summary = () => {
            summaryReads += 1;
            return Response.json({ rule: null, windowDays: 90, sessions: 173, ticks: [], pinnedOlderThanCutoff: 0 });
        };

        const screen = await renderScreen(retainedStorage(true));
        try {
            await vi.waitFor(() => expect(planReads).toBe(1));
            const initial = summaryReads;
            await screen.update(retainedStorage(false));
            await act(async () => plan.resolve(Response.json(freeOnCloud([]))));
            await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
            await flush();
            const hidden = summaryReads - initial;

            respond = () => Response.json(freeOnCloud([]));
            await screen.update(retainedStorage(true));
            await vi.waitFor(() => expect(screen.findAllByType('Text').map(node => node.props.children)).toContain('173'));
            expect({ initial, hidden, returned: summaryReads - initial - hidden })
                .toEqual({ initial: 0, hidden: 0, returned: 1 });
        } finally {
            await screen.unmount();
            scope.dispose();
        }
    });

    it('defers a foreground leaving-session refresh while Storage is retained offscreen', async () => {
        publishPlansFeatures(getActiveServerSnapshot().serverId, true, true, true);
        const documentBoundary = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        const previousDocument = globalThis.document;
        vi.stubGlobal('document', documentBoundary);
        respond = () => Response.json(freeOnCloud([]));
        const day = 86_400_000;
        const leavesAt = Date.now() + 3 * day;
        let leavingReads = 0;
        leaving = () => {
            leavingReads += 1;
            return Response.json({
                rule: { retentionDays: 60, noticeDays: 7, floorAt: Date.now() - day },
                count: 1,
                newestLeavesAt: leavesAt,
                sessions: [{ id: 'leaving-session', leavesAt }],
                nextCursor: null,
            });
        };

        const screen = await renderScreen(retainedStorage(true));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('plan-review-leaving')).not.toBeNull());
            const initial = leavingReads;
            await screen.update(retainedStorage(false));
            await act(async () => {
                documentBoundary.visibilityState = 'hidden';
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
                documentBoundary.visibilityState = 'visible';
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
            });
            await flush();
            const hidden = leavingReads - initial;

            await screen.update(retainedStorage(true));
            await vi.waitFor(() => expect(screen.findByTestId('plan-review-leaving')).not.toBeNull());
            await flush();
            expect({ initial, hidden, returned: leavingReads - initial - hidden })
                .toEqual({ initial: 1, hidden: 0, returned: 1 });
        } finally {
            await screen.unmount();
            vi.stubGlobal('document', previousDocument);
        }
    });

    it('marks the Supporter Pack included for a supporter on Cloud, and links the leaving batch on Storage to Keep or let go', async () => {
        publishPlansFeatures(getActiveServerSnapshot().serverId, true, true, true);
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const supporterOnly = freeOnCloud([plus]);
        respond = () => new Response(JSON.stringify({
            ...supporterOnly,
            supporter: { active: true, since: Date.UTC(2026, 10, 3), number: 42, recurringSince: null },
        }), { status: 200 });
        const day = 86_400_000;
        const leavesAt = Date.now() + 3 * day;
        leaving = () => Response.json({
            rule: { retentionDays: 60, noticeDays: 7, floorAt: Date.now() - day },
            count: 4,
            newestLeavesAt: leavesAt,
            sessions: ['a', 'b', 'c', 'd'].map((id) => ({ id, leavesAt })),
            nextCursor: null,
        });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        await flush();

        const page = texts(screen.root as never);
        expect(page).toContain('Supporter since 2026');
        expect(texts(screen.root.find((node) => node.props.testID === 'plan-add-on-supporter') as never)).toContain('Included');

        const storage = await renderScreen(<PlanHistoryBody />);
        await flush();
        await flush();
        const shown = texts(storage.root as never);
        const review = storage.root.findAll((node) => node.props.testID === 'plan-review-leaving' && typeof node.props.onPress === 'function');
        expect(review.length).toBeGreaterThan(0);
        expect(shown).toContain('Review 4 leaving');
        expect(shown).toContain('4 leave on');
    });

    it.each(['web', 'ios'] as const)('hides Supporter promotions while keeping an existing pass when Supporter is off on %s', async (os) => {
        Platform.OS = os;
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const cloud = freeOnCloud([plus]);
        const supporter = { active: true, since: 1, number: 42, recurringSince: 1 };
        respond = () => Response.json({
            ...cloud,
            supporter,
            offers: { ...cloud.offers!, billingReference: 'account' },
        });
        const enabled = await renderScreen(<PlanSupporterScreen plans supporter />);
        await vi.waitFor(() => expect(enabled.findByTestId('plan-add-on-supporter')).toBeTruthy());
        expect(Boolean(enabled.findByTestId('plan-add-on-sponsors'))).toBe(os === 'web');
        await enabled.pressByTestIdAsync('plan-ladder-compare-toggle');
        expect(enabled.findByTestId('plan-ladder-compare-supporter')).toBeTruthy();
        await enabled.unmount();

        resetAccountPlanResourceForTests();
        publishPlansFeatures(getActiveServerSnapshot().serverId, true, false);
        respond = () => Response.json({
            ...cloud,
            supporter,
            offers: { ...cloud.offers!, supporter: null, billingReference: 'account' },
        });
        const disabled = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        try {
            await vi.waitFor(() => expect(disabled.findByTestId('plan-add-on-server')).toBeTruthy());
            expect(disabled.findByTestId('plan-supporter-block')).toBeTruthy();
            if (os === 'web') expect(disabled.findByTestId('plan-manage-billing')).toBeTruthy();
            await disabled.pressByTestIdAsync('plan-ladder-compare-toggle');
            expect.soft(disabled.findByTestId('plan-add-on-supporter')).toBeNull();
            expect.soft(disabled.findByTestId('plan-add-on-sponsors')).toBeNull();
            expect.soft(disabled.findByTestId('plan-ladder-compare-supporter')).toBeNull();
        } finally {
            await disabled.unmount();
        }
    });

    it('says a Team pays for the plan, promises no Supporter Pack with it, and keeps a personal pack and its billing', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const seat: AccountPlanResponseV1 = {
            ...freeOnCloud([plus]),
            plan: { id: 'plus', name: 'Plus', via: 'team', source: 'team', endsAt: Date.now() + 86_400_000, renews: true, graceEndsAt: null, overdue: false },
        };
        respond = () => Response.json(seat);
        const covered = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        const block = texts(covered.findHostByTestId('plan-member-block') as never);
        expect(block).toContain(`${t('planSurface.billedBy')} | ${t('planSurface.teamTitle')}`);
        expect(block).not.toContain(t('planSurface.ifYouCancel'));
        expect(block).not.toContain('Supporter No.');
        expect(stylePickers(covered)).toBe(0);
        const pack = () => covered.root.find((node) => node.props.testID === 'plan-add-on-supporter');
        expect(texts(pack() as never)).not.toContain(t('planSurface.included'));
        expect(texts(covered.root as never)).not.toContain(t('planSurface.packTitle'));
        await covered.unmount();

        resetAccountPlanResourceForTests();
        respond = () => Response.json({ ...seat, contributor: { number: 7, since: '2026-11-29T00:00:00.000Z' } });
        const contributor = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        const contributorBlock = contributor.findHostByTestId('plan-contributor-block');
        expect(texts(contributorBlock as never)).toContain('Contributor No.');
        expect(texts(contributor.findHostByTestId('plan-member-block') as never)).not.toContain('Supporter No.');
        expect(texts(contributor.root.find(node => node.props.testID === 'plan-supporter-ring') as never)).toContain('Contributor ring');
        expect(stylePickers(contributor)).toBe(1);
        await contributor.unmount();

        resetAccountPlanResourceForTests();
        respond = () => Response.json({ ...seat, supporter: { active: true, since: 1, number: 42, recurringSince: 1 } });
        const both = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        expect(texts(both.root.find((node) => node.props.testID === 'plan-add-on-supporter') as never)).toContain(t('planSurface.included'));
        expect(texts(both.root as never)).toContain(t('planSurface.packTitle'));
        expect(both.findAllByTestId('plan-manage-billing').length).toBeGreaterThan(0);
        expect(stylePickers(both)).toBe(1);
        await both.unmount();
    });

    it('shows a Team member whose payment is pending without offering to manage the Team bill', async () => {
        publishPlansFeatures(getActiveServerSnapshot().serverId, true, true, true);
        respond = () => Response.json({
            ...freeOnCloud([]),
            limits: limits(365, 30, 500),
            plan: { id: 'plus', name: 'Plus', via: 'team', source: 'team', endsAt: Date.now() - 86_400_000, renews: true,
                graceEndsAt: Date.now() + 89 * 86_400_000, overdue: true },
        });
        const screen = await renderScreen(<PlanSupporterScreen supporter plans />);
        await flush();
        await flush();
        const shown = screen.getTextContent();
        expect(shown).toContain(t('planSurface.teamPaymentUnconfirmed'));
        expect(shown).not.toContain(t('planSurface.overdue'));
        expect(shown).toContain(t('planSurface.youreOn', { plan: 'Plus' }));
        expect(shown).not.toContain(t('planSurface.manageBilling'));
        await screen.unmount();
    });

    it.each(['web', 'ios', 'android'] as const)('offers the one-time Company Supporter Pass on the web only, and no Hosted Home, on %s', async (os) => {
        Platform.OS = os;
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const cloud = freeOnCloud([plus]);
        // A Home that bills Accounts makes the checkout itself and publishes no fixed link.
        cloud.offers = { ...cloud.offers!, supporter: { ...cloud.offers!.supporter!, checkoutUrls: undefined, accountCheckoutAvailable: { monthly: false, once: true } } };
        await bindOfferAccount();
        respond = () => Response.json(cloud);
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();

        expect(screen.findAllByTestId('plan-add-on-home')).toHaveLength(0);
        if (os !== 'web') {
            // App Store and Play builds sell only what the store sells (Guideline 3.1.1).
            expect(screen.findAllByTestId('plan-add-on-companyPass')).toHaveLength(0);
            return;
        }
        expect(texts(screen.root.find((node) => node.props.testID === 'plan-add-on-companyPass') as never)).toContain('$100');
        const shows = modal.show!.mock.calls;
        const before = shows.length;
        await screen.pressByTestIdAsync('plan-add-on-companyPass');
        expect(shows.slice(before).map(([config]) => config.props)).toEqual([
            expect.objectContaining({ initialInterval: 'once', initialAmountMinor: 10_000 }),
        ]);
    });

    it.each([
        ['Happier Cloud', 'web', HAPPIER_CLOUD_SERVER_URL, false],
        ['a phone', 'ios', 'https://self-hosted.example.test', false],
        ['a self-hosted Home', 'web', 'https://self-hosted.example.test', true],
    ] as const)('a supporter code link on %s opens the purchase sheet only where a code can be applied', async (_place, os, serverUrl, applies) => {
        Platform.OS = os;
        await upsertAndActivateServer({ serverUrl });
        respond = () => Response.json(freeOnCloud([]));
        const shows = modal.show!.mock.calls;
        const before = shows.length;
        modal.alert!.mockClear();
        await bindOfferAccount();
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter prefilledSupporterCode={'ab12'.repeat(8)} />);
        await flush();

        expect(shows.slice(before).map(([config]) => config.props)).toEqual(applies
            ? [expect.objectContaining({ allowCodePaste: true, prefilledCode: 'ab12'.repeat(8) })] : []);
        expect(modal.alert!.mock.calls).toEqual(applies ? [] : [[t('planSurface.alreadySupporter'), t('planSurface.codeUnsupported')]]);
        await screen.unmount();
    });

    it.each(['web', 'ios', 'android'] as const)('offers the Company / Self-Hosted Server Supporter Pass on a self-hosted server on the web only, on %s', async (os) => {
        Platform.OS = os;
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        const selfHosted = freeOnCloud([]);
        selfHosted.offers = { ...selfHosted.offers!, baseLimits: null, supporter: { ...selfHosted.offers!.supporter!, checkoutUrls: { monthly: 'https://buy.example.test/m', once: 'https://buy.example.test/o' } } };
        await bindOfferAccount();
        respond = () => Response.json(selfHosted);
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        if (os !== 'web') {
            expect(screen.findAllByTestId('plan-add-on-companyPass')).toHaveLength(0);
            return;
        }
        expect(texts(screen.root.find((node) => node.props.testID === 'plan-add-on-companyPass') as never)).toContain('$100');
        const shows = modal.show!.mock.calls;
        const before = shows.length;
        await screen.pressByTestIdAsync('plan-add-on-companyPass');
        expect(shows.slice(before).map(([config]) => config.props)).toEqual([
            expect.objectContaining({ initialInterval: 'once', initialAmountMinor: 10_000 }),
        ]);
    });

    async function bindPlanCheckout(read: () => AccountPlanResponseV1, changeRequests: unknown[] = [], receipt?: {
        checkoutId: string;
        refresh: (input: unknown) => object;
        status?: () => number;
    }, checkoutRequests: unknown[] = [], options: { ringRequests?: unknown[]; portalRequests?: unknown[]; onPlanRead?: () => void; checkoutPrice?: (url: URL) => object; change?: () => { body: object; status?: number } } = {}) {
        const accountId = 'plan-catalog-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Catalog Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { select: () => {
            options.onPlanRead?.();
            const data = read();
            return { body: { ...data, offers: { ...data.offers, billingReference: 'account' } } };
        } });
        homes.answer(serverId, 'POST /v1/billing/checkout', { select: input => {
            checkoutRequests.push(input);
            return { body: { url: 'https://buy.example.test/plus', ...(receipt && { checkoutId: receipt.checkoutId }) } };
        } });
        await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, 'PUT /v1/account/supporter/ring', { select: input => {
            options.ringRequests?.push(input);
            return { body: { visible: true, hasPublishedPublicProfile: true } };
        } });
        if (options.checkoutPrice) {
            homes.answer(serverId, 'GET /v1/billing/plan-switch/estimate', {
                select: (_input, request) => ({ body: options.checkoutPrice?.(new URL(request.url)) }),
            });
        }
        if (options.portalRequests) {
            homes.answer(serverId, 'POST /v1/billing/portal', { select: input => {
                options.portalRequests?.push(input);
                return { body: { url: 'https://billing.example.test/personal-portal' } };
            } });
        }
        homes.answer(serverId, 'POST /v1/billing/plan-switch', { select: input => {
            changeRequests.push(input);
            return options.change?.() ?? { body: { status: 'changed' } };
        } });
        homes.answer(serverId, 'POST /v1/billing/refresh', {
            select: input => ({ status: receipt?.status?.(), body: receipt?.refresh(input) ?? { ok: true } }),
        });
        return async () => {
            binding.dispose();
            await homes.reset();
        };
    }

    it('refuses checkout if the offer is withdrawn while the plan confirmation is open', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        let current = freeOnCloud([plus]);
        const cleanup = await bindPlanCheckout(() => current);
        openBrowser.mockClear();
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            const before = modal.show!.mock.calls.length;
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
            await screen.pressByTestIdAsync('plan-ladder-cta-plus');
            const sheet = modal.show!.mock.calls.slice(before).map(([config]) => config.props)
                .find(props => typeof props?.onConfirm === 'function');
            expect(sheet).toBeDefined();
            current = freeOnCloud([]);
            await act(async () => { await refreshAccountPlan(); });
            let result: unknown;
            await act(async () => { result = await (sheet!.onConfirm as (interval: string) => Promise<unknown>)('month'); });
            expect(result).toBe('unavailable');
            expect(openBrowser).not.toHaveBeenCalled();
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it('opens the comparison before sending a billed upgrade without reopening the browser or overriding the ring opt-out', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const pro = { id: 'pro', name: 'Pro', limits: limits(365, 90, 1_000), prices: [price(1900)] };
        const changeRequests: unknown[] = [];
        const ringRequests: unknown[] = [];
        const cleanup = await bindPlanCheckout(() => ({
            ...freeOnCloud([plus, pro]),
            supporter: { active: true, since: 1, number: 7, recurringSince: null },
            supporterRing: false,
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', subscriptionId: 'sub-plus', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
        }), changeRequests, undefined, [], { ringRequests });
        openBrowser.mockClear();
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            const before = modal.show!.mock.calls.length;
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-pro')).toBeTruthy());
            await screen.pressByTestIdAsync('plan-ladder-cta-pro');
            const sheet = modal.show!.mock.calls.slice(before).map(([config]) => config.props)
                .find(props => typeof props?.onConfirm === 'function');
            expect(sheet).toBeDefined();
            expect(changeRequests).toEqual([]);
            let result: unknown;
            await act(async () => { result = await (sheet!.onConfirm as (interval: string) => Promise<unknown>)('month'); });
            expect(result).toBe('changed');
            expect(changeRequests).toEqual([{ offerId: 'pro', reviewedSource: {
                subscriptionId: 'sub-plus', planId: 'plus', interval: 'month', endsAt: null, renews: true,
            } }]);
            expect(openBrowser).not.toHaveBeenCalled();
            const thankYou = modal.show!.mock.calls.slice(before).map(([config]) => config)
                .find(config => config.props?.editionLabel === 'Pro');
            if (!thankYou) throw new Error('Expected the Pro thank-you from the confirmed change');
            const ThankYou = thankYou.component;
            const thanks = await renderScreen(<ThankYou {...thankYou.props} onClose={() => {}} />);
            try {
                await flush();
                expect(ringRequests).toEqual([]);
            } finally {
                await thanks.unmount();
                await screen.unmount();
            }
        } finally {
            await cleanup();
        }
    });

    const yearlyPlus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699), { ...price(6_900), interval: 'year' as const }] };
    const sheetSince = (before: number) => modal.show!.mock.calls.slice(before).map(([config]) => config.props)
        .find(props => typeof props?.onConfirm === 'function')!;

    it.each(['month', 'year'] as const)('reviews a move from ending Pro to %s Plus and can keep Pro after scheduling', async (interval) => {
        const requests: unknown[] = [];
        const portalRequests: unknown[] = [];
        const pro = { ...yearlyPlus, id: 'pro', name: 'Pro', prices: [price(1900)] };
        const ending = {
            id: 'pro', name: 'Pro', via: 'account', source: 'polar', subscriptionId: 'sub-pro',
            endsAt: Date.UTC(2027, 11, 12), renews: false, graceEndsAt: null, overdue: false, interval: 'month',
        } satisfies NonNullable<AccountPlanResponseV1['plan']>;
        let current: NonNullable<AccountPlanResponseV1['plan']> = ending;
        const date = formatPlanDate(ending.endsAt);
        const cleanup = await bindPlanCheckout(() => ({ ...freeOnCloud([yearlyPlus, pro]), plan: current }),
            requests, undefined, [], {
                portalRequests,
                checkoutPrice: (url) => {
                    expect(url.searchParams.get('product')).toBe(`plan:plus:${interval}`);
                    return { estimate: { amountMinor: 0, currency: 'usd', startsAt: new Date(ending.endsAt).toISOString() } };
                },
                change: () => {
                    current = requests.length === 1
                        ? { ...ending, renews: true, nextPlan: { planId: 'plus', interval } }
                        : { ...ending, renews: true };
                    return { body: { status: 'changed' } };
                },
            });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        const onClose = vi.fn();
        let review: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-move-plus')).not.toBeNull());
            if (interval === 'year') await screen.pressByTestIdAsync('plan-interval:year');
            const before = modal.show!.mock.calls.length;
            openBrowser.mockClear();
            await screen.pressByTestIdAsync('plan-ladder-move-plus');
            const sheet = sheetSince(before);
            expect(sheet).toMatchObject({ intent: 'change', target: { id: 'plus' }, interval });
            const { PlanUpgradeSheet } = await import('@/components/plans/offer/PlanUpgradeSheet');
            review = await renderScreen(
                <ModalChromeHost>{setChrome => <PlanUpgradeSheet {...sheet as React.ComponentProps<typeof PlanUpgradeSheet>} setChrome={setChrome} onClose={onClose} />}</ModalChromeHost>,
            );
            await vi.waitFor(() => expect(review?.findHostByTestId('plan-upgrade-due-today')).not.toBeNull());
            expect(review.getTextContent()).toContain('$0');
            expect(review.getTextContent()).toContain(t('planSurface.moveToPlanLead', { from: 'Pro', to: 'Plus', date }));
            expect(review.getTextContent()).toContain(date);
            expect(review.getTextContent()).toContain(interval === 'year' ? '$69' : '$6.99');
            expect(review.getTextContent()).toContain(t('planSurface.renewsAgain'));
            expect(review.getTextContent()).not.toContain(t('planInterval.yearlyUntil', { date }));
            expect(review.getTextContent()).not.toContain(t('planSurface.replacesFromToday', { plan: 'Pro', price: '$19' }));
            await review.pressByTestIdAsync('plan-upgrade-confirm');
            expect(requests).toEqual([expect.objectContaining({ offerId: 'plus', renewalShown: true, ...(interval === 'year' && { interval }) })]);
            expect(openBrowser).not.toHaveBeenCalled();
            expect(portalRequests).toEqual([]);
            await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
            await act(async () => { await refreshAccountPlan(); });
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-keep-plan')).not.toBeNull());
            const status = texts(screen.findHostByTestId('plan-status-line')!);
            expect(status).toContain(interval === 'year' ? '$69' : '$6.99');
            expect(status).toContain(date);
            // The waiting move says when it starts; the same plan billed the other way is still a change to choose.
            const starts = screen.findHostByTestId('plan-ladder-starts-plus');
            expect(starts && texts(starts)).toContain(t('planInterval.startsOn', { date }));
            expect(screen.findHostByTestId('plan-ladder-move-plus')).toBeNull();
            await screen.pressByTestIdAsync(`plan-interval:${interval === 'year' ? 'month' : 'year'}`);
            expect(screen.findHostByTestId('plan-ladder-move-plus')).not.toBeNull();
            await screen.pressByTestIdAsync(`plan-interval:${interval}`);
            await screen.pressByTestIdAsync('plan-ladder-keep-plan');
            expect(requests[1]).toMatchObject({ offerId: 'pro', intervalChange: 'keep' });
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-keep-plan')).toBeNull());
            expect(screen.findHostByTestId('plan-ladder-move-plus')).not.toBeNull();
        } finally {
            await review?.unmount();
            await screen.unmount();
            await cleanup();
        }
    });

    it.each([
        ['app_store', 'https://apps.apple.com/account/subscriptions'],
        ['play', 'https://play.google.com/store/account/subscriptions'],
    ] as const)('opens the %s subscription manager when moving to Plus', async (source, url) => {
        const requests: unknown[] = [];
        const pro = { ...yearlyPlus, id: 'pro', name: 'Pro', prices: [price(1900)] };
        const cleanup = await bindPlanCheckout(() => ({
            ...freeOnCloud([yearlyPlus, pro]),
            plan: { id: 'pro', name: 'Pro', via: 'account', source, endsAt: Date.now() + 86_400_000,
                renews: true, graceEndsAt: null, overdue: false, interval: 'month' },
        }), requests);
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-move-plus')).not.toBeNull());
            const before = modal.show!.mock.calls.length;
            openBrowser.mockClear();
            await screen.pressByTestIdAsync('plan-ladder-move-plus');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledWith(url));
            expect(sheetSince(before)).toBeUndefined();
            expect(requests).toEqual([]);
        } finally {
            await screen.unmount();
            await cleanup();
        }
    });

    it.each(['web', 'desktop', 'ios', 'android'] as const)('offers a newly mapped yearly price only in a browser on %s', async (os) => {
        if (os === 'desktop') vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => {} });
        Platform.OS = os === 'desktop' ? 'web' : os;
        let plans: PlanDefinitionV1[] = [{ ...yearlyPlus, prices: [price(699)] }];
        respond = () => Response.json(freeOnCloud(plans));
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        try {
            await flush();
            expect(screen.findByTestId('plan-ladder-column-plus')).toBeTruthy();
            expect(screen.findAllByTestId('plan-interval:year')).toHaveLength(0);
            plans = [yearlyPlus];
            await act(async () => { await refreshAccountPlan(); });
            expect(screen.findAllByTestId('plan-interval:year').length > 0).toBe(os === 'web');
            if (os !== 'web') expect(texts(screen.root as never)).not.toContain('$69');
            if (os === 'desktop') expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy();
        } finally {
            await screen.unmount();
            if (os === 'desktop') vi.unstubAllGlobals();
        }
    });

    it('asks the active Home for the first charge when opening a hosted referral offer', async () => {
        const estimates: URLSearchParams[] = [];
        const cleanup = await bindPlanCheckout(() => ({ ...freeOnCloud([yearlyPlus]), customerReferralsAvailable: true }),
            [], undefined, [], { checkoutPrice: (url) => {
                estimates.push(url.searchParams);
                return { estimate: null, checkout: { amountMinor: 350, currency: 'usd' } };
            } });
        const previousProfile = storage.getState().profile;
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('Expected a signed-in test Account');
        storage.setState({ profile: { ...previousProfile, id: scope.accountId } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
            expect(estimates).toHaveLength(0);
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-cta-plus');
            const load = sheetSince(before).loadCheckoutPrice as (interval: string, signal: AbortSignal) => Promise<unknown>;
            await act(async () => {
                await expect(load('month', new AbortController().signal)).resolves.toEqual({ amountMinor: 350, currency: 'usd' });
            });
            expect(estimates[0]?.get('product')).toBe('plan:plus:month');
            expect(estimates[0]?.get('checkoutReturnUrl')).toBeTruthy();
            await screen.unmount();
        } finally {
            storage.setState({ profile: previousProfile });
            await cleanup();
        }
    });

    it('opens the yearly checkout from the yearly view', async () => {
        const requests: unknown[] = [];
        const cleanup = await bindPlanCheckout(() => freeOnCloud([yearlyPlus]), [], undefined, requests);
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
            await screen.pressByTestIdAsync('plan-interval:year');
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-cta-plus');
            const sheet = sheetSince(before);
            expect(sheet.interval).toBe('year');
            await act(async () => { await (sheet.onConfirm as (interval: string) => Promise<unknown>)('year'); });
            expect(requests).toEqual([expect.objectContaining({ product: 'plan:plus:year' })]);
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it.each(['month', 'year'] as const)('buys an annual-only Plus from the %s view', async (view) => {
        const requests: unknown[] = [];
        const monthlyPro = { ...yearlyPlus, id: 'pro', name: 'Pro', prices: [price(1900)] };
        const cleanup = await bindPlanCheckout(() => freeOnCloud([
            { ...yearlyPlus, prices: yearlyPlus.prices.filter((offer) => offer.interval === 'year') },
            monthlyPro,
        ]), [], undefined, requests);
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-billing-plus')).toBeTruthy());
            if (view === 'year') await screen.pressByTestIdAsync('plan-interval:year');
            const plus = screen.findByTestId('plan-ladder-column-plus')!;
            expect(texts(plus as never)).toContain(t('planInterval.billedYearly', { price: '$69' }));
            expect(texts(plus as never)).not.toContain('$0');
            const pro = texts(screen.findByTestId('plan-ladder-column-pro')! as never);
            expect(pro).toContain('$19');
            expect(pro).toContain(t('planInterval.billedMonthly'));
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-cta-plus');
            const sheet = sheetSince(before);
            const { PlanUpgradeSheet } = await import('@/components/plans/offer/PlanUpgradeSheet');
            const review = await renderScreen(
                <ModalChromeHost>{setChrome => <PlanUpgradeSheet {...sheet as React.ComponentProps<typeof PlanUpgradeSheet>} setChrome={setChrome} onClose={vi.fn()} />}</ModalChromeHost>,
            );
            expect(review.getTextContent()).toContain('$69');
            expect(review.findAllByTestId('plan-upgrade-interval:month')).toHaveLength(0);
            await review.pressByTestIdAsync('plan-upgrade-confirm');
            expect(requests).toEqual([expect.objectContaining({ product: 'plan:plus:year' })]);
            await review.unmount();
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it.each(['month', 'year'] as const)('shows a first %s purchase of Pro alongside a granted Plus', async (period) => {
        const requests: unknown[] = [];
        const pro = { ...yearlyPlus, id: 'pro', name: 'Pro', limits: limits(365, 30, 1000),
            prices: [price(1900), { ...price(19000), interval: 'year' as const }] };
        const cleanup = await bindPlanCheckout(() => ({
            ...freeOnCloud([yearlyPlus, pro]),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'grant', endsAt: null, renews: false, graceEndsAt: null, overdue: false },
        }), [], undefined, requests);
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-pro')).toBeTruthy());
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-cta-pro');
            const { PlanUpgradeSheet } = await import('@/components/plans/offer/PlanUpgradeSheet');
            const sheet = sheetSince(before);
            const review = await renderScreen(
                <ModalChromeHost>{setChrome => <PlanUpgradeSheet {...sheet as React.ComponentProps<typeof PlanUpgradeSheet>} setChrome={setChrome} onClose={vi.fn()} />}</ModalChromeHost>,
            );
            await review.pressByTestIdAsync(`plan-upgrade-interval:${period}`);
            expect(review.findHostByTestId('plan-upgrade-changes')).not.toBeNull();
            expect(review.findHostByTestId('plan-upgrade-due-today')).not.toBeNull();
            expect(review.getTextContent()).toContain(period === 'year' ? '$190' : '$19');
            await review.pressByTestIdAsync('plan-upgrade-confirm');
            expect(requests).toEqual([expect.objectContaining({ product: `plan:pro:${period}` })]);
            await review.unmount();
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it.each(['before', 'after'] as const)('ends an unconfirmed upgrade when the exact plan is published %s the reply', async (publication) => {
        const changeRequests: unknown[] = [];
        const pro = { ...yearlyPlus, id: 'pro', name: 'Pro', prices: [price(1900)] };
        const plus = {
            id: 'plus', name: 'Plus', via: 'account', source: 'polar', subscriptionId: 'sub-plus',
            endsAt: Date.UTC(2027, 11, 12), renews: true, graceEndsAt: null, overdue: false, interval: 'month',
        } satisfies NonNullable<AccountPlanResponseV1['plan']>;
        const upgraded = { ...plus, id: 'pro', name: 'Pro' };
        let current: NonNullable<AccountPlanResponseV1['plan']> = plus;
        const cleanup = await bindPlanCheckout(() => ({ ...freeOnCloud([yearlyPlus, pro]), plan: current }),
            changeRequests, undefined, [], { change: () => {
                if (publication === 'before') current = upgraded;
                return { status: 503, body: { error: 'plan_change_unconfirmed' } };
            } });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
        const onClose = vi.fn();
        let review: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-cta-pro')).not.toBeNull());
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-cta-pro');
            const sheet = sheetSince(before);
            const { PlanUpgradeSheet } = await import('@/components/plans/offer/PlanUpgradeSheet');
            review = await renderScreen(
                <ModalChromeHost>{setChrome => <PlanUpgradeSheet {...sheet as React.ComponentProps<typeof PlanUpgradeSheet>} setChrome={setChrome} onClose={onClose} />}</ModalChromeHost>,
            );
            modal.alert!.mockClear();
            await review.pressByTestIdAsync('plan-upgrade-confirm');
            if (publication === 'after') {
                await vi.waitFor(() => expect(review!.getTextContent()).toContain(t('planSurface.planChangeUnconfirmed')));
                current = { ...upgraded, interval: 'year' };
                await act(async () => { await refreshAccountPlan(); });
                expect(onClose).not.toHaveBeenCalled();
                expect(review.getTextContent()).toContain(t('planSurface.planChangeUnconfirmed'));
                current = upgraded;
                await act(async () => { await refreshAccountPlan(); });
            }
            await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
            expect(modal.alert!.mock.calls).toEqual([[t('planInterval.planChanged')]]);
            expect(changeRequests).toHaveLength(1);
        } finally {
            await review?.unmount();
            await screen.unmount();
            await cleanup();
        }
    });

    it.each(['year', 'month'] as const)('refreshes a stale Keep %s before the next priced switch', async interval => {
        const next = interval === 'year' ? 'month' : 'year';
        const changeRequests: unknown[] = [];
        const plan = {
            id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 11, 12),
            subscriptionId: 'sub-plus', renews: true, graceEndsAt: null, overdue: false, interval, nextInterval: next,
        } satisfies NonNullable<AccountPlanResponseV1['plan']>;
        let current: NonNullable<AccountPlanResponseV1['plan']> = plan;
        const cleanup = await bindPlanCheckout(() => ({ ...freeOnCloud([yearlyPlus]), plan: current }),
            changeRequests, undefined, [], {
                change: () => {
                    current = { ...plan, interval: next, nextInterval: undefined };
                    return { body: { status: 'unchanged' } };
                },
                checkoutPrice: () => ({ estimate: { amountMinor: 350, currency: 'usd' } }),
            });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-switch-interval')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t(interval === 'year' ? 'planInterval.keepYearly' : 'planInterval.keepMonthly'));
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-switch-interval');
            await vi.waitFor(() => expect(changeRequests).toEqual([
                { offerId: 'plus', ...(interval === 'year' && { interval }), intervalChange: 'keep',
                    reviewedSource: { subscriptionId: plan.subscriptionId, planId: plan.id, interval, endsAt: plan.endsAt, renews: plan.renews } },
            ]));
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-switch-interval')).toBeNull());
            expect(modal.show!.mock.calls).toHaveLength(before);
            await screen.pressByTestIdAsync('plan-interval:' + interval);
            await screen.pressByTestIdAsync('plan-ladder-switch-interval');
            expect(sheetSince(before)).toMatchObject({ interval, billedInterval: next, intent: 'change' });
            expect(changeRequests).toHaveLength(1);
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it('retires a failed Keep notice when the same subscription drops the pending interval', async () => {
        const requested = {
            id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 11, 12),
            subscriptionId: 'sub-plus', renews: true, graceEndsAt: null, overdue: false, interval: 'year', nextInterval: 'month',
        } satisfies NonNullable<AccountPlanResponseV1['plan']>;
        let current: NonNullable<AccountPlanResponseV1['plan']> = requested;
        const cleanup = await bindPlanCheckout(() => ({ ...freeOnCloud([yearlyPlus]), plan: current }),
            [], undefined, [], { change: () => ({ status: 502, body: { error: 'plan_change_unconfirmed' } }) });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            try {
                await vi.waitFor(() => expect(screen.findHostByTestId('plan-ladder-switch-interval')).not.toBeNull());
                await screen.pressByTestIdAsync('plan-ladder-switch-interval');
                await vi.waitFor(() => expect(screen.findHostByTestId('plan-inline-error')).not.toBeNull());

                current = { ...requested, subscriptionId: 'sub-other', nextInterval: undefined };
                await act(async () => refreshAccountPlan());
                expect(screen.findHostByTestId('plan-ladder-switch-interval')).toBeNull();
                expect(screen.findHostByTestId('plan-inline-error')).not.toBeNull();

                current = { ...requested, nextInterval: undefined };
                await act(async () => refreshAccountPlan());
                expect(screen.findHostByTestId('plan-ladder-switch-interval')).toBeNull();
                expect(screen.findHostByTestId('plan-inline-error')).toBeNull();
            } finally {
                await screen.unmount();
            }
        } finally {
            await cleanup();
        }
    });

    it.each([{ renews: true }, { renews: false }])('opens on how the person pays, and changes the period of their plan (renews: $renews) through the billed change, without a thank-you', async ({ renews }) => {
        const changeRequests: unknown[] = [];
        const estimates: string[] = [];
        const cleanup = await bindPlanCheckout(() => ({
            ...freeOnCloud([yearlyPlus]),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', subscriptionId: 'sub-plus',
                endsAt: Date.UTC(2027, 11, 12), renews, graceEndsAt: null, overdue: false, interval: 'month' },
        }), changeRequests, undefined, [], { checkoutPrice: (url) => {
            estimates.push(url.searchParams.get('product') ?? '');
            return { estimate: estimates.length === 1 ? null : { amountMinor: 350, currency: 'usd' } };
        } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter={false} />);
            await vi.waitFor(() => expect(screen.findAllByTestId('plan-ladder-current-plus').length).toBeGreaterThan(0));
            await screen.pressByTestIdAsync('plan-interval:year');
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-switch-interval');
            const sheet = sheetSince(before);
            expect(sheet).toMatchObject({ interval: 'year', billedInterval: 'month', ending: !renews });
            const { PlanUpgradeSheet } = await import('@/components/plans/offer/PlanUpgradeSheet');
            const review = await renderScreen(
                <ModalChromeHost>{setChrome => <PlanUpgradeSheet {...sheet as React.ComponentProps<typeof PlanUpgradeSheet>} setChrome={setChrome} onClose={vi.fn()} />}</ModalChromeHost>,
            );
            try {
                await vi.waitFor(() => expect(review.findHostByTestId('plan-upgrade-estimate-retry')).not.toBeNull());
                await review.pressByTestIdAsync('plan-upgrade-estimate-retry');
                await vi.waitFor(() => expect(review.getTextContent()).toContain('$3.50'));
                expect(estimates).toEqual(['plan:plus:year', 'plan:plus:year']);
                const opened = modal.show!.mock.calls.length;
                await review.pressByTestIdAsync('plan-upgrade-confirm');
                await vi.waitFor(() => expect(changeRequests).toEqual([{
                    offerId: 'plus', interval: 'year', intervalChange: 'reviewed', ...(renews ? {} : { renewalShown: true }),
                    reviewedSource: { subscriptionId: 'sub-plus', planId: 'plus', interval: 'month', endsAt: Date.UTC(2027, 11, 12), renews },
                }]));
                expect(modal.show!.mock.calls.length).toBe(opened);
                const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
                await act(async () => { retireActiveServerAccountScopeLifetime(); });
                expect(review.getTextContent()).not.toContain('$3.50');
            } finally {
                await review.unmount();
            }
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it('changes nothing on the signed-in Account when the sample Plans page confirms a switch', async () => {
        const changeRequests: unknown[] = [];
        const cleanup = await bindPlanCheckout(() => freeOnCloud([yearlyPlus]), changeRequests);
        try {
            const { PlansSpecimen } = await import('@/components/dev/plans/PlansSpecimen');
            const screen = await renderScreen(<PlansSpecimen state="yearly-monthly" />);
            await screen.pressByTestIdAsync('plan-interval:year');
            const before = modal.show!.mock.calls.length;
            await screen.pressByTestIdAsync('plan-ladder-switch-interval');
            const sheet = sheetSince(before);
            let result: unknown;
            await act(async () => { result = await (sheet.onConfirm as (interval: string) => Promise<unknown>)('year'); });
            expect(result).toBe('unavailable');
            expect(changeRequests).toEqual([]);
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it('keeps the sample Company Pass checkout away from the signed-in Account', async () => {
        Platform.OS = 'web';
        const checkoutRequests: unknown[] = [];
        const cleanup = await bindPlanCheckout(() => freeOnCloud([yearlyPlus]), [], undefined, checkoutRequests);
        openBrowser.mockClear();
        try {
            const { PlansSpecimen } = await import('@/components/dev/plans/PlansSpecimen');
            const screen = await renderScreen(<PlansSpecimen state="free" />);
            try {
                const before = modal.show!.mock.calls.length;
                await screen.pressByTestIdAsync('plan-add-on-companyPass');
                const [offer] = modal.show!.mock.calls.slice(before);
                expect(offer?.[0].props).toMatchObject({ initialInterval: 'once', initialAmountMinor: 10_000 });
                const Offer = offer[0].component;
                const sheet = await renderScreen(
                    <ModalChromeHost>{setChrome => <Offer {...offer[0].props} setChrome={setChrome} onClose={vi.fn()} />}</ModalChromeHost>,
                );
                try {
                    const pay = sheet.root.find(node => node.props.testID === 'supporter-checkout-cta'
                        && typeof node.props.onPress === 'function');
                    await act(async () => pay.props.onPress());
                    await vi.waitFor(() => {
                        expect(sheet.findByTestId('supporter-pending')
                            ?? sheet.findByTestId('supporter-offer-error')).toBeTruthy();
                    });
                    expect(checkoutRequests).toHaveLength(0);
                    expect(openBrowser).not.toHaveBeenCalled();
                } finally {
                    await sheet.unmount();
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            await cleanup();
        }
    });

    it('celebrates the settled checkout with its edition even if another plan arrives first', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        let current = freeOnCloud([plus]);
        const checkoutId = '095cccb6-cd9e-4e56-92b5-31a8832ef7b7';
        let status: 'pending' | 'settled' = 'pending';
        const cleanup = await bindPlanCheckout(() => current, [], {
            checkoutId,
            refresh: input => {
                expect(input).toEqual({ checkoutId });
                return { ok: true, checkoutReceipt: { status } };
            },
        });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
            const shows = modal.show!.mock.calls;
            const before = shows.length;

            await screen.pressByTestIdAsync('plan-ladder-cta-plus');
            const sheet = shows.slice(before).map(([config]) => config.props).find((props) => typeof props?.onConfirm === 'function');
            expect(sheet).toEqual(expect.objectContaining({ target: expect.objectContaining({ id: 'plus' }), current: expect.objectContaining({ id: 'free' }) }));
            let result: unknown;
            await act(async () => { result = await (sheet!.onConfirm as (interval: string) => Promise<unknown>)('month'); });
            expect(result).toBe('opened');
            current = {
                ...freeOnCloud([plus]),
                plan: { id: 'plus', name: 'Plus', via: 'account', source: 'grant', endsAt: null, renews: false, graceEndsAt: null, overdue: false },
                supporter: { active: true, since: Date.UTC(2026, 10, 3), number: 7, recurringSince: null },
            };
            await screen.pressByTestIdAsync('plan-check-again');
            await flush();
            expect(shows.slice(before).map(([config]) => config.props).filter((props) => typeof props?.onConfirm !== 'function')).toEqual([]);
            expect(screen.findByTestId('plan-check-again')).toBeTruthy();

            // Asked from the sheet that waits for it, the settled checkout closes that sheet before the thank-you opens.
            status = 'settled';
            modal.hide!.mockClear();
            const { checkAgain } = sheet!.checkout as { checkAgain: () => Promise<string | null> };
            await act(async () => { expect(await checkAgain()).toBeNull(); });
            await flush();
            expect(modal.hide).toHaveBeenCalledTimes(1);
            const opened = shows.slice(before).map(([config]) => config.props).filter((props) => typeof props?.onConfirm !== 'function');
            expect(opened).toEqual([expect.objectContaining({ editionLabel: 'Plus' })]);
            await screen.unmount();
        } finally {
            await cleanup();
        }
    });

    it('shows the signed provider failure and keeps the same checkout available for another check', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const checkoutId = '095cccb6-cd9e-4e56-92b5-31a8832ef7b7';
        let response = { status: 502, body: { error: 'provider_unavailable' } as object };
        const receiptRequests: unknown[] = [];
        const cleanup = await bindPlanCheckout(() => freeOnCloud([plus]), [], {
            checkoutId,
            status: () => response.status,
            refresh: input => {
                receiptRequests.push(input);
                return response.body;
            },
        });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            try {
                await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
                const before = modal.show!.mock.calls.length;
                await screen.pressByTestIdAsync('plan-ladder-cta-plus');
                const sheet = modal.show!.mock.calls.slice(before).map(([config]) => config.props)
                    .find(props => typeof props?.onConfirm === 'function');
                expect(sheet).toBeDefined();
                await act(async () => { expect(await (sheet!.onConfirm as (interval: string) => Promise<unknown>)('month')).toBe('opened'); });
                const checkAgain = async () => {
                    const button = screen.root.find(node => node.props.testID === 'plan-check-again' && typeof node.props.action === 'function');
                    await act(async () => button.props.action());
                };
                await checkAgain();
                expect(texts(screen.root)).toContain(t('planSurface.checkoutUnavailable'));
                expect(screen.findByTestId('plan-check-again')).toBeTruthy();

                response = { status: 503, body: {} };
                await checkAgain();
                expect(texts(screen.root)).toContain(t('planSurface.checkFailed'));
                expect(screen.findByTestId('plan-check-again')).toBeTruthy();

                response = { status: 200, body: { ok: true, checkoutReceipt: { status: 'settled' } } };
                await checkAgain();
                expect(screen.findByTestId('plan-check-again')).toBeFalsy();
                expect(receiptRequests).toEqual([{ checkoutId }, { checkoutId }, { checkoutId }]);
            } finally {
                await screen.unmount();
            }
        } finally {
            await cleanup();
        }
    });

    it.each(['first publication', 'later publication', 'manual retry'] as const)('settles an exact receipt through %s while focused', async (settlesVia) => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const idle = freeOnCloud([plus]);
        let current = idle;
        let settled = false;
        const receiptRequests: unknown[] = [];
        let planReads = 0;
        const checkoutId = '095cccb6-cd9e-4e56-92b5-31a8832ef7b7';
        const cleanup = await bindPlanCheckout(() => current, [], {
            checkoutId,
            refresh: input => {
                receiptRequests.push(input);
                return { ok: true, checkoutReceipt: { status: settled ? 'settled' : 'pending' } };
            },
        }, [], { onPlanRead: () => { planReads += 1; } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            try {
                await vi.waitFor(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
                const shows = modal.show!.mock.calls;
                const before = shows.length;
                await screen.pressByTestIdAsync('plan-ladder-cta-plus');
                const sheet = shows.slice(before).map(([config]) => config.props).find(props => typeof props?.onConfirm === 'function');
                expect(sheet).toBeDefined();
                await act(async () => { expect(await (sheet!.onConfirm as (interval: string) => Promise<unknown>)('month')).toBe('opened'); });
                const thankYous = () => shows.slice(before).map(([config]) => config.props).filter(props => typeof props?.onConfirm !== 'function');

                const anotherPurchase = { active: true, since: 1000, number: 7, recurringSince: null };
                current = { ...idle, supporter: anotherPurchase };
                await act(async () => invalidateAccountPlan());
                await vi.waitFor(() => expect(getAccountPlanEntry().data?.supporter).toEqual(anotherPurchase));
                await flush();
                expect(receiptRequests).toEqual([]);
                expect(thankYous()).toEqual([]);

                const grant = { id: 'plus', name: 'Plus', via: 'account', source: 'grant', endsAt: null, renews: false, graceEndsAt: null, overdue: false } as const;
                current = { ...current, plan: grant };
                await act(async () => invalidateAccountPlan());
                await vi.waitFor(() => expect(getAccountPlanEntry().data?.plan).toMatchObject(grant));
                await flush();
                expect(receiptRequests).toEqual([]);

                const paid = { ...grant, source: 'polar', interval: 'month', endsAt: Date.UTC(2027, 0, 12), renews: true } as const;
                current = { ...current, plan: { ...paid, interval: 'year' } };
                await act(async () => invalidateAccountPlan());
                await vi.waitFor(() => expect(getAccountPlanEntry().data?.plan?.interval).toBe('year'));
                await flush();
                expect(receiptRequests).toEqual([]);

                settled = settlesVia === 'first publication';
                const readsBeforePublication = planReads;
                current = { ...current, plan: paid };
                await act(async () => invalidateAccountPlan());
                await vi.waitFor(() => expect(getAccountPlanEntry().data?.plan).toMatchObject(paid));
                await flush();
                expect(receiptRequests).toEqual([{ checkoutId }]);
                expect(planReads - readsBeforePublication).toBe(1);
                if (!settled) expect(thankYous()).toEqual([]);
                await act(async () => invalidateAccountPlan());
                await flush();
                expect(receiptRequests).toEqual([{ checkoutId }]);
                if (settlesVia === 'later publication') {
                    const supporter = { ...anotherPurchase, number: 8 };
                    current = { ...current, supporter };
                    await act(async () => invalidateAccountPlan());
                    await vi.waitFor(() => expect(getAccountPlanEntry().data?.supporter).toEqual(supporter));
                    await flush();
                    expect(receiptRequests).toEqual([{ checkoutId }]);

                    settled = true;
                    const renewed = { ...paid, endsAt: Date.UTC(2027, 1, 12) };
                    const readsBeforeRenewal = planReads;
                    current = { ...current, plan: renewed };
                    await act(async () => invalidateAccountPlan());
                    await vi.waitFor(() => expect(getAccountPlanEntry().data?.plan).toMatchObject(renewed));
                    await flush();
                    expect(receiptRequests).toEqual([{ checkoutId }, { checkoutId }]);
                    expect(planReads - readsBeforeRenewal).toBe(1);
                } else if (settlesVia === 'manual retry') {
                    settled = true;
                    const checkAgain = screen.root.find(node => node.props.testID === 'plan-check-again' && typeof node.props.action === 'function');
                    const readsBeforeRetry = planReads;
                    await act(async () => checkAgain.props.action());
                    expect(receiptRequests).toEqual([{ checkoutId }, { checkoutId }]);
                    expect(planReads - readsBeforeRetry).toBe(1);
                }
                await vi.waitFor(() => expect(thankYous()).toEqual([expect.objectContaining({ editionLabel: 'Plus' })]));
                expect(screen.findByTestId('plan-check-again')).toBeFalsy();
            } finally {
                await screen.unmount();
            }
        } finally {
            await cleanup();
        }
    });

    it.each(['web', 'android', 'ios'] as const)('shows plan purchase fine print and opens its legal links on %s', async (os) => {
        Platform.OS = os;
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        respond = () => new Response(JSON.stringify(freeOnCloud([plus])), { status: 200 });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        const finePrint = screen.root.findAll((node) => node.props.testID === 'purchase-legal-fine-print' && String(node.type) === 'Text');
        expect(finePrint).toHaveLength(1);
        if (os === 'web') {
            expect([finePrint[0]!.props.children].flat(Infinity).filter((child) => typeof child === 'string').join('')).toContain('Billed monthly. Cancel any time.');
        }

        openBrowser.mockClear();
        const ids = ['purchase-legal-privacy', 'purchase-legal-terms'];
        const urls = ['https://docs.happier.dev/legal/privacy', 'https://docs.happier.dev/legal/terms-of-sale'];
        if (os === 'ios') {
            ids.push('purchase-legal-apple-eula');
            urls.push('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/');
        } else {
            expect(screen.findAllByTestId('purchase-legal-apple-eula')).toHaveLength(0);
        }
        for (const id of ids) {
            const link = screen.root.find((node) => node.props.testID === id && typeof node.props.onPress === 'function');
            await act(async () => link.props.onPress());
        }
        expect(openBrowser.mock.calls.map(([url]) => url)).toEqual(urls);
    });

    it('previews the exact Supporter number someone would receive, and a blank one where the server cannot say', async () => {
        const offerText = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
            texts(screen.root.find((node) => node.props.testID === 'supporter-offer-block') as never);

        respond = () => Response.json({ ...freeOnCloud([]), nextSupporterNumber: 4 });
        const next = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(offerText(next)).toContain('Supporter No.');
        expect(offerText(next)).toContain('0004');

        resetAccountPlanResourceForTests();
        respond = () => Response.json(freeOnCloud([]));
        const unknown = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(offerText(unknown)).toContain('····');
    });

    it('reads the public Supporter wall once after Show supporters on a self-hosted Home', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        const externalReads: Array<{ url: string; authenticated: boolean }> = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== 'https://self-hosted.example.test') {
                externalReads.push({ url: url.href, authenticated: new Headers(init?.headers).has('Authorization') });
            }
            if (url.pathname === '/supporters.json' || url.pathname === '/v1/supporters/public') {
                return Response.json({ schemaVersion: 1, generatedAt: '2026-12-13', total: 3, entries: [{ number: 3, name: 'Ada' }], githubLabels: [] });
            }
            if (url.pathname === '/v1/account/plan') { planReads++; return respond(); }
            return Response.json({});
        });
        respond = () => Response.json(freeOnCloud([]));

        function SettingsNavigation() {
            const [pathname, setPathname] = React.useState<string>(SETTINGS_ROUTES.plan);
            if (pathname === SETTINGS_ROUTES.credits) return <CreditsScreen />;
            return (
                <DestinationInstanceContext.Provider value={{
                    tabId: 'plans', ref: { kind: 'settings', params: { pageId: 'plan' } }, pathname,
                    focused: true, visible: true, isFocused: () => true,
                    navigation: { push: href => setPathname(String(href)), replace: () => {}, back: () => {} },
                }}>
                    <PlanSupporterScreen plans={false} supporter />
                </DestinationInstanceContext.Provider>
            );
        }

        const selfHosted = await renderScreen(<SettingsNavigation />);
        try {
            await flush();
            expect(planReads).toBe(1);
            // The page itself reads only the public money figures, without a credential; the wall waits for the press.
            expect(externalReads.splice(0)).toEqual([{ url: 'https://stats.happier.dev/finances.json', authenticated: false }]);
            expect(selfHosted.getTextContent()).toContain('····');
            expect(selfHosted.getTextContent()).toContain('Show supporters');

            await selfHosted.pressByTestIdAsync('plan-show-supporters');
            await flush();
            expect(externalReads).toEqual([{ url: 'https://stats.happier.dev/supporters.json', authenticated: false }]);
            expect(selfHosted.getTextContent()).toContain('Ada');
        } finally {
            await selfHosted.unmount();
        }
    });

    const finances = (months: string[]) => ({
        schemaVersion: 1, currency: 'USD', months: months.map((month) => ({ month })),
        goals: [{ id: 'servers', coveredPercent: 61 }, { id: 'everything', coveredPercent: 8 }],
    });

    it('names the last approved month and its share of costs covered, from one read for every surface that asks', async () => {
        respond = () => Response.json(freeOnCloud([]));
        let reads = 0;
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.href === FINANCES_URL) { reads++; return Response.json(finances(['2026-09', '2026-10'])); }
            return url.pathname === '/v1/account/plan' ? respond() : Response.json({});
        });
        // The supporter prompt's own read, still under way while the page opens.
        const prompt = readCostsCovered();
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('October: 8% of costs covered'));
        expect(await prompt).toEqual({ month: '2026-10', percent: 8 });
        expect(reads).toBe(1);
        await screen.unmount();
    });

    it.each([
        ['no approved month', () => Response.json(finances([]))],
        ['no file', () => new Response('Not found', { status: 404 })],
        ['a malformed file', () => new Response('<html>')],
        ['no connection', () => { throw new TypeError('offline'); }],
    ])('draws no share of costs with %s', async (_name, answer) => {
        respond = () => Response.json(freeOnCloud([]));
        let reads = 0;
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.href === FINANCES_URL) { reads++; return answer(); }
            return url.pathname === '/v1/account/plan' ? respond() : Response.json({});
        });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        await flush();
        expect(screen.findAllHostsByTestId('supporter-offer-block').length).toBeGreaterThan(0);
        expect(reads).toBe(1);
        expect(screen.findAllHostsByTestId('costs-covered')).toHaveLength(0);
        await screen.unmount();
    });

    it('captions the unowned pass as a preview', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), nextSupporterNumber: 4 });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        const offer = texts(screen.root.find((node) => node.props.testID === 'supporter-offer-block') as never);
        expect(offer).toContain('Preview of your pass');
        // Styling a pass someone does not own yet happens in the Supporter sheet, its one picker (owner 12-09, PL1).
        expect(stylePickers(screen)).toBe(0);
    });

    it('offers Already a supporter rows on the web only where each applies, and never on iOS or Android', async () => {
        const rows = (screen: Awaited<ReturnType<typeof renderScreen>>) => ({
            paste: screen.findAllByTestId('plan-already-paste-code').length > 0,
            github: screen.findAllByTestId('plan-already-github').length > 0,
            group: texts(screen.root as never).includes('Already a supporter?'),
        });

        // Self-hosted, no pass yet: paste a code bought elsewhere, or claim a GitHub sponsorship.
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        respond = () => Response.json(freeOnCloud([]));
        const selfHosted = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(rows(selfHosted)).toEqual({ paste: true, github: true, group: true });
        const before = modal.show!.mock.calls.length;
        await selfHosted.pressByTestIdAsync('plan-already-paste-code');
        // Its own focused dialog, never the purchase sheet.
        const { OfferSheet } = await import('@/components/plans/offer/OfferSheet');
        const { PasteSupporterCodeModal } = await import('@/components/plans/offer/PasteSupporterCodeModal');
        const opened = modal.show!.mock.calls.slice(before).map(([config]) => (config as { component?: unknown }).component);
        expect(opened).toEqual([PasteSupporterCodeModal]);
        expect(opened).not.toContain(OfferSheet);

        // Cloud supporter without a Contributor pass: no code to paste, GitHub still applies.
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        resetAccountPlanResourceForTests();
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null } });
        const cloudSupporter = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(rows(cloudSupporter)).toEqual({ paste: false, github: true, group: true });

        // Both passes: nothing applies, so the group is gone.
        resetAccountPlanResourceForTests();
        respond = () => Response.json({
            ...freeOnCloud([]),
            supporter: { active: true, since: 1, number: 7, recurringSince: null },
            contributor: { number: 3, since: '2026-11-29T00:00:00.000Z' },
        });
        const both = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(rows(both)).toEqual({ paste: false, github: false, group: false });

        for (const os of ['ios', 'android'] as const) {
            Platform.OS = os;
            resetAccountPlanResourceForTests();
            respond = () => Response.json(freeOnCloud([]));
            const phone = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();
            expect(rows(phone)).toEqual({ paste: false, github: false, group: false });
        }
    });

    it('lets a Cloud supporter copy their supporter code on the web, and never offers it on iOS or Android', async () => {
        const code = 'ab12'.repeat(8);
        const copied: string[] = [];
        // The browser clipboard is the boundary; the screen and the clipboard owner stay real.
        installBrowserClipboardBoundary(async (value) => { copied.push(value); });
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/account/supporter') && init?.method === 'GET') {
                return Response.json({
                    record: { code, number: 7, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null },
                });
            }
            if (url.replace(/\?.*$/, '').endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null } });

        const web = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        await web.pressByTestIdAsync('plan-supporter-copy-code');
        await flush();
        expect(copied).toEqual([code]);
        expect(texts(web.root as never)).toContain('Copied');

        for (const os of ['ios', 'android'] as const) {
            Platform.OS = os;
            resetAccountPlanResourceForTests();
            const phone = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();
            expect(phone.findAllByTestId('plan-supporter-ring').length).toBeGreaterThan(0);
            expect(phone.findAllByTestId('plan-supporter-copy-code')).toHaveLength(0);
        }
    });

    it('gives a contributor-only account its own numbered Contributor card and the perks, but no supporters wall row', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' }, discordAvailable: true });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        const block = screen.root.find((node) => node.props.testID === 'plan-contributor-block');
        const shown = texts(block as never);
        expect(shown).toContain('Contributor No.');
        expect(shown).toContain('0001');
        expect(shown).toContain('happier.dev/contributors');
        expect(shown).not.toContain('Supporter No.');
        expect(screen.findAllByTestId('plan-supporter-ring').length).toBeGreaterThan(0);
        // Contributors are already credited on /contributors; the wall row is for financial backers.
        expect(screen.findAllByTestId('plan-supporter-credits')).toHaveLength(0);
        // A contributor can still back Happier and get a Supporter number of their own.
        expect(screen.findAllByTestId('supporter-offer-block').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('plan-pass-switch:contributor')).toHaveLength(0);

        // Support Happier leads, the Contributor block follows with its pass on the right, and the
        // settings group comes after both.
        expect(blockOrder(screen)).toEqual(['supporter-offer-block', 'plan-contributor-block', 'plan-supporter-ring']);
        expect(contributorDirection(screen)).toBe('row-reverse');
        // Their own pass is the one to style, so the one picker sits in the Contributor block.
        expect(stylePickers(screen)).toBe(1);
        expect(block.findAll((node) => node.props.testID === `supporter-pass-style:${SUPPORTER_PASS_STYLE_IDS[0]}`).length).toBeGreaterThan(0);
        // The ring a contributor wears is theirs, and named for it.
        expect(texts(screen.root.find((node) => node.props.testID === 'plan-supporter-ring') as never)).toContain('Contributor ring');

        // What the pass is and what it gives, with the public page one press away.
        expect(shown).toContain('Happier Contributor');
        expect(shown).toContain('Your merged pull request earned you this permanent pass and all Supporter perks');
        for (const perk of ['A contributor number', 'Silver avatar ring', 'Custom pass styles', 'Contributors page', 'Discord role', 'Pass export & Wallet']) {
            expect(shown).toContain(perk);
        }
        // Discord stays out of the paid Supporter pack.
        expect(texts(screen.root.find((node) => node.props.testID === 'supporter-offer-block') as never)).not.toContain('Discord');
        openBrowser.mockClear();
        await screen.pressByTestIdAsync('plan-contributors-page');
        expect(openBrowser).toHaveBeenCalledExactlyOnceWith('https://happier.dev/contributors');
    });

    it('keeps a contributor-only account on a server without the Supporter offer to one block, pass on the left, with the style picker', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' } });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter={false} />);
        await flush();

        expect(blockOrder(screen)).toEqual(['plan-contributor-block']);
        expect(contributorDirection(screen)).not.toBe('row-reverse');
        expect(stylePickers(screen)).toBe(1);
    });

    it('gives someone with both passes a Supporter block and a Contributor block, each with its own card', async () => {
        respond = () => Response.json({
            ...freeOnCloud([]),
            supporter: { active: true, since: 1, number: 7, recurringSince: null },
            contributor: { number: 3, since: '2026-11-29T00:00:00.000Z' },
        });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        const contributor = texts(screen.root.find((node) => node.props.testID === 'plan-contributor-block') as never);
        expect(contributor).toContain('Contributor No.');
        expect(contributor).toContain('0003');
        expect(contributor).not.toContain('Supporter No.');
        const everything = texts(screen.root as never);
        expect(everything).toContain('Supporter No.');
        expect(everything).toContain('0007');
        // No switch: both cards stand on their own, each with its own export row.
        expect(screen.findAllByTestId('plan-pass-switch:contributor')).toHaveLength(0);
        expect(screen.findAllByTestId('plan-pass-export').length).toBeGreaterThanOrEqual(2);
        // Both sequences stay theirs: the financial supporter keeps the wall row.
        expect(screen.findByTestId('plan-supporter-credits')).toBeTruthy();
        // Supporter first, Contributor right below it, settings after both, and one style picker.
        expect(blockOrder(screen)).toEqual(['plan-supporter-block', 'plan-contributor-block', 'plan-supporter-ring']);
        expect(stylePickers(screen)).toBe(1);
        // A financial supporter keeps the gold Supporter ring.
        expect(texts(screen.root.find((node) => node.props.testID === 'plan-supporter-ring') as never)).toContain('Supporter ring');
    });

    it('saves the shown card as an SVG on the web and adds it to Google Wallet through the save link', async () => {
        respond = () => Response.json({ ...freeOnCloud([]), contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' }, walletAvailable: { apple: true, google: true } });
        const walletPosts: unknown[] = [];
        const issued = createDeferred<Response>();
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/supporter/wallet/google') && init?.method === 'POST') {
                walletPosts.push(JSON.parse(String(init.body)));
                return issued.promise;
            }
            if (url.replace(/\?.*$/, '').endsWith('/v1/account/plan')) return respond();
            if (url.includes('/v2/sessions/leaving')) return leaving();
            if (url.includes('/v2/sessions/retention-summary')) return summary();
            return Response.json({});
        });
        // The browser's download handoff: an anchor with a Blob URL.
        const downloads: Array<{ name: string; blob: Blob }> = [];
        let pending: Blob | null = null;
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
            pending = blob as Blob;
            return 'blob:pass';
        });
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const anchorDocument = {
            createElement: () => {
                const anchor = { href: '', download: '', click: () => downloads.push({ name: anchor.download, blob: pending! }) };
                return anchor;
            },
        };
        openBrowser.mockClear();
        try {
                const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await flush();

            vi.stubGlobal('document', anchorDocument);
            await screen.pressByTestIdAsync('plan-pass-save-svg');
            await flush();
            vi.unstubAllGlobals();
            expect(downloads.map((download) => download.name)).toEqual(['happier-contributor-0001.svg']);
            const svg = await downloads[0]!.blob.text();
            expect(svg).toContain('CONTRIBUTOR NO.');
            expect(svg).toContain('happier.dev/contributors');

            expect(screen.findAllByTestId('plan-pass-wallet-apple').length).toBeGreaterThan(0);
            await screen.pressByTestIdAsync('plan-pass-wallet-google');
            expect(screen.root.findAllByType('a').filter((link) => link.props.href === 'https://pay.google.com/gp/v/save/example')).toHaveLength(0);
            await act(async () => { issued.resolve(Response.json({ saveUrl: 'https://pay.google.com/gp/v/save/example' })); });
            const links = screen.root.findAllByType('a').filter((link) => link.props.href === 'https://pay.google.com/gp/v/save/example');
            expect(links).toHaveLength(1);
            expect(links[0]!.props).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' });
            expect(screen.findAllByTestId('plan-pass-wallet-google')).toHaveLength(0);
            expect(walletPosts).toEqual([{ card: 'contributor' }]);
            expect(openBrowser).not.toHaveBeenCalled();
            expect(screen.findAllByTestId('plan-pass-export-error')).toHaveLength(0);
        } finally {
            createObjectURL.mockRestore();
            revokeObjectURL.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('offers each wallet only on its platforms and only where the server can sign the pass', async () => {
        const supporter = { active: true, since: 1, number: 7, recurringSince: null };

        Platform.OS = 'android';
        respond = () => Response.json({ ...freeOnCloud([]), supporter, walletAvailable: { apple: true, google: true } });
        const android = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(android.findAllByTestId('plan-pass-wallet-apple')).toHaveLength(0);
        expect(android.findAllByTestId('plan-pass-wallet-google').length).toBeGreaterThan(0);
        // On a phone the pass goes to the share sheet rather than two file buttons.
        expect(android.findAllByTestId('plan-pass-share').length).toBeGreaterThan(0);
        expect(android.findAllByTestId('plan-pass-save-png')).toHaveLength(0);

        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        respond = () => Response.json({ ...freeOnCloud([]), supporter });
        const unsigned = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();
        expect(unsigned.findAllByTestId('plan-pass-save-png').length).toBeGreaterThan(0);
        expect(unsigned.findAllByTestId('plan-pass-wallet-apple')).toHaveLength(0);
        expect(unsigned.findAllByTestId('plan-pass-wallet-google')).toHaveLength(0);
    });

    it.each([
        { source: 'team', ownBilling: 'none' },
        { source: 'team', ownBilling: 'personal-web' },
        { source: 'team', ownBilling: 'extra' },
        { source: 'team', ownBilling: 'supporter' },
        { source: 'manual', ownBilling: 'none' },
        { source: 'manual', ownBilling: 'past-due-web' },
        { source: 'polar', ownBilling: 'additional-web' },
        { source: 'polar', ownBilling: 'plan' },
        { source: 'app_store', ownBilling: 'plan' },
        { source: 'app_store', ownBilling: 'personal-web' },
        { source: 'play', ownBilling: 'plan' },
    ] as const)('offers billing controls for $source with $ownBilling', async ({ source, ownBilling }) => {
        const accountId = 'portal-controls-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const member = freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] }]);
        member.plan = { id: 'plus', name: 'Plus', via: source === 'team' ? 'team' : 'account', source,
            endsAt: Date.now() + 86_400_000, renews: true, graceEndsAt: null, overdue: false };
        if (ownBilling === 'supporter') member.supporter = { active: true, since: 1, number: 42, recurringSince: 1 };
        if (ownBilling === 'extra') member.offers = {
            ...member.offers!,
            alwaysOn: { homeKind: 'cloud', homeName: 'Billing Home',
                alwaysOn: { status: 'active', monthlyPriceCents: 500, currency: 'usd' },
                managedServers: { active: 3, included: 2, addOnUnits: 1, unitPriceCents: 400 },
                serverMonitors: { active: 0, included: 3, addOnUnits: 0, addOnPackSize: SERVER_MONITOR_ADD_ON_PACK_SIZE, packPriceCents: 200 } },
        };
        const endsAt = Date.now() + 172_800_000;
        const hiddenWeb = ownBilling === 'personal-web' || ownBilling === 'past-due-web' || ownBilling === 'additional-web';
        const pastDue = ownBilling === 'past-due-web';
        if (hiddenWeb) member.personalSubscriptions = [
            { id: 'entry', name: 'Happier Entry', source: 'polar', endsAt, renews: pastDue, overdue: pastDue },
        ];
        if (ownBilling === 'additional-web') member.personalSubscriptions?.push(
            { id: 'pro', name: 'Happier Pro', source: 'polar', endsAt, renews: true, overdue: false },
            { id: 'plus', name: 'Yearly Plus', source: 'polar', endsAt, renews: true, overdue: false, interval: 'year', nextInterval: 'month' },
        );
        homes.answer(serverId, '/v1/account/plan', { body: member });
        const signedIn = 'https://billing.example.test/personal-portal';
        homes.answer(serverId, 'POST /v1/billing/portal', { body: { url: signedIn } });
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('plan-member-name')).toBeTruthy());
            const managesEffective = ownBilling === 'plan' || ownBilling === 'additional-web' || source === 'app_store';
            expect(Boolean(screen.findByTestId('plan-ladder-move-free'))).toBe(managesEffective);
            expect(Boolean(screen.findByTestId('plan-manage-billing'))).toBe(managesEffective || ownBilling === 'extra' || ownBilling === 'supporter');
            expect(Boolean(screen.findByTestId('plan-manage'))).toBe(managesEffective);
            if (hiddenWeb) {
                const shown = screen.getTextContent();
                expect(shown).toContain(t('planSurface.youreOn', { plan: 'Plus' }));
                expect(shown).toContain('Happier Entry');
                expect(shown).toContain(t('planSurface.billedByWeb'));
                expect(shown).toContain(pastDue ? t('planSurface.overdue') : t('planSurface.planEndsLine', { date: formatPlanDate(endsAt) }));
                if (ownBilling === 'additional-web') {
                    expect(shown).toContain('Happier Pro');
                    expect(shown).toContain(t('planSurface.planRenewsOn', { date: formatPlanDate(endsAt) }));
                    expect(shown).toContain(t('planInterval.monthlyFromLine', { date: formatPlanDate(endsAt), price: '$6.99' }));
                }
                openBrowser.mockClear();
                await screen.pressByTestIdAsync('plan-manage-personal-web-entry');
                await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledExactlyOnceWith(signedIn));
            }
            if (ownBilling === 'extra' || ownBilling === 'supporter') {
                openBrowser.mockClear();
                await screen.pressByTestIdAsync('plan-manage-billing');
                await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledExactlyOnceWith(signedIn));
            }
        } finally {
            await screen.unmount();
            binding.dispose();
            await homes.reset();
        }
    });

    it.each(['plan', 'recurring Supporter', 'detached recurring Supporter', 'one-time Supporter'] as const)('opens the signed billing portal from Manage on the %s pass', async (pass) => {
        const detached = pass === 'detached recurring Supporter';
        const recurring = pass === 'recurring Supporter' || detached;
        const member: AccountPlanResponseV1 = {
            ...freeOnCloud([{ id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] }]),
            plan: pass !== 'plan' ? null : { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 0, 12), renews: true, graceEndsAt: null, overdue: false },
            supporter: { active: true, since: 1, number: 1, recurringSince: recurring ? 1 : null },
        };
        member.offers = { ...member.offers!, portalUrl: 'https://polar.sh/happier/portal', billingReference: detached ? 'supporter_code' : 'account' };
        const signedIn = 'https://polar.sh/happier/portal/session?customer_session_token=abc';
        const accountId = 'portal-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: detached ? 'https://detached-billing.example.test' : HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, !detached);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { body: member });
        homes.answer(serverId, 'POST /v1/billing/portal', detached
            ? { status: 404, body: { error: 'customer_not_found' } }
            : { body: { url: signedIn } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans={!detached} supporter />);
            await vi.waitFor(() => expect(screen.findByTestId(pass === 'plan' ? 'plan-member-name' : 'plan-supporter-block')).toBeTruthy());
            if (pass === 'one-time Supporter') {
                expect(screen.findByTestId('plan-manage')).toBeNull();
                await screen.unmount();
                return;
            }
            expect(screen.findByTestId('plan-manage')).toBeTruthy();

            openBrowser.mockClear();
            await screen.pressByTestIdAsync('plan-manage');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledExactlyOnceWith(detached ? member.offers?.portalUrl : signedIn));

            homes.answer(serverId, 'POST /v1/billing/portal', { status: 503, body: { error: 'provider_unavailable' } });
            openBrowser.mockClear();
            await screen.pressByTestIdAsync('plan-manage');
            await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledExactlyOnceWith('https://polar.sh/happier/portal'));
            await screen.unmount();
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it.each(['effective', 'hidden'] as const)("offers to end, then to keep, the %s own web plan when the signed-in portal has no customer", async (visibility) => {
        const hidden = visibility === 'hidden';
        const manageRow = hidden ? 'plan-manage-personal-web-entry' : 'plan-manage';
        const endsAt = Date.UTC(2027, 0, 12);
        const member: AccountPlanResponseV1 = {
            ...freeOnCloud([
                { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699), { ...price(6900), interval: 'year' }] },
                { id: 'pro', name: 'Pro', limits: limits(365, 90, 1000), prices: [price(1900)] },
            ]),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 0, 12), renews: true, graceEndsAt: null, overdue: false },
        };
        let cancelled = false;
        let waiting: Partial<Pick<NonNullable<AccountPlanResponseV1['plan']>, 'interval' | 'nextInterval' | 'nextPlan'>> = {};
        let running = 'sub_shown';
        const withSubscription = (subscriptionId: string): AccountPlanResponseV1 => hidden
            ? { ...member, personalSubscriptions: [{ ...member.personalSubscriptions![0]!, subscriptionId }] }
            : { ...member, plan: { ...member.plan!, subscriptionId } };
        const accountId = 'second-payer-account';
        if (hidden) {
            member.plan = { ...member.plan!, via: 'team', source: 'team' };
            member.personalSubscriptions = [{ id: 'entry', name: 'Entry', source: 'polar', endsAt, renews: true, overdue: false }];
            member.offers!.plans.unshift({ id: 'entry', name: 'Entry', limits: limits(90, 10, 100), prices: [price(699)] });
        }
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Billing Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { select: () => ({
            body: !cancelled ? withSubscription(running) : hidden
                ? { ...member, personalSubscriptions: [{ ...member.personalSubscriptions![0]!, subscriptionId: running, renews: false, ...waiting }] }
                : { ...member, plan: { ...member.plan!, subscriptionId: running, renews: false, ...waiting } },
        }) });
        homes.answer(serverId, `POST ${BILLING_PLAN_CANCEL_PATH_V1}`, { select: () => {
            // The subscription shown first is gone by the time its cancellation arrives.
            if (running === 'sub_shown') {
                running = 'sub_running';
                return { status: 404, body: { error: 'plan_cancel_unavailable' } };
            }
            return { status: 502, body: { error: 'provider_unavailable' } };
        } });
        const cancels = () => homes.requestsFor(BILLING_PLAN_CANCEL_PATH_V1);
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            await vi.waitFor(() => expect(texts(screen.root)).toContain('Happier Plus'));
            openBrowser.mockClear();
            modal.confirm!.mockClear();

            // Any other portal failure keeps the billing-page line and offers no cancellation.
            homes.answer(serverId, 'POST /v1/billing/portal', { status: 503, body: { error: 'provider_unavailable' } });
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.manageOpenFailed')));
            expect(screen.findHostByTestId('plan-inline-error')?.props).toMatchObject({
                accessibilityRole: 'alert',
                accessibilityLiveRegion: 'polite',
            });
            expect(modal.confirm).not.toHaveBeenCalled();
            if (!hidden) {
                // Pressed in the header, the same line reads in the header: the page's foot is out of sight there.
                const inHeader = () => texts(screen.findHostByTestId('plan-status-line')!).includes(t('planSurface.manageOpenFailed'));
                expect(inHeader()).toBe(false);
                await screen.pressByTestIdAsync('plan-manage-billing');
                await vi.waitFor(() => expect(inHeader()).toBe(true));
                expect(texts(screen.root).split(t('planSurface.manageOpenFailed'))).toHaveLength(2);
            }

            homes.answer(serverId, 'POST /v1/billing/portal', { status: 404, body: { error: 'customer_not_found' } });
            modal.confirm!.mockResolvedValueOnce(false);
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledTimes(1));
            expect(modal.confirm).toHaveBeenCalledWith(t('planSurface.cancelPlanTitle', { plan: hidden ? 'Entry' : 'Plus' }),
                `${t('planSurface.cancelPlanBody')}\n\n${t('planSurface.planEndsLine', { date: formatPlanDate(Date.UTC(2027, 0, 12)) })}`,
                expect.objectContaining({ confirmText: t('planSurface.cancelPlan'), destructive: true }));
            await flush();
            expect(cancels()).toHaveLength(0);

            modal.confirm!.mockResolvedValueOnce(true);
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => {
                const current = getAccountPlanEntry().data;
                expect((hidden ? current?.personalSubscriptions?.[0] : current?.plan)?.subscriptionId).toBe('sub_running');
            });
            expect(texts(screen.root)).toContain(t('planSurface.cancelPlanUnavailable'));

            modal.confirm!.mockResolvedValueOnce(true);
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.cancelPlanFailed')));
            cancelled = true;
            running = 'sub_other';
            await act(async () => refreshAccountPlan());
            expect(texts(screen.root)).toContain(t('planSurface.cancelPlanFailed'));

            running = 'sub_running';
            await act(async () => refreshAccountPlan());
            await vi.waitFor(() => {
                const current = getAccountPlanEntry().data;
                expect(hidden ? current?.personalSubscriptions?.[0]?.renews : current?.plan?.renews).toBe(false);
                if (hidden) expect(current?.plan).toMatchObject({ via: 'team', renews: true });
            });
            expect(cancels()).toEqual(['sub_shown', 'sub_running'].map(subscriptionId =>
                expect.objectContaining({ serverId, method: 'POST', input: { subscriptionId } })));
            expect(screen.findHostByTestId('plan-inline-error')).toBeNull();

            waiting = { nextPlan: { planId: 'retired', interval: 'month' } };
            await act(async () => refreshAccountPlan());
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.manageNoBillingPage')));
            waiting = {};
            await act(async () => refreshAccountPlan());
            if (!hidden) {
                await screen.pressByTestIdAsync('plan-ladder-move-free');
                await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.manageNoBillingPage')));
            }
            expect(modal.confirm).toHaveBeenCalledTimes(3);

            // Set to end, the same press offers to keep the plan, and closing it asks the Home for nothing.
            const changes = () => homes.requestsFor('/v1/billing/plan-switch');
            const offerId = hidden ? 'entry' : 'plus';
            const date = formatPlanDate(endsAt);
            modal.confirm!.mockResolvedValueOnce(false);
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledTimes(4));
            expect(modal.confirm).toHaveBeenLastCalledWith(t('planSurface.keepPlanTitle', { plan: hidden ? 'Entry' : 'Plus' }),
                `${t('planSurface.keepPlanBody')}\n\n${t('planSurface.planRenewsLine', { date, price: '$6.99' })}`,
                { confirmText: t('planSurface.keepPlan'), cancelText: t('common.close') });
            await flush();
            expect(changes()).toHaveLength(0);

            // Review exactly the term the Home will keep, and carry it through the Action.
            const baseReview = { subscriptionId: 'sub_running', planId: offerId, interval: 'month', endsAt, renews: false };
            const nextPlan = { planId: hidden ? 'plus' : 'pro', interval: 'month' } as const;
            const pendingCases = [{
                waiting: { nextPlan }, nextPlan,
                line: t('homeGovernance.billing.person.thenPlan', {
                    plan: [hidden ? 'Plus' : 'Pro', t('homeGovernance.billing.sheets.perMonth', { price: hidden ? '$6.99' : '$19' })].join(' · '),
                }),
            }, ...(!hidden ? [{
                waiting: { nextInterval: 'year' } as const, nextPlan: { planId: 'plus', interval: 'year' } as const,
                line: t('planInterval.renewsLine', { date, price: '$69' }),
            }] : [])];
            homes.answer(serverId, 'POST /v1/billing/plan-switch', { body: { status: 'changed' } });
            for (const [index, pending] of pendingCases.entries()) {
                waiting = pending.waiting;
                await act(async () => refreshAccountPlan());
                modal.confirm!.mockResolvedValueOnce(true);
                await screen.pressByTestIdAsync(manageRow);
                await vi.waitFor(() => expect(changes()).toHaveLength(index + 1));
                expect(modal.confirm!.mock.calls.at(-1)?.[1]).toContain(pending.line);
                expect(changes().at(-1)?.input).toEqual({ offerId, renewalShown: true,
                    reviewedSource: { ...baseReview, nextPlan: pending.nextPlan } });
            }
            waiting = {};
            await act(async () => refreshAccountPlan());

            for (const [answer, message] of [
                [{ status: 404, body: { error: 'plan_change_unavailable' } }, t('planSurface.keepPlanFailed')],
                [{ status: 503, body: { error: 'plan_change_unconfirmed' } }, t('planSurface.planChangeUnconfirmed')],
            ] as const) {
                homes.answer(serverId, 'POST /v1/billing/plan-switch', answer);
                modal.confirm!.mockResolvedValueOnce(true);
                await screen.pressByTestIdAsync(manageRow);
                await vi.waitFor(() => expect(texts(screen.root)).toContain(message));
            }
            // The unconfirmed change went through after all: its line leaves with the plan that renews again.
            cancelled = false;
            await act(async () => refreshAccountPlan());
            await vi.waitFor(() => expect(screen.findHostByTestId('plan-inline-error')).toBeNull());

            cancelled = true;
            await act(async () => refreshAccountPlan());
            homes.answer(serverId, 'POST /v1/billing/plan-switch', { select: () => {
                cancelled = false;
                return { body: { status: 'changed' } };
            } });
            modal.confirm!.mockResolvedValueOnce(true);
            await screen.pressByTestIdAsync(manageRow);
            await vi.waitFor(() => {
                const current = getAccountPlanEntry().data;
                expect(hidden ? current?.personalSubscriptions?.[0]?.renews : current?.plan?.renews).toBe(true);
            });
            expect(screen.findHostByTestId('plan-inline-error')).toBeNull();
            expect(changes()).toHaveLength(pendingCases.length + 3);
            for (const change of changes()) expect(change).toMatchObject({ serverId, method: 'POST' });
            expect(changes().slice(pendingCases.length).map(change => change.input)).toEqual(Array(3).fill({
                offerId, renewalShown: true, reviewedSource: baseReview,
            }));
            expect(cancels()).toHaveLength(2);
            expect(openBrowser).not.toHaveBeenCalled();
            await screen.unmount();
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it.each(['effective', 'under a Team'] as const)('names and prices the scheduled plan for a web subscriber %s', async (placement) => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const pro = { id: 'pro', name: 'Pro · Always-On', limits: limits(null, 90, null),
            prices: [price(1900), { ...price(19000), interval: 'year' as const }] };
        const subscription = { id: pro.id, name: pro.name, source: 'polar' as const,
            interval: placement === 'effective' ? 'month' as const : 'year' as const,
            endsAt: Date.UTC(2027, 0, 30), renews: true, overdue: false, nextPlan: { planId: plus.id, interval: 'month' as const } };
        const response: AccountPlanResponseV1 = {
            ...freeOnCloud([plus, pro]),
            ...(placement === 'effective' ? {
                plan: { ...subscription, via: 'account', graceEndsAt: null },
            } : {
                plan: { id: pro.id, name: pro.name, via: 'team', source: 'team', endsAt: subscription.endsAt,
                    renews: true, overdue: false, graceEndsAt: null },
                personalSubscriptions: [subscription],
            }),
        };
        respond = () => Response.json(response);
        const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        try {
            const rows = placement === 'effective'
                ? ['plan-status-line', 'plan-member-name'] : ['plan-manage-personal-web-pro'];
            for (const testID of rows) {
                const renewal = screen.getTextContent(screen.findByTestId(testID)!);
                expect(renewal).toContain(formatPlanDate(subscription.endsAt));
                expect(renewal).toContain('$6.99');
                expect(renewal).toContain(plus.name);
                expect(renewal).not.toContain('$19');
            }
        } finally {
            await screen.unmount();
        }
    });

    it.each(['ios', 'android'] as const)('names plans, the Team and the renewal date without their web prices on %s, and prices them on the web', async (os) => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const pro = { id: 'pro', name: 'Pro', limits: limits(null, 90, null), prices: [price(1900)] };
        const member: AccountPlanResponseV1 = {
            ...freeOnCloud([plus, pro]),
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 0, 12), renews: true, graceEndsAt: null, overdue: false },
        };
        member.offers = { ...member.offers!, teams: { freeSeats: 3, seatPrices: [price(800)] } };
        respond = () => Response.json(member);
        const textOf = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
            screen.findAllHostsByTestId(testID).map((node) => texts(node as never)).join(' | ');

        const web = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        expect(textOf(web, 'plan-ladder')).toContain('$6.99');
        expect(textOf(web, 'plan-ladder')).toContain('$19');
        expect(textOf(web, 'plan-ladder-column-team')).toContain('$8');
        expect(textOf(web, 'plan-status-line')).toContain('$6.99');
        expect(textOf(web, 'plan-member-name')).toContain('$6.99');
        await web.unmount();

        Platform.OS = os;
        resetAccountPlanResourceForTests();
        const native = await renderScreen(<PlanSupporterScreen plans supporter />);
        await flush();
        // The plans, their limits and the Team still show; none of the web's prices does.
        expect(native.findAllHostsByTestId('plan-ladder-column-plus').length).toBeGreaterThan(0);
        expect(native.findAllHostsByTestId('plan-ladder-column-team').length).toBeGreaterThan(0);
        expect(textOf(native, 'plan-ladder')).toContain('500');
        expect(textOf(native, 'plan-ladder')).not.toMatch(/\$/);
        const renewal = formatPlanDate(Date.UTC(2027, 0, 12));
        for (const id of ['plan-status-line', 'plan-member-name']) {
            expect(textOf(native, id)).toContain(renewal);
            expect(textOf(native, id)).not.toMatch(/\$/);
        }
        await native.unmount();
    });

    it.each(['ios', 'android'] as const)('offers Supporter without its web minimum on %s, and prices it from the minimum on the web', async (os) => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const textOf = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
            screen.findAllHostsByTestId(testID).map((node) => texts(node as never)).join(' | ');
        const read = async (plans: boolean) => {
            resetAccountPlanResourceForTests();
            respond = () => Response.json(plans ? freeOnCloud([plus]) : freeOnCloud([]));
            const screen = await renderScreen(<PlanSupporterScreen plans={plans} supporter />);
            await flush();
            const shown = { addOn: textOf(screen, 'plan-add-on-supporter'), offer: textOf(screen, 'supporter-offer-block') };
            await screen.unmount();
            return shown;
        };

        expect((await read(true)).addOn).toContain('$3');
        expect((await read(false)).offer).toContain('$3');

        Platform.OS = os;
        const cloud = await read(true);
        const selfHosted = await read(false);
        // The Supporter row and offer still show; the server's web minimum does not (the store sheet prices it).
        expect(cloud.addOn).toContain('Supporter');
        expect(cloud.addOn).not.toMatch(/\$/);
        expect(selfHosted.offer.length).toBeGreaterThan(0);
        expect(selfHosted.offer).not.toMatch(/\$/);
    });

    it('offers a lapsed subscriber Resubscribe on their plan, opening that plan\'s checkout; a renewing one keeps Current plan', async () => {
        const plus = { id: 'plus', name: 'Plus', limits: limits(365, 30, 500), prices: [price(699)] };
        const plan = (lapsed: boolean): AccountPlanResponseV1 => ({
            ...freeOnCloud([plus]),
            plan: lapsed
                ? { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2026, 10, 1), renews: false, graceEndsAt: Date.UTC(2027, 1, 1), overdue: false }
                : { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: Date.UTC(2027, 0, 1), renews: true, graceEndsAt: null, overdue: false },
        });
        let lapsed = true;
        const cleanup = await bindPlanCheckout(() => plan(lapsed));
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            await flush();
            const status = texts(screen.root as never);
            expect(status).toContain(formatPlanDate(Date.UTC(2027, 1, 1)));
            expect(status).not.toContain(formatPlanDate(Date.UTC(2026, 10, 1)));
            expect(screen.findAllByTestId('plan-ladder-current-plus')).toHaveLength(0);
            // Ended, so nothing on the page still reads as a paid plan: only the history limits stay.
            const line = texts(screen.root.find((node) => node.props.testID === 'plan-status-line' && String(node.type) === 'View') as never);
            expect(line).toContain('Plus ended');
            expect(line).toContain('Your Plus history limits stay until');
            expect(line).not.toContain('You’re on');
            expect(screen.findAllByTestId('plan-ladder-current-free').length).toBeGreaterThan(0);
            expect(screen.findAllByTestId('plan-member-block')).toHaveLength(0);
            const supporterPack = texts(screen.root.find((node) => node.props.testID === 'plan-add-on-supporter') as never);
            expect(supporterPack).not.toContain('Included');
            expect(supporterPack).toContain('$3');
            const resubscribe = screen.root.findAll((node) => node.props.testID === 'plan-ladder-resubscribe-plus' && node.props.title !== undefined);
            expect(resubscribe.map((node) => node.props.title)).toEqual(['Resubscribe']);

            openBrowser.mockClear();
            await screen.pressByTestIdAsync('plan-ladder-resubscribe-plus');
            await flush();
            expect(openBrowser).toHaveBeenCalledTimes(1);
            expect(openBrowser).toHaveBeenCalledWith('https://buy.example.test/plus');

            await screen.unmount();
            resetAccountPlanResourceForTests();
            lapsed = false;
            const renewing = await renderScreen(<PlanSupporterScreen plans supporter />);
            await flush();
            expect(renewing.findAllByTestId('plan-ladder-resubscribe-plus')).toHaveLength(0);
            expect(renewing.findAllByTestId('plan-ladder-current-plus').length).toBeGreaterThan(0);
            expect(renewing.findAllByTestId('plan-member-block').length).toBeGreaterThan(0);
            expect(texts(renewing.root.find((node) => node.props.testID === 'plan-add-on-supporter') as never)).toContain('Included');
            await renewing.unmount();
        } finally {
            await cleanup();
        }
    });

    it('lets an existing supporter support again, opening the offer on a one-time amount', async () => {
        await bindOfferAccount();
        respond = () => Response.json({ ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null } });
        const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
        await flush();

        const before = modal.show!.mock.calls.length;
        await screen.pressByTestIdAsync('plan-support-again');
        expect(modal.show!.mock.calls.slice(before).map(([config]) => config.props)).toEqual([expect.objectContaining({ initialInterval: 'once' })]);
    });

    it('honors the Account Action policy before changing the Supporter ring', async () => {
        const accountId = 'supporter-ring-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Supporter Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true, paidPlansEnabled: true,
            credentials: { token: createServedHomeAccountToken(accountId, true) },
        });
        const previousScopes = { profileScope: storage.getState().profileScope, settingsScope: storage.getState().settingsScope };
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
        const features = publishPlansFeatures(serverId, true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/plan', { body: {
            ...freeOnCloud([]), supporter: { active: true, since: 1, number: 7, recurringSince: null },
        } });
        const ringRequests: unknown[] = [];
        homes.answer(serverId, 'PUT /v1/account/supporter/ring', { select: input => {
            ringRequests.push(input);
            return { body: { visible: true } };
        } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await vi.waitFor(() => expect(screen.findByTestId('plan-supporter-ring')).toBeTruthy());
            await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', 'off');
            await screen.pressByTestIdAsync('plan-supporter-ring');
            expect(ringRequests).toEqual([]);

            await homes.setActionPolicy(serverId, SUPPORTER_RING_SET_ACTION_ID_V1, 'ui', 'allowed');
            await screen.pressByTestIdAsync('plan-supporter-ring');
            await vi.waitFor(() => expect(ringRequests).toEqual([{ visible: true }]));
            await screen.unmount();
        } finally {
            await homes.reset();
            storage.setState(previousScopes);
        }
    });
});
