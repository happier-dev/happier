import * as React from 'react';
import { Linking, Platform } from 'react-native';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, BILLING_PLAN_CHANGE_PATH_V1, NATIVE_REFERRAL_OFFER_PATH, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { MachineCaretakingObservationV1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { lookedAfterByChoiceId, type LookedAfterByChoice } from '@happier-dev/plugin-ui/components';

import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const storeSdk = vi.hoisted(() => ({
  setLogHandler: vi.fn(),
  configure: vi.fn(),
  getProducts: vi.fn(),
  purchaseStoreProduct: vi.fn(),
}));
vi.mock('react-native-purchases', () => ({ default: storeSdk }));
vi.mock('@/config', async importOriginal => {
  const actual = await importOriginal<typeof import('@/config')>();
  return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key' } };
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
// The person's answer to the first-use Cloud Terms prompt; a case that confirms sets it.
const termsPrompt = vi.hoisted(() => ({ accept: false }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  const boundary = createModalModuleMock({ renderCustomModals: true });
  const show = boundary.spies.show.getMockImplementation()!;
  boundary.spies.show.mockImplementation(config => {
    const id = show(config);
    const props = 'props' in config ? config.props : undefined;
    if (props && 'onDecision' in props) {
      queueMicrotask(() => props.onDecision(termsPrompt.accept));
    }
    return id;
  });
  return boundary.module;
});

// The Home is the HTTP boundary (plan read, Always-On Actions); the hook, the sequence and the Action front door run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { MachineLookedAfterBySection } = await import('./MachineLookedAfterBySection');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { Modal, ModalProvider } = await import('@/modal');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { t } = await import('@/text');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
await loadSyncSingletonForTests();

const ENROLLMENT_PATH = '/v1/machines/always-on/enrollment/set';
const ADD_ON_PATH = '/v1/billing/always-on/add-ons/set';
const CHECKOUT_URL = 'https://checkout.example/always-on';

const BASE_LIMITS = {
  sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null,
} satisfies AccountPlanResponseV1['limits'];
const ALWAYS_ON_LIMITS = { ...BASE_LIMITS, includedManagedServers: 3, includedServerMonitors: 25 };
const PRO = {
  id: 'always-on', name: 'Pro', limits: ALWAYS_ON_LIMITS,
  prices: [{ interval: 'month' as const, amountMinor: 1900, currency: 'USD', checkoutUrl: CHECKOUT_URL }],
};

/** `noPlans`: a Home without plans answers 404 for the plan, as a freshly installed server does. */
type HomeState = 'free' | 'proWithRoom' | 'proAtLimit' | 'proEnrolled' | 'selfHosted' | 'noPlans';

/** The Home's plan for one Always-On state; `enrolled` are the Machines it already looks after. */
function plan(state: HomeState): AccountPlanResponseV1 {
  const active = state !== 'free' && state !== 'selfHosted';
  const enrolled = state === 'proWithRoom' ? ['other-1']
    : state === 'proAtLimit' ? ['other-1', 'other-2', 'other-3']
    : state === 'proEnrolled' ? ['other-1', 'other-2', 'vps'] : [];
  return {
    plan: active ? { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true,
      graceEndsAt: null, overdue: false } : null,
    limits: active ? { ...ALWAYS_ON_LIMITS, managedServers: 3 } : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS, graceDays: 0, plans: state === 'selfHosted' ? [] : [PRO], teams: null, supporter: null, portalUrl: null,
      ...(state === 'selfHosted' ? {} : { billingReference: 'account' as const }),
      ...(state === 'selfHosted' ? {} : { alwaysOn: {
        homeKind: 'cloud' as const, homeName: 'Fathom Cloud',
        alwaysOn: { status: active ? 'active' as const : 'available' as const, monthlyPriceCents: 1900, currency: 'USD' },
        managedServers: { active: enrolled.length, included: 3, addOnUnits: 0, unitPriceCents: 400,
          enrolledMachines: enrolled.map(machineId => ({ machineId, canControlPower: false })) },
        serverMonitors: { active: 0, included: 25, addOnPackSize: 25 as const, addOnUnits: 0, packPriceCents: 500 },
      } }),
    },
  };
}

const originalPlatform = Platform.OS;
afterEach(() => {
  termsPrompt.accept = false;
  Platform.OS = originalPlatform;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetAccountPlanResourceForTests();
  standardCleanup();
});

let mounts = 0;
async function mount(state: HomeState, provider: Readonly<{ name: string; canControlPower: boolean }> | null = null,
  cloud = false, signedInMode: 'e2ee' | null = null, billingPlan = plan(state),
  watch: Readonly<{ online: boolean; observation?: MachineCaretakingObservationV1 }> = { online: true }) {
  // One Home per mount: the request log spans the file, so each test reads only its own Home's requests.
  const mountIndex = ++mounts;
  const serverUrl = cloud ? 'https://api.happier.dev' : `https://always-on-${state.toLowerCase()}-${mountIndex}.example`;
  const serverId = await homes.addHome({
    name: `Always-On ${state}`, serverUrl, accountId: 'alice',
    serverIdentityId: `srv_${mountIndex.toString(16).padStart(32, 'a')}`, currentAccount: true,
    ...(signedInMode ? { accountEncryptionMode: signedInMode } : {}),
  });
  homes.answer(serverId, '/v1/account/plan', state === 'noPlans' ? { status: 404, body: { error: 'not_found' } } : { body: billingPlan });
  homes.answer(serverId, 'POST /v1/billing/checkout', { body: { url: CHECKOUT_URL } });
  // The Home keeps the Account's settings: a Machine it looks after already has its offline alert.
  let settings = { version: 1, v: { machineOfflineAlertsV1: { machineIds: state === 'proEnrolled' ? ['vps'] : [] as string[] } } };
  if (!signedInMode) homes.answer(serverId, '/v2/account/settings', { select: input => {
    const write = AccountSettingsV2UpdateRequestSchema.safeParse(input);
    if (!write.success) return { body: { content: { t: 'plain', v: settings.v }, version: settings.version } };
    settings = { version: settings.version + 1, v: settingsParse(write.data.content?.t === 'plain' ? write.data.content.v : {}) };
    return { body: { success: true, version: settings.version } };
  } });
  const account = await captureLazyActionAccountContext(serverId);
  if (state === 'free') {
    const activeAccount = await activateStorageAccountScope(account.accountLifetime.scope);
    onTestFinished(() => activeAccount.dispose());
  }
  const machineRow = createMachineFixture({ id: 'vps', installationId: 'vps-installation', activeAt: Date.now(),
    access: { role: 'manage', resourceMode: 'plain', accessState: 'ready',
      custodian: { accountId: 'alice', displayName: 'Alice' } } });
  // An older Home answers with the Machine alone; a current one adds how its watch goes.
  const answerWatch = (caretakingObservation?: MachineCaretakingObservationV1) => homes.answer(serverId, '/v1/machines/vps', { body: {
    machine: createPlainMachineRowFixture({ id: 'vps', accountId: 'alice', machine: machineRow }),
    ...(caretakingObservation ? { caretakingObservation } : {}),
  } });
  answerWatch(watch.observation);
  await publishMachineInventoryForTest(account.accountLifetime.scope, [machineRow]);
  // The Machine page lays its sections out as a page.
  const section = <ListPresentationProvider value="page"><MachineLookedAfterBySection serverId={serverId} machineId="vps" machineName="hetzner-vps" online={watch.online} provider={provider}
    accountScope={account.accountLifetime.scope} /></ListPresentationProvider>;
  const credentials = signedInMode ? await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }) : null;
  if (signedInMode && !credentials) throw new Error('The fixture Home has no signed-in Account');
  // The Home fixture has already installed these credentials. Present the same
  // AuthContext without starting an unrelated connection and credential refresh.
  const screen = await renderScreen(<ModalProvider>{credentials
    ? <InjectedAuthProvider credentials={credentials}>{section}</InjectedAuthProvider> : section}</ModalProvider>);
  onTestFinished(async () => { await act(async () => Modal.hideAll()); });
  const settle = <T,>(check: () => T) => waitForHomeGovernance(async () => { await act(async () => {}); return check(); });
  // "Who looks after it" (lab f-f5): the caretakers as choice rows, each saying what it does.
  const field = () => {
    const node = screen.root.findAll(candidate => candidate.props.testIDPrefix === 'machine-detail.alwaysOn.lookedAfterBy'
      && typeof candidate.props.onChange === 'function')[0];
    if (!node) throw new Error('missing Who looks after it choice');
    return node;
  };
  const row = (choice: LookedAfterByChoice) => (field().props.options as ReadonlyArray<{ id: string; description?: string; trailing?: string }>)
    .find(option => option.id === lookedAfterByChoiceId(choice));
  const choose = async (choice: LookedAfterByChoice) => { await act(async () => field().props.onChange(lookedAfterByChoiceId(choice))); };
  const has = (testID: string) => screen.root.findAll(candidate => candidate.props.testID === testID).length > 0;
  const text = (testID: string) => screen.root.findAll(candidate => candidate.props.testID === testID)
    .flatMap(node => node.findAll(child => typeof child.children?.[0] === 'string').map(child => String(child.children[0])))
    .join(' ');
  const apply = () => {
    const node = screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.apply'
      && typeof candidate.props.onPress === 'function')[0];
    if (!node) throw new Error('missing apply press');
    return node;
  };
  const actionRequests = () => homes.requests.filter(request => request.serverUrl === serverUrl
    && (request.path === ENROLLMENT_PATH || request.path === ADD_ON_PATH))
    .map(({ path, input }) => ({ path, input }));
  const notice = () => screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.lookedAfterBy.notice'
    && typeof candidate.props.title === 'string')[0]?.props.title as string | undefined;
  const choiceTitle = () => screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.choice'
    && typeof candidate.props.title === 'string')[0]?.props.title as string | undefined;
  const offlineAlertMachineIds = () => settings.v.machineOfflineAlertsV1.machineIds;
  await settle(() => field());
  return { offlineAlertMachineIds, serverId, serverUrl, scope: account.accountLifetime.scope, screen, settle, field, row, choose, has, text, apply, actionRequests, notice, choiceTitle, answerWatch };
}

describe('Machine page Always-On ("Looked after by", lab f-f1)', () => {
  it('Free: choosing the Home prices Pro and its press opens that plan\'s checkout, enrolling nothing', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('free');
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);

    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(true);
    expect(view.apply().props.title).toBe(t('alwaysOnLookAfter.start', { price: '$19' }));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer'));
    expect(view.actionRequests()).toEqual([]);
    expect(homes.requests.find(request => request.serverUrl === view.serverUrl && request.path === '/v1/billing/checkout')?.input).toMatchObject({ product: 'plan:always-on:month' });
    expect(view.has('machine-detail.alwaysOn.lookedAfterBy.notice')).toBe(true);
  });

  async function mountYearlyPayer(own: Partial<AccountPlanResponseV1> = {}) {
    const free = plan('free');
    const plus = {
      id: 'plus', name: 'Plus', limits: BASE_LIMITS,
      prices: [{ interval: 'month' as const, amountMinor: 699, currency: 'USD' },
        { interval: 'year' as const, amountMinor: 6900, currency: 'USD' }],
    };
    const view = await mount('free', null, false, null, {
      ...free, plan: { id: plus.id, name: plus.name, via: 'account', source: 'polar', interval: 'year',
        subscriptionId: 'sub-plus', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
      offers: { ...free.offers!, plans: [plus, PRO] },
      ...own,
    });
    homes.answer(view.serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'polar_subscription_active' } });
    let quoteAvailable = true;
    homes.answer(view.serverId, ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, { select: (_input, request) => ({
      body: { estimate: quoteAvailable && new URL(request.url).searchParams.get('product') === 'plan:always-on:month'
        ? { amountMinor: 1240, currency: 'usd' } : null },
    }) });
    return { ...view, setQuoteAvailability: (available: boolean) => { quoteAvailable = available; } };
  }

  it('shows a yearly payer the estimated charge in Plan review before switching the Machine', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mountYearlyPayer();
    homes.answer(view.serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { body: { status: 'changed' } });
    const changes = () => homes.requests.filter(({ path, serverUrl }) => path === BILLING_PLAN_CHANGE_PATH_V1 && serverUrl === view.serverUrl);

    view.setQuoteAvailability(false);
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.text('plan-upgrade-error')).toContain(t('planInterval.effectUnavailable')));
    expect(view.has('plan-upgrade-confirm')).toBe(false);
    expect(changes()).toHaveLength(0);

    view.setQuoteAvailability(true);
    await view.screen.pressByTestIdAsync('plan-upgrade-estimate-retry');
    await view.settle(() => expect(view.text('plan-upgrade-due-today')).toContain('$12.40'));
    expect(view.text('plan-upgrade-prices')).toContain('$69/yr');
    expect(changes()).toHaveLength(0);
    await view.screen.pressByTestIdAsync('plan-upgrade-confirm');
    await view.settle(() => expect(changes().map(({ input }) => input)).toEqual([{
      offerId: 'always-on',
      reviewedSource: { subscriptionId: 'sub-plus', planId: 'plus', interval: 'year', endsAt: null, renews: true },
    }]));
    expect(open).not.toHaveBeenCalled();
    expect(view.actionRequests()).toEqual([]);
  });

  it('says that the person’s own ending plan renews again while a Team pays, and closes when it ended meanwhile', async () => {
    Platform.OS = 'web';
    const view = await mountYearlyPayer({
      plan: { id: 'plus', name: 'Plus', via: 'team', source: 'team', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
      personalSubscriptions: [{ id: 'plus', name: 'Plus', source: 'polar', endsAt: null, renews: false, overdue: false, subscriptionId: 'own' }],
    });
    homes.answer(view.serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { status: 409, body: { error: 'plan_ending' } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.text('plan-upgrade-purchase-note')).toContain(t('planSurface.renewsAgain')));
    await view.screen.pressByTestIdAsync('plan-upgrade-confirm');
    await view.settle(() => expect(homes.requests.filter(({ path, serverUrl }) => path === BILLING_PLAN_CHANGE_PATH_V1 && serverUrl === view.serverUrl)
      .map(({ input }) => input)).toEqual([{
      offerId: 'always-on',
      renewalShown: true,
      reviewedSource: { subscriptionId: 'own', planId: 'plus', interval: 'month', endsAt: null, renews: false },
    }]));
    await view.settle(() => expect(view.has('plan-upgrade-confirm')).toBe(false));
    expect(view.actionRequests()).toEqual([]);
  });

  async function mountNativePlan(full = false) {
    Platform.OS = 'ios';
    const productId = 'dev.happier.app.always-on.monthly';
    const free = plan('free');
    const nativePlan = { ...PRO, full, prices: [{ ...PRO.prices[0], storeProductIds: { appStore: productId, playStore: 'always-on:monthly' } }] };
    const view = await mount('free', null, false, null, { ...free, offers: { ...free.offers!, plans: [nativePlan] } });
    return { ...view, productId };
  }

  it('requires a new confirmation when the native Always-On store price changes', async () => {
    const view = await mountNativePlan();
    homes.answer(view.serverId, `POST ${NATIVE_REFERRAL_OFFER_PATH}`, { body: { kind: 'none' } });
    const product = (price: number, priceString: string) => ({ identifier: view.productId, currencyCode: 'CAD', price, priceString });
    storeSdk.getProducts.mockResolvedValueOnce([product(24, 'CA$24.00')]).mockResolvedValueOnce([product(26, 'CA$26.00')]);

    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.text('plan-upgrade-prices')).toContain('CA$24.00'));
    expect(storeSdk.purchaseStoreProduct).not.toHaveBeenCalled();

    await view.screen.pressByTestIdAsync('plan-upgrade-confirm');
    await view.settle(() => expect(view.text('plan-upgrade-prices')).toContain('CA$26.00'));
    expect(storeSdk.purchaseStoreProduct).not.toHaveBeenCalled();
    expect(view.actionRequests()).toEqual([]);
  });

  it.each([
    { redemption: false, notice: 'alwaysOnLookAfter.capacityUpdating' },
    { redemption: true, notice: 'alwaysOnLookAfter.checkoutOpened' },
  ] as const)('reports the native Always-On outcome (redemption=$redemption)', async ({ redemption, notice }) => {
    const view = await mountNativePlan();
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    homes.answer(view.serverId, `POST ${NATIVE_REFERRAL_OFFER_PATH}`, {
      body: redemption ? { kind: 'apple_offer_code', appId: '123456789', code: 'FIXTURECODE' } : { kind: 'none' },
    });
    homes.answer(view.serverId, 'POST /v1/billing/refresh', { body: { ok: true } });
    storeSdk.getProducts.mockResolvedValue([{ identifier: view.productId, currencyCode: 'CAD', price: 24, priceString: 'CA$24.00' }]);
    storeSdk.purchaseStoreProduct.mockResolvedValueOnce({ customerInfo: {
      originalAppUserId: 'alice', activeSubscriptions: [view.productId], managementURL: null, entitlements: { all: {} },
      requestDate: '2026-01-01T00:00:00Z',
    } });

    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.text('plan-upgrade-prices')).toContain('CA$24.00'));
    await view.screen.pressByTestIdAsync('plan-upgrade-confirm');
    await view.settle(() => expect(view.notice()).toBe(t(notice, { home: 'Fathom Cloud' })));
    if (redemption) {
      expect(openURL).toHaveBeenCalledWith('https://apps.apple.com/redeem?ctx=offercodes&id=123456789&code=FIXTURECODE');
      expect(storeSdk.purchaseStoreProduct).not.toHaveBeenCalled();
    } else {
      expect(storeSdk.purchaseStoreProduct).toHaveBeenCalledOnce();
      expect(openURL).not.toHaveBeenCalled();
    }
    expect(view.actionRequests()).toEqual([]);
  });

  it('shows that the native Always-On offer is full when Plan review opens', async () => {
    const view = await mountNativePlan(true);

    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());

    expect(view.text('plan-upgrade-error')).toContain(t('planSurface.planFullRefusal'));
    expect(view.has('plan-upgrade-confirm')).toBe(false);
    expect(storeSdk.purchaseStoreProduct).not.toHaveBeenCalled();
  });

  it.each([
    [402, 'payment_failed', 'planSurface.paymentFailed'],
    [503, 'plan_change_unconfirmed', 'planSurface.planChangeUnconfirmed'],
  ] as const)('shows a %s plan switch (%s) in the review sheet', async (status, error, line) => {
    Platform.OS = 'web';
    const view = await mountYearlyPayer();
    homes.answer(view.serverId, `POST ${BILLING_PLAN_CHANGE_PATH_V1}`, { status, body: { error } });

    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.text('plan-upgrade-due-today')).toContain('$12.40'));
    await view.screen.pressByTestIdAsync('plan-upgrade-confirm');
    await view.settle(() => expect(view.text('plan-upgrade-error')).toContain(t(line)));
  });

  it('Pro with room: the Home says what it uses with this Machine and its press enrolls it', async () => {
    const view = await mount('proWithRoom');
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.row({ kind: 'home' })?.trailing).toBe('Uses 2 of 3');
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.apply().props.title).toBe(t('common.save'));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
  });

  it('Pro at its limit: the press names the added server, buys it, then enrolls the Machine', async () => {
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'updated', units: 1 } });
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(true);
    expect(view.apply().props.title).toBe(t('alwaysOnLookAfter.addServer', { price: '$4' }));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } },
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
  });

  // The Home refuses an add-on purchase until the Account's first Always-On Terms opt-in, and records it in the same
  // Action that buys: the first press carries no confirmation; a confirmed retry carries it.
  const answerAddOnUntilTermsConfirmed = (serverId: string) => homes.answer(serverId, ADD_ON_PATH, {
    select: (input) => (input as { termsAcceptance?: unknown }).termsAcceptance === undefined
      ? { status: 409, body: { ok: false, error: 'terms_acceptance_required' } }
      : { body: { ok: true, kind: 'updated', units: 1 } },
  });

  it.each(['proAtLimit', 'proWithRoom'] as const)('leaves the choice editable and shows no error after declining Cloud Terms (%s)', async (state) => {
    const view = await mount(state, null, true);
    if (state === 'proAtLimit') {
      answerAddOnUntilTermsConfirmed(view.serverId);
    } else {
      homes.answer(view.serverId, ENROLLMENT_PATH, { status: 409, body: { ok: false, error: 'terms_acceptance_required' } });
    }
    const earlier = view.actionRequests().length;
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests().slice(earlier)).toEqual([
      state === 'proAtLimit'
        ? { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } }
        : { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
    expect(view.notice()).toBeUndefined();
    expect(view.offlineAlertMachineIds()).toEqual([]);
    expect(view.apply().props.onPress).toBeTypeOf('function');
    expect(view.field().props.value).toBe(lookedAfterByChoiceId({ kind: 'home' }));
  });

  it('a cloud-check pack is bought only with the first-use Cloud Terms confirmation in the same Action', async () => {
    const view = await mount('proAtLimit', null, true);
    answerAddOnUntilTermsConfirmed(view.serverId);
    const { resolveAlwaysOnOffer } = await import('@happier-dev/plugin-ui/components');
    const { buyServerMonitorPack } = await import('@/sync/ops/plans/alwaysOnLookAfter');
    const offer = resolveAlwaysOnOffer({ homeName: 'Fathom Cloud', plan: plan('proAtLimit') });
    // The Cloud Home's request log spans the file: read only this case's requests.
    const earlier = view.actionRequests().length;
    const requests = () => view.actionRequests().slice(earlier);

    // The buy runs as a press would, so the plan re-read it ends with lands inside act.
    const buy = async () => {
      let outcome: unknown;
      await act(async () => { outcome = await buyServerMonitorPack({ scope: view.scope, offer }); });
      return outcome;
    };
    expect(await buy()).toEqual({ kind: 'cancelled' });
    expect(requests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'serverMonitors', units: 1 } }]);

    termsPrompt.accept = true;
    expect(await buy()).toEqual({ kind: 'done' });
    expect(requests().slice(1)).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'serverMonitors', units: 1 } },
      { path: ADD_ON_PATH, input: { addOn: 'serverMonitors', units: 1, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } },
    ]);
  });

  it.each(['ios', 'android'] as const)('Pro at its limit on %s: no priced press, a plain line instead, and nothing is bought (App Store 3.1.1(a))', async (os) => {
    Platform.OS = os;
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const view = await mount('proAtLimit');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);
    expect(view.notice()).toBe(t('alwaysOnLookAfter.needsServerRoom', { home: 'Fathom Cloud' }));
    expect(view.text('machine-detail.alwaysOn.choice')).not.toContain('$4');
    expect(openURL).not.toHaveBeenCalled();
    expect(view.actionRequests()).toEqual([]);
  });

  it.each(['ios', 'android'] as const)('Free on %s: choosing the Home shows no "Start Always-On ($19/mo)" press and opens no checkout', async (os) => {
    Platform.OS = os;
    const view = await mount('free');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);
    expect(view.notice()).toBe(t('alwaysOnLookAfter.needsAlwaysOn', { home: 'Fathom Cloud' }));
    expect(homes.requests.some(request => request.serverUrl === view.serverUrl && request.path === '/v1/billing/checkout')).toBe(false);
  });

  it('opens on the current caretaker, then "Who looks after it", with no "Always-On" section (lab f-f1/f-f5)', async () => {
    Platform.OS = 'web';
    const view = await mount('free');
    const section = view.screen.root.findAll(node => node.props.testID === 'machine-detail.alwaysOn' && typeof node.props.title === 'string')[0];
    expect(section?.props.title).toBe(t('alwaysOnLookAfter.lookedAfterBy', { who: 'hetzner-vps' }));
    expect(section?.props.description).toBe(t('alwaysOnLookAfter.lookedAfterByMachineLine', { machine: 'hetzner-vps' }));
    expect(view.choiceTitle()).toBe(t('alwaysOnLookAfter.whoLooksAfterIt'));
    expect(view.screen.getTextContent()).not.toContain('Always-On');
    await view.choose({ kind: 'home' });
    // The purchase closes with its quiet billing note beside the press that names the charge.
    expect(view.text('machine-detail.alwaysOn.footer')).toContain(t('planSurface.billedMonthlyCancel'));
    expect(view.apply().props.title).toBe(t('alwaysOnLookAfter.start', { price: '$19' }));
  });

  it('a Machine its provider can power, not yet enrolled: the Home promises start and reboot and says how it keeps the token', async () => {
    const view = await mount('proWithRoom', { name: 'Hetzner', canControlPower: true });
    expect(view.row({ kind: 'home' })?.description).toBe('Starts, reboots and watches it around the clock, even when your devices are off');
    expect(view.has('machine-detail.alwaysOn.token')).toBe(false);
    await view.choose({ kind: 'home' });
    const token = view.text('machine-detail.alwaysOn.token');
    expect(token).toContain('How Fathom Cloud protects this Hetzner token');
    expect(token).toContain('start, reboot and checks for hetzner-vps');
    expect(token).toContain('Fathom Cloud can read it to act for you; it is not end-to-end encrypted');
    // The Account's mode is not known here, so nothing is claimed about its sessions.
    expect(token).not.toContain('stay end-to-end encrypted');
  });

  it('says the sessions stay end-to-end encrypted once the signed-in Account\'s Home says so', async () => {
    const view = await mount('proWithRoom', { name: 'Hetzner', canControlPower: true }, false, 'e2ee');
    await view.choose({ kind: 'home' });
    await view.settle(() => {
      expect(homes.requests.some(request => request.serverUrl === view.serverUrl && request.path === '/v1/account/encryption')).toBe(true);
      expect(view.text('machine-detail.alwaysOn.token')).toContain('stay end-to-end encrypted');
    });
  });

  it('a Machine with no provider stays watch-only and keeps no token', async () => {
    const view = await mount('proWithRoom');
    expect(view.row({ kind: 'home' })?.description).toBe('Watches it around the clock and alerts you');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.token')).toBe(false);
  });

  it('Pro at its limit on web and desktop: an add-on checkout opens its page and asks for a second press', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'checkout', url: CHECKOUT_URL } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer'));
    expect(view.notice()).toBe(t('alwaysOnLookAfter.checkoutOpened', { home: 'Fathom Cloud' }));
    expect(view.actionRequests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } }]);
  });

  it('Pro at its limit: an updated add-on whose capacity has not landed yet asks for a second press, not a hard limit', async () => {
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'updated', units: 1 } });
    homes.answer(view.serverId, ENROLLMENT_PATH, { status: 409,
      body: { ok: false, error: 'managed_server_limit', included: 3, current: 3, pricePreview: null } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.capacityUpdating', { home: 'Fathom Cloud' })));
    expect(view.actionRequests()).toEqual([
      { path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } },
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]);
  });

  it('shows pending capacity while the Home awaits a previous add-on change', async () => {
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { status: 409, body: { ok: false, error: 'add_on_change_pending' } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.addOnChangePending')));
    expect(view.actionRequests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } }]);
  });

  it('a Machine the Home already looks after opens on the Home, is not counted twice, and can go back to itself', async () => {
    const view = await mount('proEnrolled');
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: false, canControlPower: false } });
    expect(view.row({ kind: 'home' })?.trailing).toBe('Uses 3 of 3');
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);

    await view.choose({ kind: 'machine', machineId: 'vps' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: false } },
    ]));
    await view.settle(() => expect(view.offlineAlertMachineIds()).toEqual([]));
  });

  it.each(['selfHosted', 'noPlans'] as const)('self-hosted (%s): the Home is offered with no price and its press enrolls the Machine', async state => {
    const view = await mount(state);
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.apply().props.title).toBe(t('common.save'));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
    // Looking after it means the Home says when it stays offline, through the Machine's own offline alert.
    await view.settle(() => expect(view.offlineAlertMachineIds()).toEqual(['vps']));
  });

  it('heads the choice sheet with its own label, not an empty header-only section (D5-10)', async () => {
    const view = await mount('free');
    // A title-only section with no rows left an empty band between "Looked after by" and the choices.
    expect(view.screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.current')).toHaveLength(0);
    // The chosen row's explanation is not repeated under the title (R3-17): the label only introduces the choices.
    expect(view.choiceTitle()).toBe(t('alwaysOnLookAfter.whoLooksAfterIt'));
  });

  describe('how the Home\'s watch goes (lab f-f2/f-f3)', () => {
    const MINUTE = 60_000;
    const mountWatched = (online: boolean, observation?: MachineCaretakingObservationV1) =>
      mount('proEnrolled', null, false, null, plan('proEnrolled'), { online, observation });
    const looked = (observation: Partial<MachineCaretakingObservationV1> = {}): MachineCaretakingObservationV1 =>
      ({ watching: true, downSince: null, toldAt: null, lastLookedAt: Date.now() - 5 * MINUTE, ...observation });
    const WATCH = 'machine-detail.alwaysOn.watch';
    const OUTAGE = 'machine-detail.outage';

    it('says that a computer which answers is watched, and when the Home last looked', async () => {
      const view = await mountWatched(true, looked());
      await view.settle(() => expect(view.text(WATCH)).toContain('Watching'));
      expect(view.screen.getTextContent()).toContain('last check 5 minutes ago');
      expect(view.has(OUTAGE)).toBe(false);
    });

    it('doesn\'t call a computer that is offline, but not yet down, watched or down', async () => {
      const view = await mountWatched(false, looked());
      await view.settle(() => expect(view.text(WATCH)).toContain('Offline'));
      expect(view.text(WATCH)).not.toContain('Watching');
      expect(view.has(OUTAGE)).toBe(false);
    });

    it.each([{ told: true }, { told: false }])('says since when a computer is down, and that the person was told only when they were (told=$told)', async ({ told }) => {
      const view = await mountWatched(false, looked({ downSince: Date.now() - 3 * MINUTE, toldAt: told ? Date.now() : null }));
      await view.settle(() => expect(view.text(WATCH)).toContain('Down 3 min'));
      expect(view.has(OUTAGE)).toBe(true);
      expect(view.screen.getTextContent().includes('Down 3 min · told you')).toBe(told);
    });

    it('reads again when the Home says the Machine changed', async () => {
      const view = await mountWatched(false, looked());
      await view.settle(() => expect(view.text(WATCH)).toContain('Offline'));
      view.answerWatch(looked({ downSince: Date.now() - 3 * MINUTE, toldAt: Date.now() }));
      await act(async () => publishHomeAccountChange(view.serverId, ['vps'], { changeKinds: ['machine'], feedPageConsumed: true }));
      await view.settle(() => expect(view.screen.getTextContent()).toContain('Down 3 min · told you'));
    });

    it('claims nothing about the watch of an older Home', async () => {
      const view = await mountWatched(true);
      await view.settle(() => expect(homes.requests.some(request => request.serverUrl === view.serverUrl && request.path === '/v1/machines/vps')).toBe(true));
      expect(view.has(WATCH)).toBe(false);
      expect(view.screen.getTextContent()).not.toContain('last check');
    });
  });

  it('says the Home\'s typed refusal in place', async () => {
    const view = await mount('proWithRoom');
    homes.answer(view.serverId, ENROLLMENT_PATH, { status: 404, body: { ok: false, error: 'machine_unavailable' } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => {
      const notice = view.screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.lookedAfterBy.notice'
        && typeof candidate.props.title === 'string')[0];
      expect(notice?.props.title).toBe(t('alwaysOnLookAfter.refusedMachine', { home: 'Fathom Cloud' }));
    });
  });
});
