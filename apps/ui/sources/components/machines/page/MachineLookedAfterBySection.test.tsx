import * as React from 'react';
import { Linking, Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { lookedAfterByChoiceId, type LookedAfterByChoice } from '@happier-dev/plugin-ui/components';

import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  const boundary = createModalModuleMock();
  const show = boundary.spies.show.getMockImplementation()!;
  boundary.spies.show.mockImplementation(config => {
    const id = show(config);
    if ('props' in config && config.props && 'onDecision' in config.props) {
      queueMicrotask(() => config.props.onDecision(false));
    }
    return id;
  });
  return boundary.module;
});

// The Home is the HTTP boundary (plan read, Always-On Actions); the hook, the sequence and the Action front door run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { MachineLookedAfterBySection } = await import('./MachineLookedAfterBySection');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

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

type HomeState = 'free' | 'proWithRoom' | 'proAtLimit' | 'proEnrolled' | 'selfHosted';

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
  Platform.OS = originalPlatform;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetAccountPlanResourceForTests();
  standardCleanup();
});

let mounts = 0;
async function mount(state: HomeState, provider: Readonly<{ name: string; canControlPower: boolean }> | null = null,
  cloud = false) {
  // One Home per mount: the request log spans the file, so each test reads only its own Home's requests.
  const serverUrl = cloud ? 'https://api.happier.dev' : `https://always-on-${state.toLowerCase()}-${++mounts}.example`;
  const serverId = await homes.addHome({
    name: `Always-On ${state}`, serverUrl, accountId: 'alice',
    serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true,
  });
  homes.answer(serverId, '/v1/account/plan', { body: plan(state) });
  homes.answer(serverId, 'POST /v1/billing/checkout', { body: { url: CHECKOUT_URL } });
  const account = await captureLazyActionAccountContext(serverId);
  await publishMachineInventoryForTest(account.accountLifetime.scope, [
    createMachineFixture({ id: 'vps', installationId: 'vps-installation', activeAt: Date.now() }),
  ]);
  const screen = await renderScreen(
    <MachineLookedAfterBySection serverId={serverId} machineId="vps" machineName="hetzner-vps" online provider={provider}
      accountScope={account.accountLifetime.scope} />,
  );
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
  await settle(() => field());
  return { serverId, serverUrl, screen, settle, field, row, choose, has, text, apply, actionRequests, notice };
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

  it('declining first-use Cloud Terms leaves the paid managed-server add-on untouched', async () => {
    const view = await mount('proAtLimit', null, true);
    homes.answer(view.serverId, 'GET /v1/account/legal/terms-acceptance?context=always_on',
      { body: { accepted: false } });
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'updated', units: 1 } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(homes.requests.some(request => request.serverUrl === view.serverUrl
      && (request.path === '/v1/account/legal/terms-acceptance?context=always_on' || request.path === ADD_ON_PATH))).toBe(true));
    expect(view.actionRequests()).toEqual([]);
  });

  it.each(['ios', 'android'] as const)('Pro at its limit on %s: no priced press, a plain line instead, and nothing is bought (App Store 3.1.1(a))', async (os) => {
    Platform.OS = os;
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const view = await mount('proAtLimit');
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.apply')).toBe(false);
    expect(view.notice()).toBe(t('alwaysOnLookAfter.needsServerRoom', { home: 'Fathom Cloud' }));
    expect(view.text('machine-detail.alwaysOn')).not.toContain('$4');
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

  it('opens on the current caretaker, under "Who looks after it", with no "Always-On" section (lab f-f1/f-f5)', async () => {
    Platform.OS = 'web';
    const view = await mount('free');
    const titles = view.screen.root.findAll(node => typeof node.props.title === 'string' && node.props.testID?.startsWith?.('machine-detail.alwaysOn'))
      .map(node => node.props.title as string);
    expect(titles).toContain(t('alwaysOnLookAfter.lookedAfterBy', { who: 'hetzner-vps' }));
    expect(titles).toContain(t('alwaysOnLookAfter.whoLooksAfterIt'));
    expect(titles).not.toContain('Always-On');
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
  });

  it('self-hosted (plans: []): the Home is offered with no price and its press enrolls the Machine', async () => {
    const view = await mount('selfHosted');
    homes.answer(view.serverId, ENROLLMENT_PATH, { body: { ok: true, machineId: 'vps', enabled: true, canControlPower: false } });
    await view.choose({ kind: 'home' });
    expect(view.has('machine-detail.alwaysOn.billing')).toBe(false);
    expect(view.apply().props.title).toBe(t('common.save'));

    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.actionRequests()).toEqual([
      { path: ENROLLMENT_PATH, input: { machineId: 'vps', enabled: true } },
    ]));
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
