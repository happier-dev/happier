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
async function mount(state: HomeState) {
  // One Home per mount: the request log spans the file, so each test reads only its own Home's requests.
  const serverUrl = `https://always-on-${state.toLowerCase()}-${++mounts}.example`;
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
    <MachineLookedAfterBySection serverId={serverId} machineId="vps" machineName="hetzner-vps" online
      accountScope={account.accountLifetime.scope} />,
  );
  const settle = <T,>(check: () => T) => waitForHomeGovernance(async () => { await act(async () => {}); return check(); });
  const field = () => {
    const node = screen.root.findAll(candidate => candidate.props.testID === 'machine-detail.alwaysOn.lookedAfterBy'
      && typeof candidate.props.onSelect === 'function')[0];
    if (!node) throw new Error('missing Looked after by field');
    return node;
  };
  const choose = async (choice: LookedAfterByChoice) => { await act(async () => field().props.onSelect(lookedAfterByChoiceId(choice))); };
  const has = (testID: string) => screen.root.findAll(candidate => candidate.props.testID === testID).length > 0;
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
  return { serverId, serverUrl, screen, settle, field, choose, has, apply, actionRequests, notice };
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
    expect(view.field().props.triggerAccessibilityLabel).toContain('Uses 2 of 3');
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

  it.each(['ios', 'android'] as const)('Pro at its limit on %s: an add-on checkout never opens outside the app and nothing is enrolled', async (os) => {
    Platform.OS = os;
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const view = await mount('proAtLimit');
    homes.answer(view.serverId, ADD_ON_PATH, { body: { ok: true, kind: 'checkout', url: CHECKOUT_URL } });
    await view.choose({ kind: 'home' });
    await act(async () => view.apply().props.onPress());
    await view.settle(() => expect(view.notice()).toBe(t('planSurface.checkoutUnavailable')));
    expect(openURL).not.toHaveBeenCalled();
    expect(view.actionRequests()).toEqual([{ path: ADD_ON_PATH, input: { addOn: 'managedServers', units: 1 } }]);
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
    expect(view.field().props.triggerAccessibilityLabel).toContain('Uses 3 of 3');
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
